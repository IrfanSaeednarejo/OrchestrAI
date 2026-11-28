/**
 * server/scripts/relabel-candidates.ts
 *
 * Independent, retriever-blind candidate pool builder for Phase 40-A seed re-authoring.
 *
 * STRICT INDEPENDENCE INVARIANT:
 * - Reads chunks exclusively via plain SQL (`pg.Client`).
 * - NEVER imports or calls searchDenseScoped, searchSparseScoped,
 *   searchHybridScopedCTE, fuseRrf, or anything from knowledge.repository.ts /
 *   server/src/knowledge/.
 * - NEVER computes lexical overlap (Jaccard/BM25) or embedding cosine similarity.
 * - Splits output into:
 *     1. eval/relabel-pool.json       (labeler input: NO current_gold_chunk_id)
 *     2. eval/relabel-candidates.json (owner/alignment superset: includes current_gold_chunk_id)
 */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';

const { Client } = pg;

const SCRIPT_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const SEED_LABELS_PATH = path.resolve(REPO_ROOT, 'eval/seed-labels.json');
const SEED_RESOLVED_PATH = path.resolve(REPO_ROOT, 'eval/seed-labels-resolved.v3.json');
const GOLDEN_PATH = path.resolve(REPO_ROOT, 'eval/knowledge-golden-dataset.v3.json');
const POOL_OUT_PATH = path.resolve(REPO_ROOT, 'eval/relabel-pool.json');
const CANDIDATES_OUT_PATH = path.resolve(REPO_ROOT, 'eval/relabel-candidates.json');

interface SeedLabelRaw {
  seed_id: string;
  doc: string;
  page: number;
  snippet: string;
  multi_gold_snippets?: string[];
}

interface SeedResolvedRaw {
  seed_id: string;
  doc: string;
  status: string;
  primary_chunk_id: string | null;
}

interface GoldenQueryRaw {
  id: string;
  query: string;
  variant_type: 'paraphrase' | 'messy' | 'negative';
  variant_of: string | null;
  status: 'active' | 'excluded' | 'pending_pilot_scale';
}

interface GoldenDatasetRaw {
  queries: GoldenQueryRaw[];
}

interface QueryVariantsUsed {
  messy: string | null;
  paraphrase: string | null;
  used_for_labeling: '-m' | '-p1' | 'snippet_fallback';
}

interface ChunkRow {
  chunk_id: string;
  doc_id: string;
  chunk_key: string;
  section_path: string;
  content: string;
}

interface CandidateEntry {
  candidate_index: number;
  chunk_id: string;
  doc_id: string;
  chunk_key: string;
  section_path: string;
  content: string;
}

interface PoolSeedEntry {
  seed_id: string;
  query: string;
  query_source: 'messy' | 'paraphrase' | 'snippet_fallback';
  domain: string;
  topic: string;
  candidates: CandidateEntry[];
}

interface CandidatesSeedEntry extends PoolSeedEntry {
  current_gold_chunk_id: string | null;
  query_variants_used: QueryVariantsUsed;
  candidate_count_warning?: boolean;
}

const DISTRACTOR_MAP: Record<string, { domain: string; topic: string }> = {
  'orders/returns': { domain: 'orders', topic: 'shipping' },
  'orders/exchanges': { domain: 'orders', topic: 'cancellations' },
  'orders/shipping': { domain: 'orders', topic: 'returns' },
  'orders/cancellations': { domain: 'orders', topic: 'exchanges' },
  'payments/payments': { domain: 'payments', topic: 'refunds' },
  'payments/refunds': { domain: 'payments', topic: 'disputes' },
  'payments/disputes': { domain: 'payments', topic: 'payments' },
  'payments/methods': { domain: 'payments', topic: 'payments' },
  'account/account_security': { domain: 'account', topic: 'privacy' },
  'account/privacy': { domain: 'account', topic: 'account_security' },
  'account/data_deletion': { domain: 'account', topic: 'notifications' },
  'account/notifications': { domain: 'account', topic: 'data_deletion' },
};

/**
 * Deterministic PRNG (Mulberry32) seeded from SHA-256 of seedId.
 */
