#!/usr/bin/env npx tsx
/**
 * server/scripts/calibrate-abstention.ts
 * Phase 40-B.1 — Abstention Calibration Script
 *
 * Measures score distributions of the shipping dense-only retrieval path
 * (`searchDenseScoped`, matching `retrieveKnowledge` with `hybridEnabled=false`)
 * over:
 *   - 249 positive queries (eval/knowledge-golden-dataset.v3.1.0.json)
 *   - 35 negative queries  (eval/absent-queries.json)
 *
 * Uses on-disk `.embed-cache/` for all cached queries and only calls the Gemini
 * embedding API for uncached queries (guarded at <= 50 misses, 700ms pacing).
 *
 * Run: npx tsx scripts/calibrate-abstention.ts
 * Output: benchmarks/results/abstention-calibration-v3.1.0-YYYY-MM-DD.json
 */
import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { eq } from 'drizzle-orm';
import { db } from '../src/persistence/db/client.js';
import { retrievalPool } from '../src/persistence/db/retrieval-client.js';
import {
  knowledgeDocVersions,
  type KnowledgeDomain,
} from '../src/persistence/db/schema.js';
import { searchDenseScoped } from '../src/persistence/repositories/knowledge.repository.js';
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
const EMBEDDING_DIMENSIONS = 768;
const MAX_PROJECTED_MISSES = 50;
const API_PACE_MS = 700;

interface GoldenQuery {
  id: string;
  query: string;
  doc: string | null;
  answerable: boolean;
  status: string;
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

interface QueryCalibrationResult {
  id: string;
  query: string;
  population: 'positive' | 'negative';
  domain: string | null;
  topic: string | null;
  topCosine: number;
  topRelevance: number;
  top3MeanCosine: number;
  searchMs: number;
}

interface DistStats {
  min: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  max: number;
}

interface SignalDistribution {
  positive: DistStats;
  negative: DistStats;
  overlapZone: { low: number; high: number } | null;
}

interface SignalAmbiguousZone {
  overlapLow: number;
  overlapHigh: number;
  count: number;
  pct: number;
  llmGateRequired: boolean;
}

interface CalibrationOutput {
  meta: {
    scriptVersion: '40-B.1';
    datasetVersion: 'v3.1.0';
    generatedAt: string;
    positiveCount: number;
    negativeCount: number;
    totalCount: number;
    retrievalMode: 'dense-only';
    embeddingModel: 'gemini-embedding-001';
    cacheHits: number;
    cacheMisses: number;
  };
  distributions: {
    topCosine: SignalDistribution;
    topRelevance: SignalDistribution;
    top3MeanCosine: SignalDistribution;
  };
  currentBaseline: {
    threshold: 0.60;
    positivesBelowThreshold: { count: number; pct: number };
    positivesAboveThreshold: { count: number; pct: number };
    negativesBelowThreshold: { count: number; pct: number };
    negativesAboveThreshold: { count: number; pct: number };
  };
  ambiguousZones: {
    topCosine: SignalAmbiguousZone;
    topRelevance: SignalAmbiguousZone;
    top3MeanCosine: SignalAmbiguousZone;
  };
  thresholdTable: Array<{
    threshold: number;
    abstainNegatives: number;
    abstainNegativesPct: number;
    falseAbstainPositives: number;
    falseAbstainPositivesPct: number;
  }>;
  optimalThreshold: {
    signal: 'topCosine';
    value: number | null;
    abstainNegativesPct: number | null;
    falseAbstainPositivesPct: number | null;
    viable: boolean;
  };
  separabilityVerdict:
    | 'single-threshold separable'
    | 'distributions overlap — threshold+llm mode recommended';
  rawResults: QueryCalibrationResult[];
}

function computeCacheKey(text: string): string {
  return crypto
    .createHash('sha256')
    .update(EMBEDDING_MODEL + TASK_TYPE + text)
    .digest('hex');
}

function getCacheFilePath(text: string): string {
  return path.resolve(CACHE_DIR, `${computeCacheKey(text)}.json`);
}

function isCached(text: string): boolean {
  return fs.existsSync(getCacheFilePath(text));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let cacheHits = 0;
let cacheMisses = 0;
let lastApiCallAt = 0;
let aiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is required when fetching uncached embeddings.');
    }
    aiClient = new GoogleGenAI({ apiKey });
  }
  return aiClient;
}

