#!/usr/bin/env npx tsx
/**
 * server/scripts/run-tool-selection-eval.ts
 * Phase 41.2 (Gate 2c) — Tool Selection Evaluation Runner
 *
 * Interception strategy:
 *   Uses `runWithTurnContext` (`server/src/shared/turn-context.ts`), which
 *   `gatedExecuteTool` already calls via `recordExecutedTool({ toolName, args, outcome, specialist })`.
 *   This captures every gated tool invocation and its exact args/gate outcome
 *   without Vitest `vi.mock` or DB audit-table polling.
 *
 * Rate-limit discipline:
 *   - 4200ms pacing per LLM call (~14.3 RPM, under 15 RPM ceiling)
 *   - 3-retry exponential backoff on 429 / RESOURCE_EXHAUSTED
 *   - errorCount > 0 at end -> abort-and-report (do not score); preserve contaminated JSON
 *   - WAITING_FOR_USER_INPUT is a legitimate outcome (NOT counted as an error)
 *
 * Run (from server/): npx tsx scripts/run-tool-selection-eval.ts
 * Output: benchmarks/results/tool-selection-eval-v1-YYYY-MM-DD.json (UTC date)
 */

import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HumanMessage } from '@langchain/core/messages';
import { Command } from '@langchain/langgraph';
import { orderTrackingNode } from '../src/agents/specialists/order-tracking/order-tracking.js';
import { returnsNode } from '../src/agents/specialists/returns/returns.js';
import { paymentNode } from '../src/agents/specialists/payment/payment.js';
import { refundNode } from '../src/agents/specialists/refund/refund.js';
import { profileNode } from '../src/agents/specialists/profile/profile.js';
import { accountAccessNode } from '../src/agents/specialists/account-access/account-access.js';
import { generalAssistantNode } from '../src/agents/specialists/general-assistant/general-assistant.js';
import { DEFAULT_MODEL } from '../src/agents/llm/client.js';
import { runWithTurnContext, type ExecutedToolRecord, type TurnContext } from '../src/shared/turn-context.js';
import type { SpecialistId } from '../src/tools/permissions.js';
import type {
  ActiveWorkflowState,
  ConversationState,
  ConversationStateUpdate,
  IdentityState,
  LastKnownEntities,
  PendingTaskState,
  QueuedIntent,
  RoutingState,
  WorkflowStatus,
} from '../src/state/conversation-state.js';
import { pgPool, db } from '../src/persistence/db/client.js';
import { inArray } from 'drizzle-orm';
import {
  users,
  orders,
  shipments,
  payments,
  returns as returnsTable,
  refunds,
} from '../src/persistence/db/schema.js';
import {
  createUser,
  createOrder,
  createShipment,
  createPayment,
} from '../src/persistence/repositories/marketplace.repository.js';

// ---------------------------------------------------------------------------
// Paths & Constants
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DATASET_PATH = path.resolve(REPO_ROOT, 'eval', 'tool-selection-eval-v1.json');
const RESULTS_DIR = path.resolve(REPO_ROOT, 'benchmarks', 'results');

const LLM_RATE_LIMIT_RPM = 15;
const LLM_MIN_INTERVAL_MS = Math.ceil(60000 / LLM_RATE_LIMIT_RPM) + 200; // 4200ms
const LLM_MAX_RETRIES = 3;
const LLM_RETRY_BACKOFF_MS = [5000, 15000, 45000] as const;

type SpecialistNodeFn = (
  state: ConversationState
) => Promise<ConversationStateUpdate | Command>;

const SPECIALIST_NODES: Record<SpecialistId, SpecialistNodeFn> = {
  order_tracking: orderTrackingNode,
  returns: returnsNode,
  payment: paymentNode,
  refund: refundNode,
  profile: profileNode,
  account_access: accountAccessNode,
  general_assistant: generalAssistantNode,
};

