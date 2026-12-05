#!/usr/bin/env npx tsx
/**
 * server/scripts/run-routing-eval.ts
 * Phase 41.1 (Gate 2a) — Routing Accuracy Evaluation Runner
 *
 * Evaluates `routerNode` (deterministic guards + real `classifyMessage` LLM)
 * against `eval/routing-eval-v1.json`.
 *
 * Rate-limit discipline:
 *   - 4200ms minimum interval between LLM-hitting calls (~14.3 RPM, under 15 RPM ceiling)
 *   - 3-retry exponential backoff on 429 / RESOURCE_EXHAUSTED
 *   - errorCount > 0 at end -> abort-and-report (do not score); preserve contaminated JSON
 *
 * Run (from server/): npx tsx scripts/run-routing-eval.ts
 * Output: benchmarks/results/routing-eval-v1-YYYY-MM-DD.json (UTC date)
 */

import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HumanMessage } from '@langchain/core/messages';
import { Command } from '@langchain/langgraph';
import { routerNode } from '../src/graphs/parent/parent-graph.js';
import { DEFAULT_MODEL } from '../src/agents/llm/client.js';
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
import { pgPool } from '../src/persistence/db/client.js';

// ---------------------------------------------------------------------------
// Paths & Constants
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DATASET_PATH = path.resolve(REPO_ROOT, 'eval', 'routing-eval-v1.json');
const RESULTS_DIR = path.resolve(REPO_ROOT, 'benchmarks', 'results');

