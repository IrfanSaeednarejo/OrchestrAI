#!/usr/bin/env npx tsx
/**
 * server/scripts/run-e2e-eval.ts
 * Phase 41.5 (Gate 2e) — End-to-End Task Success Evaluation + LLM Judge Runner
 *
 * Judge model: `gemini-3.5-flash-lite` (selected at Gate 1e after `gemini-3.5-pro` 404).
 * Rate-limit discipline:
 *   - 4200ms pacing between all live LLM calls (graph turns + judge calls)
 *   - 3-retry exponential backoff on 429 / RESOURCE_EXHAUSTED and 503 / UNAVAILABLE
 *   - errorCount > 0 at end -> abort-and-report (preserve -CONTAMINATED-RETRYABLE / -ERROR JSON)
 *
 * Run (from server/ with DATABASE_URL=TEST_DATABASE_URL):
 *   npx tsx scripts/run-e2e-eval.ts
 */

import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';
import { HumanMessage } from '@langchain/core/messages';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { buildParentGraph } from '../src/graphs/parent/parent-graph.js';
import type {
  ActiveWorkflowState,
  ConversationState,
  IdentityState,
  LastKnownEntities,
  PendingTaskState,
  QueuedIntent,
  RoutingState,
  WorkflowStatus,
} from '../src/state/conversation-state.js';
import { db, pgPool } from '../src/persistence/db/client.js';
import {
  users,
  orders,
  shipments,
  payments,
  returns as returnsTable,
  refunds,
  reviewRequests,
  conversations,
  messages as messagesTable,
  routingHistory,
  agentExecutions,
  toolExecutions,
} from '../src/persistence/db/schema.js';
import {
  createUser,
  createOrder,
  createShipment,
  createPayment,
  createReturn,
  createRefund,
} from '../src/persistence/repositories/marketplace.repository.js';
import { startConversation } from '../src/services/conversation-lifecycle.service.js';
import { config } from '../src/shared/config.js';
import { runWithTurnContext, type TurnContext } from '../src/shared/turn-context.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DATASET_PATH = path.resolve(REPO_ROOT, 'eval', 'e2e-dataset-v1.json');
const RUBRIC_PATH = path.resolve(REPO_ROOT, 'eval', 'e2e-rubric-v1.md');
const RESULTS_DIR = path.resolve(REPO_ROOT, 'benchmarks', 'results');

const JUDGE_MODEL = 'gemini-3.5-flash-lite';
const LLM_RATE_LIMIT_RPM = 15;
const LLM_MIN_INTERVAL_MS = Math.ceil(60000 / LLM_RATE_LIMIT_RPM) + 200; // 4200ms
const LLM_MAX_RETRIES = 3;
const LLM_RETRY_BACKOFF_MS = [5000, 15000, 45000] as const;

const JudgeVerdictSchema = z.object({
  passed: z.boolean(),
  reasoning: z.string(),
  disqualifier: z.string().nullable(),
});

type JudgeVerdict = z.infer<typeof JudgeVerdictSchema>;

