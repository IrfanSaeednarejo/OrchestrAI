#!/usr/bin/env npx tsx
/**
 * server/scripts/audit-absent-negatives.ts
 * Phase 40-B.1 — Full 35-Negative Corpus Audit
 *
 * For each of the 35 negatives in eval/absent-queries.json:
 *   (a) fetches top-3 from its best-scoring bucket (from calibration rawResults) with full content
 *   (b) fetches top-1 from each of the other 11 buckets with 300-char previews
 *
 * Uses on-disk `.embed-cache/` exclusively (0 API calls; HALTs on any cache miss).
 *
 * Run: npx tsx scripts/audit-absent-negatives.ts
 * Output: benchmarks/results/absent-negative-audit-2026-12-01.json
 */
import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { retrievalPool } from '../src/persistence/db/retrieval-client.js';
import type { KnowledgeDomain } from '../src/persistence/db/schema.js';
import { searchDenseScoped } from '../src/persistence/repositories/knowledge.repository.js';
import { SPECIALIST_KNOWLEDGE_SCOPE } from '../src/knowledge/specialist-scope.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCRIPT_DIR = __dirname;
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const CACHE_DIR = path.resolve(SCRIPT_DIR, '.embed-cache');
const RESULTS_DIR = path.resolve(REPO_ROOT, 'benchmarks', 'results');
const ABSENT_PATH = path.resolve(REPO_ROOT, 'eval', 'absent-queries.json');
const CALIBRATION_PATH = path.resolve(
  RESULTS_DIR,
  'abstention-calibration-v3.1.0-2026-11-30.json'
);
const OUTPUT_PATH = path.resolve(RESULTS_DIR, 'absent-negative-audit-2026-12-01.json');

const EMBEDDING_MODEL = 'gemini-embedding-001';
const TASK_TYPE = 'RETRIEVAL_QUERY';

interface AbsentQuery {
  id: string;
  query: string;
  answerable: boolean;
  difficulty: string;
}

interface CalibrationRawResult {
  id: string;
  query: string;
  population: 'positive' | 'negative';
  domain: string | null;
  topic: string | null;
  topCosine: number;
}

interface CalibrationFile {
  rawResults: CalibrationRawResult[];
}

interface AuditReport {
  meta: {
    scriptVersion: '40-B.1-audit';
    generatedAt: string;
    totalNegatives: number;
    cacheHits: number;
    cacheMisses: number;
  };
  negatives: Array<{
    id: string;
    query: string;
    bestBucket: { domain: string; topic: string };
    bestTopCosine: number;
    top3BestBucket: Array<{
      chunkId: string;
      sectionPath: string;
      cosine: number;
      content: string;
    }>;
    top1OtherBuckets: Array<{
      bucket: { domain: string; topic: string };
      chunkId: string;
      sectionPath: string;
      cosine: number;
      contentPreview: string;
    }>;
  }>;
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

async function main(): Promise<void> {
  if (!fs.existsSync(ABSENT_PATH)) {
    console.error(`STOP: Missing ${ABSENT_PATH}`);
    process.exit(1);
  }
  if (!fs.existsSync(CALIBRATION_PATH)) {
    console.error(`STOP: Missing ${CALIBRATION_PATH}`);
    process.exit(1);
  }

  const negatives = JSON.parse(fs.readFileSync(ABSENT_PATH, 'utf8')) as AbsentQuery[];
  if (negatives.length !== 35) {
    console.error(`STOP: Expected 35 negatives, found ${negatives.length}`);
    process.exit(1);
  }

  const calibration = JSON.parse(fs.readFileSync(CALIBRATION_PATH, 'utf8')) as CalibrationFile;
  const bestById = new Map<string, { domain: KnowledgeDomain; topic: string; topCosine: number }>();
  for (const r of calibration.rawResults) {
    if (r.population === 'negative' && r.domain && r.topic) {
      bestById.set(r.id, {
        domain: r.domain as KnowledgeDomain,
        topic: r.topic,
        topCosine: r.topCosine,
      });
    }
  }

  for (const neg of negatives) {
    if (!bestById.has(neg.id)) {
      console.error(`STOP: Negative "${neg.id}" missing best bucket in calibration rawResults.`);
      process.exit(1);
    }
    if (!isCached(neg.query)) {
      console.error(`STOP: Negative "${neg.id}" is not cached in ${CACHE_DIR}.`);
      process.exit(1);
    }
  }

  const allScopes = getAllDomainTopicScopes();
  if (allScopes.length !== 12) {
    console.error(`STOP: Expected 12 scopes, got ${allScopes.length}`);
    process.exit(1);
  }

  const reportNegatives: AuditReport['negatives'] = [];
  let cacheHits = 0;

  for (const neg of negatives) {
    const best = bestById.get(neg.id)!;
    const cached = JSON.parse(fs.readFileSync(getCacheFilePath(neg.query), 'utf8')) as {
      embedding: number[];
    };
    cacheHits++;

    const bestRows = await searchDenseScoped(cached.embedding, best.domain, best.topic, 3);
    const top3BestBucket = bestRows.slice(0, 3).map((r) => ({
      chunkId: r.id,
      sectionPath: r.sectionPath ?? '',
      cosine: Number((1 - Number(r.distance)).toFixed(4)),
      content: r.content,
    }));

    const otherScopes = allScopes.filter(
      (s) => !(s.domain === best.domain && s.topic === best.topic)
    );
    const top1OtherBuckets: AuditReport['negatives'][number]['top1OtherBuckets'] = [];

    for (const other of otherScopes) {
      const otherRows = await searchDenseScoped(cached.embedding, other.domain, other.topic, 1);
      const top1 = otherRows[0];
      if (top1) {
        top1OtherBuckets.push({
          bucket: { domain: other.domain, topic: other.topic },
          chunkId: top1.id,
          sectionPath: top1.sectionPath ?? '',
          cosine: Number((1 - Number(top1.distance)).toFixed(4)),
          contentPreview: top1.content.slice(0, 300),
        });
      }
    }

    reportNegatives.push({
      id: neg.id,
      query: neg.query,
      bestBucket: { domain: best.domain, topic: best.topic },
      bestTopCosine: best.topCosine,
      top3BestBucket,
      top1OtherBuckets,
    });

    console.log(
      `[AUDIT] ${neg.id} (${best.domain}/${best.topic}) top1=${best.topCosine.toFixed(4)} — ${top3BestBucket.length} chunks + ${top1OtherBuckets.length} other-bucket previews`
    );
  }

  const report: AuditReport = {
    meta: {
      scriptVersion: '40-B.1-audit',
      generatedAt: new Date().toISOString(),
      totalNegatives: reportNegatives.length,
      cacheHits,
      cacheMisses: 0,
    },
    negatives: reportNegatives,
  };

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(report, null, 2), 'utf8');
  console.log(`\nSaved audit report to: ${OUTPUT_PATH}`);

  await retrievalPool.end();
  process.exit(0);
}

main().catch(async (err) => {
  console.error('\nAudit Fatal Error:', err);
  await retrievalPool.end().catch(() => {});
  process.exit(1);
});
