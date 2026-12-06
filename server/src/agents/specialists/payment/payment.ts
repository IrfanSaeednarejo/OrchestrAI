// src/agents/specialists/payment/payment.ts
// Phase 10: Payment specialist subgraph.
// Handles payment inquiries, duplicate charge detection, and Pattern B
// lateral handoff to the Refund specialist when duplicate charges are confirmed.

import crypto from 'node:crypto';
import { AIMessage } from '@langchain/core/messages';
import {
  StateGraph,
  START,
  END,
  Command,
  type BaseCheckpointSaver,
} from '@langchain/langgraph';
import type { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';
import {
  ConversationStateAnnotation,
  type ConversationState,
  type ConversationStateUpdate,
  type ReturnTo,
} from '../../../state/conversation-state.js';
import { generateStructuredOutput } from '../../llm/client.js';
import { loadPrompt } from '../../prompts/template-loader.js';
import { gatedExecuteTool } from '../../../tools/gated-execution.js';
import { createBlockedResponse } from '../../../state/blocked-workflow.js';
import { retrieveKnowledge } from '../../../knowledge/retrieval.js';
import { searchKnowledgeForSpecialist } from '../../../knowledge/scoped-retrieval.js';
import { recordAgentExecution, completeAgentExecutionSafely } from '../../../routing/events.js';
import { getTurnContext } from '../../../shared/turn-context.js';
import {
  getPayment,
  getPaymentMetadata,
  type GetPaymentOutput,
} from '../../../tools/queries/payment.tools.js';
import {
  detectDuplicateCharge,
  detectDuplicateChargeMetadata,
} from '../../../tools/business/duplicate-detection.js';
import { createReviewRequest } from '../../../persistence/repositories/review-request.repository.js';
import { getOrderById } from '../../../persistence/repositories/marketplace.repository.js';

// ---------------------------------------------------------------------------
// Prompt template (5 required sections)
// ---------------------------------------------------------------------------

export const PAYMENT_TEMPLATE = {
  sections: {
    Identity: `You are the Payment specialist for an e-commerce customer support platform.
You handle payment status inquiries, billing questions, and duplicate charge investigations.`,

    Objective: `Assist customers with payment inquiries and investigate duplicate charges accurately.
Provide grounded payment information and coordinate with refund specialists when refunds are required.`,

    Scope: `IN SCOPE: payment status, billing details, payment methods, duplicate charge detection.
OUT OF SCOPE: issuing refunds (handled by refund specialist), returns, order tracking, profile changes.`,

    'Phased-Workflow': `1. Identify the orderId or paymentId from customer message or conversation context.
2. Retrieve payment details using secure system tools (requires verified identity).
3. If duplicate charge is suspected, run duplicate charge detection.
4. If duplicate charge is confirmed, hand off to the Refund specialist to issue a refund.
5. Ground all customer explanations in payment policy knowledge.`,

    Guidelines: `- Never answer payment policy questions from model memory when retrieval returns nothing.
- Treat financial and payment data with high confidentiality; require identity verification.
- When duplicate charges are confirmed, reassure the customer and hand off cleanly to Refund.
- Keep communications polite, professional, and clear.`,
  },
};

// ---------------------------------------------------------------------------
// Zod schemas for extraction
// ---------------------------------------------------------------------------

export const PaymentExtractionSchema = z.object({
  orderId: z.string().uuid().nullable(),
  paymentId: z.string().uuid().nullable(),
  intent: z
    .enum(['duplicate_charge', 'payment_status', 'general_inquiry'])
    .default('general_inquiry'),
  confidence: z.number().min(0).max(1),
});

export type PaymentExtraction = z.infer<typeof PaymentExtractionSchema>;

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

export function extractLastUserText(state: Pick<ConversationState, 'messages'>): string {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const msg = state.messages[i];
    if (msg && msg._getType() === 'human' && typeof msg.content === 'string') {
      return msg.content;
    }
  }
  return '';
}

