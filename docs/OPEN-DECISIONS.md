# OPEN DECISIONS
Process: the agent writes a proposal (options, tradeoffs, recommendation, impact, tests that would prove it), then WAITS for approval.
Approved items move to DECISIONS.md. Items marked [CONFLICT] are inconsistencies in earlier notes that need a ruling, not a design.

1. [RESOLVED 2026-11-06] Pattern A definition locked, and 14-scenario evaluation matrix confirmed:
   - Pattern A = direct specialist resolution without lateral handoff or verification block (Scenarios 1, 2, 8, 9, 14).
   - Pattern B = lateral handoff to parent router -> parent router re-routes to secondary specialist (Scenarios 3, 4).
   - Pattern C = specialist blocked by verification -> routed to Account Access -> resumes originating specialist (Scenarios 5, 6, 7).
   - Safety/Escalation = Scenarios 10, 11, 12.
   - Security Boundary = Scenario 13 (preventing unverified identity mutation).
   All 14 scenarios validated live across concrete specialists in Phase 12. Recorded in DECISIONS.md under Phase 12.
2. [RESOLVED 2026-11-05] Router design: hybrid guard+LLM classifier; `DEFAULT_MAX_HANDOFFS = 3`; `Command({ goto })` dispatch; loop = same specialist ≥ 2 consecutive visits. Recorded in DECISIONS.md under Phase 8.
3. [RESOLVED 2026-11-05] Agent LLM: `gemini-2.5-flash`, `temperature: 0.0` for routing/tool decisions, `temperature: 0.2` for customer-facing generation, `responseMimeType: 'application/json'` + Zod `responseSchema` for structured output, mockable client interface in Vitest. Recorded in DECISIONS.md under Phase 7.
4. Specialist designs, one block per specialist: scope in/out, phased workflow (entry/action/branch/exit), handoff triggers, escalation conditions, success/failure criteria.
   OD-4a [RESOLVED 2026-11-05]: Order Tracking — single-node phased subgraph. Tools: get_order, get_shipment_status (LIGHT). RAG: orders/shipping. Ambiguous orderId → WAITING_FOR_USER_INPUT. Recorded in DECISIONS.md under Phase 9.
   OD-4b [RESOLVED 2026-11-05]: Returns — single-node phased subgraph. Tools: check_return_eligibility, create_return (FULL-gated), get_return_status, get_return_by_order. RAG: orders/returns. Ineligible → RAG explain → COMPLETED. FULL block → Pattern C → WAITING_FOR_USER_INPUT. Recorded in DECISIONS.md under Phase 9.
   OD-4c [RESOLVED 2026-11-05]: Payment specialist — single-node subgraph. Tools: get_order, get_payment (FULL), detect_duplicate_charge (FULL), search_knowledge (payments/payments). If duplicate confirmed, emits Pattern B handoff to Refund. Recorded in DECISIONS.md under Phase 10.
   OD-4d [RESOLVED 2026-11-05]: Refund specialist — single-node subgraph. Tools: get_order, get_payment (FULL), get_return_status, get_return_by_order, create_refund (FULL), get_refund_status (FULL), search_knowledge (payments/refunds). Duplicate charges processed via handoff resumeContext; unlinked returns hand off to Returns; approved returns trigger structured create_refund. Recorded in DECISIONS.md under Phase 10.
   OD-4e [RESOLVED 2026-11-06]: Profile specialist — single-node phased subgraph. Tools: get_profile, update_profile (FULL-gated). No RAG. On verification block, emits Pattern C activeWorkflow with returnTo: { agent: 'account_access' }. Recorded in DECISIONS.md under Phase 11.
   OD-4f [RESOLVED 2026-11-06]: Account Access specialist — single-node subgraph. Two-mode operation: Mode 1 (Password Reset, Scenario 14) calls initiatePasswordReset with NO identity mutation; Mode 2 (Verification for Resume, Scenarios 5, 6, 7) verifies OTP code via verifyIdentity, calls buildIdentityUpdate from state/identity-update.ts, clears activeWorkflow.blockedBy to null, and dispatches Command({ goto: 'router' }) for parent router resume guard. RAG: account/account_security. Recorded in DECISIONS.md under Phase 11.
5. [RESOLVED 2026-11-05] Handoff and resume semantics: `resumeContext` = pending tool + validated args + resolved IDs; parent router writes `RE_ROUTE` event and routes to `activeWorkflow.returnTo`; resumed specialist clears `activeWorkflow` on COMPLETED. Recorded in DECISIONS.md under Phase 8.
6. [RESOLVED 2026-11-05] HandoffRequest payload shape (sourceAgent, handoffReason, detectedIntent, recommendedDomain, relevantContext, attemptedActions, confidence) and Zod validation. Recorded in DECISIONS.md under Phase 7.
7. [RESOLVED 2026-11-06] Backend API Architecture & Server Framework:
   Option A adopted — Dedicated Express.js REST application in `server/src/api/` with CORS, JSON body parser, Zod validation middleware, custom AppError hierarchy extending Error, dual-mode message responses (standard JSON + Server-Sent Events SSE streaming), x-user-id header validation against Postgres users table with guest fallback (using distinct RFC 4122 v4 UUID), and trace timeline endpoint. Recorded in DECISIONS.md under Phase 16.
