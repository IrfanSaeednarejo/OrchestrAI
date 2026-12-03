# Phase 41.4 — Checkpoint/Resume Restart Simulation Protocol (`v1.0.0`)

## 1. Purpose

Verify that `PostgresSaver` + `buildParentGraph` preserves full `ConversationState` across a simulated process restart mid-conversation (`WAITING_FOR_USER_INPUT`), and that a fresh graph/checkpointer instance can load and resume the thread cleanly without losing `activeWorkflow`, `identity`, `routing`, `messages`, `pendingTask`, or `lastKnownEntities`.

## 2. Checkpointer & Graph Construction

- **Checkpointer:** `new PostgresSaver(pool)` (`@langchain/langgraph-checkpoint-postgres`), matching `server/src/persistence/checkpointer/client.ts`.
- **Graph:** `buildParentGraph(saver)` (`server/src/graphs/parent/parent-graph.ts`), keyed by `configurable: { thread_id: conversationId }`.
- **Database safety:** All protocol runs execute strictly against `TEST_DATABASE_URL` (never production `DATABASE_URL`).

## 3. Restart Moment & Simulation Sequence

For each scenario:
1. Seed a test `user` and required `orders`/`shipments` fixtures in `TEST_DATABASE_URL` plus a `conversations` row (`threadId = conversation.id`, a fresh UUID per run).
2. Create `pool1 = new pg.Pool({ connectionString: TEST_DATABASE_URL })`, `saver1 = new PostgresSaver(pool1)`, and `graph1 = buildParentGraph(saver1)`.
3. Invoke Turn 1 on `graph1` with `configurable: { thread_id: threadId }` to reach `workflowStatus === 'WAITING_FOR_USER_INPUT'`.
4. Capture **pre-restart snapshot** via `graph1.getState({ configurable: { thread_id: threadId } })`.
5. **Simulated process death:** Discard `graph1` and `saver1` references and close `await pool1.end()`.
6. **Simulated fresh boot:** Create `pool2 = new pg.Pool({ connectionString: TEST_DATABASE_URL })`, `saver2 = new PostgresSaver(pool2)`, and `graph2 = buildParentGraph(saver2)`.
7. Capture **post-restart snapshot** via `graph2.getState({ configurable: { thread_id: threadId } })` and deep-compare against the pre-restart snapshot.
8. **Resume verification:** Invoke Turn 2 on `graph2` with the same `threadId` and verify the workflow resumes using the restored checkpoint state.

## 4. Scenarios

| ID | Scenario | Mid-Conversation State (`WAITING_FOR_USER_INPUT`) | Resume Turn 2 |
| :--- | :--- | :--- | :--- |
| `restart-001` | **Pattern C verification block** | `identity.status = 'LIGHTLY_VERIFIED'`, `activeWorkflow.blockedBy = 'VERIFICATION_FULL'`, `activeWorkflow.returnTo.agent = 'returns'`, `activeWorkflow.currentStep = 'create_return'` | `"Please send me a verification code"` (verifies router overrides domain bias into `account_access` while preserving `activeWorkflow`) |
| `restart-002` | **Order clarification (`pendingTask`)** | `pendingTask = { specialist: 'order_tracking', awaitingField: 'orderId' }`, `workflowStatus = 'WAITING_FOR_USER_INPUT'`, `activeWorkflow = null` | `<order1Id>` (UUID fast-path routes back to `order_tracking` and completes) |
| `restart-003` | **Multi-turn context (`lastKnownEntities`)** | `lastKnownEntities.orderId = <order2Id>` preserved after Turn 1 (`"What can you do?"` → `general_assistant` → `WAITING_FOR_USER_INPUT`) | `"Am I eligible to return my order?"` (`returns` resolves `<order2Id>` from restored `lastKnownEntities.orderId`) |

## 5. Assertions (Pre-Restart vs. Post-Restart Snapshot)

For every scenario, assert exact preservation between `graph1.getState` and `graph2.getState`:
- `activeWorkflow` (deep equal)
- `identity` (deep equal)
- `routing.currentAgent` (strict equal)
- `routing.visitedAgents` (deep equal)
- `routing.handoffCount` (strict equal)
- `messages.length` (strict equal)
- `lastKnownEntities` (deep equal, when set)
- `pendingTask` (deep equal, when set)
- `workflowStatus` (strict equal)

Legitimate state changes across the restart boundary itself: **none**. (Changes only occur after Turn 2 resumes execution.)

## 6. Cleanup Procedure

In `finally` (and on startup cleanup):
- Delete LangGraph checkpoint rows for each `threadId` via `await saver.deleteThread(threadId)`.
- Delete seeded `tool_executions`, `agent_executions`, `routing_history`, `messages`, `conversations`, `shipments`, `returns`, `orders`, and `users` rows in reverse-FK order.
- Close all Postgres/Redis pools cleanly.
