#!/usr/bin/env npx tsx
/**
 * server/scripts/run-abstention-eval.ts
 * Phase 40-B.3 (Gate 4) — End-to-End Abstention Gate Evaluation Script
 *
 * Evaluates the shipping abstention gate (`threshold + gradeAbstention`) over:
 *   - 249 positive queries (eval/knowledge-golden-dataset.v3.1.0.json)
 *   - 33 negative queries  (eval/absent-queries.json)
 *
 * Preconditions:
 *   - All query embeddings MUST exist in `server/scripts/.embed-cache/`.
 *     Halts immediately on any cache miss (0 Gemini embed API calls).
 *   - Calls `searchDenseScoped` (dense-only, topK=3) + `MIN_SIMILARITY` /
 *     `config.abstention.threshold` pre-filter + `gradeAbstention`.
 *
 * Run: npx tsx scripts/run-abstention-eval.ts
 * Output: benchmarks/results/abstention-eval-v3.1.0-YYYY-MM-DD.json (UTC date)
 */
import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { db } from '../src/persistence/db/client.js';
import { retrievalPool } from '../src/persistence/db/retrieval-client.js';
import {
  knowledgeDocVersions,
  type KnowledgeDomain,
} from '../src/persistence/db/schema.js';
import { searchDenseScoped } from '../src/persistence/repositories/knowledge.repository.js';
import type { KnowledgeHit } from '../src/knowledge/retrieval.js';
import { gradeAbstention } from '../src/knowledge/abstention.js';
import { SPECIALIST_KNOWLEDGE_SCOPE } from '../src/knowledge/specialist-scope.js';
import { config } from '../src/shared/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCRIPT_DIR = __dirname;
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const CACHE_DIR = path.resolve(SCRIPT_DIR, '.embed-cache');
const RESULTS_DIR = path.resolve(REPO_ROOT, 'benchmarks', 'results');
const GOLDEN_PATH = path.resolve(REPO_ROOT, 'eval', 'knowledge-golden-dataset.v3.1.0.json');
const ABSENT_PATH = path.resolve(REPO_ROOT, 'eval', 'absent-queries.json');

const EMBEDDING_MODEL = 'gemini-embedding-001';
const TASK_TYPE = 'RETRIEVAL_QUERY';
const TOP_K = 3;

const LLM_RATE_LIMIT_RPM = 15;
const LLM_MIN_INTERVAL_MS = Math.ceil(60000 / LLM_RATE_LIMIT_RPM) + 200; // 4200ms
const LLM_MAX_RETRIES = 3;
const LLM_RETRY_BACKOFF_MS = [5000, 15000, 45000] as const;

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let lastLlmCallAt = 0;

async function rateLimitedGrade(
  query: string,
  hits: KnowledgeHit[]
): Promise<{ abstained: boolean; reason: string; latencyMs: number | null }> {
  for (let attempt = 0; attempt <= LLM_MAX_RETRIES; attempt++) {
    const elapsed = Date.now() - lastLlmCallAt;
    if (lastLlmCallAt > 0 && elapsed < LLM_MIN_INTERVAL_MS) {
      await sleep(LLM_MIN_INTERVAL_MS - elapsed);
    }
    lastLlmCallAt = Date.now();

    let saw429 = false;
    const origConsoleError = console.error;
    console.error = (...args: unknown[]) => {
      const joined = args.map((a) => String(a)).join(' ');
      if (joined.includes('429') || joined.toLowerCase().includes('resource_exhausted')) {
        saw429 = true;
      }
      origConsoleError.apply(console, args);
    };

    let grade: Awaited<ReturnType<typeof gradeAbstention>>;
    try {
      grade = await gradeAbstention(query, hits);
    } finally {
      console.error = origConsoleError;
    }

    const isError =
      grade.reason === 'LLM_ERROR_FALLBACK' || grade.reason === 'LLM_ERROR_ABSTAIN';
    if (isError && saw429 && attempt < LLM_MAX_RETRIES) {
      const backoffMs = LLM_RETRY_BACKOFF_MS[attempt] ?? 45000;
      console.warn(
        `[rate-limit] 429 detected on attempt ${attempt + 1}/${LLM_MAX_RETRIES + 1}; backing off ${backoffMs}ms`
      );
      await sleep(backoffMs);
      continue;
    }

    return {
      abstained: !grade.passed,
      reason: grade.reason,
      latencyMs: grade.latencyMs,
    };
  }

  throw new Error('rateLimitedGrade exhausted retries');
}