8. [RESOLVED 2026-11-05] Refund specialist payment identification (Scenario 8): Option A adopted — `get_payment` (FULL gated) added to `refund` specialist allowlist in `server/src/tools/permissions.ts` and `REFERENCE.md`. Enables self-contained structured check in Scenario 8. Recorded in DECISIONS.md under Phase 10.
9. Original Stage 1/2 requirements doc is not available. Functional/non-functional requirements should be consolidated into docs/REQUIREMENTS.md during Phase 7 planning from DECISIONS + REFERENCE.
10. [RESOLVED] Phase 6 Step 6a and Step 6b signed off; Phase 6 closed.
11. [RESOLVED 2026-11-05] Pattern B lateral re-route mechanism in Parent Router: Option A adopted — existing `activeWorkflow` with `blockedBy: null` triggers `checkResumePreconditions` in router, emitting `decisionType: 'RE_ROUTE'` and dispatching `Command({ goto: targetSpecialist })`. Zero schema or state changes required. Recorded in DECISIONS.md under Phase 10.
12. [RESOLVED 2026-11-06] Tool Retry & Failure Escalation Policy (Scenario 11): Option A adopted — centralized single-retry (`maxRetries = 1`) inside `executeTool` for retryable infrastructure errors (`TIMEOUT`, `NETWORK_ERROR`, `DATABASE_ERROR`). On retry failure or unrecoverable error, specialist emits `workflowStatus: 'ESCALATED'` with human handoff message. Non-retryable domain outcomes (`NOT_FOUND`, `INVALID_ARGUMENTS`, `INELIGIBLE`) fail immediately without retry. Recorded in DECISIONS.md under Phase 13.
13. [RESOLVED 2026-11-06] Terminal `ESCALATED` State Router Guard & Fallback Routing: Option A adopted — added check in `evaluatePreClassificationGuards`: if `state.workflowStatus === 'ESCALATED'`, immediately return `{ outcome: 'ESCALATE', reason: 'Conversation in terminal ESCALATED state.' }`, preserving human handoff without invoking LLM classification. When LLM classification fails/errors, router logs `decisionType: 'FALLBACK'` and defaults safely to `order_tracking`. Recorded in DECISIONS.md under Phase 13.
14. [RESOLVED 2026-11-06] LangSmith Observability & Tracing Architecture:
    Option A adopted — Native LangGraph/LangChain tracing via `RunnableConfig` (`runName`, `tags`, `metadata`) paired with a centralized `createTraceConfig` factory in `server/src/observability/`. Tracing enabled automatically when `LANGCHAIN_TRACING_V2="true"` and `LANGCHAIN_API_KEY` is set. Tests run offline with zero external network calls. Recorded in DECISIONS.md under Phase 14.
15. [RESOLVED 2026-11-06] Evaluation Framework Architecture & Scenario Expansion:
    Option A adopted — Strongly typed in-code scenario dataset (30 scenarios expanding REFERENCE.md 1-14 with 16 new edge/failure cases) in `server/src/evaluation/dataset/scenarios.ts`; 8 deterministic binary evaluators (`ROUTING_CORRECT`, `HANDOFF_CORRECT`, `SPECIALIST_SCOPE_CORRECT`, `TOOL_SELECTION_CORRECT`, `STATE_PRESERVED`, `KNOWLEDGE_GROUNDED`, `WORKFLOW_COMPLETED`, `RESOLUTION_CORRECT`); dual-mode execution via Vitest CI suite (`npm test`) and standalone CLI report generator (`npm run eval`); maintain calibrated `MIN_SIMILARITY = 0.60`. Recorded in DECISIONS.md under Phase 15.

20. [RESOLVED 2026-11-07] Conversational Router Agent Architecture for General Inquiries & Greetings:
    Option A adopted — When the user sends greetings ("hello", "hi") or unclassified store queries, the router handles them directly via a conversational LLM greeting detailing OrchestrAI capabilities without dispatching Command({ goto: 'order_tracking' }) or requiring an order ID. The router keeps workflowStatus: 'WAITING_FOR_USER_INPUT' and transitions to specialist dispatch on the subsequent turn once a domain intent is expressed. Recorded in DECISIONS.md under Phase 20.

21. [RESOLVED 2026-11-07] Real User Authentication & Storefront Integration:
    OD-21a [RESOLVED 2026-11-07]: Password Hashing & Security Service — Option A adopted: Node.js built-in `crypto.scrypt` with 16-byte random salt, 64-byte derived key, and constant-time `crypto.timingSafeEqual`. Requires zero external binary dependencies and provides production cryptographic security.
    OD-21b [RESOLVED 2026-11-07]: Session Token Transport & Backward Compatibility — Option A adopted: Stateless signed HMAC-SHA256 Bearer session token (`Authorization: Bearer <token>`). `auth.middleware.ts` evaluates Bearer tokens first (for real registered users) and falls back cleanly to `x-user-id` header (for benchmark/eval test suites) and guest fallback for anonymous visits.
    OD-21c [RESOLVED 2026-11-07]: Order & Shipment Initialization on Checkout — Option A adopted: `POST /api/orders` executes an atomic Drizzle transaction creating `orders` (status: 'paid'), `order_items` (with unit price snapshot), `payments` (status: 'captured'), and `shipments` (status: 'in_transit' with tracking number). Enables newly registered customers to immediately query the multi-agent system regarding their order in real time. Recorded in DECISIONS.md under Phase 21.

22. [RESOLVED 2026-11-08] Mandatory User Authentication Guard & Storefront/Orders UX Architecture:
    OD-22a [RESOLVED 2026-11-08]: Client-side Navigation Guard (`useRequireAuth`) — Option A adopted: A lightweight React hook (`useRequireAuth(targetPath)`) wrapping Next.js App Router `useRouter()`. Inspects `isAuthenticated` and `isLoading` from `auth-context.tsx`. When unauthenticated, replaces the active URL with `/login?redirect=${encodeURIComponent(targetPath)}`. Ensures sessions persist across reloads via localStorage Bearer tokens and automatically redirects unauthorized visitors from `/`, `/store`, and `/orders`.
    OD-22b [RESOLVED 2026-11-08]: 1-Click Order Chat Integration via Query Parameter — Option A adopted: When the customer clicks "Ask Agent About This Order" from either `/store` checkout receipt or `/orders` history, they navigate to `/?orderId=${order.id}`. The root chat component inspects `useSearchParams().get('orderId')` within `<Suspense>` and initializes the chat message draft with `"Where is my order ${orderId}? Can you give me the latest tracking status?"`. Enables immediate single-click conversational tracking without manual copy-pasting. Recorded in DECISIONS.md under Phase 22.

23. [RESOLVED 2026-11-08] Conversational UX, Interactive Service Menu & Order Tracking Reliability:
    OD-23a [RESOLVED 2026-11-08]: Greeting Response Generation — Option A adopted: short context-aware LLM greeting generation (`temperature: 0.2`) returning `{ greeting, options }` schema instead of hardcoded repetitive script.
    OD-23b [RESOLVED 2026-11-08]: Interactive Options Transport & Rendering — Option A adopted: options transported in `AIMessage.additional_kwargs.options` -> forwarded in SSE routing event -> stored in `ChatState.serviceOptions` -> rendered as interactive `ServiceOptionBar` pills in chat.
    OD-23c [RESOLVED 2026-11-08]: Order Tracking Continuation Guard — Option A adopted: direct continuation guard in `routerNode` ensuring pending order ID collection turns re-route directly to `order_tracking` without spurious LLM re-classification. Recorded in DECISIONS.md under Phase 23.

