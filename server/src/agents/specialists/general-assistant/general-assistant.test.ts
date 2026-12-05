import { describe, it, expect, vi } from 'vitest';
import { HumanMessage } from '@langchain/core/messages';

const mockGenerateContent = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { generateContent: mockGenerateContent };
  },
}));

import { buildGeneralAssistantPrompt, generalAssistantNode } from './general-assistant.js';
import type { ConversationState } from '../../../state/conversation-state.js';

describe('General Assistant — Premature Commitment Guard (45a-d)', () => {
  it('instructs the model never to claim immediate lookup or label generation without tools/verification', () => {
    const prompt = buildGeneralAssistantPrompt('Show me payment details for order 123');
    expect(prompt).toContain('NO direct access to customer orders, payments, returns, refunds, or account records');
    expect(prompt).toContain('NEVER claim "let me look that up right away"');
  });

  it('returns WAITING_FOR_USER_INPUT with grounded fallback when LLM fails', async () => {
    mockGenerateContent.mockRejectedValueOnce(new Error('LLM unavailable'));
    const state: ConversationState = {
      messages: [new HumanMessage('What can you help me with?')],
      user: null,
      currentDomain: 'general_assistant',
      currentIntent: 'CAPABILITY_QUERY',
      routing: {
        currentAgent: 'general_assistant',
        previousAgent: null,
        history: [],
        handoffCount: 0,
        visitedAgents: ['general_assistant'],
      },
      identity: { status: 'UNVERIFIED', verificationMethod: null, verifiedAt: null },
      activeWorkflow: null,
      workflowStatus: 'ACTIVE',
      lastKnownEntities: null,
      pendingTask: null,
      intentQueue: [],
    };
    const result = await generalAssistantNode(state);
    expect(result.workflowStatus).toBe('WAITING_FOR_USER_INPUT');
    const msgs = Array.isArray(result.messages) ? result.messages : [];
    expect(msgs[0]?.content).toContain('order tracking, returns, payments, refunds');
  });

  it('46a: declines unsupported policy questions (layaway) without demanding an order ID', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        response:
          "I don't have information about a layaway payment plan, as that isn't a supported option I can assist with. However, I can help you with order tracking, returns, refunds, payments, profile updates, or account security!",
        suggestions: [],
      }),
    });

    const state: ConversationState = {
      messages: [new HumanMessage('Do you offer a layaway payment plan for orders over $200?')],
      user: null,
      currentDomain: 'general_assistant',
      currentIntent: 'UNSUPPORTED_REQUEST',
      routing: {
        currentAgent: 'general_assistant',
        previousAgent: null,
        history: [],
        handoffCount: 0,
        visitedAgents: ['general_assistant'],
      },
      identity: { status: 'VERIFIED', verificationMethod: 'email_otp', verifiedAt: '2026-12-03T00:00:00.000Z' },
      activeWorkflow: null,
      workflowStatus: 'ACTIVE',
      lastKnownEntities: null,
      pendingTask: null,
      intentQueue: [],
    };

    const result = await generalAssistantNode(state);
    expect(result.workflowStatus).toBe('WAITING_FOR_USER_INPUT');
    const msgs = Array.isArray(result.messages) ? result.messages : [];
    const text = String(msgs[0]?.content ?? '').toLowerCase();
    expect(text).toMatch(/don't have|not available|isn't a supported/);
    expect(text).not.toContain('provide your order id');
  });
});
