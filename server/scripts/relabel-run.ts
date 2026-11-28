/**
 * server/scripts/relabel-run.ts
 *
 * Independent LLM pre-labeling runner for Phase 40-A (Option B: owner-executed).
 *
 * Requirements implemented:
 * - R1: --pilot writes to eval/relabel-pilot-output.json; --all writes to
 *       eval/relabel-output.json; --resume skips only seeds present in its own
 *       target output file.
 * - R2: After --pilot completes, joins post-hoc against eval/relabel-candidates.json
 *       to report the six R2 halt conditions and prints raw reasoning strings for
 *       human verification (never auto-approves items 4-5).
 * - R3: Computes and logs SHA-256 of eval/relabel-prompt.txt at startup; requires
 *       --expected-prompt-hash=<sha256> for --all runs and refuses to run on mismatch.
 *
 * STRICT BLINDNESS:
 * - Reads ONLY eval/relabel-prompt.txt and eval/relabel-pool.json during labeling.
 * - NEVER passes current_gold_chunk_id to the model.
 */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

const SCRIPT_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
const PROMPT_PATH = path.resolve(REPO_ROOT, 'eval/relabel-prompt.txt');
const POOL_PATH = path.resolve(REPO_ROOT, 'eval/relabel-pool.json');
const CANDIDATES_PATH = path.resolve(REPO_ROOT, 'eval/relabel-candidates.json');
const PILOT_OUT_PATH = path.resolve(REPO_ROOT, 'eval/relabel-pilot-output-v2.json');
const FULL_OUT_PATH = path.resolve(REPO_ROOT, 'eval/relabel-output.json');

const MODEL = 'gemini-4-hydrogen';
const INPUT_COST_PER_1M = 1.25; // Analytical reference rate (Free Tier development = $0 billed)
const OUTPUT_COST_PER_1M = 10.0;
const CALL_TIMEOUT_MS = 120_000;
const INTER_SEED_PACE_MS = 12_500; // Free Tier 5 RPM limit for gemini-4-hydrogen

export const PILOT_SEED_IDS = [
  's-shipping-004',
  's-exchanges-005',
  's-payments-008',
  's-returns-001',
  's-exchanges-004',
  's-refunds-001',
  's-disputes-002',
  's-account-security-001',
  's-privacy-001',
  's-data-deletion-001',
] as const;

const DIAGNOSED_FAILURE_IDS = new Set([
  's-shipping-004',
  's-exchanges-005',
  's-payments-008',
]);

interface PoolCandidate {
  candidate_index: number;
  chunk_id: string;
  doc_id: string;
  chunk_key: string;
  section_path: string;
  content: string;
}

interface PoolSeed {
  seed_id: string;
  query: string;
  domain: string;
  topic: string;
  candidates: PoolCandidate[];
}

interface CandidatesSeed extends PoolSeed {
  current_gold_chunk_id: string | null;
}

const ModelResponseSchema = z.object({
  seed_id: z.string(),
  chosen_candidate_index: z.number().int().nullable(),
  chosen_chunk_id: z.string().nullable(),
  status: z.enum(['SELECTED', 'NO_GOOD_CANDIDATE']),
  reasoning: z.string().min(1),
});

interface SeedOutputResult {
  seed_id: string;
  domain: string;
  topic: string;
  chosen_candidate_index: number | null;
  chosen_chunk_id: string | null;
  chosen_doc_id: string | null;
  chosen_section_path: string | null;
  status: 'SELECTED' | 'NO_GOOD_CANDIDATE';
  reasoning: string;
  responseMs: number;
  inputTokens: number;
  outputTokens: number;
  validSchema: boolean;
}

interface RunOutputFile {
  mode: 'pilot' | 'all';
  model: string;
  promptPath: string;
  promptSha256: string;
  startedAt: string;
  updatedAt: string;
  totals: {
    seedsCompleted: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  };
  results: SeedOutputResult[];
}