24. [RESOLVED 2026-11-09] Phase 24 Stabilization Decisions:
    - OD-24a [RESOLVED 2026-11-09]: Identity Seeding Boundary vs. "Only Account Access Writes Identity" Invariant:
      Option A adopted — Pure helper `server/src/state/session-identity.ts`. Maps `req.authMethod === 'bearer'` to `status: 'LIGHTLY_VERIFIED'` with `verificationMethod: 'session'`. Guests and `x-user-id` callers map to `UNVERIFIED`. If checkpoint already has `status: 'VERIFIED'`, preserves `VERIFIED` only if `verifiedAt` is within 15-minute TTL, else drops to `LIGHTLY_VERIFIED`. The helper NEVER creates or elevates to `VERIFIED`. `auth.middleware.ts` sets `req.authMethod`; controller passes identity into graph input. Recorded in DECISIONS.md under Phase 24.

    - OD-24b [RESOLVED 2026-11-09]: Duplicate Charge Human Review Escalation & `review_requests` Table:
      Option A adopted — Added `review_requests` table to `server/src/persistence/db/schema.ts` with columns (`id`, `conversationId`, `userId`, `orderId`, `paymentId`, `duplicatePaymentId`, `amount`, `status`, `reason`, `createdAt`, `updatedAt`). When duplicate charge is detected, agent asks user to confirm. Once confirmed, creates a `review_requests` record with `status: 'pending'`, escalating to human review queue instead of executing an immediate automated refund. Migration `0008_nappy_thunderbolt.sql` applied. Recorded in DECISIONS.md under Phase 24.

    - OD-24c [RESOLVED 2026-11-09]: Per-Turn Handoff Counter Semantics in `ConversationState`:
      Option A adopted — Made `handoffCount` turn-scoped (reset to 0 at the start of each user turn in `message.controller.ts` via graph input `{ routing: { handoffCount: 0 } }`). Single authoritative owner: only the parent router updates `handoffCount` when executing a `HANDOFF` or `RE_ROUTE`. Specialists never emit `handoffCount` deltas. Resume transitions (`RE_ROUTE`) are exempt from loop detection. Prevents false-positive escalations while maintaining loop safety per turn. Recorded in DECISIONS.md under Phase 24.

26. [RESOLVED 2026-11-13] Phase 26 Profile Update & Identity Verification Flow:
    - OD-26a [RESOLVED 2026-11-13]: Profile-Owned Flow Architecture: Profile update flow is owned entirely by the profile specialist across a 4-step state machine (`collect_value` -> `confirm_change` -> `awaiting_code` -> database update). No Pattern C handoff to Account Access for updates.
    - OD-26b [RESOLVED 2026-11-13]: Redis Key Architecture & Namespace Isolation: `profile:verify:{userId}` (hash containing codeHash, pendingUpdates, snapshot, attempts, expiresAtMs; TTL 900s) and `profile:verify:cooldown:{userId}` (60s resend cooldown; 15s failure cooldown). In non-prod, `profile:verify:peek:{userId}` (120s TTL) supports dev/integration tests.
    - OD-26c [RESOLVED 2026-11-13]: Atomic Lua Verification & Attempt Reset: Atomic Lua script verification (`OK`, `EXPIRED`, `TOO_MANY_ATTEMPTS`, `INVALID`). Only INVALID writes (increments attempt counter). Resend resets attempts to 0. Successful verify deletes code and cooldown.
    - OD-26d [RESOLVED 2026-11-13]: Non-Throwing Email Service & Transient Failure Cooldown: `sendEmail` returns `Promise<EmailResult>` without throwing. On mail send failure, deleted unusable code, sets 15s failure cooldown to prevent rapid spamming.
    - OD-26e [RESOLVED 2026-11-13]: Snapshot-Based Optimistic Concurrency Control: SQL conditional update `WHERE id = :userId AND name = :nameSnapshot AND default_address = :addressSnapshot`. 0 rows affected returns `{ status: "conflict" }`.
    - OD-26f [RESOLVED 2026-11-13]: Frontend 7-State Machine: `VerificationPrompt` component executes `idle`, `requesting`, `awaiting_input`, `verifying`, `resending`, `success`, `locked_out` with server-timestamp countdowns and friendly customer copy. Recorded in DECISIONS.md under Phase 26.

29. [RESOLVED 2026-11-20] Phase 29 PDF RAG Pipeline & Scale Hardening:
    - OD-29a [RESOLVED 2026-11-20]: Legacy Fallback Error Guarding — Option B adopted: `retrieveKnowledge()` catches Postgres error `42P01` (`UNDEFINED_TABLE`) during legacy `knowledge_documents` fallback queries and returns `{ success: true, data: [] }` rather than throwing, ensuring safety when migration `0014_drop_knowledge_documents.sql` is applied.
    - OD-29b [RESOLVED 2026-11-20]: p95 Latency Budget Revision — Revised from `<1,000ms` to `<2,000ms`. Tail latency (>1,500ms) is attributable to Gemini `gemini-embedding-001` remote API response variance; local database query and RRF fusion latency remain steady at ~53ms and <1ms respectively.
    - OD-29c [RESOLVED 2026-11-20]: Legacy Fallback Degraded Semantics — Documented in `MIGRATION.md` and `DEPLOYMENT.md` that legacy `knowledge_documents.embedding` was populated using `text-embedding-004` (L2 norm ≈ 1.0), whereas active queries use `gemini-embedding-001` (L2 norm ≈ 0.57). Fallback provides degraded cross-space retrieval, not seamless safe fallback.
    - OD-29d [RESOLVED-OBSOLETE 2026-12-02, Phase 40-C.5]: Golden Dataset v1.0.1 Alignment — `eval-q-06` in legacy `eval/knowledge-golden-dataset.json` (v1.0.1) pointed to `targetSectionPath: "What is email verification and why is it required?"`. Superseded by `eval/knowledge-golden-dataset.v3.1.0.json` (Phase 40-A), which evaluates against explicit `gold_chunk_ids` (`s-account-security-*`) rather than `targetSectionPath`.
    - OD-29e [RESOLVED 2026-11-20]: Legacy Retrieval Queries Dataset Companion — `eval/retrieval-queries.json` (30 queries) is retained as legacy artifact with companion `eval/retrieval-queries.README.md`; `eval/knowledge-golden-dataset.json` (6 queries) remains authoritative for CI.

    30. [RESOLVED 2026-11-20] Phase 29 Production Sign-Off Decisions (Phase D readiness):
        - OD-30a [RESOLVED 2026-11-20]: p95 SLI Acceptance — Accept `<2,000ms` as the production SLI for Phase D. Revised target justified by Round 34's 10-run benchmark (409–815ms stable; 1,763ms outlier unreproduced) and by the embed-bound nature of the budget (query+fusion ≈53ms; embed dominates). Query-embedding cache deferred until production data shows either (i) p95 >2,000ms with sustained frequency or (ii) repeat-query rate high enough that caching helps the actual customer mix. Revisit trigger tracked in ROADMAP.
        - OD-30b [RESOLVED 2026-11-20]: Production DB Region — Colocate backend and Neon Postgres in `us-east-2`. Neon project `withered-wildflower-96418740` region must be confirmed to match backend deploy region before ingestion; mismatch invalidates OD-30a's p95 target by 12.5–16×. **Operator gate: if backend deployment lands outside `us-east-2`, DO NOT PROCEED with ingestion — revise this decision and re-evaluate OD-30a first.**
        - OD-30c [RESOLVED 2026-11-20]: 0014 Backup Policy — Cold `pg_dump` of `knowledge_documents` taken immediately before drop, **verified via restore into throwaway DB** (schema-only minimum, full restore preferred), stored off-Neon. Second independent copy from prior day as belt-and-suspenders. PITR is a bonus check, **not relied upon as contractual recovery** — cold dump remains the sole contractual recovery mechanism regardless of Neon tier. If on a paid plan with retention >7 days, PITR adds coverage but does not change the contractual mechanism.
        - OD-30d [RESOLVED 2026-11-20]: CI Gate 2 Parallelism — Accept sequential Gate 2 (137–159s observed; ~2.5 min per RAG PR). Parallelism deferred until PR-velocity friction or CI timeouts emerge empirically. Parallelism risk (test-isolation flake, Gemini rate-limit contention during live-embedding Gate 2) outweighs speed benefit at current PR volume. Revisit trigger tracked in ROADMAP.