function createSeededRng(seedId: string): () => number {
  const hash = crypto.createHash('sha256').update(seedId).digest();
  let state = hash.readUInt32BE(0);
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicShuffle<T>(items: T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

async function main(): Promise<void> {
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set.');
  }

  const rawSeeds = JSON.parse(fs.readFileSync(SEED_LABELS_PATH, 'utf8')) as SeedLabelRaw[];
  const resolvedSeeds = JSON.parse(
    fs.readFileSync(SEED_RESOLVED_PATH, 'utf8')
  ) as SeedResolvedRaw[];
  const resolvedById = new Map<string, SeedResolvedRaw>(
    resolvedSeeds.map((r) => [r.seed_id, r])
  );
  const goldenData = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as GoldenDatasetRaw;
  const activeQueries = goldenData.queries.filter((q) => q.status === 'active');

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    const countRes = await client.query<{ active_chunks: string }>(
      "SELECT COUNT(*) AS active_chunks FROM knowledge_chunks WHERE status = 'active'"
    );
    const activeChunks = Number(countRes.rows[0]?.active_chunks ?? 0);
    if (activeChunks !== 516) {
      throw new Error(`Expected 516 active chunks, found ${activeChunks}. Halting.`);
    }

    const poolEntries: PoolSeedEntry[] = [];
    const candidateEntries: CandidatesSeedEntry[] = [];

    for (const seed of rawSeeds) {
      const rng = createSeededRng(seed.seed_id);

      // Lookup domain & topic for the seed's original doc
      const docMetaRes = await client.query<{ domain: string; topic: string }>(
        `SELECT domain, topic
         FROM knowledge_doc_versions
         WHERE doc_id = $1 AND status = 'active'
         LIMIT 1`,
        [seed.doc]
      );
      const docMeta = docMetaRes.rows[0];
      if (!docMeta) {
        throw new Error(`No active doc version found for doc_id=${seed.doc} (${seed.seed_id})`);
      }
      const { domain, topic } = docMeta;

      const resolved = resolvedById.get(seed.seed_id);
      const targetGoldId = resolved?.primary_chunk_id ?? null;

      // Slot 1: Current gold chunk (if active)
      let currentGoldChunk: ChunkRow | null = null;
      if (targetGoldId) {
        const goldRes = await client.query<ChunkRow>(
          `SELECT kc.id AS chunk_id, kdv.doc_id, kc.chunk_key,
                  COALESCE(kc.section_path, '') AS section_path, kc.content
           FROM knowledge_chunks kc
           JOIN knowledge_doc_versions kdv ON kdv.id = kc.version_id
           WHERE kc.id = $1::uuid AND kc.status = 'active'
           LIMIT 1`,
          [targetGoldId]
        );
        currentGoldChunk = goldRes.rows[0] ?? null;
      }
      const currentGoldChunkId = currentGoldChunk ? currentGoldChunk.chunk_id : null;

      // Slot 2: EVERY active chunk in the seed's (domain, topic) bucket, unranked
      const bucketRes = await client.query<ChunkRow>(
        `SELECT kc.id AS chunk_id, kdv.doc_id, kc.chunk_key,
                COALESCE(kc.section_path, '') AS section_path, kc.content
         FROM knowledge_chunks kc
         JOIN knowledge_doc_versions kdv ON kdv.id = kc.version_id
         WHERE kc.domain = $1 AND kc.topic = $2 AND kc.status = 'active'
         ORDER BY kc.id`,
        [domain, topic]
      );

      // Slot 3: 2 distractor chunks from adjacent topic (deterministic seeded pick)
      const distractorTarget = DISTRACTOR_MAP[`${domain}/${topic}`];
      if (!distractorTarget) {
        throw new Error(`No distractor mapping for ${domain}/${topic} (${seed.seed_id})`);
      }
      const distractorRes = await client.query<ChunkRow>(
        `SELECT kc.id AS chunk_id, kdv.doc_id, kc.chunk_key,
                COALESCE(kc.section_path, '') AS section_path, kc.content
         FROM knowledge_chunks kc
         JOIN knowledge_doc_versions kdv ON kdv.id = kc.version_id
         WHERE kc.domain = $1 AND kc.topic = $2 AND kc.status = 'active'
         ORDER BY kc.id`,
        [distractorTarget.domain, distractorTarget.topic]
      );
      const shuffledDistractors = deterministicShuffle(distractorRes.rows, rng).slice(0, 2);

      // Combine & deduplicate by chunk_id
      const seen = new Set<string>();
      const combined: ChunkRow[] = [];
      for (const row of [
        ...(currentGoldChunk ? [currentGoldChunk] : []),
        ...bucketRes.rows,
        ...shuffledDistractors,
      ]) {
        if (!seen.has(row.chunk_id)) {
          seen.add(row.chunk_id);
          combined.push(row);
        }
      }

      const shuffled = deterministicShuffle(combined, rng);
      const candidates: CandidateEntry[] = shuffled.map((row, idx) => ({
        candidate_index: idx + 1,
        chunk_id: row.chunk_id,
        doc_id: row.doc_id,
        chunk_key: row.chunk_key,
        section_path: row.section_path,
        content: row.content,
      }));

      // FIX 1 & FIX 2: Use active messy (-m) variant if present, else fall back to -p1
      const seedVariants = activeQueries.filter((q) => q.variant_of === seed.seed_id);
      const messyQ = seedVariants.find((q) => q.variant_type === 'messy') ?? null;
      const p1Q =
        seedVariants.find((q) => q.id === `${seed.seed_id}-p1`) ??
        seedVariants.find((q) => q.variant_type === 'paraphrase') ??
        null;
      const usedForLabeling: '-m' | '-p1' | 'snippet_fallback' = messyQ ? '-m' : (p1Q ? '-p1' : 'snippet_fallback');
      const labelQuery = messyQ?.query ?? p1Q?.query;
      if (!labelQuery) {
        // Fall back to raw snippet for seeds whose golden variants are all excluded
        console.warn(`  COVERAGE WARNING: ${seed.seed_id} has no active -m or -p1 variant; falling back to snippet.`);
      }
      const finalQuery = labelQuery ?? seed.snippet;

      poolEntries.push({
        seed_id: seed.seed_id,
        query: finalQuery,
        query_source: usedForLabeling,
        domain,
        topic,
        candidates,
      });

      const candidateEntry: CandidatesSeedEntry = {
        seed_id: seed.seed_id,
        query: finalQuery,
        query_source: usedForLabeling,
        domain,
        topic,
        current_gold_chunk_id: currentGoldChunkId,
        query_variants_used: {
          messy: messyQ?.query ?? null,
          paraphrase: p1Q?.query ?? null,
          used_for_labeling: usedForLabeling,
        },
        candidates,
      };
      if (candidates.length < 30) {
        candidateEntry.candidate_count_warning = true;
      }
      candidateEntries.push(candidateEntry);
    }

    fs.writeFileSync(POOL_OUT_PATH, JSON.stringify(poolEntries, null, 2) + '\n', 'utf8');
    fs.writeFileSync(
      CANDIDATES_OUT_PATH,
      JSON.stringify(candidateEntries, null, 2) + '\n',
      'utf8'
    );

    const counts = poolEntries.map((e) => e.candidates.length).sort((a, b) => a - b);
    const min = counts[0] ?? 0;
    const max = counts[counts.length - 1] ?? 0;
    const median = counts[Math.floor(counts.length / 2)] ?? 0;
    const withCurrentGold = candidateEntries.filter((e) => e.current_gold_chunk_id !== null).length;
    const messyCount = candidateEntries.filter(
      (e) => e.query_variants_used.used_for_labeling === '-m'
    ).length;
    const p1FallbackCount = candidateEntries.filter(
      (e) => e.query_variants_used.used_for_labeling === '-p1'
    ).length;
    const snippetFallbackCount = candidateEntries.filter(
      (e) => e.query_variants_used.used_for_labeling === 'snippet_fallback'
    ).length;

    console.log(`Generated ${poolEntries.length} seeds.`);
    console.log(`  Pool file        : ${POOL_OUT_PATH}`);
    console.log(`  Candidates file  : ${CANDIDATES_OUT_PATH}`);
    console.log(`  Candidate count  : min=${min}, max=${max}, median=${median}`);
    console.log(`  With current gold: ${withCurrentGold}/${candidateEntries.length}`);
    console.log(`  Query variants   : -m=${messyCount}, -p1_fallback=${p1FallbackCount}, snippet_fallback=${snippetFallbackCount}`);
    if (p1FallbackCount > 10) {
      console.warn(`  COVERAGE WARNING : ${p1FallbackCount} seeds fell back to -p1 (> 10).`);
    }
    if (snippetFallbackCount > 0) {
      console.warn(`  COVERAGE WARNING : ${snippetFallbackCount} seeds fell back to snippet (no active variants).`);
    }

    if (min < 30) {
      throw new Error(`HALT: min candidate count ${min} < 30 (unexpected bucket truncation).`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('relabel-candidates failed:', err);
  process.exit(1);
});