interface GoldenQuery {
  id: string;
  query: string;
  doc: string | null;
  answerable: boolean;
  status: string;
  gold_chunk_ids?: string[];
}

interface GoldenDatasetFile {
  dataset_version: string;
  queries: GoldenQuery[];
}

interface AbsentQuery {
  id: string;
  query: string;
  answerable: boolean;
  difficulty: string;
}

interface QueryEvalRecord {
  id: string;
  population: 'positive' | 'negative';
  domain: string | null;
  topic: string | null;
  topCosine: number;
  abstained: boolean;
  abstentionReason: string;
  abstentionLatencyMs: number | null;
  hitAt3: boolean | null;
}

type EvalVerdict = 'PASS' | 'PASS_WITH_CAVEAT' | 'FAIL';

function computeCacheKey(text: string): string {
  return crypto
    .createHash('sha256')
    .update(EMBEDDING_MODEL + TASK_TYPE + text)
    .digest('hex');
}

function loadCachedEmbedding(text: string): number[] | null {
  const cachePath = path.resolve(CACHE_DIR, `${computeCacheKey(text)}.json`);
  if (!fs.existsSync(cachePath)) {
    return null;
  }
  const content = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as { embedding: number[] };
  return content.embedding;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo] ?? 0;
  const frac = idx - lo;
  return (sorted[lo] ?? 0) * (1 - frac) + (sorted[hi] ?? 0) * frac;
}

function mapDenseRowsToHits(
  rows: Awaited<ReturnType<typeof searchDenseScoped>>,
  threshold: number
): { topCosine: number; filteredHits: KnowledgeHit[] } {
  const top3 = rows.slice(0, TOP_K);
  const mapped: KnowledgeHit[] = top3.map((r) => {
    const sim = 1 - Number(r.distance);
    return {
      id: r.id,
      domain: r.domain,
      documentType: 'policy',
      topic: r.topic,
      sectionPath: r.sectionPath,
      version: r.version,
      effectiveDate: r.effectiveDate,
      content: r.content,
      similarity: sim,
      relevanceScore: sim,
    };
  });
  const topCosine = mapped[0]?.similarity ?? 0;
  const filteredHits = mapped.filter((h) => h.similarity >= threshold);
  return { topCosine, filteredHits };
}

async function evaluateWithGate(
  query: string,
  topCosine: number,
  filteredHits: KnowledgeHit[]
): Promise<{ abstained: boolean; reason: string; latencyMs: number | null }> {
  if (filteredHits.length === 0) {
    return {
      abstained: true,
      reason: topCosine > 0 ? 'BELOW_PRE_FILTER_THRESHOLD' : 'NO_RETRIEVAL_HITS',
      latencyMs: null,
    };
  }
  if ((filteredHits[0]?.similarity ?? 0) < config.abstention.threshold) {
    return {
      abstained: true,
      reason: 'BELOW_PRE_FILTER_THRESHOLD',
      latencyMs: null,
    };
  }

  return rateLimitedGrade(query, filteredHits);
}