36. [RESOLVED 2026-11-23] Phase 36 Step 2b-β: HNSW GUC Strategy — Unpooled Retrieval Endpoint (DECIDED & LOCKED in DECISIONS.md)

   **Background**: The goal of Layer A (Phase 36 Step 3) is to remove the `BEGIN`/`COMMIT` transaction and three `SET LOCAL` statements from `searchDenseScoped` in `knowledge.repository.ts:74-97`, each of which costs one round-trip (~225ms WAN). This saves 4 of the 6 round-trips in the dense branch (RT 1–4: BEGIN + 3×SET LOCAL).

   **Blocker**: The GUC values set by those `SET LOCAL` statements (`hnsw.ef_search=100`, `hnsw.iterative_scan=relaxed_order`, `hnsw.max_scan_tuples=40000`) must be re-established at connection level before the transaction can be safely removed. Two strategies were attempted and both failed on 2026-11-23:

   - **URL `options` parameter** (`options=-c hnsw.ef_search=100`): Neon PgBouncer in transaction mode rejects custom startup parameters with error `08P01 "unsupported startup parameter in options: hnsw.ef_search"`. **Ruled out.**
   - **`ALTER ROLE neondb_owner SET "hnsw.ef_search" = 100`**: Returns `42501 permission denied to set parameter "hnsw.ef_search"`. Neon does not grant `neondb_owner` the privilege needed to alter custom GUC defaults at the role level. **Ruled out.**
   - **Session-level `SET` via `pool.on('connect')` callback**: On Neon PgBouncer in transaction mode, session-scoped `SET` persists for the lifetime of the **backend** (not the client transaction). The same backend is shared by multiple pooler clients — leaks GUC state across unrelated connections. **Ruled out as unsafe.**

   **Options**:

   **Option A — Unpooled endpoint for retrieval (Recommended)**
   - Neon provides a direct (non-pooled) connection string: `DATABASE_URL_UNPOOLED` (already configured in `server/.env` per STATUS.md, Neon deployment section).
   - On direct connections (not PgBouncer), custom GUC startup parameters ARE accepted in the `options` query param: `...&options=-c hnsw.ef_search%3D100 -c hnsw.iterative_scan%3Drelaxed_order -c hnsw.max_scan_tuples%3D40000`.
   - New env var: `DATABASE_URL_RETRIEVAL` = `DATABASE_URL_UNPOOLED` + GUC options string (operator sets this in `.env`, Railway, etc.).
   - New file: `server/src/persistence/db/retrieval-client.ts` — a small `pg.Pool` with `max: 3` reading `DATABASE_URL_RETRIEVAL`. Fails fast (throws at startup) if `DATABASE_URL_RETRIEVAL` is not set.
   - `knowledge.repository.ts` imports from `retrieval-client.ts` instead of the main `client.ts`.
   - `client.ts` (protected file): **not touched**.
   - Tradeoffs:
     - Pro: Eliminates transaction + 3×SET LOCAL; dense branch drops from 6 serial round-trips to 1.
     - Pro: Direct connection has lower latency variance (no PgBouncer queueing).
     - Pro: `retrieval-client.ts` is a new file; does not modify any protected file.
     - Con: Consumes Neon direct connection quota. `max: 3` pool is safe on Neon free tier (100 direct connection limit).
     - Con: `DATABASE_URL_RETRIEVAL` must be set in all environments (local, CI, production). Missing var must fail fast.
     - Con: Operator must add env var before deploying; minor ops complexity.

   **Option B — Accept defaults, pursue Layer B only (single CTE inside transaction)**
   - Keep the transaction and 3×SET LOCAL in `searchDenseScoped`. Do not attempt GUC migration.
   - Pursue Layer B (single CTE) only. CTE runs inside the existing transaction; SET LOCAL values still apply. Round-trip count drops from 7 total (BEGIN + 3×SET LOCAL + dense SELECT + COMMIT + sparse SELECT) to 5 (BEGIN + 3×SET LOCAL + 1 CTE SELECT + COMMIT). Net savings: 2 round-trips (~450ms WAN).
   - Tradeoffs:
     - Pro: No new env var, no new pool, no connection quota impact.
     - Pro: Simpler. No deployment change needed.
     - Con: Still pays for BEGIN + COMMIT + 3×SET LOCAL on every retrieval call. At 5 round-trips × ~225ms WAN = ~1,125ms just for overhead, well above the ~250ms WAN target.
     - Con: Co-located target (≤15ms) is unreachable with 5 serial round-trips.

   **Recommendation**: Option A. The unpooled endpoint is already provisioned. Adding `retrieval-client.ts` is a contained new file that does not modify any protected file. The GUC settings become deterministic and verifiable. Connection quota impact (`max: 3`) is negligible. This is the architecturally cleanest path to the stated latency target.

   **Implementation steps if approved**:
   1. Operator sets `DATABASE_URL_RETRIEVAL` = `<DATABASE_URL_UNPOOLED>&options=-c hnsw.ef_search%3D100 -c hnsw.iterative_scan%3Drelaxed_order -c hnsw.max_scan_tuples%3D40000` in `server/.env`.
   2. Create `server/src/persistence/db/retrieval-client.ts` (new `pg.Pool`, `max: 3`).
   3. Update `check-gucs.ts` to use the retrieval pool for verification.
   4. Run `check-gucs.ts` 5 times against the retrieval pool. All 5 must return `100/relaxed_order/40000`.
   5. Only then proceed to Step 3 (remove transaction + SET LOCAL from `searchDenseScoped`).

   **Approval gate**: Do not proceed to Step 3 until this OD is approved by owner, `DATABASE_URL_RETRIEVAL` is set, and `check-gucs.ts` returns `100/relaxed_order/40000` on all 5 consecutive runs using the retrieval pool.

