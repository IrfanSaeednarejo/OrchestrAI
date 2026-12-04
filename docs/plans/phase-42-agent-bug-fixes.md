# Phase 42 — Agent Bug Fixes & Hardening — PLAN (status: DRAFT)

## 1. Goal and How It Fits the Architecture
Phase 42 remediates the **27 open sub-items** (`OPEN-DECISIONS.md` items `42`–`46`) uncovered during Phase 41's measurement-only evaluation across routing (`41.1`), tool selection (`41.2`), tool gating (`41.3`), checkpoint/resume (`41.4`), and end-to-end task success (`41.5`). Fixing these defects resolves all 4 customer-facing E2E failures (`e2e-010`, `e2e-011`, `e2e-020`, `e2e-024`) and all 5 real tool-selection specialist bugs (`010`, `022`, `030`, `031`, `033`), enforces the locked intent taxonomy in `classifier.ts`, and reconciles dormant declarations in `TOOL_NAMES` — without altering the locked RAG threshold (`MIN_SIMILARITY = 0.60`), dense-only retrieval default, or Phase 40-B/C abstention gate.

## 2. Dependencies Satisfied / Missing
- **Satisfied (`STATUS.md`, `ROADMAP.md`, git tags):**
  - Phase 40-A (`phase-40a-done`), 40-B (`phase-40b-done`), 40-C (`phase-40c-done`) complete.
  - Phase 41 (`phase-41-done`, commit `747321c`) complete with valid baselines:
    - `41.1` Routing: `87.2%` specialist accuracy (`34/39`), `25.6%` intent accuracy (`10/39`, invalid due to taxonomy drift).
    - `41.2` Tool Selection: `81.3%` overall accuracy (`26/32`), `100%` forbidden-pass (`32/32`).
    - `41.3` Tool Gating Matrix: `364/364 = 100%`.
    - `41.4` Checkpoint/Resume: `3/3 = 100%`.
    - `41.5` End-to-End: `83.3%` pass rate (`20/24`), `100%` judge-human agreement (`10/10`).
- **Missing / Gates:**
  - Owner approval of this Phase 42 Plan (Gate 1) before any source or test edit.
  - Per-sub-phase Gate 1 design/policy decisions (notably `42f` email-change intent vs redirect, `43a`–`43c` dormant tool disposition, and `46a`–`46c` layaway routing vs specialist abstention).

## 3. Scope IN / Scope OUT (What Phase 42 Is NOT)
### Scope IN
- Resolving all **27 sub-items** across `OPEN-DECISIONS.md` items `42a–h`, `43a–d`, `44a–g`, `45a–d`, `46a–d`.
- Unit, boundary, and integration tests covering each fix, plus re-running Phase 41 evaluation suites (`41.1`, `41.2`, `41.3` if `permissions.ts`/`TOOL_NAMES` changes, `41.5`) as acceptance verification.

### Scope OUT (Explicit "What Phase 42 Is NOT")
- **NOT** reopening Phase 40-B/C abstention gate logic or thresholds (frozen).
- **NOT** modifying locked decisions in `docs/DECISIONS.md` (Principles, State/Persistence, Tools, Access Control, Knowledge/RAG, Agents, Router, Specialists).
- **NOT** touching protected files (`persistence/db/client.ts`, `persistence/db/schema.ts`, `persistence/checkpointer/{client,setup}.ts`, `state/conversation-state.ts`, `routing/events.ts`, `services/conversation-lifecycle.service.ts`) without explicit owner approval via `OPEN-DECISIONS.md`.
- **NOT** re-running the relabel pipeline (`eval/knowledge-golden-dataset.v3.json` / `40-A`).
- **NOT** re-enabling hybrid RRF (`RETRIEVAL_HYBRID_ENABLED` remains `false`).
- **NOT** adding new specialists (the 7-agent architecture — 6 domain specialists + `general_assistant` — is locked).
- **NOT** changing `MIN_SIMILARITY` (locked at `0.60`).

## 4. Open Decisions & Sub-Item Clustering

