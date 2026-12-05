# ROADMAP (19 phases). Tick boxes only when signed off.

- [x] 1 Project Foundation & Setup — repo, Docker (Postgres+pgvector, Redis), typed config, Drizzle, Vitest.
- [x] 2 Core Domain Data Model & Persistence — domain, conversation and orchestration tables, repositories, seed.
- [x] 3 Conversation & Agent State Architecture — ConversationState (= the checkpoint type), PostgresSaver, lifecycle service, event logging.
- [x] 4 Deterministic Tool Layer — 15 tools + executeTool wrapper, Redis verification flow. (search_knowledge in Phase 5 makes 16.)
- [x] 5 Knowledge Layer & RAG — knowledge_documents (pgvector 768), 5 policy docs, retrieval, search_knowledge.
- [x] 6 Access Control / Verification Gate — gate, allowlists, Pattern C builder, identity boundary, knowledge scope, Step 6a proof graph, Step 6b close-out.
- [x] 7 Agent Foundation — LLM-call/tool-call/decision-handoff node patterns (tools via the gate), LLM client wrapper, prompt template loader
      (Identity/Objective/Scope/Phased-Workflow/Guidelines), HandoffRequest type (sourceAgent, handoffReason, detectedIntent, recommendedDomain,
      relevantContext, attemptedActions, confidence), subgraph test harness. Needs: 4, 5, 6. Must first resolve OPEN-DECISIONS #3 (LLM).
- [x] 8 Meta Orchestrator & Stateful Router (skeleton) — Command(goto) routing, router reads full state, handoffCount/visitedAgents with configurable maxima,
      Command.PARENT handling, stub specialists. Needs: 3, 7. Resolves OPEN-DECISIONS #2/#4/#5/#6 as needed.
- [x] 9 Orders Specialists — Order Tracking, Returns (replace stubs, register in agent registry). Needs: 8, 5, 6.
- [x] 10 Payments Specialists — Payment, Refund; first real Pattern B re-route (duplicate charge -> REFUND_ACTION_REQUIRED handoff). Needs: 9.
- [x] 11 Account Specialists — Profile; two-mode Account Access (login recovery; subworkflow-resume with returnTo). Password reset never mutates identity.status. Needs: 10.
- [x] 12 Cross-Domain Integration Validation — all 14 scenarios live on real specialists; confirm Patterns A/B/C. Needs: 9, 10, 11.
- [x] 13 Failure Handling & Loop Prevention — loop -> fallback/escalate; tool failure -> retry once -> escalate; max handoffs -> escalate; ESCALATED terminal state. Needs: 12.
- [x] 14 Observability & Tracing — LangSmith; conversation/graph/agent/tool/routing levels; metadata. Needs: 13.
- [x] 15 Evaluation Framework — expand 14 -> 30-50 scenarios; binary evaluators (ROUTING_CORRECT, HANDOFF_CORRECT, SPECIALIST_SCOPE_CORRECT,
      TOOL_SELECTION_CORRECT, STATE_PRESERVED, KNOWLEDGE_GROUNDED, WORKFLOW_COMPLETED, RESOLUTION_CORRECT); multi-turn thread evaluation;
      recalibrate MIN_SIMILARITY. Needs: 14.