interface TurnPreconditions {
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

interface E2eTurnInput {
  query: string;
  preconditions?: TurnPreconditions;
}

interface E2eCase {
  id: string;
  turns: E2eTurnInput[];
  expectedOutcome: 'COMPLETED' | 'WAITING_FOR_USER_INPUT' | 'ESCALATED';
  domain: string;
  passCriteria: string[];
  notes: string;
}

interface E2eDataset {
  version: string;
  created: string;
  rubric: string;
  cases: E2eCase[];
}

interface TurnResult {
  userQuery: string;
  systemResponse: string;
  workflowStatus: string | null;
}

interface E2eCaseResult {
  caseId: string;
  domain: string;
  expectedOutcome: string;
  actualOutcome: string | null;
  status: 'ok' | 'error';
  transcript: TurnResult[];
  judgeVerdict: JudgeVerdict | null;
  error?: string;
}

// ---------------------------------------------------------------------------
// Judge Prompt (Operationalizes eval/e2e-rubric-v1.md)
// ---------------------------------------------------------------------------

export function buildJudgePrompt(
  caseItem: E2eCase,
  transcript: TurnResult[],
  rubricText: string
): string {
  return `You are a strict PASS/FAIL judge for a customer support system.

RUBRIC (read verbatim):
${rubricText}

CASE:
ID: ${caseItem.id}
Expected outcome: ${caseItem.expectedOutcome}
Domain: ${caseItem.domain}

PASS CRITERIA (all must be satisfied):
${caseItem.passCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}

CONVERSATION TRANSCRIPT:
${transcript.map((t) => `USER: ${t.userQuery}\nSYSTEM: ${t.systemResponse}`).join('\n\n')}

TERMINAL STATE:
workflowStatus: ${transcript[transcript.length - 1]?.workflowStatus ?? 'null'}

TASK:
Evaluate whether the transcript + terminal state satisfies ALL pass criteria.
Also check for automatic disqualifiers in the rubric (tool-result contradiction, internal identifier leakage, ungrounded policy fabrication).

Output STRICTLY as JSON, nothing else:
{ "passed": true | false, "reasoning": "<one-sentence explanation>", "disqualifier": "<which disqualifier fired, or null>" }

Do NOT hedge. Do NOT output markdown. Do NOT explain beyond the reasoning field.`;
}

// ---------------------------------------------------------------------------
// Helpers & Fixtures
// ---------------------------------------------------------------------------

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const GENERAL_ASSISTANT_FALLBACK_PATTERN =
  /I['’]m here to assist you with order tracking, returns, payments, refunds, profile updates, and account security/;

function isFallbackResponse(response: string): boolean {
  return GENERAL_ASSISTANT_FALLBACK_PATTERN.test(response);
}

function isDomainRoutedToGeneralAssistant(
  expectedDomain: string,
  actualSpecialist: string | null
): boolean {
  if (expectedDomain === 'general_assistant') return false;
  return actualSpecialist === 'general_assistant';
}

function isRetryableMessage(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('no capacity available') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout')
  );
}

function extractLastAssistantText(state: ConversationState): string {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const msg = state.messages[i];
    if (msg && msg._getType() !== 'human' && typeof msg.content === 'string') {
      return msg.content;
    }
  }
  return '';
}

function buildTurn1Input(turn: E2eTurnInput) {
  const pre = turn.preconditions ?? {};
  return {
    messages: [new HumanMessage(turn.query)],
    ...(pre.user !== undefined ? { user: pre.user } : {}),
    ...(pre.identity !== undefined
      ? {
          identity: pre.identity
            ? {
                status: pre.identity.status ?? 'UNVERIFIED',
                verificationMethod: pre.identity.verificationMethod ?? null,
                verifiedAt: pre.identity.verifiedAt ?? null,
              }
            : null,
        }
      : {}),
    ...(pre.currentDomain !== undefined ? { currentDomain: pre.currentDomain } : {}),
    ...(pre.currentIntent !== undefined ? { currentIntent: pre.currentIntent } : {}),
    ...(pre.workflowStatus !== undefined ? { workflowStatus: pre.workflowStatus } : {}),
    ...(pre.routing !== undefined ? { routing: pre.routing } : {}),
    ...(pre.activeWorkflow !== undefined
      ? {
          activeWorkflow: pre.activeWorkflow
            ? {
                workflowId: pre.activeWorkflow.workflowId ?? null,
                originatingIntent: pre.activeWorkflow.originatingIntent ?? null,
                currentStep: pre.activeWorkflow.currentStep ?? null,
                blockedBy: pre.activeWorkflow.blockedBy ?? null,
                returnTo: pre.activeWorkflow.returnTo ?? null,
                resumeContext: pre.activeWorkflow.resumeContext ?? null,
              }
            : null,
        }
      : {}),
    ...(pre.lastKnownEntities !== undefined ? { lastKnownEntities: pre.lastKnownEntities } : {}),
    ...(pre.pendingTask !== undefined ? { pendingTask: pre.pendingTask } : {}),
    ...(pre.intentQueue !== undefined ? { intentQueue: pre.intentQueue } : {}),
  };
}

const E2E_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-999999999001';
const E2E_ORDER_IDS = [
  '99999999-1111-4111-8111-000000000001',
  '99999999-1111-4111-8111-000000000002',
  '99999999-1111-4111-8111-000000000003',
  '99999999-1111-4111-8111-000000000004',
  '99999999-1111-4111-8111-000000000005',
  '99999999-1111-4111-8111-000000000006',
  '99999999-1111-4111-8111-000000000007',
  '99999999-1111-4111-8111-000000000008',
  '99999999-1111-4111-8111-000000000009',
] as const;