### 4.1 — Clustering of the 27 Sub-Items (Refined 5-Cluster Model)
The 5-cluster grouping is **sound and retained**, with two explicit cross-cluster couplings documented so fixes don't collide:

| Sub-Phase | Cluster | Items (27) | Primary Files Touched | Customer Impact | Cross-Cluster Coupling |
|---|---|---|---|---|---|
| **42.1** | **A — Refund / Payment Flow & Entity Extraction** | `44a–g` (7) | `refund.ts`, `payment.ts`, `returns.ts` (handoff check) | **HIGH** — resolves `e2e-011`, `e2e-024`, and 41.2 cases `010`, `022`, `030`, `031`, `033` | Touches `refund.ts` & `payment.ts` (shared with B & C) |
| **42.2** | **B — Premature Commitment Before Verification Block** | `45a–d` (4) | `returns.ts`, `payment.ts`, `refund.ts`, `profile.ts` | **HIGH** — resolves `e2e-010` and `e2e-007` premature-promise pattern | Touches `payment.ts`/`refund.ts` after A stabilizes their control flow |
| **42.3** | **C — Abstention Integration & Ungrounded Claims** | `46a–d` (4) | `payment.ts`, `scoped-retrieval.ts` (check only), specialist response prompts, optionally `classifier.ts` (`46a`) | **HIGH** — resolves `e2e-020` and `e2e-006` unverified SLA claim | `46a` touches `classifier.ts` (shared with D); `46d` shares response-grounding discipline with B |
| **42.4** | **D — Taxonomy Enforcement & Classifier Hardening** | `42a–h` (8) | `classifier.ts`, `taxonomy.ts`, `parent-graph.ts` (`:262`), `classifier.test.ts` | **LOW (runtime)** / **HIGH (eval validity)** — fixes 41.1 `25.6%` invalid intent accuracy | Consolidates `42c` + `46a` prompt boundary edits into one classifier pass |
| **42.5** | **E — Dormant Tools Reconciliation** | `43a–d` (4) | `permissions.ts`, `tools/names.ts` (or `profile.ts`/`returns.ts`), new boundary test | **LOW** — architectural hygiene & declaration-vs-reality drift test | Any `permissions.ts` / `TOOL_NAMES` change requires regenerating/re-running `41.3` gating matrix |

**Why keep A, B, C separate instead of merging into one mega-sub-phase?**
Although A, B, and C all touch `payment.ts` and `refund.ts`, merging 15 items (`44a–g`, `45a–d`, `46a–d`) into a single PR mixes three distinct failure modes (entity/tool routing, gate-ordering of response generation, and abstention/policy-query handling), making regression diagnosis and rollback noisy. Executing **A → B → C** sequentially on separate small commits preserves clean blast-radius isolation while still keeping `payment.ts` / `refund.ts` edits ordered without merge conflicts.

**Note on minor doc mismatch found during context read:** `OPEN-DECISIONS.md` item 44's Gate line currently says *"All four are in `refund.ts`"*, whereas `44a–g` is 7 sub-items spanning `refund.ts`, `payment.ts` (`44e`), and cross-domain return→refund handoff (`44g`).

### 4.2 — Execution Order & Realistic Duration Estimates
- **Considered alternatives:**
  1. **D first (`D → A → B → C → E`)**: Locks `ALL_INTENTS` before `46a`, avoiding a second pass on `classifier.ts`. *Tradeoff:* Delays all customer-facing E2E fixes (`e2e-010`, `e2e-011`, `e2e-020`, `e2e-024`) behind 8 measurement/taxonomy items.
  2. **A+B+C merged (`ABC → D → E`)**: Fewer repeated runs of `41.2`/`41.5`. *Tradeoff:* Large diff across 4 specialists; hard to isolate which fix caused a regression.
  3. **A → B → C → D → E (Recommended)**: Fixes the highest customer-impact bugs first (`42.1`–`42.3`), keeps each sub-phase focused and independently verifiable/revertible, and defers `46a` classifier-level routing (if needed beyond `46b`/`46c` in `payment.ts`) to `42.4` alongside `42c`.