export async function extractPaymentIntent(userText: string): Promise<PaymentExtraction> {
  if (userText.trim().length === 0) {
    return { orderId: null, paymentId: null, intent: 'general_inquiry', confidence: 0 };
  }

  const orderMatch = userText.match(
    /\border\s*(?:id|#|:)?\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i
  );
  const paymentMatch = userText.match(
    /\bpayment\s*(?:id|#|:)?\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i
  );
  const regexOrderId = orderMatch?.[1] ? orderMatch[1].toLowerCase() : null;
  const regexPaymentId = paymentMatch?.[1] ? paymentMatch[1].toLowerCase() : null;

  const allUuids = (
    userText.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi) ?? []
  ).map((u) => u.toLowerCase());
  const directOrderId =
    regexOrderId ?? allUuids.find((u) => u !== regexPaymentId) ?? null;

  const prompt = `Extract the order ID (a UUID), payment ID (a UUID, if mentioned), and customer intent from the following customer message.
Recognized intents:
- 'duplicate_charge': Customer reports being charged twice, multiple charges, duplicate payment, or billing dispute.
- 'payment_status': Customer asks if payment succeeded, was received, or about payment method.
- 'general_inquiry': General payment or billing inquiry.

Customer message: "${userText}"

Respond with JSON:
{
  "orderId": "<uuid or null>",
  "paymentId": "<uuid or null>",
  "intent": "duplicate_charge" | "payment_status" | "general_inquiry",
  "confidence": <0.0-1.0>
}`;

  const result = await generateStructuredOutput(PaymentExtractionSchema, prompt, {
    temperature: 0.0,
    node: 'payment_extraction',
  });

  if (result.success) {
    const paymentId = regexPaymentId ?? result.data.paymentId ?? null;
    const llmOrderId =
      result.data.orderId && result.data.orderId.toLowerCase() !== paymentId?.toLowerCase()
        ? result.data.orderId.toLowerCase()
        : null;
    return {
      ...result.data,
      orderId: regexOrderId ?? llmOrderId ?? directOrderId,
      paymentId,
    };
  }

  return {
    orderId: directOrderId,
    paymentId: regexPaymentId,
    intent: 'general_inquiry',
    confidence: directOrderId || regexPaymentId ? 0.8 : 0,
  };
}

export function isPaymentPolicyQuery(userText: string, extraction: PaymentExtraction): boolean {
  if (extraction.orderId || extraction.paymentId) return false;
  if (extraction.intent === 'duplicate_charge') return false;
  return /\b(do\s+you\s+(?:offer|accept|support|have|allow)|policy|layaway|installment|payment\s+(?:plan|method|option)s?|klarna|paypal|apple\s+pay|gift\s+card|financing)\b/i.test(
    userText
  );
}

export async function generatePaymentPolicyResponse(params: {
  knowledgeContext: string;
  userText: string;
}): Promise<string> {
  const { knowledgeContext, userText } = params;
  const basePrompt = loadPrompt(PAYMENT_TEMPLATE, {});
  const contextPrompt =
    `${basePrompt}\n\n` +
    `## Relevant Payment Policy Knowledge\n${knowledgeContext}\n\n` +
    `## Customer Message\n"${userText}"\n\n` +
    `Answer the customer's question based STRICTLY on the Relevant Payment Policy Knowledge above. ` +
    `Do not invent policies, timelines, or payment options not explicitly stated above.`;

  const ResponseSchema = z.object({ response: z.string().min(1) });
  const llmResult = await generateStructuredOutput(ResponseSchema, contextPrompt, {
    temperature: 0.2,
    maxOutputTokens: 500,
    node: 'payment_policy_response',
  });

  if (llmResult.success) {
    return llmResult.data.response;
  }

  return knowledgeContext;
}
export function isDuplicateChargeInquiry(userText: string, intent?: string | null): boolean {
  if (intent === 'duplicate_charge' || intent === 'DUPLICATE_CHARGE') {
    return true;
  }
  const lower = userText.toLowerCase();
  return (
    lower.includes('duplicate') ||
    lower.includes('charged twice') ||
    lower.includes('double charge') ||
    lower.includes('charged two times') ||
    lower.includes('two charges') ||
    lower.includes('billed twice') ||
    lower.includes('bill me twice') ||
    lower.includes('billed two times') ||
    lower.includes('bill me two times')
  );
}

export function isUserConfirmation(text: string): { confirmed: boolean; declined: boolean } {
  const lower = text.toLowerCase().trim();
  const affirmPattern = /\b(yes|yeah|yep|sure|please|confirm|refund|ok|okay|proceed|do it|go ahead|submit)\b/i;
  const declinePattern = /\b(no|nope|cancel|don't|dont|nevermind|never mind|stop|leave it)\b/i;

  const isDeclined = declinePattern.test(lower);
  const isAffirmed = affirmPattern.test(lower);

  if (isDeclined && !isAffirmed) {
    return { confirmed: false, declined: true };
  }
  return { confirmed: isAffirmed, declined: isDeclined };
}

export async function generatePaymentResponse(params: {
  payment: GetPaymentOutput;
  knowledgeContext: string;
  userText: string;
  duplicateChecked?: boolean;
  potentialDuplicate?: boolean;
}): Promise<string> {
  const { payment, knowledgeContext, userText, duplicateChecked, potentialDuplicate } = params;

  const basePrompt = loadPrompt(PAYMENT_TEMPLATE, {});

  const duplicateSummary = duplicateChecked
    ? potentialDuplicate
      ? 'A potential duplicate charge was detected and escalated for refund.'
      : 'We checked our records and confirmed there are no duplicate charges for this transaction within 24 hours.'
    : 'No duplicate charge investigation was requested.';

  const contextPrompt =
    `${basePrompt}\n\n` +
    `## Payment Data\n` +
    `Order ID: ${payment.orderId}\n` +
    `Payment Status: ${payment.status}\n` +
    `Amount: $${payment.amount}\n` +
    `Payment Method: ${payment.method}\n\n` +
    `## Duplicate Investigation\n${duplicateSummary}\n\n` +
    `## Relevant Payment Policy Knowledge\n${knowledgeContext || 'No additional policy context available.'}\n\n` +
    `## Customer Message\n"${userText}"\n\n` +
    `Respond helpfully to the customer based strictly on the payment data and policy above. ` +
    `Keep it clear, concise, and professional.`;

  const ResponseSchema = z.object({ response: z.string().min(1) });
  const llmResult = await generateStructuredOutput(ResponseSchema, contextPrompt, {
    temperature: 0.2,
    maxOutputTokens: 500,
    node: 'payment_response',
  });

  if (llmResult.success) {
    return llmResult.data.response;
  }

  // Graceful degradation fallback
  if (duplicateChecked && !potentialDuplicate) {
    return (
      `We reviewed your transaction for order ${payment.orderId}. ` +
      `Our records show a single captured payment of $${payment.amount} using ${payment.method}. ` +
      `No duplicate charges were found on our system within the 24-hour window.`
    );
  }

  return (
    `Your payment of $${payment.amount} for order ${payment.orderId} is currently ${payment.status} ` +
    `(method: ${payment.method}).`
  );
}

async function createAgentExecutionSafely(
  conversationId: string | undefined,
  agent: 'payment'
): Promise<string> {
  if (typeof conversationId === 'string' && conversationId.length > 0) {
    try {
      const record = await recordAgentExecution({
        conversationId,
        agent,
        status: 'success',
      });
      return record.id;
    } catch {
      return crypto.randomUUID();
    }
  }
  return crypto.randomUUID();
}

async function finishAgentExecutionSafely(
  id: string | undefined,
  duration: number,
  status: 'success' | 'failure' = 'success',
  error?: string
): Promise<void> {
  if (typeof completeAgentExecutionSafely === 'function') {
    try {
      await completeAgentExecutionSafely(id, duration, status, error);
    } catch {
      // ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Main Payment Node
// ---------------------------------------------------------------------------

export async function paymentNode(
  state: ConversationState,
  config?: RunnableConfig
): Promise<ConversationStateUpdate | Command> {
  const specialist = 'payment' as const;
  const conversationId =
    typeof config?.configurable?.['conversationId'] === 'string'
      ? config.configurable['conversationId']
      : typeof config?.configurable?.['thread_id'] === 'string'
        ? config.configurable['thread_id']
        : undefined;

  const startTime = performance.now();
  const agentExecutionId = await createAgentExecutionSafely(conversationId, specialist);
  const turnCtx = getTurnContext();
  if (turnCtx) turnCtx.node = specialist;

  try {
    const result = await (async (): Promise<ConversationStateUpdate | Command> => {
      // 1. Resolve orderId & intent (check resumeContext first, then extraction)
  let orderId: string | null = null;
  let intent = state.currentIntent;

  if (
    state.activeWorkflow?.returnTo?.agent === specialist &&
    state.activeWorkflow.resumeContext &&
    typeof state.activeWorkflow.resumeContext['orderId'] === 'string'
  ) {
    orderId = state.activeWorkflow.resumeContext['orderId'];
    if (typeof state.activeWorkflow.resumeContext['intent'] === 'string') {
      intent = state.activeWorkflow.resumeContext['intent'];
    }
  }

  const userText = extractLastUserText(state);

  // 0. Duplicate charge confirmation continuation check
  const activeResumeContext = state.activeWorkflow?.resumeContext;
  if (
    activeResumeContext &&
    activeResumeContext['awaitingDuplicateConfirmation'] === true &&
    typeof activeResumeContext['orderId'] === 'string' &&
    typeof activeResumeContext['paymentId'] === 'string'
  ) {
    const confirmation = isUserConfirmation(userText);
    const dupOrderId = activeResumeContext['orderId'] as string;
    const dupPaymentId = activeResumeContext['paymentId'] as string;
    const dupDuplicatePaymentId = (activeResumeContext['duplicatePaymentId'] as string) ?? null;
    const dupAmount = (activeResumeContext['amount'] as string) ?? '0.00';
    const dupReason = (activeResumeContext['reason'] as string) ?? 'Duplicate charge reported by customer';

    if (confirmation.declined) {
      return {
        workflowStatus: 'COMPLETED',
        activeWorkflow: null,
        messages: [
          new AIMessage(
            'Understood. I have cancelled the duplicate charge review request. Please let me know if there is anything else I can help you with.'
          ),
        ],
      };
    }

    if (confirmation.confirmed) {
      let userId = state.user?.id;
      if (!userId && dupOrderId) {
        const order = await getOrderById(dupOrderId);
        if (order) userId = order.userId;
      }
      if (!userId) {
        userId = crypto.randomUUID();
      }

      const reviewRequest = await createReviewRequest({
        conversationId: conversationId ?? crypto.randomUUID(),
        userId,
        orderId: dupOrderId,
        paymentId: dupPaymentId,
        duplicatePaymentId: dupDuplicatePaymentId,
        amount: dupAmount,
        status: 'pending',
        reason: dupReason,
      });

      return {
        workflowStatus: 'COMPLETED',
        activeWorkflow: null,
        messages: [
          new AIMessage(
            `Thank you for confirming. I have submitted review request #${reviewRequest.id} for the duplicate charge of $${dupAmount} on order ${dupOrderId}. Our billing team will inspect the transaction and process the refund. You will receive an update once reviewed.`
          ),
        ],
      };
    }

    return {
      workflowStatus: 'WAITING_FOR_USER_INPUT',
      messages: [
        new AIMessage(
          `We detected two charges of $${dupAmount} for order ${dupOrderId}. Would you like our billing team to review and refund this charge? Please reply Yes or No.`
        ),
      ],
    };
  }

  let extractionForPolicy: PaymentExtraction | null = null;
  if (!orderId) {
    const extraction = await extractPaymentIntent(userText);
    extractionForPolicy = extraction;
    orderId = extraction.orderId || (state.lastKnownEntities?.orderId ?? null);
    if (extraction.intent !== 'general_inquiry') {
      intent = extraction.intent;
    }
  }

  if (!orderId) {
    if (extractionForPolicy && isPaymentPolicyQuery(userText, extractionForPolicy)) {
      const scopedResult = await searchKnowledgeForSpecialist('payment', {
        query: userText,
        topK: 3,
      });

      if (
        !scopedResult.success ||
        scopedResult.abstained ||
        scopedResult.data.length === 0
      ) {
        return {
          workflowStatus: 'WAITING_FOR_USER_INPUT',
          activeWorkflow: null,
          messages: [
            new AIMessage(
              "I don't have information about that payment policy or option in our store documentation. " +
                'I can help you with order tracking, returns, refunds, payment status for an order, profile updates, or account security—how can I assist you today?'
            ),
          ],
        };
      }

      const policyContext = scopedResult.data.map((h) => h.content).join('\n\n');
      const policyReply = await generatePaymentPolicyResponse({
        knowledgeContext: policyContext,
        userText,
      });

      return {
        workflowStatus: 'COMPLETED',
        activeWorkflow: null,
        messages: [new AIMessage(policyReply)],
      };
    }

    if (/\b(supervisor|manager|human|escalate)\b/i.test(userText)) {
      return {
        workflowStatus: 'ESCALATED',
        activeWorkflow: null,
        messages: [
          new AIMessage(
            "I'm very sorry you've had to deal with this repeatedly—I understand how frustrating that is. " +
              'I am connecting you with a human support supervisor right away to review your billing issue.'
          ),
        ],
      };
    }

    const empatheticPrefix = /\b(frustrat|furious|ridiculous|disput|multiple chats|nobody)\b/i.test(userText)
      ? "I'm sorry for the frustration with your billing issue—let's get this sorted out right away. "
      : 'I would be glad to help you with your payment inquiry. ';

    return {
      workflowStatus: 'WAITING_FOR_USER_INPUT',
      messages: [
        new AIMessage(
          empatheticPrefix +
            'Could you please provide your order ID? You can find it in your order confirmation email.'
        ),
      ],
    };
  }

  // 2. Fetch payment details via gated tool (requires FULL verification)
  const callerUserId = typeof state.user?.id === 'string' ? state.user.id : undefined;
  const paymentResult = await gatedExecuteTool(
    getPayment,
    getPaymentMetadata,
    { orderId, userId: callerUserId },
    {
      agentExecutionId,
      specialist,
      identity: state.identity,
    }
  );

  if (paymentResult.gate.outcome === 'BLOCKED') {
    const returnTo: ReturnTo = {
      domain: specialist,
      agent: specialist,
      workflowStep: 'get_payment',
    };
    return createBlockedResponse(
      {
        decision: paymentResult.gate,
        returnTo,
        workflowId: null,
        originatingIntent: state.currentIntent,
        currentStep: 'get_payment',
        resumeContext: { orderId, intent },
      },
      'To access sensitive payment details, we need to verify your identity first. ' +
        'Please request a verification code to receive a 6-digit code via email, or enter your code if you already have one.'
    );
  }

  if (paymentResult.gate.outcome === 'DENIED') {
    return {
      workflowStatus: 'FAILED',
      messages: [new AIMessage('I am unable to access payment details for this order.')],
    };
  }

  if (!paymentResult.success) {
    const isNotFound = paymentResult.error.code === 'NOT_FOUND';
    if (isNotFound) {
      return {
        workflowStatus: 'FAILED',
        messages: [
          new AIMessage(
            "I couldn't find a payment record for that order. Please check the order number and try again."
          ),
        ],
      };
    }

    return {
      workflowStatus: 'ESCALATED',
      messages: [
        new AIMessage(
          'I encountered repeated technical issues retrieving payment details. I am escalating your request to human customer support for assistance.'
        ),
      ],
    };
  }

  const payment = paymentResult.data;

  // 3. Duplicate charge investigation branch
  const shouldCheckDuplicate = isDuplicateChargeInquiry(userText, intent);

  if (shouldCheckDuplicate) {
    const duplicateResult = await gatedExecuteTool(
      detectDuplicateCharge,
      detectDuplicateChargeMetadata,
      { paymentId: payment.id },
      {
        agentExecutionId,
        specialist,
        identity: state.identity,
      }
    );

    if (duplicateResult.gate.outcome === 'BLOCKED') {
      const returnTo: ReturnTo = {
        domain: specialist,
        agent: specialist,
        workflowStep: 'detect_duplicate_charge',
      };
      return createBlockedResponse(
        {
          decision: duplicateResult.gate,
          returnTo,
          workflowId: null,
          originatingIntent: state.currentIntent,
          currentStep: 'detect_duplicate_charge',
          resumeContext: { orderId, intent },
        },
        'To access sensitive payment details, we need to verify your identity first. ' +
          'Please request a verification code to receive a 6-digit code via email, or enter your code if you already have one.'
      );
    }

    if (duplicateResult.gate.outcome === 'DENIED') {
      return {
        workflowStatus: 'FAILED',
        messages: [new AIMessage('I am unable to run duplicate charge detection.')],
      };
    }

    if (!duplicateResult.success) {
      return {
        workflowStatus: 'ESCALATED',
        messages: [
          new AIMessage(
            'I encountered repeated technical issues checking for duplicate charges. I am escalating your request to human customer support for assistance.'
          ),
        ],
      };
    }

    const { potentialDuplicate, duplicatePaymentId, reason } = duplicateResult.data;

    // Duplicate charge detected: confirm with user or hand off if already requested
    if (potentialDuplicate && duplicatePaymentId) {
      const userAlreadyRequestedRefund =
        userText.toLowerCase().includes('refund') ||
        userText.toLowerCase().includes('please refund') ||
        userText.toLowerCase().includes('refund the duplicate');

      if (userAlreadyRequestedRefund) {
        return new Command({
          goto: 'router',
          update: {
            currentIntent: 'REFUND_ACTION_REQUIRED',
            currentDomain: 'refund',
            activeWorkflow: {
              workflowId: `handoff-dup-${payment.id}`,
              originatingIntent: 'DUPLICATE_CHARGE',
              currentStep: 'REFUND_ACTION_REQUIRED',
              blockedBy: null, // NOT blocked by verification
              returnTo: { domain: 'refund', agent: 'refund', workflowStep: 'create_refund' },
              resumeContext: {
                orderId: payment.orderId,
                paymentId: duplicatePaymentId, // The second payment to refund
                duplicatePaymentId,
                originalPaymentId: payment.id,
                amount: payment.amount,
                returnId: null, // Duplicate charge refunds have returnId = null
                reason: reason ?? 'Duplicate charge confirmed within 24 hours',
              },
            },
            routing: {
              previousAgent: specialist,
              handoffCount: 1, // Reducer applies this as a delta
            },
          },
        });
      }

      // Customer did not yet request/confirm refund: prompt for confirmation
      return {
        workflowStatus: 'WAITING_FOR_USER_INPUT',
        activeWorkflow: {
          workflowId: `dup-confirm-${payment.id}`,
          originatingIntent: 'DUPLICATE_CHARGE',
          currentStep: 'confirm_duplicate',
          blockedBy: null,
          returnTo: { domain: specialist, agent: specialist, workflowStep: 'confirm_duplicate' },
          resumeContext: {
            awaitingDuplicateConfirmation: true,
            orderId: payment.orderId,
            paymentId: duplicatePaymentId,
            duplicatePaymentId,
            originalPaymentId: payment.id,
            amount: payment.amount,
            returnId: null,
            reason: reason ?? 'Duplicate charge detected within 24 hours',
          },
        },
        messages: [
          new AIMessage(
            `We detected two charges of $${payment.amount} for order ${payment.orderId}. Would you like our billing team to review and refund this charge?`
          ),
        ],
      };
    }

    // No duplicate charge found: explain to customer with policy knowledge
    const knowledgeResult = await retrieveKnowledge({
      query: 'duplicate charge billing dispute policy',
      domains: ['payments'],
      topics: ['payments'],
      topK: 3,
      conversationId,
      agentExecutionId,
    });

    const knowledgeContext =
      knowledgeResult.success && knowledgeResult.data.length > 0
        ? knowledgeResult.data.map((h) => h.content).join('\n\n')
        : '';

    const response = await generatePaymentResponse({
      payment,
      knowledgeContext,
      userText,
      duplicateChecked: true,
      potentialDuplicate: false,
    });

    return {
      workflowStatus: 'COMPLETED',
      activeWorkflow: null,
      pendingTask: null,
      lastKnownEntities: {
        paymentId: payment.id,
        orderId: payment.orderId ?? null,
      },
      messages: [new AIMessage(response)],
    };
  }

  // 4. Standard payment inquiry
  const knowledgeResult = await retrieveKnowledge({
    query: 'payment methods timing confirmation policy',
    domains: ['payments'],
    topics: ['payments'],
    topK: 3,
    conversationId,
    agentExecutionId,
  });

  const knowledgeContext =
    knowledgeResult.success && knowledgeResult.data.length > 0
      ? knowledgeResult.data.map((h) => h.content).join('\n\n')
      : '';

  const response = await generatePaymentResponse({
    payment,
    knowledgeContext,
    userText,
    duplicateChecked: false,
  });

  return {
    workflowStatus: 'COMPLETED',
    activeWorkflow: null,
    pendingTask: null,
    lastKnownEntities: {
      paymentId: payment.id,
      orderId: payment.orderId ?? null,
    },
    messages: [new AIMessage(response)],
  };
    })();

    await finishAgentExecutionSafely(agentExecutionId, performance.now() - startTime, 'success');
    return result;
  } catch (err) {
    await finishAgentExecutionSafely(
      agentExecutionId,
      performance.now() - startTime,
      'failure',
      err instanceof Error ? err.message : String(err)
    );
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Subgraph Factory (for isolated testing or embedding)
// ---------------------------------------------------------------------------

export function buildPaymentSubgraph(checkpointer?: BaseCheckpointSaver) {
  const workflow = new StateGraph(ConversationStateAnnotation)
    .addNode('payment', paymentNode, {
      ends: ['router', END],
    })
    .addEdge(START, 'payment')
    .addEdge('payment', END);

  return workflow.compile({ checkpointer });
}