- [x] 16 Backend API Layer — resolve backend framework (Express.js REST API with CORS, Zod, custom AppError); start/send/history/trace endpoints (JSON + SSE streaming). Needs: 15.
- [x] 17 Frontend: Customer Chat (Next.js). Needs: 16.
- [x] 18 Frontend: Platform/Ops UI — conversation explorer, execution timeline, routing/handoff visualization, tool history, trace viewer, eval results. Needs: 16, 15.
- [x] 19 Testing, Hardening & Deployment — edge cases, README/architecture docs, local-run guide. Needs: 17, 18.
- [x] 20 Conversational Routing & Chat State Isolation — Option B conversational supervisor greeting, capability triage, client session disassociation and 403 leakage prevention. Needs: 19.
- [x] 21 Real User Accounts, Authentication & Storefront Integration — database password hashing (`crypto.scrypt`), HMAC-SHA256 session tokens, auth REST endpoints (register/login/logout/me), storefront endpoints (catalog & order placement), frontend auth & storefront modals, and live chat order tracking. Needs: 20.
- [x] 22 Mandatory User Auth & Dedicated Storefront / Orders Pages — mandatory client-side auth guard (`useRequireAuth`), dedicated full-page `/login` and `/register` routes with redirect parameters, top navigation user identity pill, user-facing sidebar demo cleanup, dedicated full-page `/store` catalog with dynamic cart & checkout receipt, dedicated `/orders` order history with live status badges and 1-click "Ask Agent About This Order", root `/` chat routing guard and `orderId` input prompt pre-fill. Needs: 21.
- [x] 23 Conversational UX, Interactive Service Menu & Order Tracking Reliability — short dynamic LLM greeting generation, interactive service option buttons (Track Order, Request Return, Request Refund, Manage Payments, Update Profile, Account Security) with SSE routing metadata transport and client rendering, order tracking continuation guard preventing unwanted re-classification on order ID collection. Needs: 22.
- [x] 24 Stabilization — session-identity propagation (LIGHTLY_VERIFIED for Bearer tokens), universal blocked-reply helper, security hardening (tenant isolation on tools), router turn-scoped handoffs, duplicate charge confirmation with `review_requests` staff review queue, intent alignment and readbacks, database idempotency unique indexes, transaction-level advisory locking against concurrent turn races, LLM/tool retry resilience, and multi-turn HTTP integration tests. Needs: 23.
- [x] 25 Conversational Routing & Memory Overhaul — dynamic router triage eliminating sticky continuation locks (guards 3b and 3c), grounded General Assistant specialist node with platform capabilities registry, additive conversation entity memory (`lastKnownEntities`) and pending task tracking (`pendingTask`), bounded transcript context injection, dynamic suggestion chips with SSE `event: activity` decoupling chat UI from internal node names, and multi-intent queueing (up to 2 intents). Needs: 24.
- [x] 26 Profile Update & Identity Verification Flow — Profile specialist-owned 4-step update state machine with zero lateral handoffs, Redis-backed atomic verification service (SHA-256 hashed codes, Lua script, 60s/15s cooldowns), dual-mounted REST endpoints (`/profile/update/request-code`, `/verify`, `/resend-code`) with conditional snapshot concurrency protection, client VerificationPrompt 7-state machine, and 23 acceptance integration tests. Needs: 25.
- [x] 29 PDF RAG Pipeline & Scale Hardening — Scale hardening (concurrency, dry-run, RSS tracking, embed counter, page_number migration), hybrid RAG retrieval, 42P01 legacy fallback guard, retry logging verification, latency budget revision (p95 <2,000ms), and production deployment reconciliation. Phase D operator-ready.
- [ ] 39+ Integration Test WAN Isolation — Region-aware test timeouts or test-side batching for `parent-graph-*.integration.test.ts` when executed in parallel from high-latency regions against remote `TEST_DATABASE_URL`.
- [x] 39+ Specialist-Scope Expansion — Map `orders/exchanges` -> `returns`, `orders/cancellations` -> `order_tracking`, `payments/disputes` -> `refund`, `payments/methods` -> `payment`, `account/privacy` / `account/data_deletion` / `account/notifications` -> `account_access` (requires OPEN-DECISIONS entry; activates 15 dormant docs).
- [x] 40-B.0 Dense-Only Retrieval Default — COMPLETE on branch `phase/40b-abstention`. `RETRIEVAL_HYBRID_ENABLED` env flag added (default `false`); `retrieveKnowledge` routes to `searchDenseScoped` by default; `searchHybridScopedCTE` preserved behind flag.
- [x] 40-B Production Abstention Gate — COMPLETE. 40-B.0 (dense-only default) shipped; 40-B.1 (calibration + audit + Gate 2) shipped; 40-B.3 (gate implementation) shipped; 40-B.5 (documentation) shipped; 40-B.4 (prompt iteration) declined. Gate 4 PASS_WITH_CAVEAT: 96.97% negative abstention, 6.83% strict false-abstention.
- [x] 40-C Abstention Gate Latency & Production Measurement — COMPLETE on branch `phase/40c-abstention-followups`. 40-C.1 Railway `us-east4` latency measured (`p50 = 466.25ms`, `p95 = 888.3ms`, `errorCount = 0`; diag route removed); 40-C.2 pre-retrieval classifier design doc recommends keeping post-retrieval gate; 40-C.3 wiring-layer unit tests (`scoped-retrieval-with-gate.test.ts`, 9/9); 40-C.4 `absent-layaway-plan` classified `LEGITIMATE_HARD_NEGATIVE`; 40-C.5 closed OPEN-DECISIONS items 38, 29d, 40, 41.
- [x] 41 Agent Evaluation — COMPLETE (measurement-only). 41.1 Routing (`87.2%` specialist accuracy, `39/39`), 41.2 Tool Selection (`81.3%` accuracy, `100%` forbidden-pass, `32/32`), 41.3 Tool Gating Matrix (`364/364 = 100%`), 41.4 Checkpoint/Resume (`3/3 = 100%`), 41.5 End-to-End (`83.3%` pass rate, `20/24`, `100%` judge-human agreement on 10-case spot-check).
- [x] 42 Agent Remediation & Hardening — COMPLETE on branch `phase/42-agent-bug-fixes` (`42.1`–`42.5`, all 27 `OPEN-DECISIONS.md` items `42`–`46` closed; 24-case E2E bar met at `95.8%`, 27-case expansion post-fix verification deferred to Phase 43 due to Free Tier 500 RPD quota).
- [x] 43 Classifier Fallback Resilience — COMPLETE on branch `phase/43-classifier-resilience` (47c deferred-armed; 47d acceptance bar refinement resolved at `017d872`; `47a/47b` parked with armed-trigger reopening criteria in `OPEN-DECISIONS.md`).


Explicitly out of core scope: parallel safety fanout (optional post-core), production alerting, Lyft-style config-driven self-serve agent registration.

NOTE: the per-phase scenario numbers previously attached to Phases 9-11 contradicted the locked scenario list in REFERENCE.md. See OPEN-DECISIONS #1.