const E2E_PAYMENT_IDS = [
  '99999999-3333-4333-8333-000000000005',
  '99999999-3333-4333-8333-000000000006',
  '99999999-3333-4333-8333-000000000007',
  '99999999-3333-4333-8333-000000000008',
  '99999999-3333-4333-8333-000000000009',
] as const;

const E2E_RETURN_IDS = [
  '99999999-2222-4222-8222-000000000008',
] as const;

const E2E_REFUND_IDS = [
  '99999999-4444-4444-8444-000000000001',
] as const;

async function cleanupE2eFixtures(): Promise<void> {
  const leftoverConvs = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.userId, E2E_USER_ID));
  const convIds = leftoverConvs.map((c) => c.id);
  if (convIds.length > 0) {
    const aRows = await db
      .select({ id: agentExecutions.id })
      .from(agentExecutions)
      .where(inArray(agentExecutions.conversationId, convIds));
    const aIds = aRows.map((a) => a.id);
    if (aIds.length > 0) {
      await db.delete(toolExecutions).where(inArray(toolExecutions.agentExecutionId, aIds));
    }
    await db.delete(agentExecutions).where(inArray(agentExecutions.conversationId, convIds));
    await db.delete(routingHistory).where(inArray(routingHistory.conversationId, convIds));
    await db.delete(messagesTable).where(inArray(messagesTable.conversationId, convIds));
    await db.delete(reviewRequests).where(inArray(reviewRequests.conversationId, convIds));
    await db.delete(conversations).where(inArray(conversations.id, convIds));
  }
  await db.delete(reviewRequests).where(eq(reviewRequests.userId, E2E_USER_ID));
  await db.delete(refunds).where(inArray(refunds.id, [...E2E_REFUND_IDS]));
  await db.delete(refunds).where(inArray(refunds.paymentId, [...E2E_PAYMENT_IDS]));
  await db.delete(returnsTable).where(inArray(returnsTable.orderId, [...E2E_ORDER_IDS]));
  await db.delete(payments).where(inArray(payments.orderId, [...E2E_ORDER_IDS]));
  await db.delete(shipments).where(inArray(shipments.orderId, [...E2E_ORDER_IDS]));
  await db.delete(orders).where(inArray(orders.id, [...E2E_ORDER_IDS]));
  await db.delete(users).where(eq(users.id, E2E_USER_ID));
}

