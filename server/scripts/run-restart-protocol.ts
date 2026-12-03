#!/usr/bin/env npx tsx
/**
 * server/scripts/run-restart-protocol.ts
 * Phase 41.4 — Checkpoint/Resume Restart Simulation Runner
 *
 * Implements `eval/restart-protocol-v1.md`:
 *   1. Seeds isolated fixtures + conversations in TEST_DATABASE_URL
 *   2. Invokes Turn 1 on (pool1, saver1, graph1) to reach WAITING_FOR_USER_INPUT
 *   3. Captures pre-restart StateSnapshot
 *   4. Tears down graph1 / saver1 / pool1 (simulated process death)
 *   5. Opens fresh (pool2, saver2, graph2)
 *   6. Captures post-restart StateSnapshot and deep-compares all critical fields
 *   7. Resumes Turn 2 on graph2 with same thread_id
 *   8. Cleans up checkpoint threads via saver.deleteThread() + DB fixtures
 *
 * Run (from server/ with DATABASE_URL=TEST_DATABASE_URL):
 *   npx tsx scripts/run-restart-protocol.ts
 */

import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { eq, inArray } from 'drizzle-orm';
import { HumanMessage } from '@langchain/core/messages';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { buildParentGraph } from '../src/graphs/parent/parent-graph.js';
import type { ConversationState } from '../src/state/conversation-state.js';
import { db, pgPool } from '../src/persistence/db/client.js';
import {
  users,
  orders,
  shipments,
  returns as returnsTable,
  conversations,
  messages as messagesTable,
  routingHistory,
  agentExecutions,
  toolExecutions,
} from '../src/persistence/db/schema.js';
import {
  createUser,
  createOrder,
  createShipment,
} from '../src/persistence/repositories/marketplace.repository.js';
import { startConversation } from '../src/services/conversation-lifecycle.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RESULTS_DIR = path.resolve(REPO_ROOT, 'benchmarks', 'results');

const LLM_MIN_INTERVAL_MS = 4200;
let lastInvocationAt = 0;

async function pace(): Promise<void> {
  if (lastInvocationAt > 0) {
    const elapsed = Date.now() - lastInvocationAt;
    if (elapsed < LLM_MIN_INTERVAL_MS) {
      await new Promise((r) => setTimeout(r, LLM_MIN_INTERVAL_MS - elapsed));
    }
  }
  lastInvocationAt = Date.now();
}

interface StateSnapshotSummary {
  workflowStatus: ConversationState['workflowStatus'];
  activeWorkflow: ConversationState['activeWorkflow'];
  identity: ConversationState['identity'];
  routing: {
    currentAgent: string | null;
    previousAgent: string | null;
    visitedAgents: string[];
    handoffCount: number;
  };
  messagesLength: number;
  pendingTask: ConversationState['pendingTask'] | null;
  lastKnownEntities: { orderId?: string | null } | null;
}

function toSummary(state: ConversationState): StateSnapshotSummary {
  return {
    workflowStatus: state.workflowStatus ?? null,
    activeWorkflow: state.activeWorkflow ?? null,
    identity: state.identity ?? null,
    routing: {
      currentAgent: state.routing.currentAgent ?? null,
      previousAgent: state.routing.previousAgent ?? null,
      visitedAgents: [...state.routing.visitedAgents],
      handoffCount: state.routing.handoffCount,
    },
    messagesLength: state.messages.length,
    pendingTask: state.pendingTask ?? null,
    lastKnownEntities: state.lastKnownEntities
      ? { orderId: state.lastKnownEntities.orderId ?? null }
      : null,
  };
}