async function main(): Promise<void> {
  const startedAt = performance.now();

  // 1. Load datasets
  const goldenData = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as GoldenDatasetFile;
  const positives = goldenData.queries.filter(
    (q) => q.status === 'active' && q.answerable === true
  );
  if (positives.length !== 249) {
    console.error(`STOP: Expected 249 active answerable queries, found ${positives.length}`);
    process.exit(1);
  }

  const negatives = JSON.parse(fs.readFileSync(ABSENT_PATH, 'utf8')) as AbsentQuery[];
  if (negatives.length !== 33) {
    console.error(`STOP: Expected 33 absent queries, found ${negatives.length}`);
    process.exit(1);
  }

  // 2. Verify 100% embedding cache coverage — HALT on any miss
  const positiveEmbeddings = new Map<string, number[]>();
  const negativeEmbeddings = new Map<string, number[]>();
  const cacheMisses: string[] = [];

  for (const q of positives) {
    const emb = loadCachedEmbedding(q.query);
    if (!emb) {
      cacheMisses.push(`positive:${q.id}`);
    } else {
      positiveEmbeddings.set(q.id, emb);
    }
  }
  for (const q of negatives) {
    const emb = loadCachedEmbedding(q.query);
    if (!emb) {
      cacheMisses.push(`negative:${q.id}`);
    } else {
      negativeEmbeddings.set(q.id, emb);
    }
  }

  if (cacheMisses.length > 0) {
    console.error(
      `STOP: ${cacheMisses.length} embedding cache miss(es) detected. No live Gemini embed calls allowed.`
    );
    for (const m of cacheMisses.slice(0, 10)) {
      console.error(`  - ${m}`);
    }
    process.exit(1);
  }

  // 3. Build 12-combo scope list from SPECIALIST_KNOWLEDGE_SCOPE
  const scopeCombos: Array<{ domain: KnowledgeDomain; topic: string }> = [];
  for (const scope of Object.values(SPECIALIST_KNOWLEDGE_SCOPE)) {
    if (scope === null) continue;
    for (const topic of scope.topics) {
      scopeCombos.push({ domain: scope.domain as KnowledgeDomain, topic });
    }
  }
  if (scopeCombos.length !== 12) {
    console.error(`STOP: Expected 12 (domain, topic) combos, got ${scopeCombos.length}`);
    process.exit(1);
  }

  // 4. Resolve doc -> { domain, topic } from active DB versions
  const dbDocVersions = await db
    .select({
      docId: knowledgeDocVersions.docId,
      domain: knowledgeDocVersions.domain,
      topic: knowledgeDocVersions.topic,
    })
    .from(knowledgeDocVersions)
    .where(eq(knowledgeDocVersions.status, 'active'));

  const docToScope = new Map<string, { domain: KnowledgeDomain; topic: string }>();
  for (const row of dbDocVersions) {
    docToScope.set(row.docId, {
      domain: row.domain as KnowledgeDomain,
      topic: row.topic,
    });
  }

  const unmapped = positives.filter((q) => !q.doc || !docToScope.has(q.doc));
  if (unmapped.length > 0) {
    console.error(`STOP: ${unmapped.length} positives have no active docId->scope mapping.`);
    process.exit(1);
  }

  console.log('=== Phase 40-B.3 (Gate 4) Abstention Evaluation ===');
  console.log(
    `Dataset: ${goldenData.dataset_version} | Positives: ${positives.length} | Negatives: ${negatives.length}`
  );
  console.log(
    `Gate config: enabled=${config.abstention.enabled} | threshold=${config.abstention.threshold} | model=${config.abstention.llmModel} | fallback=${config.abstention.fallbackOnError}`
  );
  if (!config.abstention.enabled) {
    console.warn('⚠️  ABSTENTION_ENABLED is false. The eval will still call the LLM');
    console.warn('    (by design — Gate 4 measures the LLM gate). If you expected');
    console.warn('    the gate to be disabled, set NODE_ENV=test and re-read the code.');
  }

  const records: QueryEvalRecord[] = [];
  const threshold = config.abstention.threshold;
  const totalQueries = positives.length + negatives.length;
  const projectedLlmCalls = 276; // 249 positives + ~27 negatives >= 0.60
  const estLlmMin = ((projectedLlmCalls * LLM_MIN_INTERVAL_MS) / 60000).toFixed(1);
  const estTotalMin = (Number(estLlmMin) + 2.5).toFixed(1);
  console.log(
    `Estimated runtime: ${projectedLlmCalls} LLM calls x ${LLM_MIN_INTERVAL_MS}ms ≈ ${estLlmMin} min + retrieval overhead ≈ ${estTotalMin} min`
  );

  let llmCallsSoFar = 0;
  let llmErrorsSoFar = 0;

  function formatElapsed(ms: number): string {
    const totalSec = Math.floor(ms / 1000);
    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function recordProgressAndCheckErrors(gate: {
    reason: string;
    latencyMs: number | null;
  }): void {
    if (gate.latencyMs !== null) {
      llmCallsSoFar++;
    }
    if (gate.reason === 'LLM_ERROR_FALLBACK' || gate.reason === 'LLM_ERROR_ABSTAIN') {
      llmErrorsSoFar++;
      if (llmErrorsSoFar > 5) {
        console.error(
          `\nSTOP: LLM errors (${llmErrorsSoFar}) exceeded 5 even with ${LLM_MIN_INTERVAL_MS}ms pacing. Halting to avoid contaminated measurement.`
        );
        process.exit(1);
      }
    }
    const completed = records.length;
    if (completed % 25 === 0 || completed === totalQueries) {
      console.log(
        `[progress] ${completed}/${totalQueries} | LLM calls so far: ${llmCallsSoFar} | errors so far: ${llmErrorsSoFar} | elapsed: ${formatElapsed(performance.now() - startedAt)}`
      );
    }
  }

  // 5. Evaluate 249 positives (scoped dense-only, topK=3)
  console.log(`\n>>> Evaluating ${positives.length} positives ...`);
  for (const q of positives) {
    const scope = docToScope.get(q.doc!)!;
    const embedding = positiveEmbeddings.get(q.id)!;
    const rows = await searchDenseScoped(embedding, scope.domain, scope.topic, TOP_K);
    const { topCosine, filteredHits } = mapDenseRowsToHits(rows, threshold);

    const gate = await evaluateWithGate(q.query, topCosine, filteredHits);
    const goldIds = new Set(q.gold_chunk_ids ?? []);
    const hitAt3 = filteredHits.some((h) => goldIds.has(h.id));

    records.push({
      id: q.id,
      population: 'positive',
      domain: scope.domain,
      topic: scope.topic,
      topCosine: Number(topCosine.toFixed(4)),
      abstained: gate.abstained,
      abstentionReason: gate.reason,
      abstentionLatencyMs: gate.latencyMs,
      hitAt3,
    });
    recordProgressAndCheckErrors(gate);
  }

  // 6. Evaluate 33 negatives (12-bucket sweep, best topCosine)
  console.log(`>>> Evaluating ${negatives.length} negatives (12-bucket sweep) ...`);
  for (const q of negatives) {
    const embedding = negativeEmbeddings.get(q.id)!;
    let bestDomain: KnowledgeDomain | null = null;
    let bestTopic: string | null = null;
    let bestTopCosine = -1;
    let bestFilteredHits: KnowledgeHit[] = [];

    for (const combo of scopeCombos) {
      const rows = await searchDenseScoped(embedding, combo.domain, combo.topic, TOP_K);
      const { topCosine, filteredHits } = mapDenseRowsToHits(rows, threshold);
      if (topCosine > bestTopCosine) {
        bestTopCosine = topCosine;
        bestDomain = combo.domain;
        bestTopic = combo.topic;
        bestFilteredHits = filteredHits;
      }
    }

    const effectiveTopCosine = Math.max(0, bestTopCosine);
    const gate = await evaluateWithGate(q.query, effectiveTopCosine, bestFilteredHits);

    records.push({
      id: q.id,
      population: 'negative',
      domain: bestDomain,
      topic: bestTopic,
      topCosine: Number(effectiveTopCosine.toFixed(4)),
      abstained: gate.abstained,
      abstentionReason: gate.reason,
      abstentionLatencyMs: gate.latencyMs,
      hitAt3: null,
    });
    recordProgressAndCheckErrors(gate);
  }

  // 7. Aggregate metrics
  const posRecords = records.filter((r) => r.population === 'positive');
  const negRecords = records.filter((r) => r.population === 'negative');

  const abstainedNegatives = negRecords.filter((r) => r.abstained).length;
  const leakedNegatives = negRecords.length - abstainedNegatives;
  const negativeAbstentionRate = abstainedNegatives / negRecords.length;

  const abstainedPositives = posRecords.filter((r) => r.abstained).length;
  const falseAbstentionRate = abstainedPositives / posRecords.length;

  const nonAbstainedPos = posRecords.filter((r) => !r.abstained);
  const nonAbstainedHitAt3Count = nonAbstainedPos.filter((r) => r.hitAt3 === true).length;
  const nonAbstainedHitAt3Rate =
    nonAbstainedPos.length > 0 ? nonAbstainedHitAt3Count / nonAbstainedPos.length : 0;

  const llmLatencies = records
    .map((r) => r.abstentionLatencyMs)
    .filter((ms): ms is number => ms !== null)
    .sort((a, b) => a - b);

  const llmErrorCount = records.filter(
    (r) =>
      r.abstentionReason === 'LLM_ERROR_FALLBACK' ||
      r.abstentionReason === 'LLM_ERROR_ABSTAIN'
  ).length;

  const llmMeanMs =
    llmLatencies.length > 0
      ? llmLatencies.reduce((sum, v) => sum + v, 0) / llmLatencies.length
      : 0;
  const llmP50Ms = percentile(llmLatencies, 50);
  const llmP95Ms = percentile(llmLatencies, 95);
  const llmMaxMs = llmLatencies[llmLatencies.length - 1] ?? 0;

  // Gate 2 kill criteria: <20/33 negative abstentions OR >24/249 false abstentions -> FAIL
  let verdict: EvalVerdict;
  if (abstainedNegatives < 20 || abstainedPositives > 24) {
    verdict = 'FAIL';
  } else if (
    negativeAbstentionRate >= 0.8 &&
    falseAbstentionRate <= 0.05 &&
    llmErrorCount === 0
  ) {
    verdict = 'PASS';
  } else {
    verdict = 'PASS_WITH_CAVEAT';
  }

  const utcDate = new Date().toISOString().slice(0, 10);
  const outPath = path.resolve(RESULTS_DIR, `abstention-eval-v3.1.0-${utcDate}.json`);
  const wallClockSec = Number(((performance.now() - startedAt) / 1000).toFixed(2));

  const output = {
    meta: {
      scriptVersion: '40-B.3',
      datasetVersion: goldenData.dataset_version,
      generatedAt: new Date().toISOString(),
      wallClockSec,
      retrievalMode: 'dense-only',
      gateConfig: {
        enabled: config.abstention.enabled,
        threshold: config.abstention.threshold,
        llmModel: config.abstention.llmModel,
        llmTimeoutMs: config.abstention.llmTimeoutMs,
        fallbackOnError: config.abstention.fallbackOnError,
      },
      positiveCount: posRecords.length,
      negativeCount: negRecords.length,
    },
    summary: {
      verdict,
      negativeAbstention: {
        abstained: abstainedNegatives,
        leaked: leakedNegatives,
        total: negRecords.length,
        ratePct: Number((negativeAbstentionRate * 100).toFixed(2)),
        targetPct: 80.0,
        killMinCount: 20,
      },
      falseAbstention: {
        abstained: abstainedPositives,
        passed: nonAbstainedPos.length,
        total: posRecords.length,
        ratePct: Number((falseAbstentionRate * 100).toFixed(2)),
        targetMaxPct: 5.0,
        killMaxCount: 24,
      },
      nonAbstainedHitAt3: {
        hits: nonAbstainedHitAt3Count,
        total: nonAbstainedPos.length,
        ratePct: Number((nonAbstainedHitAt3Rate * 100).toFixed(2)),
      },
      llmStats: {
        callCount: llmLatencies.length,
        errorCount: llmErrorCount,
        meanMs: Number(llmMeanMs.toFixed(1)),
        p50Ms: Number(llmP50Ms.toFixed(1)),
        p95Ms: Number(llmP95Ms.toFixed(1)),
        maxMs: Number(llmMaxMs.toFixed(1)),
      },
    },
    records,
  };

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2), 'utf8');

  console.log('\n=== Gate 4 Evaluation Summary ===');
  console.log(
    `Negatives abstained : ${abstainedNegatives}/${negRecords.length} (${output.summary.negativeAbstention.ratePct}%) [target >= 80%, kill < 20]`
  );
  console.log(
    `False abstentions   : ${abstainedPositives}/${posRecords.length} (${output.summary.falseAbstention.ratePct}%) [target <= 5%, kill > 24]`
  );
  console.log(
    `Non-abstained Hit@3 : ${nonAbstainedHitAt3Count}/${nonAbstainedPos.length} (${output.summary.nonAbstainedHitAt3.ratePct}%)`
  );
  console.log(
    `LLM calls           : ${llmLatencies.length} (errors: ${llmErrorCount}) | p50=${output.summary.llmStats.p50Ms}ms p95=${output.summary.llmStats.p95Ms}ms max=${output.summary.llmStats.maxMs}ms`
  );
  console.log(`Verdict             : ${verdict}`);
  console.log(`Results written to  : ${outPath}`);
}

main()
  .catch((err) => {
    console.error('Fatal error in run-abstention-eval:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await retrievalPool.end().catch(() => {});
    process.exit(process.exitCode ?? 0);
  });