37. [RESOLVED 2026-11-25] Phase 37 Corpus Scale Decisions:

   - **OD-37a [RESOLVED 2026-11-25] `upsertKnowledgeVersion` Superseding Scope**:
     - **Problem**: `upsertKnowledgeVersion` in `server/src/persistence/repositories/knowledge.repository.ts:331-352` currently demotes all active `knowledge_doc_versions` and `knowledge_chunks` matching `(domain, topic)` to `'superseded'`. At 42 docs across 12 topics, upserting one doc would silently wipe sibling docs in the same `(domain, topic)`.
     - **Options**:
       - *Option A (Recommended)*: Scope version superseding by `docId` (`eq(knowledgeDocVersions.docId, versionMeta.docId)`) and demote `knowledgeChunks` by the superseded `versionId`s.
       - *Option B*: Create 30 new `(domain, topic)` pairs so each doc has a unique `(domain, topic)`. Rejected — violates the constraint to use existing topics only.
     - **Tradeoffs**: Option A preserves sibling docs in the same `(domain, topic)` retrieval bucket with zero schema changes; shifts `topic` semantics from "one doc per topic" to "retrieval bucket containing N docs" while keeping specialist-to-topic scope 1:1.
     - **Required Regression Test**:
       `upsertKnowledgeVersion(docB)` when `docA` and `docB` share `(domain='orders', topic='returns')` -> assert `docA`'s active version remains `status='active'` and only `docB`'s prior versions are demoted to `'superseded'`.
     - **Approval gate**: Awaiting explicit owner approval (`APPROVED: OD-37a`) before 37c implementation.

   - **OD-37b [RESOLVED 2026-11-25] `knowledge_chunks.chunk_key` Column & Partial Unique Index**:
     - **Problem**: `knowledge_chunks` currently has `id` (random `uuid`) with no deterministic positional key or unique constraint to support idempotent `ON CONFLICT DO UPDATE` across re-ingests.
     - **Options**:
       - *Option A (Rejected)*: Deterministic UUIDv5 on `id`. Hides ID-formation contract and breaks cleanly across version bumps (`v1.0.0 -> v1.0.1`).
       - *Option B (Recommended)*: Add `chunk_key text NOT NULL` (zero-padded 2-digit section position `'01'`, `'02'`, ...) to `knowledge_chunks` in `server/src/persistence/db/schema.ts` with a partial unique index `knowledge_chunks_version_chunk_key_active_unique ON knowledge_chunks (version_id, chunk_key) WHERE status = 'active'`.
     - **Migration**:
       1. `ALTER TABLE knowledge_chunks ADD COLUMN chunk_key text NOT NULL DEFAULT '';`
       2. `UPDATE knowledge_chunks SET chunk_key = chunk_index::text WHERE chunk_key = '';`
       3. `ALTER TABLE knowledge_chunks ALTER COLUMN chunk_key DROP DEFAULT;`
       4. `CREATE UNIQUE INDEX knowledge_chunks_version_chunk_key_active_unique ON knowledge_chunks (version_id, chunk_key) WHERE status = 'active';`
     - **Tradeoffs**: One small Drizzle migration (`db:generate` + `db:migrate`); preserves `search_vector` `GENERATED ALWAYS` column; allows historical `superseded` rows to coexist with `active` rows at the same `(version_id, chunk_key)`; plain SQL debuggability in `psql`.
     - **Required Tests & Guards**:
       - Same-version content-hash guard in ingest: if `existing.version === incoming.version && existing.content_hash !== incoming.content_hash`, throw/HALT.
       - Coexistence test: `INSERT active (v1, '01')` -> `UPDATE status='superseded'` -> `INSERT active (v1, '01')` succeeds.
     - **Approval gate**: Do not modify `schema.ts` or generate/run migration until owner explicitly approves OD-37b (`APPROVED: OD-37b`).

   - **OD-37c [RESOLVED 2026-11-25] Topic Naming Convention**:
     Use underscore naming (`account_security`, `data_deletion`) matching existing frontmatter and `specialist-scope.ts`.

38. [RESOLVED-ACCEPTED 2026-12-02, Phase 40-C.5] **OD-38: PDF-Parser Heading Heuristic False-Positives on Short Numeric Sentences**:
    - **Problem**: `pdf-parser.ts` heading-detection heuristics false-positive on short sentences starting with a number at a PDF line wrap.
    - **Symptom**: `orders-exchanges-instant-swap.pdf` split into 16 chunks when its markdown source had 15 sections, producing a 245-char chunk (`08`) and a corrupted `sectionPath` starting with `12.95 dollars...`.
    - **Mitigation (Phase 37)**: Mitigated in Phase 37c.2 by normalizing `"12.95 dollars"` to `"$12.95"` in `orders-exchanges-instant-swap.md`.
    - **Disposition (Phase 40-C.5)**: Accepted as documented technical debt — mitigated by Phase 37c.2 normalization with no recurrence in the 42-doc corpus; root fix deferred unless a fresh corpus reveals recurrence. Not blocking any phase.

