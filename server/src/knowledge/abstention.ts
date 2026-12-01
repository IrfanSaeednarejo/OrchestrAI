// src/knowledge/abstention.ts
// Phase 40-B.3: Abstention gate for the RAG pipeline.
//
// Gate flow (called from scoped-retrieval.ts after retrieveKnowledge succeeds):
//   1. Format hits as [Policy: domain > topic | Section: sectionPath | vVersion]\ncontent
//   2. Build prompt from cached abstention-prompt.txt template
//   3. Call Gemini with temperature=0, maxOutputTokens=5
//   4. Parse: trim+uppercase -> 'YES' (passed=true) | 'NO' (passed=false) | else -> error path
//   5. On error: apply fallbackOnError config ('pass' | 'abstain')
//
// The module-level `ai` singleton is NOT exported. Tests mock '@google/genai' entirely.

import { GoogleGenAI } from '@google/genai';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { config } from '../shared/config.js';
import type { KnowledgeHit } from './retrieval.js';

// ---------------------------------------------------------------------------
// Module-level singleton — created once so tests can replace the whole module.
// ---------------------------------------------------------------------------

const ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });

// ---------------------------------------------------------------------------
// Prompt template — loaded once at module init (not at call time)
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PROMPT_TEMPLATE: string = readFileSync(
  join(__dirname, 'abstention-prompt.txt'),
  'utf-8'
);

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface AbstentionResult {
  /** true = passages are sufficient to answer; false = abstain */
  passed: boolean;
  /** Machine-readable reason code */
  reason: string;
  /** Wall-clock time for the LLM call in milliseconds */
  latencyMs: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Format a single KnowledgeHit as the policy passage header + content block
 * expected by abstention-prompt.txt.
 *
 * Format: [Policy: {domain} > {topic} | Section: {sectionPath} | v{version}]\n{content}
 */
function formatHit(hit: KnowledgeHit): string {
  const section = hit.sectionPath ?? 'General';
  return `[Policy: ${hit.domain} > ${hit.topic} | Section: ${section} | v${hit.version}]\n${hit.content}`;
}

// ---------------------------------------------------------------------------
// Core export
// ---------------------------------------------------------------------------

/**
 * Grade whether the retrieved passages are sufficient to answer the customer query.
 *
 * @param query    The customer's question (truncated to 200 chars in logs, not in prompt).
 * @param hits     Top-K knowledge hits from retrieveKnowledge (must be non-empty).
 * @returns        AbstentionResult — never throws; errors apply fallbackOnError policy.
 */
export async function gradeAbstention(
  query: string,
  hits: KnowledgeHit[]
): Promise<AbstentionResult> {
  const startMs = performance.now();

  const passagesBlock = hits.map(formatHit).join('\n\n');
  const fullPrompt = `${PROMPT_TEMPLATE}\n\nQuery: ${query}\nPassages:\n${passagesBlock}`;

  const model = config.abstention.llmModel;
  const timeoutMs = config.abstention.llmTimeoutMs;

  let rawText: string | undefined;
  let timedOut = false;

  try {
    const callPromise = ai.models.generateContent({
      model,
      contents: fullPrompt,
      config: {
        temperature: 0,
        maxOutputTokens: 5,
      },
    });

    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error(`Abstention LLM call timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    try {
      const response = await Promise.race([callPromise, timeoutPromise]);
      rawText = response.text;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    const latencyMs = Math.round(performance.now() - startMs);
    const errMsg = err instanceof Error ? err.message : String(err);
    const reason =
      config.abstention.fallbackOnError === 'abstain'
        ? 'LLM_ERROR_ABSTAIN'
        : 'LLM_ERROR_FALLBACK';
    const passed = config.abstention.fallbackOnError === 'pass';

    console.error(
      `[abstention] LLM error (model=${model}, latency=${latencyMs}ms, timedOut=${timedOut}): ${errMsg}`
    );
    console.error(
      `[abstention] query="${query.slice(0, 200)}" fallback=${reason} passed=${passed}`
    );

    return { passed, reason, latencyMs };
  }

  const latencyMs = Math.round(performance.now() - startMs);

  // Parse YES / NO (trim + uppercase; anything else is an error)
  const verdict = (rawText ?? '').trim().toUpperCase();

  if (verdict === 'YES') {
    console.log(
      `[abstention] PASS model=${model} latency=${latencyMs}ms query="${query.slice(0, 200)}"`
    );
    return { passed: true, reason: 'LLM_PASSED', latencyMs };
  }

  if (verdict === 'NO') {
    console.log(
      `[abstention] ABSTAIN model=${model} latency=${latencyMs}ms query="${query.slice(0, 200)}"`
    );
    return { passed: false, reason: 'LLM_ABSTAINED', latencyMs };
  }

  // Unexpected response — treat as error
  const reason =
    config.abstention.fallbackOnError === 'abstain'
      ? 'LLM_ERROR_ABSTAIN'
      : 'LLM_ERROR_FALLBACK';
  const passed = config.abstention.fallbackOnError === 'pass';

  console.error(
    `[abstention] Unexpected LLM response (model=${model}, latency=${latencyMs}ms): "${rawText}"`
  );
  console.error(
    `[abstention] query="${query.slice(0, 200)}" fallback=${reason} passed=${passed}`
  );

  return { passed, reason, latencyMs };
}
