// src/routing/classifier/classifier.test.ts
// Phase 8: Unit tests for the router intent classifier.
// Mocked @google/genai — zero external API calls.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGenerateContent = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => {
  return {
    GoogleGenAI: class {
      models = {
        generateContent: mockGenerateContent,
      };
    },
  };
});

import { z } from 'zod';
import {
  classifyMessage,
  buildClassificationPrompt,
  ClassificationResultSchema,
} from './classifier.js';
import { ALL_INTENTS, isGreetingMessage } from './taxonomy.js';

describe('isGreetingMessage', () => {
  it('identifies standalone greetings', () => {
    expect(isGreetingMessage('hello there')).toBe(true);
    expect(isGreetingMessage('hi')).toBe(true);
    expect(isGreetingMessage('Hey!')).toBe(true);
    expect(isGreetingMessage('Good morning')).toBe(true);
    expect(isGreetingMessage('howdy assistant')).toBe(true);
  });

  it('rejects empty or non-greeting messages', () => {
    expect(isGreetingMessage('')).toBe(false);
    expect(isGreetingMessage('   ')).toBe(false);
    expect(isGreetingMessage('Where is my package?')).toBe(false);
  });

  it('rejects greetings that immediately contain domain keywords', () => {
    expect(isGreetingMessage('Hi, where is my order?')).toBe(false);
    expect(isGreetingMessage('Hello, I want a refund')).toBe(false);
    expect(isGreetingMessage('Hey, can you track my delivery?')).toBe(false);
    expect(isGreetingMessage('Hi I forgot my password')).toBe(false);
    expect(isGreetingMessage('hello change my name to Irfan Raja Billo')).toBe(false);
    expect(isGreetingMessage('hi update my shipping address')).toBe(false);
    expect(isGreetingMessage('Hey, can you check why my promo payment failed?')).toBe(false);
  });
});

describe('classifyMessage', () => {
  beforeEach(() => {
    mockGenerateContent.mockClear();
  });

  it('classifies an order tracking message into order_tracking specialist', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        specialist: 'order_tracking',
        intent: 'ORDER_STATUS',
        confidence: 0.95,
        reasoning: 'Customer asked where their package is.',
      }),
    });

    const result = await classifyMessage('Where is my package #ord-123?');

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.specialist).toBe('order_tracking');
      expect(result.data.intent).toBe('ORDER_STATUS');
      expect(result.data.confidence).toBe(0.95);
    }
  });

  it('classifies a refund query into refund specialist', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        specialist: 'refund',
        intent: 'REFUND_REQUEST',
        confidence: 0.9,
        reasoning: 'Customer requesting a money refund.',
      }),
    });

    const result = await classifyMessage('I want my money back for order 555');

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.specialist).toBe('refund');
      expect(result.data.intent).toBe('REFUND_REQUEST');
    }
  });

  it('forwards domain context in the prompt', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        specialist: 'returns',
        intent: 'RETURN_STATUS',
        confidence: 0.88,
        reasoning: 'Context is returns.',
      }),
    });

    await classifyMessage('Any updates?', { currentDomain: 'returns' });

    const call = mockGenerateContent.mock.calls[0]?.[0] as {
      contents?: string;
      config?: { temperature?: number };
    };
    expect(call?.contents).toContain('Current active domain: returns');
    expect(call?.config?.temperature).toBe(0.0);
  });

  it('returns SCHEMA_VALIDATION error when LLM output violates schema', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        specialist: 'invalid_specialist_id',
        intent: 'UNKNOWN',
        confidence: 0.5,
        reasoning: 'Bad specialist.',
      }),
    });

    const result = await classifyMessage('Hello');

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.kind).toBe('SCHEMA_VALIDATION');
    }
  });

  it('returns INVALID_JSON error when LLM output is not valid JSON', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: 'not a json string',
    });

    const result = await classifyMessage('Hello');

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.kind).toBe('INVALID_JSON');
    }
  });

  it('42g: rejects free-form intent strings outside ALL_INTENTS via z.enum(ALL_INTENTS)', async () => {
    const intentEnum = z.enum(ALL_INTENTS);
    expect(intentEnum.safeParse('ORDER_STATUS').success).toBe(true);

    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        specialist: 'order_tracking',
        intent: 'TRACK_ORDER',
        confidence: 0.9,
        reasoning: 'Free-form intent drift test.',
      }),
    });

    const result = await classifyMessage('Track my order');
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.kind).toBe('SCHEMA_VALIDATION');
    }
    expect(
      ClassificationResultSchema.safeParse({
        specialist: 'order_tracking',
        intent: 'ORDER_STATUS',
        confidence: 0.95,
        reasoning: 'Valid enum intent.',
      }).success
    ).toBe(true);
  });

  it('42h: classifier prompt intent labels match ALL_INTENTS with zero divergence', () => {
    const prompt = buildClassificationPrompt('hello');
    const blockMatch = prompt.match(
      /Available intents by specialist[\s\S]*?:\n([\s\S]*?)\n\nContextual & Boundary Guidance:/
    );
    expect(blockMatch?.[1]).toBeTruthy();

    const promptIntents = new Set<string>();
    for (const line of (blockMatch?.[1] ?? '').split('\n')) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const rhs = line.slice(colonIdx + 1);
      for (const token of rhs.split(',')) {
        const trimmed = token.trim();
        if (trimmed) promptIntents.add(trimmed);
      }
    }

    const taxonomyIntents = new Set<string>(ALL_INTENTS);
    expect(promptIntents).toEqual(taxonomyIntents);
  });
});