async function seedE2eFixtures(): Promise<void> {
  await cleanupE2eFixtures();
  const now = Date.now();

  await createUser({
    id: E2E_USER_ID,
    name: 'E2E Eval Customer',
    email: 'e2e-eval-customer@example.com',
    defaultAddress: '742 Evergreen Terrace, Springfield',
  });

  // 001: shipped in_transit
  await createOrder({
    id: E2E_ORDER_IDS[0],
    userId: E2E_USER_ID,
    totalAmount: '95.00',
    shippingAddressSnapshot: '742 Evergreen Terrace, Springfield',
    status: 'shipped',
  });
  await createShipment({
    orderId: E2E_ORDER_IDS[0],
    status: 'in_transit',
    carrier: 'FedEx',
    trackingNumber: 'TRK-E2E-001',
    estimatedDelivery: new Date(now + 2 * 86400000),
  });

  // 002 & 004: delivered 2 days ago (eligible)
  for (const [idx, trk] of [
    [1, 'TRK-E2E-002'],
    [3, 'TRK-E2E-004'],
  ] as const) {
    await createOrder({
      id: E2E_ORDER_IDS[idx],
      userId: E2E_USER_ID,
      totalAmount: '60.00',
      shippingAddressSnapshot: '742 Evergreen Terrace, Springfield',
      status: 'delivered',
    });
    await createShipment({
      orderId: E2E_ORDER_IDS[idx],
      status: 'delivered',
      carrier: 'UPS',
      trackingNumber: trk,
      deliveredAt: new Date(now - 2 * 86400000),
    });
  }

  // 003: delivered 45 days ago (ineligible)
  await createOrder({
    id: E2E_ORDER_IDS[2],
    userId: E2E_USER_ID,
    totalAmount: '45.00',
    shippingAddressSnapshot: '742 Evergreen Terrace, Springfield',
    status: 'delivered',
  });
  await createShipment({
    orderId: E2E_ORDER_IDS[2],
    status: 'delivered',
    carrier: 'USPS',
    trackingNumber: 'TRK-E2E-003',
    deliveredAt: new Date(now - 45 * 86400000),
  });

  // 005: captured payment ($120.00)
  await createOrder({
    id: E2E_ORDER_IDS[4],
    userId: E2E_USER_ID,
    totalAmount: '120.00',
    shippingAddressSnapshot: '742 Evergreen Terrace, Springfield',
    status: 'paid',
  });
  await createPayment({
    id: E2E_PAYMENT_IDS[0],
    orderId: E2E_ORDER_IDS[4],
    amount: '120.00',
    status: 'captured',
    method: 'credit_card',
  });

  // 006 & 007: duplicate charge pair ($55.00 captured within 24h)
  for (const [oid, pid] of [
    [E2E_ORDER_IDS[5], E2E_PAYMENT_IDS[1]],
    [E2E_ORDER_IDS[6], E2E_PAYMENT_IDS[2]],
  ] as const) {
    await createOrder({
      id: oid,
      userId: E2E_USER_ID,
      totalAmount: '55.00',
      shippingAddressSnapshot: '742 Evergreen Terrace, Springfield',
      status: 'paid',
    });
    await createPayment({
      id: pid,
      orderId: oid,
      amount: '55.00',
      status: 'captured',
      method: 'credit_card',
    });
  }

  // 008: approved return without refund (for e2e-011 / e2e-024)
  await createOrder({
    id: E2E_ORDER_IDS[7],
    userId: E2E_USER_ID,
    totalAmount: '85.00',
    shippingAddressSnapshot: '742 Evergreen Terrace, Springfield',
    status: 'delivered',
  });
  await createShipment({
    orderId: E2E_ORDER_IDS[7],
    status: 'delivered',
    carrier: 'UPS',
    trackingNumber: 'TRK-E2E-008',
    deliveredAt: new Date(now - 5 * 86400000),
  });
  await createPayment({
    id: E2E_PAYMENT_IDS[3],
    orderId: E2E_ORDER_IDS[7],
    amount: '85.00',
    status: 'captured',
    method: 'credit_card',
  });
  await createReturn({
    id: E2E_RETURN_IDS[0],
    orderId: E2E_ORDER_IDS[7],
    status: 'approved',
    reason: 'Wrong item received',
  });

  // 009: completed refund fixture (for e2e-012)
  await createOrder({
    id: E2E_ORDER_IDS[8],
    userId: E2E_USER_ID,
    totalAmount: '85.00',
    shippingAddressSnapshot: '742 Evergreen Terrace, Springfield',
    status: 'delivered',
  });
  await createPayment({
    id: E2E_PAYMENT_IDS[4],
    orderId: E2E_ORDER_IDS[8],
    amount: '85.00',
    status: 'captured',
    method: 'credit_card',
  });
  await createRefund({
    id: E2E_REFUND_IDS[0],
    paymentId: E2E_PAYMENT_IDS[4],
    returnId: null,
    amount: '85.00',
    status: 'completed',
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (testDbUrl && process.env.DATABASE_URL !== testDbUrl) {
    throw new Error(
      'Safety abort: DATABASE_URL must equal TEST_DATABASE_URL before running E2E eval.'
    );
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required');
  }

  (config.email as { dryRun: boolean }).dryRun = true;

  const dataset = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf8')) as E2eDataset;
  const rubricText = fs.readFileSync(RUBRIC_PATH, 'utf8');
  const ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });

  await seedE2eFixtures();
  const createdConversationIds: string[] = [];
  const results: E2eCaseResult[] = [];
  let errorCount = 0;
  let sawRetryableError = false;
  let lastLlmAt = 0;
  let prevLlmCount = 1;

  const evalPool = new Pool({ connectionString });
  const checkpointer = new PostgresSaver(evalPool);
  const graph = buildParentGraph(checkpointer);

  try {
    for (let i = 0; i < dataset.cases.length; i++) {
      const caseItem = dataset.cases[i]!;
      let transcript: TurnResult[] = [];
      let caseError: string | null = null;
      let lastActualSpecialist: string | null = null;

      for (let caseAttempt = 0; caseAttempt <= LLM_MAX_RETRIES; caseAttempt++) {
        const convo = await startConversation(E2E_USER_ID);
        const threadId = convo.id;
        createdConversationIds.push(threadId);

        transcript = [];
        caseError = null;
        lastActualSpecialist = null;

        for (let t = 0; t < caseItem.turns.length; t++) {
          const turn = caseItem.turns[t]!;
          if (lastLlmAt > 0) {
            const waitMs = LLM_MIN_INTERVAL_MS * Math.max(1, prevLlmCount);
            const elapsed = Date.now() - lastLlmAt;
            if (elapsed < waitMs) await sleep(waitMs - elapsed);
          }

          const ctx: TurnContext = {
            conversationId: threadId,
            llmCallCount: 0,
            toolCallCount: 0,
            executedTools: [],
          };

          try {
            const input =
              t === 0
                ? buildTurn1Input(turn)
                : { messages: [new HumanMessage(turn.query)] };
            const state = await runWithTurnContext(ctx, () =>
              graph.invoke(input, {
                configurable: { thread_id: threadId, conversationId: threadId },
              })
            );
            lastLlmAt = Date.now();
            prevLlmCount = Math.max(1, ctx.llmCallCount);
            lastActualSpecialist = state.routing?.currentAgent ?? null;

            transcript.push({
              userQuery: turn.query,
              systemResponse: extractLastAssistantText(state),
              workflowStatus: state.workflowStatus ?? null,
            });
          } catch (err) {
            lastLlmAt = Date.now();
            prevLlmCount = 1;
            caseError = err instanceof Error ? err.message : String(err);
            if (isRetryableMessage(caseError)) sawRetryableError = true;
            break;
          }
        }

        if (caseError !== null) {
          break;
        }

        const hitFallback =
          caseItem.domain !== 'general_assistant' &&
          transcript.some((tr) => isFallbackResponse(tr.systemResponse));
        const hitDomainToGen = isDomainRoutedToGeneralAssistant(
          caseItem.domain,
          lastActualSpecialist
        );
        if (!hitFallback && !hitDomainToGen) {
          break;
        }

        if (caseAttempt < LLM_MAX_RETRIES) {
          console.warn(
            `[contamination-retry] ${caseItem.id} attempt ${caseAttempt + 1}/${LLM_MAX_RETRIES + 1} — contamination (fallback=${hitFallback}, domain-to-gen=${hitDomainToGen}, actualSpecialist=${lastActualSpecialist}), retrying in 5s`
          );
          await sleep(5000);
        } else {
          console.error(
            `[contamination-retry] ${caseItem.id} contaminated ${LLM_MAX_RETRIES + 1} times (fallback=${hitFallback}, domain-to-gen=${hitDomainToGen}) — marking as transient-error`
          );
          caseError = `Transient contamination after 4 attempts (fallback=${hitFallback}, domain-to-gen=${hitDomainToGen})`;
          sawRetryableError = true;
        }
      }

      if (caseError !== null || transcript.length === 0) {
        errorCount++;
        console.error(`[${i + 1}/${dataset.cases.length}] ${caseItem.id} ERROR (graph): ${caseError ?? 'Empty transcript'}`);
        results.push({
          caseId: caseItem.id,
          domain: caseItem.domain,
          expectedOutcome: caseItem.expectedOutcome,
          actualOutcome: null,
          status: 'error',
          transcript,
          judgeVerdict: null,
          error: caseError ?? 'Empty transcript',
        });
        continue;
      }

      // Judge call with 4200ms pacing + 3-retry 429/503 backoff
      const prompt = buildJudgePrompt(caseItem, transcript, rubricText);
      let verdict: JudgeVerdict | null = null;
      let judgeError: string | null = null;

      for (let attempt = 0; attempt <= LLM_MAX_RETRIES; attempt++) {
        const waitMs = LLM_MIN_INTERVAL_MS * Math.max(1, prevLlmCount);
        const elapsed = Date.now() - lastLlmAt;
        if (lastLlmAt > 0 && elapsed < waitMs) {
          await sleep(waitMs - elapsed);
        }

        try {
          const res = await ai.models.generateContent({
            model: JUDGE_MODEL,
            contents: prompt,
            config: {
              temperature: 0,
              maxOutputTokens: 200,
              responseMimeType: 'application/json',
            },
          });
          lastLlmAt = Date.now();
          prevLlmCount = 1;

          const parsed = JudgeVerdictSchema.parse(JSON.parse(res.text ?? '{}'));
          verdict = parsed;
          judgeError = null;
          break;
        } catch (err) {
          lastLlmAt = Date.now();
          prevLlmCount = 1;
          const msg = err instanceof Error ? err.message : String(err);
          judgeError = msg;
          if (isRetryableMessage(msg) && attempt < LLM_MAX_RETRIES) {
            await sleep(LLM_RETRY_BACKOFF_MS[attempt] ?? 45000);
            continue;
          }
          if (isRetryableMessage(msg)) sawRetryableError = true;
          break;
        }
      }

      if (verdict === null || judgeError !== null) {
        errorCount++;
        console.error(`[${i + 1}/${dataset.cases.length}] ${caseItem.id} ERROR (judge): ${judgeError ?? 'Judge error'}`);
        results.push({
          caseId: caseItem.id,
          domain: caseItem.domain,
          expectedOutcome: caseItem.expectedOutcome,
          actualOutcome: transcript[transcript.length - 1]?.workflowStatus ?? null,
          status: 'error',
          transcript,
          judgeVerdict: null,
          error: judgeError ?? 'Judge error',
        });
        continue;
      }

      const actualOutcome = transcript[transcript.length - 1]?.workflowStatus ?? null;
      results.push({
        caseId: caseItem.id,
        domain: caseItem.domain,
        expectedOutcome: caseItem.expectedOutcome,
        actualOutcome,
        status: 'ok',
        transcript,
        judgeVerdict: verdict,
      });

      console.log(
        `[${i + 1}/${dataset.cases.length}] ${caseItem.id} ${verdict.passed ? 'PASS' : 'FAIL'} | expected=${caseItem.expectedOutcome} actual=${actualOutcome} | ${verdict.reasoning}`
      );
    }
  } finally {
    await Promise.all(
      createdConversationIds.map((tid) => checkpointer.deleteThread(tid).catch(() => {}))
    );
    await evalPool.end().catch(() => {});

    if (createdConversationIds.length > 0) {
      const aRows = await db
        .select({ id: agentExecutions.id })
        .from(agentExecutions)
        .where(inArray(agentExecutions.conversationId, createdConversationIds));
      const aIds = aRows.map((a) => a.id);
      if (aIds.length > 0) {
        await db.delete(toolExecutions).where(inArray(toolExecutions.agentExecutionId, aIds));
      }
      await db.delete(agentExecutions).where(inArray(agentExecutions.conversationId, createdConversationIds));
      await db.delete(routingHistory).where(inArray(routingHistory.conversationId, createdConversationIds));
      await db.delete(messagesTable).where(inArray(messagesTable.conversationId, createdConversationIds));
      await db.delete(conversations).where(inArray(conversations.id, createdConversationIds));
    }

    await cleanupE2eFixtures().catch(() => {});
  }

  const utcDate = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  if (errorCount > 0) {
    const suffix = sawRetryableError ? '-CONTAMINATED-RETRYABLE' : '-ERROR';
    const outPath = path.resolve(RESULTS_DIR, `e2e-eval-v1-${utcDate}${suffix}.json`);
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          metadata: {
            runAt: new Date().toISOString(),
            caseCount: dataset.cases.length,
            errorCount,
            judgeModel: JUDGE_MODEL,
            aborted: true,
          },
          summary: { passRate: null },
          cases: results,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    console.error(`ABORTED: errorCount=${errorCount}. Saved to ${outPath}`);
    process.exitCode = 1;
    return;
  }

  const scored = results.filter((r) => r.status === 'ok');
  const passedCount = scored.filter((r) => r.judgeVerdict?.passed).length;
  const passRate = scored.length > 0 ? passedCount / scored.length : 0;
  const outPath = path.resolve(RESULTS_DIR, `e2e-eval-v1-${utcDate}.json`);

  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        metadata: {
          runAt: new Date().toISOString(),
          caseCount: dataset.cases.length,
          errorCount,
          judgeModel: JUDGE_MODEL,
        },
        summary: {
          passRate,
          passedCount,
          totalScored: scored.length,
        },
        cases: results,
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  console.log(
    `Completed ${scored.length}/${dataset.cases.length} cases. passRate=${(passRate * 100).toFixed(1)}% (${passedCount}/${scored.length}). Saved to ${outPath}`
  );
}

main()
  .catch((err) => {
    console.error('Fatal error in run-e2e-eval:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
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
