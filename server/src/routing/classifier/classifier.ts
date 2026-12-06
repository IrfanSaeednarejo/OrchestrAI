// src/routing/classifier/classifier.ts
// Phase 8: LLM-powered router intent classifier.
// Uses Gemini 2.5 Flash via generateStructuredOutput (temperature 0.0)
// to map customer messages into domain intents and specialist assignments.

import { z } from 'zod';
import { generateStructuredOutput, type LLMResult } from '../../agents/llm/client.js';
import { SPECIALIST_IDS } from '../../tools/permissions.js';
import { ALL_INTENTS } from './taxonomy.js';
import type { LastKnownEntities, PendingTaskState } from '../../state/conversation-state.js';
import { formatEntityContext, formatPendingTaskContext } from '../../agents/common/context.js';

// ---------------------------------------------------------------------------
// Schema & Types
// ---------------------------------------------------------------------------

export const IntentItemSchema = z.object({
  specialist: z.enum(SPECIALIST_IDS),
  intent: z.enum(ALL_INTENTS),
  confidence: z
    .number()
    .min(0, 'confidence must be >= 0')
    .max(1, 'confidence must be <= 1'),
  reasoning: z.string().min(1, 'reasoning must not be empty'),
});

export type IntentItem = z.infer<typeof IntentItemSchema>;

export const ClassificationResultSchema = z.object({
  specialist: z.enum(SPECIALIST_IDS),
  intent: z.enum(ALL_INTENTS),
  confidence: z
    .number()
    .min(0, 'confidence must be >= 0')
    .max(1, 'confidence must be <= 1'),
  reasoning: z.string().min(1, 'reasoning must not be empty'),
  secondaryIntents: z.array(IntentItemSchema).max(1).default([]),
});

export type ClassificationResult = z.infer<typeof ClassificationResultSchema>;

export interface ClassifierContext {
  currentDomain?: string | null;
  previousAgent?: string | null;
  transcript?: string | null;
  lastKnownEntities?: LastKnownEntities | null;
  pendingTask?: PendingTaskState | null;
}

// ---------------------------------------------------------------------------
// Prompt Construction
// ---------------------------------------------------------------------------