39. [RESOLVED 2026-11-27] **OD-39: Multi-Topic Specialist Knowledge Scope Expansion (`specialist-scope.ts`)**:
    - **Problem**: `SPECIALIST_KNOWLEDGE_SCOPE` in `server/src/knowledge/specialist-scope.ts` currently maps each specialist to a single `{ domain, topic }`, leaving 7 of the 12 corpus topics (`orders/exchanges`, `orders/cancellations`, `payments/disputes`, `payments/methods`, `account/privacy`, `account/data_deletion`, `account/notifications` — 25 of 42 docs) unreachable at runtime.
    - **Options**:
      - *Option A (Recommended)*: Expand `KnowledgeScope` from `{ domain: KnowledgeDomain; topic: string }` to `{ domain: KnowledgeDomain; topics: readonly string[] } | null`, mapping:
        - `order_tracking`: `orders` -> `['shipping', 'cancellations']`
        - `returns`: `orders` -> `['returns', 'exchanges']`
        - `payment`: `payments` -> `['payments', 'methods']`
        - `refund`: `payments` -> `['refunds', 'disputes']`
        - `account_access`: `account` -> `['account_security', 'privacy', 'data_deletion', 'notifications']`
        - `profile`: `null`, `general_assistant`: `null` (unchanged)
      - *Option B*: Add new specialist agents for each topic (`cancellations`, `exchanges`, `disputes`, `privacy`, etc.). Rejected — violates scope (no new agents/routing changes needed when existing domain specialists already own those intents).
    - **Tradeoffs**: `retrieveKnowledge` already accepts `topics: string[]`, so Option A requires only updating `specialist-scope.ts`, `scoped-retrieval.ts` (`topics: [...scope.topics]`), and unit/boundary tests (`specialist-scope.test.ts`, `scoped-retrieval.test.ts`). No schema, router, or specialist prompt changes required.
    - **Approval gate**: Awaiting explicit owner approval (`APPROVED: OD-39`) before modifying `specialist-scope.ts`.

40. [RESOLVED-CITATION-CORRECTED 2026-12-02, Phase 40-C.5] **P4: Eval Script Measures Hybrid; Production Measures Dense**:
    - **Discovered:** 2026-11-30, during Phase 40-B.1 prerequisite P1 diagnostic.
    - **Problem:** `run-retrieval-eval.ts` calls `searchDenseScoped` AND `searchSparseScoped` in `Promise.all` (lines ~445–446), then `fuseRrf(dense, sparse, 60, 3)` (line ~463). It measures hybrid RRF, not dense-only. Production (post-40-B.0) runs `retrieveKnowledge` → dense-only. The eval's `92.77%` scoped `hit@3` was always hybrid; ablation Config A's `93.17%` is the first honest dense measurement at 516 chunks.
    - **Impact:** Gate 4 (abstention eval) as written would measure the gate over hybrid retrieval, not the production dense path the gate operates on. No immediate blocker for 40-B.1 calibration (which calls `retrieveKnowledge` directly per P2).
    - **Options for Gate 4 fix:**
      - A: Rewrite `run-retrieval-eval.ts` to call `retrieveKnowledge`.
      - B (recommended): Add `--mode dense|hybrid` flag; when `dense`, skip `searchSparseScoped` and `fuseRrf`. Mirrors `retrieveKnowledge` dispatch.
      - C: New script `run-retrieval-eval-production.ts` that calls `retrieveKnowledge`.
    - **Trigger to decide:** Before Gate 4. Not before Gate 2.





41. [RESOLVED-40-C.3 2026-12-02] **Phase 40-B.3 — Wiring-layer unit test coverage**:
    - **Discovered:** 2026-12-01, during Phase 40-B.3 code review.
    - **Problem:** The 10 unit tests in `abstention.test.ts` cover `gradeAbstention` (LLM wrapper) exhaustively, but not the gate wiring in `searchKnowledgeForSpecialist` (`scoped-retrieval.ts`). Missing: T3 (`enabled: false` bypass), T4 (empty `data` → `NO_RETRIEVAL_HITS`), T5 (below threshold → `BELOW_PRE_FILTER_THRESHOLD`), T6 (LLM called at threshold).
    - **Resolution:** Closed by Phase 40-C.3 (`server/src/knowledge/scoped-retrieval-with-gate.test.ts`, 9/9 passing, covering `T3`–`T11`).


42. [RESOLVED-42.4 2026-12-04] **Taxonomy Enforcement & Classifier Hardening**:

    Discovered during Phase 41.1 Gate 2a. The intent taxonomy in `taxonomy.ts` is not enforced; classifier outputs free-form intent strings. Specialist routing (dispatch) is unaffected because it validates on `z.enum(SPECIALIST_IDS)`.

    **Sub-items (all Phase 42):**
    - **42a** — `classifier.ts` `IntentItemSchema.intent` and `ClassificationResultSchema.intent`: `z.string().min(1)` → `z.enum(ALL_INTENTS)`.
    - **42b** — `buildClassificationPrompt`: enumerate all 23 intent labels grouped by specialist (currently only `GREETING` and `CAPABILITY_QUERY` are listed).
    - **42c** — Prompt boundary guidance: (i) return-before-refund when item not returned; (ii) duplicate-charge-is-payment-owned; (iii) clarify-vs-guess when referent ambiguous.
    - **42d** — `taxonomy.ts:97` `isGreetingMessage` regex: `\b(pay)\b` misses `payment` — fix. Root cause of routing-038 fail.
    - **42e** — `parent-graph.ts:262` OTP fast-path: change `'ACCOUNT_SECURITY'` → `'VERIFY_ACCOUNT'` to match taxonomy. (Currently an orphan intent outside `ALL_INTENTS`.)
    - **42f** — Add `CHANGE_EMAIL` intent to `account_access` OR document email-change as out-of-scope with explicit redirect. Routing-036 fail.
    - **42g** — `classifier.test.ts`: mock outputs must validate against `z.enum(ALL_INTENTS)` so drift can't reappear silently.
    - **42h** — Add a regression test that fails if `taxonomy.ts` `ALL_INTENTS` and classifier prompt intent labels diverge.

    **Resolution:** Closed in Phase 42.4 (`b319bc8`). `classifier.ts` enforces `z.enum(ALL_INTENTS)` and enumerates all 23 intents; `taxonomy.ts` `isGreetingMessage` updated; `parent-graph.ts:262` emits `'VERIFY_ACCOUNT'`; `42f` resolved as out-of-scope redirect (`general_assistant / UNSUPPORTED_REQUEST`); `classifier.test.ts` adds `42g` + `42h`. Re-run `routing-eval-v1` (40 cases): **`specialistAccuracy = 100.0%` (`40/40`)**, **`intentAccuracy = 92.5%` (`37/40`)**, `errorCount = 0`.