function sha256File(filePath: string): string {
  const bytes = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex').toLowerCase();
}

function parseArgs(argv: string[]) {
  const isPilot = argv.includes('--pilot');
  const isAll = argv.includes('--all');
  const resume = argv.includes('--resume');
  const hashArg = argv.find((a) => a.startsWith('--expected-prompt-hash='));
  const expectedPromptHash = hashArg ? hashArg.split('=')[1]?.trim().toLowerCase() : null;

  if (isPilot === isAll) {
    throw new Error('Specify exactly one of --pilot or --all.');
  }
  return {
    mode: (isPilot ? 'pilot' : 'all') as 'pilot' | 'all',
    resume,
    expectedPromptHash,
  };
}

function isTransientError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err).toLowerCase();
  if (msg.includes('perday') || msg.includes('per day') || msg.includes('permission_denied') || msg.includes('"code":403')) {
    return false;
  }
  return (
    msg.includes('429') ||
    msg.includes('500') ||
    msg.includes('503') ||
    msg.includes('resource_exhausted') ||
    msg.includes('unavailable') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('network')
  );
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRetryDelayMs(err: unknown): number | null {
  const msg = String(err instanceof Error ? err.message : err);
  const match = msg.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (match && match[1]) {
    const ms = (Number(match[1]) + 3) * 1000;
    return ms <= 120_000 ? ms : null;
  }
  return null;
}