- **Realistic Duration Estimates (calibrated at 1.5–2× initial estimates per Phase 41 experience):**
  - `42.1` (Cluster A — `44a–g`): **1.5–2 days** (7 bugs across `refund.ts`, `payment.ts`, cross-domain handoff + `41.2` re-run).
  - `42.2` (Cluster B — `45a–d`): **1 day** (audit 4 specialists, move response generation post-gate + unit tests).
  - `42.3` (Cluster C — `46a–d`): **1–1.5 days** (policy-only detection in `payment.ts`, abstention wiring check, unverified-promise audit + `41.5` re-run).
  - `42.4` (Cluster D — `42a–h`): **1–1.5 days** (enum enforcement, 23-intent prompt, `isGreetingMessage` regex, `parent-graph.ts:262`, `42f` decision + `41.1` re-run).
  - `42.5` (Cluster E — `43a–d`): **0.5–1 day** (owner disposition on 3 tools, source-scanning boundary test, `41.3` matrix re-run if needed).
  - **Total:** **5–7 days** end-to-end including Gate 1/Gate 2 reviews and live Gemini eval runs.

### 4.3 — Design Decisions Requiring Owner Approval at Sub-Phase Gate 1
These decisions are required at the Gate 1 of their respective sub-phase, not at Phase 42 Gate 1. 42.1 does not require decisions on 42f/43/46.

1. **`42f` (`CHANGE_EMAIL`)**: Add `CHANGE_EMAIL` to `account_access` in `taxonomy.ts`, OR keep email-change out-of-scope with an explicit redirect to `general_assistant` / human support. *(Recommended: out-of-scope redirect unless an email-change tool/workflow exists, since `update_profile` is locked to `name` and `defaultAddress` in `DECISIONS.md`.)*
2. **`43a`–`43c` (Dormant tools)**:
   - `43a` (`search_knowledge`): Keep direct `retrieveKnowledge()` call (intentional bypass) and permanently exclude from `TOOL_NAMES` gated-eval scope, OR route through `gatedExecuteTool`. *(Recommended: keep intentional bypass; `search_knowledge` is RAG, not an operational side-effecting tool.)*
   - `43b` (`update_profile`): Deprecate and remove from `TOOL_NAMES` + `permissions.ts` (Phase 26 replaced it with REST endpoints), OR wire into `profile.ts`. *(Recommended: deprecate/remove if unused by design.)*
   - `43c` (`get_return_status`): Remove from `TOOL_NAMES` + `permissions.ts` (since `get_return_by_order` covers it), OR wire to a return-ID lookup flow.
3. **`46a` vs `46b`/`46c` (Layaway policy query)**: Handle primarily in `payment.ts` (`46b` policy-only query detection + `46c` abstention gate surface) vs also adding router guidance (`46a` → `general_assistant / UNSUPPORTED_REQUEST`). *(Recommended: both — `46b`/`46c` makes `payment.ts` safe regardless of router, and `46a` improves router precision.)*

## 5. Steps & Per-Sub-Phase Gates

Each sub-phase follows **Gate 1 (Design Approval) → Implementation + Unit/Integration Tests → Gate 2 (Measurement + Revert Check)**:

1. **Step 1 — Sub-Phase 42.1 (Cluster A: `44a–g`, Refund/Payment Flow & Entity Extraction)**
   - **Files:** `server/src/agents/specialists/refund/refund.ts`, `server/src/agents/specialists/payment/payment.ts`, specialist unit/integration tests.
   - **Protected files:** None.
   - **Gate 1:** Approve `refund.ts` routing precedence (`resumeContext` / explicit `paymentId+returnId` → `create_refund` before `get_return_by_order`; remove invalid order-delivery check on approved returns per `DECISIONS.md`; preserve `lastKnownEntities` over false extraction).
   - **Gate 2:** Unit tests + `npm run typecheck` + `npm test` + re-run `41.2` (`run-tool-selection-eval.ts`).
   - **Revert criteria:** `forbiddenPassRate < 100%` (any regression from `100%`), `errorCount > 0`, or `41.2` overall accuracy drops below `81.3%`.