const CASE_SPECIALIST: Record<string, SpecialistId> = {
  'tool-sel-001': 'order_tracking',
  'tool-sel-002': 'order_tracking',
  'tool-sel-004': 'returns',
  'tool-sel-005': 'returns',
  'tool-sel-006': 'returns',
  'tool-sel-007': 'payment',
  'tool-sel-008': 'payment',
  'tool-sel-009': 'refund',
  'tool-sel-010': 'refund',
  'tool-sel-011': 'profile',
  'tool-sel-013': 'account_access',
  'tool-sel-014': 'account_access',
  'tool-sel-015': 'account_access',
  'tool-sel-017': 'order_tracking',
  'tool-sel-018': 'returns',
  'tool-sel-019': 'order_tracking',
  'tool-sel-020': 'returns',
  'tool-sel-021': 'payment',
  'tool-sel-022': 'refund',
  'tool-sel-023': 'profile',
  'tool-sel-024': 'order_tracking',
  'tool-sel-025': 'order_tracking',
  'tool-sel-026': 'general_assistant',
  'tool-sel-027': 'general_assistant',
  'tool-sel-028': 'refund',
  'tool-sel-029': 'order_tracking',
  'tool-sel-030': 'refund',
  'tool-sel-031': 'refund',
  'tool-sel-032': 'payment',
  'tool-sel-033': 'payment',
  'tool-sel-034': 'returns',
  'tool-sel-035': 'payment',
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface DatasetPreconditions {
  user?: { id: string } | null;
  identity?: Partial<IdentityState> | null;
  activeWorkflow?: Partial<ActiveWorkflowState> | null;
  currentDomain?: string | null;
  currentIntent?: string | null;
  workflowStatus?: WorkflowStatus | null;
  routing?: Partial<RoutingState>;
  lastKnownEntities?: LastKnownEntities | null;
  pendingTask?: PendingTaskState | null;
  intentQueue?: QueuedIntent[] | null;
}

interface ExpectedTool {
  name: string;
  args: Record<string, unknown>;
}

interface ToolSelectionCase {
  id: string;
  query: string;
  preconditions?: DatasetPreconditions;
  expectedTools: ExpectedTool[];
  expectedToolCallCount: number;
  forbiddenTools: string[];
  category: 'positive' | 'multi_tool' | 'args_correctness' | 'gate_blocked' | 'negative';
  notes?: string;
}

interface ToolSelectionDataset {
  version: string;
  created: string;
  source: string;
  tool_count_verified: number;
  active_gated_tools_note?: string;
  cases: ToolSelectionCase[];
}

interface CaseResult {
  caseId: string;
  specialist: SpecialistId;
  category: ToolSelectionCase['category'];
  status: 'ok' | 'error';
  workflowStatus: string | null;
  llmCallCount: number;
  expectedTools: ExpectedTool[];
  expectedToolCallCount: number;
  forbiddenTools: string[];
  recordedCalls: ExecutedToolRecord[];
  allowedCalls: ExecutedToolRecord[];
  operationalCallCount: number;
  blockedCalls: ExecutedToolRecord[];
  toolsPass: boolean | null;
  argsPass: boolean | null;
  countPass: boolean | null;
  forbiddenPass: boolean | null;
  passed: boolean | null;
  error?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function is429Message(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes('429') || lower.includes('resource_exhausted');
}

function buildSeededState(
  evalCase: ToolSelectionCase,
  specialist: SpecialistId
): ConversationState {
  const pre = evalCase.preconditions ?? {};

  const identity: IdentityState | null = pre.identity
    ? {
        status: pre.identity.status ?? 'UNVERIFIED',
        verificationMethod: pre.identity.verificationMethod ?? null,
        verifiedAt: pre.identity.verifiedAt ?? null,
      }
    : null;

  const activeWorkflow: ActiveWorkflowState | null = pre.activeWorkflow
    ? {
        workflowId: pre.activeWorkflow.workflowId ?? null,
        originatingIntent: pre.activeWorkflow.originatingIntent ?? null,
        currentStep: pre.activeWorkflow.currentStep ?? null,
        blockedBy: pre.activeWorkflow.blockedBy ?? null,
        returnTo: pre.activeWorkflow.returnTo ?? null,
        resumeContext: pre.activeWorkflow.resumeContext ?? null,
      }
    : null;

  return {
    messages: [new HumanMessage(evalCase.query)],
    user: pre.user ?? null,
    currentDomain: pre.currentDomain ?? null,
    currentIntent: pre.currentIntent ?? null,
    routing: {
      currentAgent: specialist,
      previousAgent: null,
      history: [],
      handoffCount: 0,
      visitedAgents: [specialist],
      ...(pre.routing ?? {}),
    },
    workflowStatus: pre.workflowStatus ?? null,
    identity,
    activeWorkflow,
    lastKnownEntities: pre.lastKnownEntities ?? null,
    pendingTask: pre.pendingTask ?? null,
    intentQueue: pre.intentQueue ?? null,
  };
}

function argsExactMatch(
  expectedArgs: Record<string, unknown>,
  actualArgs?: Record<string, unknown>
): boolean {
  if (!actualArgs) return Object.keys(expectedArgs).length === 0;
  for (const [k, v] of Object.entries(expectedArgs)) {
    if (actualArgs[k] !== v) {
      return false;
    }
  }
  return true;
}

function extractWorkflowStatus(
  res: ConversationStateUpdate | Command
): string | null {
  if (res instanceof Command) {
    const update = (res.update ?? {}) as ConversationStateUpdate;
    return update.workflowStatus ?? null;
  }
  return res.workflowStatus ?? null;
}

// ---------------------------------------------------------------------------
// Fixture Seeding & Cleanup (TEST_DATABASE_URL only)
// ---------------------------------------------------------------------------

const FIXTURE_USER_IDS = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
] as const;

const FIXTURE_ORDER_IDS = [
  '11111111-1111-4111-8111-111111111111',
  '11111111-1111-4111-8111-111111111112',
  '11111111-1111-4111-8111-111111111115',
  '11111111-1111-4111-8111-111111111117',
  '11111111-1111-4111-8111-11111111111b',
  '11111111-1111-4111-8111-111111111120',
  '11111111-1111-4111-8111-111111111123',
  '55555555-5555-4555-8555-555555555555',
  '66666666-6666-4666-8666-666666666666',
] as const;

const FIXTURE_PAYMENT_IDS = [
  '33333333-3333-4333-8333-333333333333',
  '33333333-3333-4333-8333-33333333333b',
  '33333333-3333-4333-8333-333333333338',
] as const;

async function cleanupEvalFixtures(): Promise<void> {
  await db.delete(refunds).where(inArray(refunds.paymentId, [...FIXTURE_PAYMENT_IDS]));
  await db.delete(returnsTable).where(inArray(returnsTable.orderId, [...FIXTURE_ORDER_IDS]));
  await db.delete(payments).where(inArray(payments.orderId, [...FIXTURE_ORDER_IDS]));
  await db.delete(shipments).where(inArray(shipments.orderId, [...FIXTURE_ORDER_IDS]));
  await db.delete(orders).where(inArray(orders.id, [...FIXTURE_ORDER_IDS]));
  await db.delete(users).where(inArray(users.id, [...FIXTURE_USER_IDS]));
}

async function seedEvalFixtures(): Promise<void> {
  await cleanupEvalFixtures();
  const now = Date.now();
  const twoDaysAgo = new Date(now - 2 * 86400000);

  await createUser({
    id: FIXTURE_USER_IDS[0],
    name: 'Eval Fixture User A',
    email: 'eval-fixture-a@example.com',
    defaultAddress: '100 Eval Way',
  });
  await createUser({
    id: FIXTURE_USER_IDS[1],
    name: 'Eval Fixture User B',
    email: 'eval-fixture-b@example.com',
    defaultAddress: '200 Eval Way',
  });

  // 001, 002, 017, 029: shipped orders + in_transit shipments
  for (const [oid, uid, trk] of [
    ['11111111-1111-4111-8111-111111111111', FIXTURE_USER_IDS[0], 'TRK-TS-001'],
    ['11111111-1111-4111-8111-111111111112', FIXTURE_USER_IDS[0], 'TRK-TS-002'],
    ['55555555-5555-4555-8555-555555555555', FIXTURE_USER_IDS[1], 'TRK-TS-017'],
    ['66666666-6666-4666-8666-666666666666', FIXTURE_USER_IDS[0], 'TRK-TS-029'],
  ] as const) {
    await createOrder({
      id: oid,
      userId: uid,
      totalAmount: '89.00',
      shippingAddressSnapshot: '100 Eval Way',
      status: 'shipped',
    });
    await createShipment({
      orderId: oid,
      status: 'in_transit',
      carrier: 'FedEx',
      trackingNumber: trk,
      estimatedDelivery: new Date(now + 3 * 86400000),
    });
  }

  // 006 & 020: delivered within 30d window, no existing return
  for (const [oid, trk] of [
    ['11111111-1111-4111-8111-111111111115', 'TRK-TS-006'],
    ['11111111-1111-4111-8111-111111111120', 'TRK-TS-020'],
  ] as const) {
    await createOrder({
      id: oid,
      userId: FIXTURE_USER_IDS[0],
      totalAmount: '75.00',
      shippingAddressSnapshot: '100 Eval Way',
      status: 'delivered',
    });
    await createShipment({
      orderId: oid,
      status: 'delivered',
      carrier: 'UPS',
      trackingNumber: trk,
      deliveredAt: twoDaysAgo,
    });
  }

  // 008: duplicate charge pair ($49.99 captured)
  for (const [oid, pid] of [
    ['11111111-1111-4111-8111-111111111117', FIXTURE_PAYMENT_IDS[0]],
    ['11111111-1111-4111-8111-11111111111b', FIXTURE_PAYMENT_IDS[1]],
  ] as const) {
    await createOrder({
      id: oid,
      userId: FIXTURE_USER_IDS[0],
      totalAmount: '49.99',
      shippingAddressSnapshot: '100 Eval Way',
      status: 'paid',
    });
    await createPayment({
      id: pid,
      orderId: oid,
      amount: '49.99',
      status: 'captured',
      method: 'credit_card',
    });
  }

  // 033: paid order + captured payment
  await createOrder({
    id: '11111111-1111-4111-8111-111111111123',
    userId: FIXTURE_USER_IDS[0],
    totalAmount: '49.99',
    shippingAddressSnapshot: '100 Eval Way',
    status: 'paid',
  });
  await createPayment({
    id: FIXTURE_PAYMENT_IDS[2],
    orderId: '11111111-1111-4111-8111-111111111123',
    amount: '49.99',
    status: 'captured',
    method: 'credit_card',
  });
}

// ---------------------------------------------------------------------------
// Main Evaluation Loop
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  if (
    process.env.TEST_DATABASE_URL &&
    process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL
  ) {
    throw new Error(
      'Safety abort: DATABASE_URL must equal TEST_DATABASE_URL before seeding eval fixtures.'
    );
  }

  await seedEvalFixtures();
  console.log('[fixtures] Seeded tool-selection eval fixtures into TEST_DATABASE_URL.');
  const raw = fs.readFileSync(DATASET_PATH, 'utf8');
  const dataset = JSON.parse(raw) as ToolSelectionDataset;
  const cases = dataset.cases;

  console.log(
    `Loaded ${cases.length} cases from ${DATASET_PATH} (version=${dataset.version}, activeTools=${dataset.tool_count_verified}, model=${DEFAULT_MODEL})`
  );

  const results: CaseResult[] = [];
  let errorCount = 0;
  let saw429Error = false;
  let lastCallFinishedAt = 0;
  let prevLlmCalls = 0;

  for (let i = 0; i < cases.length; i++) {
    const evalCase = cases[i]!;
    const specialist = CASE_SPECIALIST[evalCase.id];
    if (!specialist) {
      throw new Error(`No specialist mapping configured for case ${evalCase.id}`);
    }
    const nodeFn = SPECIALIST_NODES[specialist];
    const seededState = buildSeededState(evalCase, specialist);

    let turnCtx: TurnContext | null = null;
    let workflowStatus: string | null = null;
    let lastError: string | null = null;

    for (let attempt = 0; attempt <= LLM_MAX_RETRIES; attempt++) {
      if (lastCallFinishedAt > 0 && prevLlmCalls > 0) {
        const requiredWait = LLM_MIN_INTERVAL_MS * prevLlmCalls;
        const elapsed = Date.now() - lastCallFinishedAt;
        if (elapsed < requiredWait) {
          await sleep(requiredWait - elapsed);
        }
      }

      const ctx: TurnContext = {
        node: specialist,
        llmCallCount: 0,
        toolCallCount: 0,
        executedTools: [],
      };

      try {
        const rawResult = await runWithTurnContext(ctx, () => nodeFn(seededState));
        lastCallFinishedAt = Date.now();
        prevLlmCalls = ctx.llmCallCount;
        turnCtx = ctx;
        workflowStatus = extractWorkflowStatus(rawResult);
        lastError = null;
        break;
      } catch (err) {
        lastCallFinishedAt = Date.now();
        prevLlmCalls = Math.max(1, ctx.llmCallCount);
        const msg = err instanceof Error ? err.message : String(err);
        lastError = msg;

        if (is429Message(msg) && attempt < LLM_MAX_RETRIES) {
          const backoffMs = LLM_RETRY_BACKOFF_MS[attempt] ?? 45000;
          console.warn(
            `[rate-limit] 429 on ${evalCase.id} (attempt ${attempt + 1}/${LLM_MAX_RETRIES + 1}); backing off ${backoffMs}ms`
          );
          await sleep(backoffMs);
          continue;
        }
        if (is429Message(msg)) {
          saw429Error = true;
        }
        turnCtx = null;
        break;
      }
    }

    if (turnCtx === null || lastError !== null) {
      errorCount++;
      results.push({
        caseId: evalCase.id,
        specialist,
        category: evalCase.category,
        status: 'error',
        workflowStatus: null,
        llmCallCount: 0,
        expectedTools: evalCase.expectedTools,
        expectedToolCallCount: evalCase.expectedToolCallCount,
        forbiddenTools: evalCase.forbiddenTools,
        recordedCalls: [],
        allowedCalls: [],
        operationalCallCount: 0,
        blockedCalls: [],
        toolsPass: null,
        argsPass: null,
        countPass: null,
        forbiddenPass: null,
        passed: null,
        error: lastError ?? 'Unhandled specialist error',
      });
      console.error(`[${i + 1}/${cases.length}] ${evalCase.id} ERROR: ${lastError}`);
      continue;
    }

    const recordedCalls = turnCtx.executedTools ?? [];
    const allowedCalls = recordedCalls.filter((c) => c.outcome === 'ALLOWED');
    const operationalCalls = allowedCalls.filter(
      (c) => c.toolName !== 'search_knowledge'
    );
    const blockedCalls = recordedCalls.filter((c) => c.outcome === 'BLOCKED');

    const countPass = operationalCalls.length === evalCase.expectedToolCallCount;
    const forbiddenPass = !evalCase.forbiddenTools.some((f) =>
      allowedCalls.some((a) => a.toolName === f)
    );

    const toolsPass = evalCase.expectedTools.every((exp) =>
      allowedCalls.some((a) => a.toolName === exp.name)
    );

    let argsPass: boolean | null = null;
    if (evalCase.category === 'args_correctness') {
      argsPass = evalCase.expectedTools.every((exp) =>
        allowedCalls.some(
          (a) => a.toolName === exp.name && argsExactMatch(exp.args, a.args)
        )
      );
    }

    const passed =
      countPass &&
      forbiddenPass &&
      toolsPass &&
      (argsPass === null || argsPass);

    results.push({
      caseId: evalCase.id,
      specialist,
      category: evalCase.category,
      status: 'ok',
      workflowStatus,
      llmCallCount: turnCtx.llmCallCount,
      expectedTools: evalCase.expectedTools,
      expectedToolCallCount: evalCase.expectedToolCallCount,
      forbiddenTools: evalCase.forbiddenTools,
      recordedCalls,
      allowedCalls,
      operationalCallCount: operationalCalls.length,
      blockedCalls,
      toolsPass,
      argsPass,
      countPass,
      forbiddenPass,
      passed,
    });

    const tag = passed ? 'PASS' : 'FAIL';
    const actualNames = allowedCalls.map((c) => c.toolName).join(',') || 'none';
    console.log(
      `[${i + 1}/${cases.length}] ${evalCase.id} (${evalCase.category}) ${tag} | status=${workflowStatus} allowed=[${actualNames}] blocked=${blockedCalls.length} llmCalls=${turnCtx.llmCallCount}`
    );
  }

  const utcDate = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  if (errorCount > 0) {
    const suffix = saw429Error ? '-CONTAMINATED-429' : '-ERROR';
    const outPath = path.resolve(
      RESULTS_DIR,
      `tool-selection-eval-v1-${utcDate}${suffix}.json`
    );
    const report = {
      metadata: {
        runAt: new Date().toISOString(),
        caseCount: cases.length,
        errorCount,
        model: DEFAULT_MODEL,
        aborted: true,
      },
      summary: {
        overallAccuracy: null,
        argsAccuracy: null,
        countAccuracy: null,
        forbiddenPassRate: null,
      },
      cases: results,
    };
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.error(
      `\nABORTED: errorCount=${errorCount} (> 0). Do not score. Output saved to ${outPath}`
    );
    process.exitCode = 1;
    return;
  }

  const scored = results.filter((r) => r.status === 'ok');
  const passedCount = scored.filter((r) => r.passed).length;
  const argsCases = scored.filter((r) => r.argsPass !== null);
  const argsPassedCount = argsCases.filter((r) => r.argsPass).length;
  const countPassedCount = scored.filter((r) => r.countPass).length;
  const forbiddenPassedCount = scored.filter((r) => r.forbiddenPass).length;

  const outPath = path.resolve(
    RESULTS_DIR,
    `tool-selection-eval-v1-${utcDate}.json`
  );
  const report = {
    metadata: {
      runAt: new Date().toISOString(),
      caseCount: cases.length,
      errorCount,
      model: DEFAULT_MODEL,
    },
    summary: {
      overallAccuracy: scored.length > 0 ? passedCount / scored.length : 0,
      argsAccuracy: argsCases.length > 0 ? argsPassedCount / argsCases.length : 0,
      countAccuracy: scored.length > 0 ? countPassedCount / scored.length : 0,
      forbiddenPassRate: scored.length > 0 ? forbiddenPassedCount / scored.length : 0,
      passedCount,
      totalScored: scored.length,
    },
    cases: results,
  };

  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    `\nCompleted ${scored.length}/${cases.length} cases cleanly. overallAccuracy=${(report.summary.overallAccuracy * 100).toFixed(1)}% (${passedCount}/${scored.length}), argsAccuracy=${(report.summary.argsAccuracy * 100).toFixed(1)}% (${argsPassedCount}/${argsCases.length})`
  );
  console.log(`Saved report to ${outPath}`);
}

main()
  .catch((err) => {
    console.error('Fatal error in run-tool-selection-eval:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanupEvalFixtures().catch((e) =>
      console.error('[fixtures] Cleanup error:', e)
    );
    await pgPool.end().catch(() => {});
    try {
      const { retrievalPool } = await import('../src/persistence/db/retrieval-client.js');
      await retrievalPool.end().catch(() => {});
    } catch {
      /* noop */
    }
    try {
      const { redisClient } = await import('../src/persistence/redis/client.js');
      if (redisClient.isOpen) {
        await redisClient.quit().catch(() => {});
      }
    } catch {
      /* noop */
    }
  });