43. [RESOLVED-42.5 2026-12-04] **Three TOOL_NAMES Not Gated-Called by Any Specialist**:

    Discovered during Phase 41.2 Gate 1b. `TOOL_NAMES` declares 16 tools, but only 13 are invoked via `gatedExecuteTool` in specialist code:

    - `search_knowledge` — specialists call `retrieveKnowledge()` directly, bypassing the gate. This means retrieval is not subject to the ALLOWED/BLOCKED/DENIED gate contract.
    - `update_profile` — Phase 26 redesigned profile updates via a 4-step state machine and REST endpoints (`PUT /api/profile/...`). The `update_profile` tool still exists in `TOOL_NAMES` and the gate allowlist, but is not invoked by the profile specialist node.
    - `get_return_status` — `returns.ts:313` calls `get_return_by_order` instead. `get_return_status` is in TOOL_NAMES and allowlist but unused at runtime.

    **Phase 42 investigation (owner decides direction):**
    - **43a** — For `search_knowledge`: is the direct-call bypass intentional (performance) or drift? If intentional, exclude from tool-selection eval scope permanently. If drift, route through `gatedExecuteTool`.
    - **43b** — For `update_profile`: is the tool deprecated? If yes, remove from `TOOL_NAMES` and allowlist. If not, wire it into the profile specialist state machine's final step.
    - **43c** — For `get_return_status`: does it have a use case? If not, remove. If yes, identify the flow it should be called from.
    - **43d** — Consider a source-scanning test (like the identity-update boundary test in DECISIONS.md) that fails if a tool exists in TOOL_NAMES but has zero gatedExecuteTool call sites in specialist code. This is the "declaration vs reality" drift detector.

    **Resolution:** Closed in Phase 42.5. `search_knowledge` (`43a`), `update_profile` (`43b`), and `get_return_status` (`43c`) retained in `TOOL_NAMES` (preserving the locked 16-tool contract) as explicitly documented non-gated exceptions; `server/src/tools/tool-usage-boundary.test.ts` (`43d`) enforces that all 13 active tools have `>= 1` `gatedExecuteTool` call site in specialist code. `run-tool-gating-matrix.ts` verified `364/364 = 100.0%`.


44. [RESOLVED-42.1 2026-12-04] **Refund Flow Routing & Args Extraction Issues**:

    Discovered during Phase 41.2 Gate 2c. Real specialist bugs (unrelated to test data contamination):

    - **44a** — Case 010: "issue a refund of $49.99 for payment X and return Y" → refund specialist called `get_return_by_order` instead of `create_refund`. Query clearly identifies both paymentId and returnId but flow went through return-lookup path. Investigate refund.ts routing logic.
    - **44b** — Case 022: "process my refund for payment X" with activeWorkflow.blockedBy='VERIFICATION_FULL' → called `get_return_by_order` (LIGHT-gated) instead of attempting `create_refund` (FULL-gated, should BLOCK). Same root cause as 44a — refund flow not honoring resume workflow context.
    - **44c** — Case 030: "Refund $49.99 to payment X for return Y" → WAITING_FOR_USER_INPUT, no tools called. Amount/paymentId/returnId not extracted from query. Investigate `extractRefundIntent` or equivalent.
    - **44d** — Case 031: "Check refund status and if pending, cancel it" with `lastKnownEntities.refundId` → WAITING_FOR_USER_INPUT, no tools called. `refundId` from `lastKnownEntities` not resolved. Investigate refund.ts entity memory integration.
    - **44e** — Case 033: "Check if payment X was charged twice" with `lastKnownEntities.orderId` → payment.ts ignores lastKnownEntities.orderId and runs `extractPaymentIntent(userText)`, extracting the paymentId `33333333-...38` as orderId. `get_payment` hits NOT_FOUND → detect_duplicate_charge never runs. Same root cause as 44a/d (entity extraction overriding context).
    - **44f** — Case e2e-011: "process my refund for approved return" → refund specialist refused because order not marked delivered. Same cluster as 44a — refund flow requires delivery state not checked by create_refund contract.
    - **44g** — Case e2e-024: "check return status and issue refund" (cross-domain) → WAITING instead of COMPLETED. Cross-domain return→refund handoff doesn't complete when return is approved but refund not initiated. Same 44a cluster.

    **Resolution:** Closed in Phase 42.1 (`666109f`). Fixed `refund.ts` (`44a–d`, `44g`), `payment.ts` (`44e`), `returns.ts` (`44f`, `44g`), `tool-sel-020`, and `run-e2e-eval.ts` `008`/`009` fixtures. Re-run `tool-selection-eval-v1` (32 cases): **`overallAccuracy = 100.0%` (`32/32`)**, **`argsAccuracy = 100.0%` (`6/6`)**, **`forbiddenPassRate = 100.0%`**, `errorCount = 0`.


45. [RESOLVED-42.2 2026-12-04] **Premature Commitment Before Verification Block**:

    Discovered during Phase 41.5 Gate 2e. Case e2e-007: "create return for order X" with `identity.status='LIGHTLY_VERIFIED'` → specialist (returns) claimed it would generate a prepaid shipping label **before** the identity verification gate fires. The gate eventually blocks `create_return` correctly (blocked=1), but the customer-facing message promises a label that never materializes.

    - **45a** — Investigate returns.ts: does the RAG-grounded response text promise actions (label generation, refund processing) before checking `activeWorkflow.blockedBy`?
    - **45b** — If so, the response text should be generated **after** gate evaluation, not before.
    - **45c** — Same pattern may exist in refund.ts, profile.ts (premature commitment in block flow).
    - **45d** — Case e2e-010: UNVERIFIED payment query → payment specialist responded "I can help you view the payment details... Let me look up that information for you right away" instead of prompting identity verification. Same pattern as 45a–c (premature commitment before gate fires).

    **Resolution:** Closed in Phase 42.2 (`2804d8e`). Audited `returns.ts`, `payment.ts`, `refund.ts`, `profile.ts` (all invoke `createBlockedResponse` post-gate); hardened `general-assistant.ts` Instruction #6 against tool/lookup/label promises (`general-assistant.test.ts`, `payment.test.ts` `45d`).