2. **Step 2 — Sub-Phase 42.2 (Cluster B: `45a–d`, Premature Commitment Before Gate)**
   - **Files:** `server/src/agents/specialists/returns/returns.ts`, `server/src/agents/specialists/payment/payment.ts`, `server/src/agents/specialists/refund/refund.ts`, `server/src/agents/specialists/profile/profile.ts`, unit tests.
   - **Protected files:** None.
   - **Gate 1:** Approve post-gate response-generation ordering across all 4 specialists so blocked requests never emit pre-gate fulfillment promises.
   - **Gate 2:** Unit tests + `npm run typecheck` + `npm test` + targeted E2E check on `e2e-007` and `e2e-010`.
   - **Revert criteria:** Any Pattern C verification resume test breaks, `activeWorkflow.blockedBy` stops firing (`BLOCKED` regresses), or `e2e-007`/`e2e-010` still emit pre-verification promises.

3. **Step 3 — Sub-Phase 42.3 (Cluster C: `46a–d`, Abstention Integration & Ungrounded Claims)**
   - **Files:** `server/src/agents/specialists/payment/payment.ts`, specialist prompt/response templates (`returns.ts` for `46d`), `classifier.ts` (if `46a` approved here), unit tests.
   - **Protected files:** None.
   - **Gate 1:** Approve policy-only detection rule in `payment.ts` (`46b`), abstention gate surface (`46c`), and grounded-claim audit (`46d`).
   - **Gate 2:** `npm run typecheck` + `npm test` + full re-run of `41.5` (`run-e2e-eval.ts`).
   - **Revert criteria:** `41.5` pass rate drops below `83.3%`, any new automatic disqualifier triggers, or `errorCount > 0`.

4. **Step 4 — Sub-Phase 42.4 (Cluster D: `42a–h`, Taxonomy Enforcement & Classifier Hardening)**
   - **Files:** `server/src/routing/classifier/classifier.ts`, `server/src/routing/classifier/taxonomy.ts`, `server/src/graphs/parent/parent-graph.ts` (line 262 only — non-protected, verify with owner), `classifier.test.ts`, new taxonomy-drift regression test.
   - **Protected files:** None (`parent-graph.ts` is not in the protected list, though line 262 change will be explicitly reviewed at Gate 1).
   - **Gate 1:** Approve `42f` disposition and exact 23-intent prompt + boundary rules (`42c` + `46a`).
   - **Gate 2:** `npm run typecheck` + `npm test` + full re-run of `41.1` (`run-routing-eval.ts`).
   - **Revert criteria:** Specialist accuracy regresses below `87.2%` OR intent accuracy fails to reach `>= 90%`.

5. **Step 5 — Sub-Phase 42.5 (Cluster E: `43a–d`, Dormant Tools Reconciliation)**
   - **Files:** `server/src/tools/permissions.ts`, tool declarations / specialist call sites per owner Gate 1 decision, new boundary test (`TOOL_NAMES` vs `gatedExecuteTool`), and `eval/tool-gating-matrix-v1.json` (only if `permissions.ts`/`TOOL_NAMES` changes).
   - **Protected files:** None.
   - **Gate 1:** Owner decides `43a` (`search_knowledge`), `43b` (`update_profile`), `43c` (`get_return_status`).
   - **Gate 2:** `npm run typecheck` + `npm test` + boundary test + re-run `41.3` (`run-tool-gating-matrix.ts`, must be `100%`).
   - **Revert criteria:** `41.3` gating matrix `< 100%` or any existing tool/gate test fails.

## 6. Functional Requirements
- Every specialist honors `activeWorkflow.blockedBy`, `activeWorkflow.resumeContext`, and `lastKnownEntities` without overwriting valid state with spurious regex/LLM extractions.
- Refund flow never rejects an approved return on order-delivery status (`44f`).
- Blocked requests never generate customer-facing fulfillment promises before gate evaluation (`45a–d`).
- Policy-only queries with no grounded retrieval surface a clean abstention response rather than demanding an `orderId` (`46a–c`).
- Classifier outputs strictly validate against `z.enum(ALL_INTENTS)` (`42a–h`).