async function callModelForSeed(
  ai: GoogleGenAI,
  promptTemplate: string,
  seed: PoolSeed
): Promise<{
  parsed: z.infer<typeof ModelResponseSchema>;
  inputTokens: number;
  outputTokens: number;
  responseMs: number;
}> {
  const fullPrompt = `${promptTemplate.trim()}\n\nSEED INPUT:\n${JSON.stringify(seed, null, 2)}`;
  const backoffMs = [65000, 65000, 65000, 65000];
  let lastErr: unknown;

  for (let attempt = 0; attempt <= backoffMs.length; attempt++) {
    const t0 = performance.now();
    try {
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Timeout after ${CALL_TIMEOUT_MS}ms`)), CALL_TIMEOUT_MS)
      );
      const apiPromise = ai.models.generateContent({
        model: MODEL,
        contents: fullPrompt,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.0,
        },
      });
      const resp = await Promise.race([apiPromise, timeoutPromise]);
      const responseMs = Math.round(performance.now() - t0);
      const rawText = (resp.text ?? '')
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '');
      const rawJson = JSON.parse(rawText) as unknown;
      const parsed = ModelResponseSchema.parse(rawJson);

      return {
        parsed,
        inputTokens: resp.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: resp.usageMetadata?.candidatesTokenCount ?? 0,
        responseMs,
      };
    } catch (err) {
      lastErr = err;
      if (attempt < backoffMs.length && isTransientError(err)) {
        const delay = extractRetryDelayMs(err) ?? backoffMs[attempt]!;
        console.warn(`  [Retry ${attempt + 1}] ${seed.seed_id}: ${String(err)}. Waiting ${delay}ms...`);
        await sleep(delay);
        continue;
      }
      throw err;
    }
  }

  throw lastErr;
}

function computeTotals(results: SeedOutputResult[]) {
  const inputTokens = results.reduce((sum, r) => sum + r.inputTokens, 0);
  const outputTokens = results.reduce((sum, r) => sum + r.outputTokens, 0);
  const estimatedCostUsd = Number(
    (
      (inputTokens / 1_000_000) * INPUT_COST_PER_1M +
      (outputTokens / 1_000_000) * OUTPUT_COST_PER_1M
    ).toFixed(4)
  );
  return {
    seedsCompleted: results.length,
    inputTokens,
    outputTokens,
    estimatedCostUsd,
  };
}

function printR2PilotReport(output: RunOutputFile): void {
  const candidatesRaw = JSON.parse(
    fs.readFileSync(CANDIDATES_PATH, 'utf8')
  ) as CandidatesSeed[];
  const goldById = new Map<string, string | null>(
    candidatesRaw.map((c) => [c.seed_id, c.current_gold_chunk_id])
  );

  let changedCount = 0;
  let noGoodCount = 0;
  let diagnosedChanged = 0;
  let validSchemaCount = 0;

  console.log('\n=== R2 PILOT DERIVATION & HALT-CONDITION REPORT ===');
  for (const r of output.results) {
    if (r.validSchema) validSchemaCount++;
    const currentGold = goldById.get(r.seed_id) ?? null;
    let classification: 'UNCHANGED' | 'CHANGED' | 'NO_GOOD_CANDIDATE';
    if (r.status === 'NO_GOOD_CANDIDATE') {
      classification = 'NO_GOOD_CANDIDATE';
      noGoodCount++;
    } else if (r.chosen_chunk_id === currentGold) {
      classification = 'UNCHANGED';
    } else {
      classification = 'CHANGED';
      changedCount++;
      if (DIAGNOSED_FAILURE_IDS.has(r.seed_id)) {
        diagnosedChanged++;
      }
    }

    console.log(
      `\n[${r.seed_id}] (${r.domain}/${r.topic}) -> ${classification} | idx=${r.chosen_candidate_index} | doc=${r.chosen_doc_id} | ${r.responseMs}ms | in=${r.inputTokens} out=${r.outputTokens}`
    );
    console.log(`  current_gold: ${currentGold}`);
    console.log(`  chosen_chunk: ${r.chosen_chunk_id} (${r.chosen_section_path ?? 'N/A'})`);
    console.log(`  reasoning: ${r.reasoning}`);
  }

  console.log('\n=== REVISED R2 THRESHOLD SUMMARY (8 CONDITIONS) ===');
  console.log(`  1. Valid JSON per schema               : ${validSchemaCount}/${output.results.length} (MUST be 10/10)`);
  console.log(`  2. Reasoning discusses query intent    : [OWNER JUDGES BELOW] (target 10/10)`);
  console.log(`  3. Reasoning compares candidates       : [OWNER JUDGES BELOW] (target 10/10)`);
  console.log(`  4. CHANGED count in range [2, 6]       : ${changedCount}/10`);
  console.log(`  5. Diagnosed failures CHANGED          : ${diagnosedChanged}/3 (owner reviews)`);
  console.log(`  6. Cross-topic picks w/o justification : [OWNER JUDGES BELOW] (MUST be 0)`);
  console.log(`  7. Position/rank/index references      : [OWNER JUDGES BELOW] (MUST be 0)`);
  console.log(`  8. Cites section_path AND content      : [OWNER JUDGES BELOW] (target 10/10)`);
}

async function main(): Promise<void> {
  const { mode, resume, expectedPromptHash } = parseArgs(process.argv.slice(2));
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not set.');
  }

  // R3: SHA-256 verification of eval/relabel-prompt.txt
  const promptHash = sha256File(PROMPT_PATH);
  console.log(`Prompt SHA-256: ${promptHash}`);

  if (mode === 'all' && !expectedPromptHash) {
    throw new Error(
      'R3: --expected-prompt-hash=<sha256> is required for --all runs. Pass the hash from the approved pilot.'
    );
  }
  if (expectedPromptHash && expectedPromptHash !== promptHash) {
    throw new Error(
      `R3: Prompt hash mismatch! expected=${expectedPromptHash}, actual=${promptHash}. Re-run --pilot with the updated prompt before running --all.`
    );
  }

  const promptTemplate = fs.readFileSync(PROMPT_PATH, 'utf8');
  const pool = JSON.parse(fs.readFileSync(POOL_PATH, 'utf8')) as PoolSeed[];

  const targetSeeds =
    mode === 'pilot'
      ? pool.filter((s) => (PILOT_SEED_IDS as readonly string[]).includes(s.seed_id))
      : pool;

  if (mode === 'pilot' && targetSeeds.length !== 10) {
    throw new Error(`Expected 10 pilot seeds in pool, found ${targetSeeds.length}.`);
  }

  // R1: Separate output files; --resume checks only its own target file
  const outPath = mode === 'pilot' ? PILOT_OUT_PATH : FULL_OUT_PATH;
  let existingResults: SeedOutputResult[] = [];
  let startedAt = new Date().toISOString();

  if (resume && fs.existsSync(outPath)) {
    const prev = JSON.parse(fs.readFileSync(outPath, 'utf8')) as RunOutputFile;
    existingResults = prev.results ?? [];
    startedAt = prev.startedAt ?? startedAt;
    console.log(`Resuming ${mode}: skipping ${existingResults.length} completed seeds in ${outPath}`);
  }

  const completedIds = new Set(existingResults.map((r) => r.seed_id));
  const results: SeedOutputResult[] = [...existingResults];
  const ai = new GoogleGenAI({ apiKey });

  for (const seed of targetSeeds) {
    if (completedIds.has(seed.seed_id)) {
      continue;
    }

    console.log(`Labeling ${seed.seed_id} (${seed.domain}/${seed.topic}, ${seed.candidates.length} candidates)...`);
    const { parsed, inputTokens, outputTokens, responseMs } = await callModelForSeed(
      ai,
      promptTemplate,
      seed
    );

    let chosenCandidate: PoolCandidate | undefined;
    if (parsed.status === 'SELECTED') {
      chosenCandidate =
        seed.candidates.find((c) => c.chunk_id === parsed.chosen_chunk_id) ??
        seed.candidates.find((c) => c.candidate_index === parsed.chosen_candidate_index);
      if (!chosenCandidate) {
        throw new Error(
          `Model returned invalid selection for ${seed.seed_id}: idx=${parsed.chosen_candidate_index}, chunk=${parsed.chosen_chunk_id}`
        );
      }
    }

    results.push({
      seed_id: seed.seed_id,
      domain: seed.domain,
      topic: seed.topic,
      chosen_candidate_index: chosenCandidate ? chosenCandidate.candidate_index : null,
      chosen_chunk_id: chosenCandidate ? chosenCandidate.chunk_id : null,
      chosen_doc_id: chosenCandidate ? chosenCandidate.doc_id : null,
      chosen_section_path: chosenCandidate ? chosenCandidate.section_path : null,
      status: parsed.status,
      reasoning: parsed.reasoning,
      responseMs,
      inputTokens,
      outputTokens,
      validSchema: true,
    });

    const outObj: RunOutputFile = {
      mode,
      model: MODEL,
      promptPath: 'eval/relabel-prompt.txt',
      promptSha256: promptHash,
      startedAt,
      updatedAt: new Date().toISOString(),
      totals: computeTotals(results),
      results,
    };
    fs.writeFileSync(outPath, JSON.stringify(outObj, null, 2) + '\n', 'utf8');
    console.log(`  Saved (${results.length}/${targetSeeds.length}) in ${responseMs}ms.`);

    if (results.length < targetSeeds.length) {
      await sleep(INTER_SEED_PACE_MS);
    }
  }

  const finalOut = JSON.parse(fs.readFileSync(outPath, 'utf8')) as RunOutputFile;
  console.log(`\nDone (${mode}). Output written to ${outPath}`);
  console.log(
    `Totals: seeds=${finalOut.totals.seedsCompleted}, inputTokens=${finalOut.totals.inputTokens}, outputTokens=${finalOut.totals.outputTokens}, cost=$${finalOut.totals.estimatedCostUsd}`
  );

  if (mode === 'pilot') {
    printR2PilotReport(finalOut);
  }
}

main().catch((err) => {
  console.error('relabel-run failed:', err);
  process.exit(1);
});