46. [RESOLVED-42.3/42.4 2026-12-04] **Layaway Policy Query Misrouted to Payment Lookup**:

    Case e2e-020: "Do you offer a layaway payment plan for orders over $200?" → routed to `payment` specialist, which asked for an order ID instead of acknowledging the layaway question. Customer received a response that ignored the actual question.

    **Context:** Phase 40-C.4 confirmed layaway is a `LEGITIMATE_HARD_NEGATIVE` — no layaway chunk exists in the corpus. The abstention gate correctly declines to provide policy. But the specialist asked for an order ID instead of explaining "I don't have that information."

    - **46a** — Should router classify "do you offer layaway" as `general_assistant / UNSUPPORTED_REQUEST` rather than `payment / PAYMENT_INQUIRY`? (Layaway is not a payment method in our corpus; it's an out-of-scope policy question.)
    - **46b** — Should payment specialist detect policy-only queries (no specific orderId/paymentId in query, no lastKnownEntities) and skip `get_payment`, instead returning an "I don't have that info, can I help with X/Y/Z" response?
    - **46c** — Should the Phase 40 abstention gate fire on this query and surface a clean "no grounded knowledge" response via the specialist? Verify the gate's integration with payment specialist's RAG path.
    - **46d** — Case e2e-006 has similar-but-different over-claim: "24-hour SLA" was stated but not grounded in the pass criteria scope. Audit specialist response generation for unverified promises.

    **Resolution:** Closed in Phase 42.3 (`8bdf10d`) + Phase 42.4 (`b319bc8`). Added `isPaymentPolicyQuery` + `searchKnowledgeForSpecialist('payment', ...)` abstention path in `payment.ts` (`46b`/`46c`), tightened `returns.ts` response grounding (`46d`), and routed non-standard payment policies (`layaway`, `financing`, `bitcoin`, `crypto`) to `general_assistant / UNSUPPORTED_REQUEST` (`46a`) with abstention-safe Instruction #4. `e2e-020` and `e2e-025`..`027` all PASS.


47. [PARTIALLY-RESOLVED 2026-12-05, Phase 42 post-fix] **Classifier Fallback Resilience Under API 503**:

    Phase 42 post-fix verification (27/27 = 100% on 41.5 e2e with Fix A + Fix B) demonstrated that adding 503 retry to `client.ts` (Fix A) resolves the practical 503→fallback path at scale. Initial scope of 47a/47b is now parked.

    - **47a [PARKED] — Fallback target investigation:** Fix A resolved the practical need. Reopen only if 43.2 (24h measurement) shows post-retry classifier unavailability rate >1%.
    - **47b [PARKED] — Circuit breaker design:** Same threshold as 47a. No circuit breaker in place at 100% verification — proven unnecessary at tested scale.
    - **47c [DEFERRED-ARMED 2026-12-05]** — 24h production measurement not achievable at Phase 43 time due to no real customer traffic (fictional company / portfolio deployment; observed <100 queries/24h threshold from plan Risk 1). Instrumentation is already present: `parent-graph.ts` emits `decisionType: 'FALLBACK'` on classifier unavailability.

      **Armed trigger — reopen 47a/47b when ANY of:**
      (a) Production traffic exceeds 500 classifier-routed queries/day for 7 consecutive days
      (b) FALLBACK decision_type rate exceeds 1% over any 7-day window
      (c) A customer-facing failure is reported that traces to classifier 503 → general_assistant fallback

      **Query to execute when triggered:**
      ```sql
      SELECT
        COUNT(*) FILTER (WHERE decision_type = 'FALLBACK')::float / NULLIF(COUNT(*), 0) AS fallback_rate,
        COUNT(*) AS total_classifier_turns,
        MIN(created_at) AS window_start,
        MAX(created_at) AS window_end
      FROM routing_decisions
      WHERE created_at > NOW() - INTERVAL '7 days'
        AND decision_type IS NOT NULL;
      ```

      **Decision rule on execution:**
      - `fallback_rate > 0.01` → reopen 47a/47b with data from this query as the design brief
      - `fallback_rate ≤ 0.01` → close 47a/47b permanently, archive item 47

      **Why deferred, not closed:** The 27/27 = 100% e2e verification with Fix A + Fix B proves the contamination path resolves at tested scale. Production measurement would confirm at scale beyond the eval suite, but no production traffic exists to measure. The armed trigger ensures the measurement happens when data becomes available, without requiring ongoing attention.
    - **47d [RESOLVED-43.1 2026-12-05] — 41.5 acceptance bar refinement:** Updated `eval/e2e-rubric-v1.md` §4 to distinguish real failures (post-retry behavioral/routing/disqualifier defects) from transient API/quota contamination (`429`/`503` pre-retry-exhaustion, `-CONTAMINATED-*` artifacts).

    **Gate:** Owner approval required to reopen 47a or 47b.


48. [OPEN 2026-12-05, post-Phase-43 diagnostic] **TEST_DATABASE_URL Corpus Divergence & Corruption**:

    Discovered during post-Phase-43 groundedness verification. `retrievalPool` (`DATABASE_URL_RETRIEVAL` — production unpooled endpoint) and `TEST_DATABASE_URL` (test branch) are on divergent corpus states:

    - **retrievalPool:** 50 `orders/returns` chunks at v2.0.1, complete and correct
    - **TEST_DATABASE_URL:** 5 `orders/returns` chunks at v2.0.0, containing corrupted chunk [03] `Return Shipping Costs` — text reads "50 for each subsequent item in the shipment." instead of "The standardized cost for return shipping is established at $6.95 for the first item, plus an additional $2.50 for each subsequent item in the shipment." This is Phase 37 Bug 3 (decimal-split chunker) corruption that was fixed in Phase 37c.2 for retrievalPool but never re-ingested into TEST_DATABASE_URL.

    **Impact:**
    - Zero customer impact: production queries hit `retrievalPool` which has clean v2.0.1 data.
    - Measurement gap: e2e/tool-selection evals write operational data to TEST_DB but read retrieval from `retrievalPool` via `retrieveKnowledge()` — the split-brain means tests validate production retrieval against production corpus, but any future ingestion change would silently break tests.
    - The runner's `DATABASE_URL = TEST_DATABASE_URL` safety guard does not cover `DATABASE_URL_RETRIEVAL`.

    **Sub-items:**
    - **48a** — Re-ingest the current 42-doc corpus into TEST_DATABASE_URL via `npm run knowledge:ingest` (per DEPLOYMENT.md ingestion process) to restore parity with production. Verify TEST_DB post-ingest has 50+ orders/returns chunks at v2.0.1 with correct text.
    - **48b** — Add a runner precondition check: if `DATABASE_URL_RETRIEVAL` does not point at `TEST_DATABASE_URL` (or a test-scoped retrieval endpoint), warn loudly at script startup. This surfaces the split-brain to future operators.
    - **48c** — Consider whether `retrievalPool` should be configurable per environment: for tests, use a test-scoped retrieval pool; for production, use the production unpooled endpoint. Current design assumes they're always the same.
    - **48d** — Add a corpus-integrity CI check: for each active knowledge chunk in production, assert that a corresponding chunk exists in TEST_DB with matching content (or document allowed divergence).

    **Gate:** Owner approval required before re-ingesting TEST_DB or changing retrieval pool wiring.