## 7. Non-Functional Requirements
- **Consistency:** Preserve all `ConversationState` invariants, `identity-update.ts` boundary, and `ToolResult` no-throw contracts.
- **Latency:** No extra LLM calls introduced per turn on happy paths.
- **Observability:** Existing `routing_history`, `agent_executions`, and `tool_executions` logging preserved.
- **Testability:** Vitest unit/boundary tests remain 100% offline-safe (mocked `@google/genai` and embeddings). Live evals run against `TEST_DATABASE_URL` with 4200ms pacing.

## 8. Phase 42 Acceptance Criteria (Recommended Bar)
Phase 42 is **COMPLETE** when **all** of the following pass after final edits:
1. **Backlog closure:** All **27 sub-items** (`42a–h`, `43a–d`, `44a–g`, `45a–d`, `46a–d`) are closed and documented in `OPEN-DECISIONS.md` + `DECISIONS.md`.
2. **Test suite:** `npm run lint`, `npm run typecheck`, and `npm test` pass with `0` failures and test count `>=` Phase 41 baseline (`799` server passing, `150` client passing).
3. **41.1 Routing Eval (`run-routing-eval.ts`):** Intent accuracy **`>= 90.0%`** (up from `25.6%` invalid) AND specialist accuracy **`>= 87.2%`** (no regression), `errorCount = 0`.
   - Intent accuracy is only meaningful after 42.4 (taxonomy enforcement). At 42.1–42.3 Gate 2, intent accuracy is reported as `"pending 42.4 — measurement invalid until z.enum enforced"` and is NOT a revert criterion. Specialist accuracy `>= 87.2%` IS a revert criterion at every Gate 2.
4. **41.2 Tool Selection Eval (`run-tool-selection-eval.ts`):** `>= 96.9%` (`>= 31/32`) overall accuracy, `100%` forbidden-pass, `errorCount = 0`.
   - `tool-sel-020` is fixed as part of 42.1 dataset prep: target `32/32 = 100%`.
   - Cases `010`, `022`, `030`, `031`, `033` are cluster A bugs (`44a–e`). After 42.1: target `30–32/32`.
   - Hard floor: must not regress below `81.3%` (Phase 41.2 baseline).
5. **41.3 Tool Gating Matrix (`run-tool-gating-matrix.ts`):** **`100%`** across all active specialist × tool × identity cells.
6. **41.5 End-to-End Eval (`run-e2e-eval.ts`):** Pass rate **`>= 95.0%`** (`>= 23/24`, with `e2e-010`, `e2e-011`, `e2e-020`, `e2e-024` all passing), `0` automatic disqualifiers, `errorCount = 0`.

## 9. Risks & Stop Conditions
- **Risk 1 (Cross-item regression in `refund.ts` / `payment.ts`):** Fixing `44a–g` could regress existing `positive` (`10/10`) or `forbiddenPassRate` (`100%`). *Stop condition:* Halt immediately if `forbiddenPassRate < 100%` or any previously passing `41.2`/`41.5` case flips to `FAIL`.
- **Risk 2 (Gemini API 429/503 instability during evals):** Live evals depend on `gemini-2.5-flash` / `gemini-3.5-flash-lite`. *Stop condition:* If `errorCount > 0` after 3 retries, preserve `-CONTAMINATED` output and halt rather than guessing scores.
- **Risk 3 (Unplanned protected-file or schema change):** *Stop condition:* Halt and propose via `OPEN-DECISIONS.md` before touching any protected file.

## 10. Docs to Update on Phase 42 Closeout
- `docs/STATUS.md`
- `docs/DECISIONS.md`
- `docs/ROADMAP.md` (tick `[x] 42`)
- `docs/OPEN-DECISIONS.md` (mark items `42`–`46` `[RESOLVED-42.*]`)

STOP here and request Gate 1 approval.