async function fetchEmbeddingFromApi(text: string): Promise<number[]> {
  const elapsed = Date.now() - lastApiCallAt;
  if (lastApiCallAt > 0 && elapsed < API_PACE_MS) {
    await sleep(API_PACE_MS - elapsed);
  }
  lastApiCallAt = Date.now();

  const response = await getAiClient().models.embedContent({
    model: EMBEDDING_MODEL,
    contents: text,
    config: { outputDimensionality: EMBEDDING_DIMENSIONS, taskType: TASK_TYPE },
  });
  const embedding = response.embeddings?.[0]?.values;
  if (!Array.isArray(embedding) || embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`Invalid embedding returned: length=${embedding?.length}`);
  }
  return embedding;
}

async function getOrFetchEmbedding(text: string): Promise<number[]> {
  const cachePath = getCacheFilePath(text);
  if (fs.existsSync(cachePath)) {
    cacheHits++;
    const content = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as { embedding: number[] };
    return content.embedding;
  }

  cacheMisses++;
  console.log(`[EMBED MISS] Fetching embedding for: "${text}"`);
  const embedding = await fetchEmbeddingFromApi(text);

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(
    cachePath,
    JSON.stringify({
      model: EMBEDDING_MODEL,
      taskType: TASK_TYPE,
      text,
      embedding,
      cachedAt: new Date().toISOString(),
    }),
    'utf8'
  );

  return embedding;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

function computeDistStats(values: number[]): DistStats {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    min: Number((sorted[0] ?? 0).toFixed(4)),
    p10: Number(percentile(sorted, 10).toFixed(4)),
    p25: Number(percentile(sorted, 25).toFixed(4)),
    p50: Number(percentile(sorted, 50).toFixed(4)),
    p75: Number(percentile(sorted, 75).toFixed(4)),
    p90: Number(percentile(sorted, 90).toFixed(4)),
    p95: Number(percentile(sorted, 95).toFixed(4)),
    max: Number((sorted[sorted.length - 1] ?? 0).toFixed(4)),
  };
}

function computeSignalDistribution(
  positives: number[],
  negatives: number[]
): SignalDistribution {
  const posStats = computeDistStats(positives);
  const negStats = computeDistStats(negatives);
  const overlapLow = Math.max(negStats.min, posStats.min);
  const overlapHigh = Math.min(negStats.max, posStats.max);
  return {
    positive: posStats,
    negative: negStats,
    overlapZone:
      overlapLow <= overlapHigh
        ? { low: Number(overlapLow.toFixed(4)), high: Number(overlapHigh.toFixed(4)) }
        : null,
  };
}

function getAllDomainTopicScopes(): Array<{ domain: KnowledgeDomain; topic: string }> {
  const scopes: Array<{ domain: KnowledgeDomain; topic: string }> = [];
  for (const scope of Object.values(SPECIALIST_KNOWLEDGE_SCOPE)) {
    if (!scope) continue;
    for (const topic of scope.topics) {
      scopes.push({ domain: scope.domain, topic });
    }
  }
  return scopes;
}

function formatStatsLine(label: string, s: DistStats): string {
  return (
    `${label}:\n` +
    `  min=${s.min.toFixed(3)}  P10=${s.p10.toFixed(3)}  P25=${s.p25.toFixed(3)}  ` +
    `P50=${s.p50.toFixed(3)}  P75=${s.p75.toFixed(3)}  P90=${s.p90.toFixed(3)}  ` +
    `P95=${s.p95.toFixed(3)}  max=${s.max.toFixed(3)}`
  );
}

