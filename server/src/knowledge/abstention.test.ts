// src/knowledge/abstention.test.ts
// Phase 40-B.3: Unit tests for the abstention gate (gradeAbstention).
//
// @google/genai is mocked — no real API calls are made.
// config is imported and mutated per-test to exercise different knobs.
// Tests are numbered T1–T10 to match the spec exactly.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock @google/genai — MUST be hoisted before any import of the module under test.
// Tests override mockGenerateContent per-case via the returned spy.
// ---------------------------------------------------------------------------

const mockGenerateContent = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContent: mockGenerateContent,
    };
  },
}));

// ---------------------------------------------------------------------------
// Import module under test AFTER mock is established
// ---------------------------------------------------------------------------

import { gradeAbstention } from './abstention.js';
import { config } from '../shared/config.js';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

import type { KnowledgeHit } from './retrieval.js';

function makeHit(overrides: Partial<KnowledgeHit> = {}): KnowledgeHit {
  return {
    id: 'chunk-001',
    domain: 'payments',
    documentType: 'policy',
    topic: 'refunds',
    sectionPath: 'How do refunds work?',
    version: '2.0.1',
    content:
      'Refunds are issued to the original payment method within 5–7 business days of approval.',
    similarity: 0.75,
    relevanceScore: 0.75,
    ...overrides,
  };
}

const DEFAULT_HIT = makeHit();
const MULTI_HITS = [
  makeHit({ id: 'chunk-001', similarity: 0.78 }),
  makeHit({ id: 'chunk-002', topic: 'payments', similarity: 0.72 }),
];

// ---------------------------------------------------------------------------
// Config state management — save/restore around each test
// ---------------------------------------------------------------------------

let savedConfig: typeof config.abstention;

beforeEach(() => {
  savedConfig = { ...config.abstention };
  config.abstention.enabled = true;
  mockGenerateContent.mockReset();
});

afterEach(() => {
  Object.assign(config.abstention, savedConfig);
  config.abstention.enabled = false;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('gradeAbstention', () => {
  // T1 — LLM returns YES → passed: true, reason: LLM_PASSED
  it('T1: LLM returns YES → passed=true, reason=LLM_PASSED', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: 'YES' });

    const result = await gradeAbstention('What is your refund policy?', [DEFAULT_HIT]);

    expect(result.passed).toBe(true);
    expect(result.reason).toBe('LLM_PASSED');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  // T2 — LLM returns NO → passed: false, reason: LLM_ABSTAINED
  it('T2: LLM returns NO → passed=false, reason=LLM_ABSTAINED', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: 'NO' });

    const result = await gradeAbstention('Do you match competitor prices?', [DEFAULT_HIT]);

    expect(result.passed).toBe(false);
    expect(result.reason).toBe('LLM_ABSTAINED');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  // T3 — LLM returns lowercase "yes" → still YES (trim+uppercase)
  it('T3: LLM returns lowercase "yes" → passed=true (case-insensitive parsing)', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: 'yes' });

    const result = await gradeAbstention('What is the refund window?', [DEFAULT_HIT]);

    expect(result.passed).toBe(true);
    expect(result.reason).toBe('LLM_PASSED');
  });

  // T4 — LLM returns "no\n" (trailing whitespace) → still NO
  it('T4: LLM returns "no\\n" (trailing whitespace) → passed=false', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: 'no\n' });

    const result = await gradeAbstention('Can I return a clearance item?', [DEFAULT_HIT]);

    expect(result.passed).toBe(false);
    expect(result.reason).toBe('LLM_ABSTAINED');
  });

  // T5 — LLM throws → fallbackOnError='pass' → passed=true, reason=LLM_ERROR_FALLBACK
  it('T5: LLM throws, fallbackOnError=pass → passed=true, reason=LLM_ERROR_FALLBACK', async () => {
    config.abstention.fallbackOnError = 'pass';
    mockGenerateContent.mockRejectedValueOnce(new Error('Network error'));

    const result = await gradeAbstention('How do I track my order?', [DEFAULT_HIT]);

    expect(result.passed).toBe(true);
    expect(result.reason).toBe('LLM_ERROR_FALLBACK');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  // T6 — LLM throws → fallbackOnError='abstain' → passed=false, reason=LLM_ERROR_ABSTAIN
  it('T6: LLM throws, fallbackOnError=abstain → passed=false, reason=LLM_ERROR_ABSTAIN', async () => {
    config.abstention.fallbackOnError = 'abstain';
    mockGenerateContent.mockRejectedValueOnce(new Error('API quota exceeded'));

    const result = await gradeAbstention('What payment methods do you accept?', [DEFAULT_HIT]);

    expect(result.passed).toBe(false);
    expect(result.reason).toBe('LLM_ERROR_ABSTAIN');
  });

  // T7 — LLM returns unexpected response → fallbackOnError='pass' → LLM_ERROR_FALLBACK
  it('T7: Unexpected LLM response, fallbackOnError=pass → passed=true, reason=LLM_ERROR_FALLBACK', async () => {
    config.abstention.fallbackOnError = 'pass';
    mockGenerateContent.mockResolvedValueOnce({ text: 'MAYBE' });

    const result = await gradeAbstention('Can I exchange an item?', [DEFAULT_HIT]);

    expect(result.passed).toBe(true);
    expect(result.reason).toBe('LLM_ERROR_FALLBACK');
  });

  // T8 — LLM returns unexpected response → fallbackOnError='abstain' → LLM_ERROR_ABSTAIN
  it('T8: Unexpected LLM response, fallbackOnError=abstain → passed=false, reason=LLM_ERROR_ABSTAIN', async () => {
    config.abstention.fallbackOnError = 'abstain';
    mockGenerateContent.mockResolvedValueOnce({ text: 'UNSURE' });

    const result = await gradeAbstention('Do you offer gift wrapping?', [DEFAULT_HIT]);

    expect(result.passed).toBe(false);
    expect(result.reason).toBe('LLM_ERROR_ABSTAIN');
  });

  // T9 — Multiple hits are all formatted and passed to LLM (verify via call args)
  it('T9: Multiple hits are all included in the LLM prompt', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: 'YES' });

    await gradeAbstention('What are my payment options?', MULTI_HITS);

    expect(mockGenerateContent).toHaveBeenCalledOnce();
    const callArg = mockGenerateContent.mock.calls[0]?.[0] as { contents: string } | undefined;
    if (!callArg) throw new Error('Expected generateContent to have been called');
    // Both chunk IDs' content should appear in the prompt
    expect(callArg.contents).toContain('[Policy: payments > refunds');
    expect(callArg.contents).toContain('[Policy: payments > payments');
  });

  // T10 — Hit with no sectionPath falls back to 'General'
  it('T10: Hit with undefined sectionPath uses "General" in the formatted header', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: 'YES' });

    const hitNoSection = makeHit({ sectionPath: undefined });
    await gradeAbstention('What happens if my package is lost?', [hitNoSection]);

    const callArg = mockGenerateContent.mock.calls[0]?.[0] as { contents: string } | undefined;
    if (!callArg) throw new Error('Expected generateContent to have been called');
    expect(callArg.contents).toContain('Section: General');
  });
});