export function buildClassificationPrompt(
  userMessage: string,
  context?: ClassifierContext
): string {
  const domainContext = context?.currentDomain
    ? `Current active domain: ${context.currentDomain}`
    : 'No active domain established yet.';
  const previousAgentContext = context?.previousAgent
    ? `Previous specialist agent: ${context.previousAgent}`
    : 'No previous agent.';
  const transcriptContext = context?.transcript
    ? `Recent Conversation Transcript:\n${context.transcript}`
    : 'No prior transcript.';
  const entitiesContext = `Known Entities: ${formatEntityContext(context?.lastKnownEntities)}`;
  const pendingTaskContext = `Pending Task: ${formatPendingTaskContext(context?.pendingTask)}`;

  return `You are the Master Router for OrchestrAI, an autonomous e-commerce customer support platform.
Your task is to analyze the user's message and classify it into the correct domain specialist and specific intent.

Specialists available:
- order_tracking: Order status, shipment tracking, order history, delivery timing.
- returns: Initiating returns, checking return status, return policy eligibility.
- payment: Payment inquiries, payment method issues, duplicate charges, billing disputes.
- refund: Refund requests, refund status checks, refund processing.
- profile: Viewing or updating customer profile information (name, shipping address).
- account_access: Login issues, identity verification, password resets.
- general_assistant: Greetings, capability inquiries ("what can you do?", "what else can you do?"), help, store chit-chat, unsupported requests.

Available intents by specialist (you MUST output one of these exact intent strings):
- order_tracking: ORDER_STATUS, SHIPMENT_STATUS, ORDER_HISTORY
- returns: RETURN_REQUEST, RETURN_STATUS, RETURN_ELIGIBILITY
- payment: PAYMENT_INQUIRY, PAYMENT_ISSUE, DUPLICATE_CHARGE
- refund: REFUND_REQUEST, REFUND_STATUS
- profile: VIEW_PROFILE, UPDATE_PROFILE
- account_access: PASSWORD_RESET, VERIFY_ACCOUNT, LOGIN_ISSUE
- general_assistant: GREETING, CAPABILITY_QUERY, CHIT_CHAT, GENERAL_INQUIRY, UNSUPPORTED_REQUEST, CLARIFICATION_REQUIRED, UNKNOWN

Contextual & Boundary Guidance:
- If the customer refers to "this order", "that package", or "my return", use the Known Entities and Recent Transcript to determine the context.
- If a specialist is currently awaiting specific information (Pending Task) and the user provides that info, continue with that specialist.
- If the user changes topic away from a pending task (e.g. asking a profile question or capability question), route to the new specialist instead of forcing continuation.
- If the user expresses multiple distinct intents in one message (e.g., "where is my order and can I return it?"), identify the primary intent for immediate execution and put at most one secondary intent in "secondaryIntents".
- If the user message is a greeting or capability question ("hello", "what can you do?"), classify intent as "GREETING" or "CAPABILITY_QUERY" and specialist as "general_assistant".
- If the user wants money back before returning an item (item not yet returned), classify as "returns" / "RETURN_REQUEST" (return-first, refund follows).
- If the user reports duplicate or double charges (charged twice), classify as "payment" / "DUPLICATE_CHARGE" (payment owns duplicate detection; refund follows). For other billing/charge errors (charged for a cancelled order, declined/failed payment), classify as "payment" / "PAYMENT_ISSUE".
- Within order_tracking: questions about delivery, arrival ("never arrived"), shipping, or carrier tracking are "SHIPMENT_STATUS"; general order lookup is "ORDER_STATUS".
- Within general_assistant: "CAPABILITY_QUERY" is asking what you (the support assistant) can help with; general store/platform questions (e.g., mobile app vs website) are "GENERAL_INQUIRY"; vague single-word requests like "help" with no context are "CLARIFICATION_REQUIRED".
- If the domain or action itself is ambiguous ("the one I bought", "help" with no specific topic and no Known Entities/Transcript context), classify as "general_assistant" / "CLARIFICATION_REQUIRED". By contrast, clear domain requests (e.g., "Where is my package?", "Show me my current profile details", "I think I was charged twice") MUST route to their domain specialist even if no ID is provided.
- If the user asks to change their email address (including "login email" or even if mentioning lost inbox access), classify as "general_assistant" / "UNSUPPORTED_REQUEST" (email change is out-of-scope; redirect).
- If the user asks why identity verification or a 6-digit email code is required (even if mentioning billing/payment details), classify as "account_access" / "VERIFY_ACCOUNT" (security policy inquiry).
- If the user says their return was already approved and asks to issue/process a refund, classify as "refund" / "REFUND_REQUEST" (not "returns").
- If the user gives a vague complaint with no specific item, order, or domain keyword (e.g., "this thing is completely broken fix it") and no Known Entities, classify as "general_assistant" / "CLARIFICATION_REQUIRED".
- If the user asks about non-standard payment methods or plans (layaway, financing, bitcoin, cryptocurrency), classify as "general_assistant" / "UNSUPPORTED_REQUEST".
- If the user asks a specific domain question with an explicit entity (e.g., "show me payment details for order X"), classify by the domain ("payment" / "PAYMENT_INQUIRY"), NOT "general_assistant".

Context:
${domainContext}
${previousAgentContext}
${entitiesContext}
${pendingTaskContext}

${transcriptContext}

User Message:
"""${userMessage}"""

Respond with a JSON object matching this schema:
{
  "specialist": "order_tracking" | "returns" | "payment" | "refund" | "profile" | "account_access" | "general_assistant",
  "intent": "<SPECIFIC_INTENT_NAME>",
  "confidence": <number between 0.0 and 1.0>,
  "reasoning": "<concise explanation>",
  "secondaryIntents": [
    {
      "specialist": "<specialist>",
      "intent": "<intent>",
      "confidence": <number>,
      "reasoning": "<explanation>"
    }
  ]
}`;
}

// ---------------------------------------------------------------------------
// Main Classifier Function
// ---------------------------------------------------------------------------

/**
 * Classifies an incoming customer message to select the appropriate specialist agent.
 * Returns a discriminated LLMResult — never throws.
 */
export async function classifyMessage(
  userMessage: string,
  context?: ClassifierContext
): Promise<LLMResult<ClassificationResult>> {
  const prompt = buildClassificationPrompt(userMessage, context);

  return generateStructuredOutput(ClassificationResultSchema, prompt, {
    temperature: 0.0,
    node: 'router_classifier',
  });
}