async function main(): Promise<void> {
  if (config.retrieval.hybridEnabled) {
    console.error(
      'STOP: RETRIEVAL_HYBRID_ENABLED is true. Phase 40-B.1 calibration must run in dense-only shipping mode (hybridEnabled=false).'
    );
    process.exit(1);
  }

  if (!fs.existsSync(GOLDEN_PATH)) {
    console.error(`STOP: Golden dataset not found at ${GOLDEN_PATH}`);
    process.exit(1);
  }
  if (!fs.existsSync(ABSENT_PATH)) {
    console.error(`STOP: Absent queries file not found at ${ABSENT_PATH}`);
    process.exit(1);
  }

  const goldenData = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as GoldenDatasetFile;
  const positives = goldenData.queries.filter(
    (q) => q.status === 'active' && q.answerable === true
  );
  if (positives.length !== 249) {
    console.error(`STOP: Expected 249 active answerable queries, found ${positives.length}`);
    process.exit(1);
  }

  const negatives = JSON.parse(fs.readFileSync(ABSENT_PATH, 'utf8')) as AbsentQuery[];
  if (negatives.length < 30) {
    console.error(`STOP: absent-queries.json has ${negatives.length} entries (< 30 required)`);
    process.exit(1);
  }

  const existingCacheCount = fs.existsSync(CACHE_DIR)
    ? fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith('.json')).length
    : 0;

  let projectedMisses = 0;
  for (const q of positives) {
    if (!isCached(q.query)) projectedMisses++;
  }
  for (const q of negatives) {
    if (!isCached(q.query)) projectedMisses++;
  }

  console.log('=== Phase 40-B.1 Abstention Calibration ===');
  console.log(
    `Dataset: ${goldenData.dataset_version} | Positives: ${positives.length} | Negatives: ${negatives.length} | Total: ${positives.length + negatives.length}`
  );
  console.log(
    `Embedding cache: ${existingCacheCount} existing | Projected new API calls: ${projectedMisses}`
  );
  console.log('\n--- Pre-Run Quota Guard ---');
  if (projectedMisses > MAX_PROJECTED_MISSES) {
    console.error(
      `STOP: Projected cache misses (${projectedMisses}) exceed the safe daily threshold of ${MAX_PROJECTED_MISSES}.`
    );
    process.exit(1);
  }
  console.log(`Projected cache misses: ${projectedMisses} (<= ${MAX_PROJECTED_MISSES} OK)`);

  // Load docId -> { domain, topic } map from active DB document versions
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

  const unmappedDocs = positives
    .filter((q) => !q.doc || !docToScope.has(q.doc))
    .map((q) => ({ id: q.id, doc: q.doc }));

  if (unmappedDocs.length > 0) {
    console.error(
      `STOP: ${unmappedDocs.length} of ${positives.length} positives have no domain/topic mapping in active knowledge_doc_versions.`
    );
    console.error('Unmapped:');
    for (const u of unmappedDocs) {
      console.error(`  - ${u.id} (doc=${u.doc})`);
    }
    console.error('This is a corpus/dataset divergence. Reconcile before running calibration.');
    process.exit(1);
  }

  // Embed negatives (and ensure positives are loaded from cache)
  console.log(`\n>>> Embedding negatives (${projectedMisses} new queries) ...`);
  const negativeEmbeddings = new Map<string, number[]>();
  for (const q of negatives) {
    negativeEmbeddings.set(q.id, await getOrFetchEmbedding(q.query));
  }

  const positiveEmbeddings = new Map<string, number[]>();
  for (const q of positives) {
    positiveEmbeddings.set(q.id, await getOrFetchEmbedding(q.query));
  }

  // Retrieve for all positives
  console.log(`>>> Running retrieval for ${positives.length} positives ...`);
  const positiveResults: QueryCalibrationResult[] = [];
  for (const q of positives) {
    // Safe: unmappedDocs.length === 0 was enforced above
    const scope = docToScope.get(q.doc!)!;
    const embedding = positiveEmbeddings.get(q.id)!;
    const t0 = performance.now();
    const rows = await searchDenseScoped(embedding, scope.domain, scope.topic, 3);
    const searchMs = performance.now() - t0;

    const top3 = rows.slice(0, 3);
    const sims = top3.map((r) => 1 - Number(r.distance));
    const topCosine = sims[0] ?? 0;
    const top3MeanCosine =
      sims.length >= 3 ? sims.reduce((acc, v) => acc + v, 0) / sims.length : 0;

    positiveResults.push({
      id: q.id,
      query: q.query,
      population: 'positive',
      domain: scope.domain,
      topic: scope.topic,
      topCosine: Number(topCosine.toFixed(4)),
      topRelevance: Number(topCosine.toFixed(4)),
      top3MeanCosine: Number(top3MeanCosine.toFixed(4)),
      searchMs: Number(searchMs.toFixed(2)),
    });
  }

  // Retrieve for all negatives via sequential 12-scope sweep (take best top-1 similarity)
  const allScopes = getAllDomainTopicScopes();
  if (allScopes.length !== 12) {
    console.error(
      `STOP: expected 12 domain+topic combos, got ${allScopes.length}. Corpus scope may have drifted.`
    );
    process.exit(1);
  }
  console.log(
    `>>> Running retrieval for ${negatives.length} negatives (${allScopes.length}-scope sweep each) ...`
  );
  const negativeResults: QueryCalibrationResult[] = [];
  for (const q of negatives) {
    const embedding = negativeEmbeddings.get(q.id)!;
    let bestTopCosine = -Infinity;
    let bestTop3MeanCosine = 0;
    let bestDomain: KnowledgeDomain | null = null;
    let bestTopic: string | null = null;
    let totalSearchMs = 0;

    for (const scope of allScopes) {
      const t0 = performance.now();
      const rows = await searchDenseScoped(embedding, scope.domain, scope.topic, 3);
      totalSearchMs += performance.now() - t0;

      const top3 = rows.slice(0, 3);
      const sims = top3.map((r) => 1 - Number(r.distance));
      const top1 = sims[0] ?? -Infinity;

      if (top1 > bestTopCosine) {
        bestTopCosine = top1;
        bestTop3MeanCosine =
          sims.length >= 3 ? sims.reduce((acc, v) => acc + v, 0) / sims.length : 0;
        bestDomain = scope.domain;
        bestTopic = scope.topic;
      }
    }

    const finalTopCosine = bestTopCosine === -Infinity ? 0 : bestTopCosine;
    negativeResults.push({
      id: q.id,
      query: q.query,
      population: 'negative',
      domain: bestDomain,
      topic: bestTopic,
      topCosine: Number(finalTopCosine.toFixed(4)),
      topRelevance: Number(finalTopCosine.toFixed(4)),
      top3MeanCosine: Number(bestTop3MeanCosine.toFixed(4)),
      searchMs: Number(totalSearchMs.toFixed(2)),
    });
  }

  const allResults = [...positiveResults, ...negativeResults];

  // Compute distributions
  const distTopCosine = computeSignalDistribution(
    positiveResults.map((r) => r.topCosine),
    negativeResults.map((r) => r.topCosine)
  );
  const distTopRelevance = computeSignalDistribution(
    positiveResults.map((r) => r.topRelevance),
    negativeResults.map((r) => r.topRelevance)
  );
  const distTop3Mean = computeSignalDistribution(
    positiveResults.map((r) => r.top3MeanCosine),
    negativeResults.map((r) => r.top3MeanCosine)
  );

  const computeAmbiguousZone = (
    dist: SignalDistribution,
    getScore: (r: QueryCalibrationResult) => number
  ): SignalAmbiguousZone => {
    const low = dist.overlapZone?.low ?? 0;
    const high = dist.overlapZone?.high ?? 0;
    const count =
      dist.overlapZone !== null
        ? allResults.filter((r) => {
            const s = getScore(r);
            return s >= low && s <= high;
          }).length
        : 0;
    const pct = Number(((count / allResults.length) * 100).toFixed(2));
    return {
      overlapLow: low,
      overlapHigh: high,
      count,
      pct,
      llmGateRequired: pct > 15,
    };
  };

  const ambiguousZones: CalibrationOutput['ambiguousZones'] = {
    topCosine: computeAmbiguousZone(distTopCosine, (r) => r.topCosine),
    topRelevance: computeAmbiguousZone(distTopRelevance, (r) => r.topRelevance),
    top3MeanCosine: computeAmbiguousZone(distTop3Mean, (r) => r.top3MeanCosine),
  };

  // Current baseline (MIN_SIMILARITY = 0.60, production default)
  const BASELINE_THRESHOLD = 0.60;
  const posBelow060 = positiveResults.filter((r) => r.topCosine < BASELINE_THRESHOLD).length;
  const posAbove060 = positiveResults.length - posBelow060;
  const negBelow060 = negativeResults.filter((r) => r.topCosine < BASELINE_THRESHOLD).length;
  const negAbove060 = negativeResults.length - negBelow060;
  const currentBaseline: CalibrationOutput['currentBaseline'] = {
    threshold: 0.60,
    positivesBelowThreshold: {
      count: posBelow060,
      pct: Number(((posBelow060 / positiveResults.length) * 100).toFixed(2)),
    },
    positivesAboveThreshold: {
      count: posAbove060,
      pct: Number(((posAbove060 / positiveResults.length) * 100).toFixed(2)),
    },
    negativesBelowThreshold: {
      count: negBelow060,
      pct: Number(((negBelow060 / negativeResults.length) * 100).toFixed(2)),
    },
    negativesAboveThreshold: {
      count: negAbove060,
      pct: Number(((negAbove060 / negativeResults.length) * 100).toFixed(2)),
    },
  };

  // Threshold candidate table (0.10 to 0.95 step 0.01)
  const thresholdTable: CalibrationOutput['thresholdTable'] = [];
  let optimal: CalibrationOutput['optimalThreshold'] = {
    signal: 'topCosine',
    value: null,
    abstainNegativesPct: null,
    falseAbstainPositivesPct: null,
    viable: false,
  };

  for (let step = 10; step <= 95; step++) {
    const t = Number((step / 100).toFixed(2));
    const abstainNegatives = negativeResults.filter((r) => r.topCosine < t).length;
    const abstainNegativesPct = Number(
      ((abstainNegatives / negativeResults.length) * 100).toFixed(2)
    );
    const falseAbstainPositives = positiveResults.filter((r) => r.topCosine < t).length;
    const falseAbstainPositivesPct = Number(
      ((falseAbstainPositives / positiveResults.length) * 100).toFixed(2)
    );

    if (!optimal.viable && abstainNegativesPct >= 80 && falseAbstainPositivesPct <= 5) {
      optimal = {
        signal: 'topCosine',
        value: t,
        abstainNegativesPct,
        falseAbstainPositivesPct,
        viable: true,
      };
    }

    if (abstainNegativesPct >= 50) {
      thresholdTable.push({
        threshold: t,
        abstainNegatives,
        abstainNegativesPct,
        falseAbstainPositives,
        falseAbstainPositivesPct,
      });
    }
  }

  const separabilityVerdict: CalibrationOutput['separabilityVerdict'] = optimal.viable
    ? 'single-threshold separable'
    : 'distributions overlap — threshold+llm mode recommended';

  const dateStr = new Date().toISOString().slice(0, 10);
  const outputPath = path.resolve(
    RESULTS_DIR,
    `abstention-calibration-v3.1.0-${dateStr}.json`
  );

  const output: CalibrationOutput = {
    meta: {
      scriptVersion: '40-B.1',
      datasetVersion: 'v3.1.0',
      generatedAt: new Date().toISOString(),
      positiveCount: positiveResults.length,
      negativeCount: negativeResults.length,
      totalCount: allResults.length,
      retrievalMode: 'dense-only',
      embeddingModel: EMBEDDING_MODEL,
      cacheHits,
      cacheMisses,
    },
    distributions: {
      topCosine: distTopCosine,
      topRelevance: distTopRelevance,
      top3MeanCosine: distTop3Mean,
    },
    currentBaseline,
    ambiguousZones,
    thresholdTable,
    optimalThreshold: optimal,
    separabilityVerdict,
    rawResults: allResults,
  };

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(output, null, 2), 'utf8');

  // Console summary
  console.log('\n=== SCORE DISTRIBUTIONS (topCosine) ===\n');
  console.log(formatStatsLine(`POSITIVES (n=${positiveResults.length})`, distTopCosine.positive));
  console.log('');
  console.log(formatStatsLine(`NEGATIVES (n=${negativeResults.length})`, distTopCosine.negative));

  console.log('\n=== CURRENT BASELINE (MIN_SIMILARITY = 0.60, production default) ===');
  console.log(
    `Positives with topCosine < 0.60: ${currentBaseline.positivesBelowThreshold.count}/${positiveResults.length} (${currentBaseline.positivesBelowThreshold.pct.toFixed(1)}%)  -- already filtered in prod`
  );
  console.log(
    `Positives with topCosine >= 0.60: ${currentBaseline.positivesAboveThreshold.count}/${positiveResults.length} (${currentBaseline.positivesAboveThreshold.pct.toFixed(1)}%) -- currently reach customers`
  );
  console.log(
    `Negatives with topCosine < 0.60: ${currentBaseline.negativesBelowThreshold.count}/${negativeResults.length} (${currentBaseline.negativesBelowThreshold.pct.toFixed(1)}%)   -- already rejected in prod`
  );
  console.log(
    `Negatives with topCosine >= 0.60: ${currentBaseline.negativesAboveThreshold.count}/${negativeResults.length} (${currentBaseline.negativesAboveThreshold.pct.toFixed(1)}%)  -- currently leak through`
  );

  console.log('\n=== OVERLAP ZONE (topCosine) ===');
  if (distTopCosine.overlapZone) {
    console.log(
      `Overlap: [${distTopCosine.overlapZone.low.toFixed(3)}, ${distTopCosine.overlapZone.high.toFixed(3)}]`
    );
  } else {
    console.log('Overlap: NONE (fully separated)');
  }
  console.log(
    `ambiguous_zone_size: { count: ${ambiguousZones.topCosine.count}, pct: ${ambiguousZones.topCosine.pct.toFixed(1)}% }`
  );
  if (ambiguousZones.topCosine.llmGateRequired) {
    console.log(
      `⚠ WARNING: ambiguous_zone_size.pct = ${ambiguousZones.topCosine.pct.toFixed(1)}% > 15% — 'LLM gate required'\n` +
        `  Implication: >15% of queries will incur LLM-gate latency (+100-200ms/query).\n` +
        `  Record this in the Gate 2 decision memo before choosing threshold-only mode.`
    );
  }
  console.log(
    `ambiguous_zone_size (topRelevance):   { count: ${ambiguousZones.topRelevance.count}, pct: ${ambiguousZones.topRelevance.pct.toFixed(1)}% }${ambiguousZones.topRelevance.llmGateRequired ? ' ⚠ (>15%)' : ''}`
  );
  console.log(
    `ambiguous_zone_size (top3MeanCosine): { count: ${ambiguousZones.top3MeanCosine.count}, pct: ${ambiguousZones.top3MeanCosine.pct.toFixed(1)}% }${ambiguousZones.top3MeanCosine.llmGateRequired ? ' ⚠ (>15%)' : ''}`
  );

  console.log('\n=== THRESHOLD CANDIDATES (topCosine, >= 50% negative abstention) ===');
  console.log('threshold | neg_abstain | neg_abstain% | false_abstain | false_abstain%');
  for (const row of thresholdTable) {
    console.log(
      `${row.threshold.toFixed(2)}      | ${String(row.abstainNegatives).padStart(11)} | ` +
        `${row.abstainNegativesPct.toFixed(1).padStart(11)}% | ` +
        `${String(row.falseAbstainPositives).padStart(13)} | ` +
        `${row.falseAbstainPositivesPct.toFixed(1).padStart(13)}%`
    );
  }

  console.log('');
  if (optimal.viable && optimal.value !== null) {
    console.log(
      `Optimal threshold: ${optimal.value.toFixed(2)}  (neg_abstain=${optimal.abstainNegativesPct?.toFixed(1)}% >= 80%, false_abstain=${optimal.falseAbstainPositivesPct?.toFixed(1)}% <= 5%)`
    );
  } else {
    console.log(
      'NO_SINGLE_THRESHOLD_VIABLE: distributions overlap too severely. Gate 2 must choose threshold+llm mode.'
    );
  }

  console.log('\n=== SEPARABILITY VERDICT ===');
  console.log(separabilityVerdict);

  console.log('\n=== GATE 2 STOP ===');
  console.log('Owner must review calibration output at:');
  console.log(`  benchmarks/results/abstention-calibration-v3.1.0-${dateStr}.json`);
  console.log('Select:');
  console.log('  (a) Signal: rrf / cosine / both');
  console.log('  (b) Threshold value(s)');
  console.log('  (c) Mode: threshold | threshold+llm');
  console.log('Do NOT proceed to 40-B.2 without Gate 2 owner sign-off.');

  await retrievalPool.end();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('\nCalibration Fatal Error:', err);
  await retrievalPool.end().catch(() => {});
  process.exit(1);
});