const LLM_RATE_LIMIT_RPM = 15;
const LLM_MIN_INTERVAL_MS = Math.ceil(60000 / LLM_RATE_LIMIT_RPM) + 200; // 4200ms
const LLM_MAX_RETRIES = 3;
const LLM_RETRY_BACKOFF_MS = [5000, 15000, 45000] as const;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface DatasetPreconditions {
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

interface RoutingEvalCase {
  id: string;
  query: string;
  expectedSpecialist: string;
  expectedIntent: string;
  difficulty: 'keyword' | 'paraphrase' | 'hard';
  category: string;
  preconditions?: DatasetPreconditions;
  notes?: string;
}

interface RoutingEvalDataset {
  version: string;
  created: string;
  taxonomy_source: string;
  intent_count_verified: number;
  preconditions_semantics?: string;
  cases: RoutingEvalCase[];
}

interface CaseResult {
  caseId: string;
  status: 'ok' | 'error';
  expected: {
    specialist: string;
    intent: string;
  };
  actual: {
    specialist: string | null;
    intent: string | null;
    rawDestinationAgent?: string | null;
  } | null;
  specialistPass: boolean | null;
  intentPass: boolean | null;
  partialPass: boolean | null;
  error?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSeededState(evalCase: RoutingEvalCase): ConversationState {
  const pre = evalCase.preconditions ?? {};

  const defaultRouting: RoutingState = {
    currentAgent: null,
    previousAgent: null,
    history: [],
    handoffCount: 0,
    visitedAgents: [],
  };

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
    user: null,
    currentDomain: pre.currentDomain ?? null,
    currentIntent: pre.currentIntent ?? null,
    routing: {
      ...defaultRouting,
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

function extractRoutingOutcome(result: ConversationStateUpdate | Command): {
  specialist: string | null;
  intent: string | null;
  rawDestinationAgent: string | null;
  reason: string | null;
} {
  if (result instanceof Command) {
    const update = (result.update ?? {}) as ConversationStateUpdate;
    const gotoTarget =
      typeof result.goto === 'string'
        ? result.goto
        : Array.isArray(result.goto) && typeof result.goto[0] === 'string'
          ? result.goto[0]
          : null;
    const rawDest = update.routing?.currentAgent ?? gotoTarget;
    const history = update.routing?.history;
    const reason =
      Array.isArray(history) && history.length > 0
        ? (history[history.length - 1]?.reason ?? null)
        : null;

    return {
      specialist: gotoTarget ?? rawDest ?? null,
      intent: update.currentIntent ?? null,
      rawDestinationAgent: rawDest ?? null,
      reason,
    };
  }

  const rawDest = result.routing?.currentAgent ?? null;
  const intent = result.currentIntent ?? null;
  const history = result.routing?.history;
  const reason =
    Array.isArray(history) && history.length > 0
      ? (history[history.length - 1]?.reason ?? null)
      : null;

  // routerNode handles GREETING directly at destinationAgent 'router';
  // normalize to 'general_assistant' for specialist comparison while keeping rawDestinationAgent.
  const specialist =
    rawDest === 'router' && intent === 'GREETING' ? 'general_assistant' : rawDest;

  return {
    specialist,
    intent,
    rawDestinationAgent: rawDest,
    reason,
  };
}

function isRetryableMessage(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('no capacity available')
  );
}

// ---------------------------------------------------------------------------
// Main Evaluation Loop
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const raw = fs.readFileSync(DATASET_PATH, 'utf8');
  const dataset = JSON.parse(raw) as RoutingEvalDataset;
  const cases = dataset.cases;

  console.log(
    `Loaded ${cases.length} cases from ${DATASET_PATH} (version=${dataset.version}, model=${DEFAULT_MODEL})`
  );

  const results: CaseResult[] = [];
  let errorCount = 0;
  let sawRetryableError = false;
  let lastCallFinishedAt = 0;

  for (let i = 0; i < cases.length; i++) {
    const evalCase = cases[i]!;
    const seededState = buildSeededState(evalCase);

    let outcome: ReturnType<typeof extractRoutingOutcome> | null = null;
    let lastError: string | null = null;

    for (let attempt = 0; attempt <= LLM_MAX_RETRIES; attempt++) {
      const elapsed = Date.now() - lastCallFinishedAt;
      if (lastCallFinishedAt > 0 && elapsed < LLM_MIN_INTERVAL_MS) {
        await sleep(LLM_MIN_INTERVAL_MS - elapsed);
      }

      try {
        const rawResult = await routerNode(seededState);
        lastCallFinishedAt = Date.now();
        const extracted = extractRoutingOutcome(rawResult);

        if (extracted.reason?.startsWith('Classifier fallback:')) {
          lastError = extracted.reason;
          if (isRetryableMessage(extracted.reason) && attempt < LLM_MAX_RETRIES) {
            const backoffMs = LLM_RETRY_BACKOFF_MS[attempt] ?? 45000;
            console.warn(
              `[retryable] 429/503 on ${evalCase.id} (attempt ${attempt + 1}/${LLM_MAX_RETRIES + 1}); backing off ${backoffMs}ms`
            );
            await sleep(backoffMs);
            continue;
          }
          if (isRetryableMessage(extracted.reason)) {
            sawRetryableError = true;
          }
          outcome = null;
          break;
        }

        outcome = extracted;
        lastError = null;
        break;
      } catch (err) {
        lastCallFinishedAt = Date.now();
        const msg = err instanceof Error ? err.message : String(err);
        lastError = msg;
        if (isRetryableMessage(msg) && attempt < LLM_MAX_RETRIES) {
          const backoffMs = LLM_RETRY_BACKOFF_MS[attempt] ?? 45000;
          console.warn(
            `[retryable] 429/503 exception on ${evalCase.id} (attempt ${attempt + 1}/${LLM_MAX_RETRIES + 1}); backing off ${backoffMs}ms`
          );
          await sleep(backoffMs);
          continue;
        }
        if (isRetryableMessage(msg)) {
          sawRetryableError = true;
        }
        outcome = null;
        break;
      }
    }

    if (outcome === null || lastError !== null) {
      errorCount++;
      results.push({
        caseId: evalCase.id,
        status: 'error',
        expected: {
          specialist: evalCase.expectedSpecialist,
          intent: evalCase.expectedIntent,
        },
        actual: null,
        specialistPass: null,
        intentPass: null,
        partialPass: null,
        error: lastError ?? 'Unknown classifier error',
      });
      console.error(`[${i + 1}/${cases.length}] ${evalCase.id} ERROR: ${lastError}`);
      continue;
    }

    const specialistPass = outcome.specialist === evalCase.expectedSpecialist;
    const intentPass = outcome.intent === evalCase.expectedIntent;
    const partialPass = specialistPass && !intentPass;

    results.push({
      caseId: evalCase.id,
      status: 'ok',
      expected: {
        specialist: evalCase.expectedSpecialist,
        intent: evalCase.expectedIntent,
      },
      actual: {
        specialist: outcome.specialist,
        intent: outcome.intent,
        rawDestinationAgent: outcome.rawDestinationAgent,
      },
      specialistPass,
      intentPass,
      partialPass,
    });

    const tag = specialistPass && intentPass ? 'PASS' : partialPass ? 'PARTIAL' : 'FAIL';
    console.log(
      `[${i + 1}/${cases.length}] ${evalCase.id} ${tag} | expected=(${evalCase.expectedSpecialist}, ${evalCase.expectedIntent}) actual=(${outcome.specialist}, ${outcome.intent})`
    );
  }

  const utcDate = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  if (errorCount > 0) {
    const suffix = sawRetryableError ? '-CONTAMINATED-RETRYABLE' : '-ERROR';
    const outPath = path.resolve(RESULTS_DIR, `routing-eval-v1-${utcDate}${suffix}.json`);
    const report = {
      metadata: {
        runAt: new Date().toISOString(),
        caseCount: cases.length,
        errorCount,
        model: DEFAULT_MODEL,
        aborted: true,
      },
      summary: {
        specialistAccuracy: null,
        intentAccuracy: null,
        partialPass: null,
        fullFail: null,
      },
      cases: results,
    };
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.error(
      `\nABORTED: errorCount=${errorCount} (> 0). Do not score. Contaminated/error output saved to ${outPath}`
    );
    process.exitCode = 1;
    return;
  }

  const scored = results.filter((r) => r.status === 'ok');
  const specPassed = scored.filter((r) => r.specialistPass).length;
  const intentPassed = scored.filter((r) => r.intentPass).length;
  const partialPassCount = scored.filter((r) => r.partialPass).length;
  const fullFailCount = scored.filter((r) => !r.specialistPass).length;

  const specialistAccuracy = scored.length > 0 ? specPassed / scored.length : 0;
  const intentAccuracy = scored.length > 0 ? intentPassed / scored.length : 0;

  const outPath = path.resolve(RESULTS_DIR, `routing-eval-v1-${utcDate}.json`);
  const report = {
    metadata: {
      runAt: new Date().toISOString(),
      caseCount: cases.length,
      errorCount,
      model: DEFAULT_MODEL,
    },
    summary: {
      specialistAccuracy,
      intentAccuracy,
      partialPass: partialPassCount,
      fullFail: fullFailCount,
    },
    cases: results,
  };

  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    `\nCompleted ${scored.length}/${cases.length} cases cleanly. specialistAccuracy=${(specialistAccuracy * 100).toFixed(1)}%, intentAccuracy=${(intentAccuracy * 100).toFixed(1)}%, partialPass=${partialPassCount}, fullFail=${fullFailCount}`
  );
  console.log(`Saved report to ${outPath}`);
}

main()
  .catch((err) => {
    console.error('Fatal error in run-routing-eval:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pgPool.end().catch(() => {});
  });