function compareSnapshots(
  pre: StateSnapshotSummary,
  post: StateSnapshotSummary
): { matched: boolean; diffs: string[] } {
  const diffs: string[] = [];
  const check = (label: string, a: unknown, b: unknown) => {
    try {
      assert.deepStrictEqual(a, b);
    } catch {
      diffs.push(`${label}: pre=${JSON.stringify(a)} post=${JSON.stringify(b)}`);
    }
  };

  check('workflowStatus', pre.workflowStatus, post.workflowStatus);
  check('activeWorkflow', pre.activeWorkflow, post.activeWorkflow);
  check('identity', pre.identity, post.identity);
  check('routing.currentAgent', pre.routing.currentAgent, post.routing.currentAgent);
  check('routing.visitedAgents', pre.routing.visitedAgents, post.routing.visitedAgents);
  check('routing.handoffCount', pre.routing.handoffCount, post.routing.handoffCount);
  check('messages.length', pre.messagesLength, post.messagesLength);
  check('pendingTask', pre.pendingTask, post.pendingTask);
  check('lastKnownEntities', pre.lastKnownEntities, post.lastKnownEntities);

  return { matched: diffs.length === 0, diffs };
}

interface ScenarioReport {
  id: string;
  name: string;
  threadId: string;
  passed: boolean;
  snapshotMatched: boolean;
  snapshotDiffs: string[];
  turn1Status: string | null;
  turn2Status: string | null;
  resumeVerified: boolean;
  preRestartSnapshot: StateSnapshotSummary;
  postRestartSnapshot: StateSnapshotSummary;
  error?: string;
}

