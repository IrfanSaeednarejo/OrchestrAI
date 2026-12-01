// src/knowledge/scoped-retrieval-with-gate.test.ts
// Phase 40-C.3: Wiring-layer unit tests for searchKnowledgeForSpecialist + abstention gate.
//
// Both `retrieveKnowledge` and `gradeAbstention` are mocked at the module boundary
// so these tests verify the gate dispatch logic in `scoped-retrieval.ts` without
// hitting Postgres, embeddings, or the Gemini API.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./abstention.js', () => ({
  gradeAbstention: vi.fn(),
}));

vi.mock('./retrieval.js', () => ({
  retrieveKnowledge: vi.fn(),
}));

import { searchKnowledgeForSpecialist } from './scoped-retrieval.js';
import { gradeAbstention } from './abstention.js';
import { retrieveKnowledge, type KnowledgeHit } from './retrieval.js';
import { config } from '../shared/config.js';

function makeHit(overrides: Partial<KnowledgeHit> = {}): KnowledgeHit {
  return {
    id: 'chunk-001',
    domain: 'orders',
    documentType: 'policy',
    topic: 'returns',
    sectionPath: 'Return Window',
    version: '1.0.0',
    content: 'Eligible items may be returned within 30 days of delivery.',
    similarity: 0.75,
    relevanceScore: 0.75,
    ...overrides,
  };
}

let savedEnabled: boolean;

beforeEach(() => {
  savedEnabled = config.abstention.enabled;
  config.abstention.enabled = true;
  vi.mocked(gradeAbstention).mockReset();
  vi.mocked(retrieveKnowledge).mockReset();
});

afterEach(() => {
  config.abstention.enabled = savedEnabled;
});

describe('searchKnowledgeForSpecialist — abstention gate wiring', () => {
  it('T3: config.abstention.enabled = false bypasses gate and returns retrieveKnowledge result unchanged', async () => {
    config.abstention.enabled = false;
    const hits = [makeHit({ similarity: 0.40 })];
    vi.mocked(retrieveKnowledge).mockResolvedValueOnce({ success: true, data: hits });

    const result = await searchKnowledgeForSpecialist('returns', { query: 'return window' });

    expect(vi.mocked(gradeAbstention)).not.toHaveBeenCalled();
    expect(result).toEqual({ success: true, data: hits });
  });

  it('T4: empty data [] from retrieveKnowledge returns abstained=true, NO_RETRIEVAL_HITS, no LLM call', async () => {
    vi.mocked(retrieveKnowledge).mockResolvedValueOnce({ success: true, data: [] });

    const result = await searchKnowledgeForSpecialist('returns', { query: 'layaway plan' });

    expect(vi.mocked(gradeAbstention)).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      data: [],
      abstained: true,
      abstentionReason: 'NO_RETRIEVAL_HITS',
    });
  });

  it('T5: top similarity < threshold (0.55 < 0.60) returns abstained=true, BELOW_PRE_FILTER_THRESHOLD, no LLM call', async () => {
    const lowHit = makeHit({ similarity: 0.55, relevanceScore: 0.55 });
    vi.mocked(retrieveKnowledge).mockResolvedValueOnce({ success: true, data: [lowHit] });

    const result = await searchKnowledgeForSpecialist('returns', { query: 'student discount' });

    expect(vi.mocked(gradeAbstention)).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      data: [],
      abstained: true,
      abstentionReason: 'BELOW_PRE_FILTER_THRESHOLD',
    });
  });

  it('T6: top similarity >= threshold and gradeAbstention passes -> abstained=false, LLM_PASSED, original hits', async () => {
    const hits = [makeHit({ similarity: 0.75 })];
    vi.mocked(retrieveKnowledge).mockResolvedValueOnce({ success: true, data: hits });
    vi.mocked(gradeAbstention).mockResolvedValueOnce({
      passed: true,
      reason: 'LLM_PASSED',
      latencyMs: 100,
    });

    const result = await searchKnowledgeForSpecialist('returns', { query: 'return window' });

    expect(vi.mocked(gradeAbstention)).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: true,
      data: hits,
      abstained: false,
      abstentionReason: 'LLM_PASSED',
    });
  });

  it('T7: top similarity >= threshold and gradeAbstention abstains -> abstained=true, data=[], LLM_ABSTAINED', async () => {
    const hits = [makeHit({ similarity: 0.75 })];
    vi.mocked(retrieveKnowledge).mockResolvedValueOnce({ success: true, data: hits });
    vi.mocked(gradeAbstention).mockResolvedValueOnce({
      passed: false,
      reason: 'LLM_ABSTAINED',
      latencyMs: 100,
    });

    const result = await searchKnowledgeForSpecialist('returns', { query: 'price match' });

    expect(vi.mocked(gradeAbstention)).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: true,
      data: [],
      abstained: true,
      abstentionReason: 'LLM_ABSTAINED',
    });
  });

  it('T8: gradeAbstention returns LLM_ERROR_FALLBACK -> abstained=false, data unchanged', async () => {
    const hits = [makeHit({ similarity: 0.75 })];
    vi.mocked(retrieveKnowledge).mockResolvedValueOnce({ success: true, data: hits });
    vi.mocked(gradeAbstention).mockResolvedValueOnce({
      passed: true,
      reason: 'LLM_ERROR_FALLBACK',
      latencyMs: 120,
    });

    const result = await searchKnowledgeForSpecialist('returns', { query: 'return window' });

    expect(vi.mocked(gradeAbstention)).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: true,
      data: hits,
      abstained: false,
      abstentionReason: 'LLM_ERROR_FALLBACK',
    });
  });

  it('T9: gradeAbstention returns LLM_ERROR_ABSTAIN -> abstained=true, data=[], LLM_ERROR_ABSTAIN', async () => {
    const hits = [makeHit({ similarity: 0.75 })];
    vi.mocked(retrieveKnowledge).mockResolvedValueOnce({ success: true, data: hits });
    vi.mocked(gradeAbstention).mockResolvedValueOnce({
      passed: false,
      reason: 'LLM_ERROR_ABSTAIN',
      latencyMs: 120,
    });

    const result = await searchKnowledgeForSpecialist('returns', { query: 'return window' });

    expect(vi.mocked(gradeAbstention)).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: true,
      data: [],
      abstained: true,
      abstentionReason: 'LLM_ERROR_ABSTAIN',
    });
  });

  it('T10: retrieveKnowledge returns { success: false, error } -> passed through unchanged, no LLM call', async () => {
    const errResult = {
      success: false as const,
      error: { code: 'REPOSITORY_ERROR', message: 'DB connection failed' },
    };
    vi.mocked(retrieveKnowledge).mockResolvedValueOnce(errResult);

    const result = await searchKnowledgeForSpecialist('returns', { query: 'return window' });

    expect(vi.mocked(gradeAbstention)).not.toHaveBeenCalled();
    expect(result).toEqual(errResult);
  });

  it('T11: specialist with scope === null (profile) -> NO_KNOWLEDGE_ACCESS, no retrieveKnowledge or LLM call', async () => {
    const result = await searchKnowledgeForSpecialist('profile', { query: 'anything' });

    expect(vi.mocked(retrieveKnowledge)).not.toHaveBeenCalled();
    expect(vi.mocked(gradeAbstention)).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('NO_KNOWLEDGE_ACCESS');
  });
});