async function main(): Promise<void> {
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (testDbUrl && process.env.DATABASE_URL !== testDbUrl) {
    throw new Error(
      'Safety abort: DATABASE_URL must equal TEST_DATABASE_URL before running restart protocol.'
    );
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required');
  }

  const createdUserIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdShipmentIds: string[] = [];
  const createdConversationIds: string[] = [];
  const scenarioReports: ScenarioReport[] = [];
  let errorCount = 0;

  try {
    const user = await createUser({
      name: 'Phase 41.4 Restart Test User',
      email: `p41-restart-${Date.now()}@example.com`,
      defaultAddress: '414 Checkpoint Ave',
    });
    createdUserIds.push(user.id);

    const twoDaysAgo = new Date(Date.now() - 2 * 86400000);

    // Order 1: shipped (for order_tracking clarification + resume)
    const order1 = await createOrder({
      userId: user.id,
      totalAmount: '89.00',
      shippingAddressSnapshot: '414 Checkpoint Ave',
      status: 'shipped',
    });
    createdOrderIds.push(order1.id);
    const ship1 = await createShipment({
      orderId: order1.id,
      status: 'in_transit',
      carrier: 'FedEx',
      trackingNumber: 'TRK-414-001',
      estimatedDelivery: new Date(Date.now() + 2 * 86400000),
    });
    createdShipmentIds.push(ship1.id);

    // Order 2: delivered within 30d window (for Pattern C return block + lastKnownEntities resume)
    const order2 = await createOrder({
      userId: user.id,
      totalAmount: '75.00',
      shippingAddressSnapshot: '414 Checkpoint Ave',
      status: 'delivered',
    });
    createdOrderIds.push(order2.id);
    const ship2 = await createShipment({
      orderId: order2.id,
      status: 'delivered',
      carrier: 'UPS',
      trackingNumber: 'TRK-414-002',
      deliveredAt: twoDaysAgo,
    });
    createdShipmentIds.push(ship2.id);

    const runScenario = async (params: {
      id: string;
      name: string;
      turn1Input: Parameters<ReturnType<typeof buildParentGraph>['invoke']>[0];
      turn2Input: Parameters<ReturnType<typeof buildParentGraph>['invoke']>[0];
      assertTurn1: (s: StateSnapshotSummary) => void;
      assertTurn2: (s: ConversationState) => boolean;
    }) => {
      const convo = await startConversation(user.id);
      const threadId = convo.id;
      createdConversationIds.push(threadId);

      // Phase 1: Graph instance 1
      const pool1 = new Pool({ connectionString });
      const saver1 = new PostgresSaver(pool1);
      const graph1 = buildParentGraph(saver1);

      await pace();
      await graph1.invoke(params.turn1Input, {
        configurable: { thread_id: threadId, conversationId: threadId },
      });

      const snap1 = await graph1.getState({ configurable: { thread_id: threadId } });
      const preSummary = toSummary(snap1.values as ConversationState);
      params.assertTurn1(preSummary);

      // Simulated process death: discard graph1/saver1 and close pool1
      await pool1.end();

      // Phase 2: Fresh boot (pool2, saver2, graph2)
      const pool2 = new Pool({ connectionString });
      const saver2 = new PostgresSaver(pool2);
      const graph2 = buildParentGraph(saver2);

      let postSummary: StateSnapshotSummary;
      let turn2State: ConversationState;
      try {
        const snap2 = await graph2.getState({ configurable: { thread_id: threadId } });
        postSummary = toSummary(snap2.values as ConversationState);

        const cmp = compareSnapshots(preSummary, postSummary);

        await pace();
        turn2State = await graph2.invoke(params.turn2Input, {
          configurable: { thread_id: threadId, conversationId: threadId },
        });

        const resumeVerified = params.assertTurn2(turn2State);
        const passed = cmp.matched && resumeVerified;

        scenarioReports.push({
          id: params.id,
          name: params.name,
          threadId,
          passed,
          snapshotMatched: cmp.matched,
          snapshotDiffs: cmp.diffs,
          turn1Status: preSummary.workflowStatus,
          turn2Status: turn2State.workflowStatus ?? null,
          resumeVerified,
          preRestartSnapshot: preSummary,
          postRestartSnapshot: postSummary,
        });

        console.log(
          `[${params.id}] ${passed ? 'PASS' : 'FAIL'} | threadId=${threadId} snapshotMatch=${cmp.matched} resumeVerified=${resumeVerified} turn1=${preSummary.workflowStatus} turn2=${turn2State.workflowStatus}`
        );
      } finally {
        await pool2.end();
      }
    };

    // Scenario 1: Pattern C verification block
    await runScenario({
      id: 'restart-001',
      name: 'Pattern C verification block (activeWorkflow + identity)',
      turn1Input: {
        user: { id: user.id },
        identity: {
          status: 'LIGHTLY_VERIFIED',
          verificationMethod: 'session',
          verifiedAt: null,
        },
        messages: [
          new HumanMessage(
            `Create a return for order ${order2.id} because it arrived damaged.`
          ),
        ],
      },
      turn2Input: {
        messages: [new HumanMessage('Please send me a verification code')],
      },
      assertTurn1: (s) => {
        if (s.workflowStatus !== 'WAITING_FOR_USER_INPUT') {
          throw new Error(`Expected WAITING_FOR_USER_INPUT, got ${s.workflowStatus}`);
        }
        if (s.activeWorkflow?.blockedBy !== 'VERIFICATION_FULL') {
          throw new Error(
            `Expected activeWorkflow.blockedBy=VERIFICATION_FULL, got ${s.activeWorkflow?.blockedBy}`
          );
        }
      },
      assertTurn2: (state) =>
        state.routing.currentAgent === 'account_access' &&
        state.activeWorkflow?.blockedBy === 'VERIFICATION_FULL',
    });

    // Scenario 2: Order clarification (pendingTask + WAITING_FOR_USER_INPUT)
    await runScenario({
      id: 'restart-002',
      name: 'Order clarification (pendingTask + WAITING_FOR_USER_INPUT)',
      turn1Input: {
        user: { id: user.id },
        identity: {
          status: 'LIGHTLY_VERIFIED',
          verificationMethod: 'session',
          verifiedAt: null,
        },
        messages: [new HumanMessage('Where is my package?')],
      },
      turn2Input: {
        messages: [new HumanMessage(order1.id)],
      },
      assertTurn1: (s) => {
        if (s.workflowStatus !== 'WAITING_FOR_USER_INPUT') {
          throw new Error(`Expected WAITING_FOR_USER_INPUT, got ${s.workflowStatus}`);
        }
        if (s.pendingTask?.awaitingField !== 'orderId') {
          throw new Error(
            `Expected pendingTask.awaitingField=orderId, got ${s.pendingTask?.awaitingField}`
          );
        }
      },
      assertTurn2: (state) =>
        state.workflowStatus === 'COMPLETED' &&
        state.routing.currentAgent === 'order_tracking',
    });

    // Scenario 3: Multi-turn context (lastKnownEntities.orderId)
    await runScenario({
      id: 'restart-003',
      name: 'Multi-turn context (lastKnownEntities.orderId)',
      turn1Input: {
        user: { id: user.id },
        identity: {
          status: 'LIGHTLY_VERIFIED',
          verificationMethod: 'session',
          verifiedAt: null,
        },
        lastKnownEntities: { orderId: order2.id },
        messages: [new HumanMessage('What can you do?')],
      },
      turn2Input: {
        messages: [new HumanMessage('Am I eligible to return my order?')],
      },
      assertTurn1: (s) => {
        if (s.workflowStatus !== 'WAITING_FOR_USER_INPUT') {
          throw new Error(`Expected WAITING_FOR_USER_INPUT, got ${s.workflowStatus}`);
        }
        if (s.lastKnownEntities?.orderId !== order2.id) {
          throw new Error(
            `Expected lastKnownEntities.orderId=${order2.id}, got ${s.lastKnownEntities?.orderId}`
          );
        }
      },
      assertTurn2: (state) =>
        state.workflowStatus === 'COMPLETED' &&
        state.routing.currentAgent === 'returns',
    });
  } catch (err) {
    errorCount++;
    console.error('Scenario execution error:', err);
  } finally {
    // Cleanup checkpoint threads + DB rows
    if (createdConversationIds.length > 0 && connectionString) {
      const cleanupPool = new Pool({ connectionString });
      try {
        const cleanupSaver = new PostgresSaver(cleanupPool);
        for (const tid of createdConversationIds) {
          await cleanupSaver.deleteThread(tid);
        }
      } finally {
        await cleanupPool.end();
      }
    }

    for (const cid of createdConversationIds) {
      const aRows = await db
        .select({ id: agentExecutions.id })
        .from(agentExecutions)
        .where(eq(agentExecutions.conversationId, cid));
      for (const a of aRows) {
        await db.delete(toolExecutions).where(eq(toolExecutions.agentExecutionId, a.id));
      }
      await db.delete(agentExecutions).where(eq(agentExecutions.conversationId, cid));
      await db.delete(routingHistory).where(eq(routingHistory.conversationId, cid));
      await db.delete(messagesTable).where(eq(messagesTable.conversationId, cid));
      await db.delete(conversations).where(eq(conversations.id, cid));
    }
    if (createdOrderIds.length > 0) {
      await db.delete(returnsTable).where(inArray(returnsTable.orderId, createdOrderIds));
    }
    if (createdShipmentIds.length > 0) {
      await db.delete(shipments).where(inArray(shipments.id, createdShipmentIds));
    }
    if (createdOrderIds.length > 0) {
      await db.delete(orders).where(inArray(orders.id, createdOrderIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  }

  const utcDate = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const passedCount = scenarioReports.filter((s) => s.passed).length;
  const outPath = path.resolve(
    RESULTS_DIR,
    `restart-protocol-v1-${utcDate}${errorCount > 0 ? '-ERROR' : ''}.json`
  );

  const report = {
    metadata: {
      runAt: new Date().toISOString(),
      protocolVersion: 'v1.0.0',
      scenarioCount: scenarioReports.length,
      errorCount,
    },
    summary: {
      passedCount,
      totalScenarios: scenarioReports.length,
      allPassed: errorCount === 0 && passedCount === scenarioReports.length,
    },
    scenarios: scenarioReports,
  };

  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    `\nRestart protocol complete: ${passedCount}/${scenarioReports.length} passed, errorCount=${errorCount}. Saved to ${outPath}`
  );

  if (errorCount > 0 || passedCount !== scenarioReports.length) {
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('Fatal error in run-restart-protocol:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pgPool.end().catch(() => {});
    try {
      const { retrievalPool } = await import('../src/persistence/db/retrieval-client.js');
      await retrievalPool.end().catch(() => {});
    } catch {
      /* noop */
    }
    try {
      const { redisClient } = await import('../src/persistence/redis/client.js');
      if (redisClient.isOpen) {
        await redisClient.quit().catch(() => {});
      }
    } catch {
      /* noop */
    }
  });
