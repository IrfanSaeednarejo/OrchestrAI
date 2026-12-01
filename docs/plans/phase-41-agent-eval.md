# Phase 41 — Agent Evaluation — PLAN (status: DRAFT)

## 1. Goal and how it fits the architecture

Phase 41 builds and executes **Agent Evaluation** across five independent, measurable layers of the OrchestrAI specialist and orchestration stack:

1. **Routing accuracy (41.1):** Did the router/classifier select the expected specialist (and intent) for a labeled user turn?
2. **Tool selection (41.2):** Did the specialist invoke the expected tool(s) with valid arguments, and refrain from invoking tools when none should be called?
3. **Tool gating (41.3):** Did destructive and verification-gated tools enforce `ALLOWED` / `BLOCKED` / `DENIED` outcomes across `(specialist × tool × verification status)` at the graph/specialist boundary?
4. **Checkpoint/resume (41.4):** Does `PostgresSaver` preserve `ConversationState` (including `activeWorkflow`, `identity`, `routing`, and `messages`) across a simulated process restart mid-conversation?
5. **End-to-end task success (41.5):** Did the customer's problem actually get resolved, scored via an explicit LLM-as-judge rubric (`gemini-3.5-pro`, or `gemini-3.5-flash-lite` fallback if 404 — never `gemini-2.5-pro`) calibrated against a 10-case stratified human spot-check sample?

Phases 40-A, 40-B, and 40-C evaluated and locked the RAG retrieval and abstention layer. Phase 41 opens the agent-layer evaluation frontier without re-opening or modifying retrieval, abstention, the knowledge corpus, the intent taxonomy, or specialist implementations.

---

## 2. Dependencies satisfied / missing

- **Satisfied:**
  - `phase-40c-done` tagged on `main` (`c0eb747`), clean working tree.
  - Retrieval and abstention layer closed at Phase 40-C (`docs/STATUS.md`).
  - Existing evaluation infrastructure in `server/src/evaluation/` (`scenarios.ts` with 30 scenarios, `binary-evaluators.ts` with 8 evaluators, `eval-runner.ts`).
  - Existing taxonomy (`server/src/routing/classifier/taxonomy.ts`), tool permissions (`server/src/tools/permissions.ts`), gate (`server/src/tools/gate.ts`), and `PostgresSaver` checkpointer (`server/src/persistence/checkpointer/client.ts`).
- **Missing (addressed sequentially in 41.1–41.5):**
  - Systematic, unmocked/labeled evaluation datasets and layer-specific evaluators for all 5 layers (current coverage is `PARTIAL` across all 5 layers; see Section 11).

---

## 3. Scope IN / Scope OUT

### Scope IN
- Iterative dataset design and construction (small initial batches of 15–30 scenarios per layer, refined from observed failures).
- Per-layer measurement infrastructure (evaluators, runners, matrix/restart/rubric harnesses) for sub-phases **41.1 through 41.5**.
- Sequential sub-phase execution with explicit **Gate 1 (design/rubric)** and **Gate 2 (measurement)** owner reviews per sub-phase.

### Scope OUT
- Modifying retrieval, abstention, or hybrid defaults (closed at Phase 40-C).
- Changing the intent taxonomy (frozen at 23 total intents / 7 specialists: 16 domain intents across 6 domain specialists + 7 `general_assistant` intents).
- Modifying or adding specialist implementations (7 specialists are the current design).
- UI changes (`client/`).
- New infrastructure (no new DBs, queues, or observability stacks; optional LLM judge is scoped strictly to `41.5`).

---

## 4. Sub-phases and Gates (Sequential: 41.1 → 41.5)

Phase 41 is executed as five sequential sub-phases. **Each sub-phase opens with Gate 1 (design approval) and closes with Gate 2 (measurement review).** Phase 41 does not close until all 5 sub-phases close or the owner explicitly defers a sub-phase. If a 41.x measurement is below an owner-set floor (specified at that sub-phase's Gate 1), record the result and escalate to owner — do NOT remediate the system in Phase 41.

### 41.1 — Routing Accuracy (opens first; cheapest, highest diagnostic signal)
- **Why first:** Cheapest to run and isolates classifier/router behavior before downstream tool or E2E noise.
- **Design & Dataset:** Start with an initial batch of **15–30** labeled turns covering all taxonomy classes (23 intents across 7 specialists, including edge/ambiguous intents and deterministic greeting/capability guards), measure, inspect failures, and expand iteratively up to ~30–50 labeled intents.
- **Evaluator:** Compare router output (`currentAgent` / `currentIntent`) against pre-registered expected specialist/intent.
- **Gate 1a:** Dataset design approval (~15 min owner review).
- **Gate 2a:** First measurement results & failure analysis (~30 min owner review).
- **Gate 2a result (2026-12-02):** PASS_WITH_MAJOR_CAVEAT. Specialist accuracy 87.2% (34/39) — valid. Intent accuracy 25.6% (10/39) — invalid due to pre-existing classifier taxonomy drift (see OPEN-DECISIONS item 42). Specialist metric is the 41.1 baseline; intent accuracy deferred to Phase 42 post-fix.

### 41.2 — Tool Selection
- **Design & Dataset:** Initial batch of **20–30** per-scenario labeled tool-call expectations specifying expected tool(s), expected arguments, and explicit **negative cases** (no tool should be called). Covers all 16 tools in `TOOL_NAMES`. Iterate from failures.
- **Evaluator:** Add a NEW evaluator `evalToolSelectionWithArgs` in `binary-evaluators.ts` alongside the existing `evalToolSelectionCorrect`. The existing evaluator stays untouched — it records "any expected tool called" (current behavior); the new evaluator additionally validates argument key/value correctness and enforces `expectedTools: []` negative cases. Both scores are recorded for every 41.2 scenario. Prior `benchmarks/results/` entries remain comparable.
- **Gate 1b:** Dataset design approval.
- **Gate 2b:** First measurement results & failure analysis.

### 41.3 — Tool Gating
- **Design & Dataset:** Comprehensive matrix test over `(specialist × tool × verification status)` → expected outcome (`ALLOWED` / `BLOCKED` / `DENIED`), extending beyond the pure-function `evaluateGate` unit matrix (`gate.test.ts`) to verify specialist/graph-level gating across destructive tools (`create_return`, `create_refund`, `update_profile`, `start_identity_verification`, `verify_identity`) and allowlist `DENIED` paths.
- **Gate 1c:** Matrix design approval.
- **Gate 2c:** Matrix measurement results.

### 41.4 — Checkpoint/Resume
- **Design & Protocol:** Simulated process-restart tests using `PostgresSaver`: invoke parent graph to reach mid-conversation `WAITING_FOR_USER_INPUT` with non-null `activeWorkflow` (e.g., Pattern C verification block or order clarification), discard the graph/checkpointer instance, instantiate a fresh `PostgresSaver` + `buildParentGraph(checkpointer)`, resume the thread, and verify `activeWorkflow`, `identity`, `routing`, and `messages` are preserved intact.
- **Gate 1d:** Restart simulation protocol approval.
- **Gate 2d:** Measurement results.

### 41.5 — End-to-End Task Success
- **Judge model:** `gemini-3.5-pro` (pending a one-line availability probe against the production `@google/genai` key before writing the judge harness). If `gemini-3.5-pro` is 404, fall back to `gemini-3.5-flash-lite` with a tightened rubric (3–5 explicit pass/fail criteria per scenario). Record the model choice in DECISIONS.md at 41.5 Gate 1e. **Do not use `gemini-2.5-pro` — same generation as the 404'd `gemini-2.5-flash-lite` (Phase 40-B Bug 4).**
- **Judge pacing:** 4200ms between judge calls (14.3 calls/min, under 15 RPM ceiling — same discipline as `run-abstention-eval.ts`). 3-retry 429 backoff. `errorCount > 0` at end of run → **abort-and-report**, do not score. Max ~20 min wall clock for 30 cases. Contaminated-run JSON is preserved with `-CONTAMINATED-429` suffix (Phase 40-B Bug 6 precedent).
- **Gate 1e:** Rubric definition approval.
  - **Step 0:** Run `client.models.generateContent({ model: '<judge-model>', contents: 'ping' })` with the production key. Paste output. HALT if 404.
- **Gate 2e:** Measurement + judge-human agreement check:
  - **Spot-check sample:** 10 cases (33% of ~30 scenarios), stratified to include 3 COMPLETED, 4 WAITING_FOR_USER_INPUT, 3 ESCALATED outcomes.
  - **Agreement metric:** `(10 - disagreements) / 10 ≥ 0.85`. ≤1 disagreement passes; ≥2 fails.
  - **On failure:** rubric rework required, scores not accepted. Iterate rubric and re-run Gate 2e, do not re-sample the same 10 cases (avoids overfitting).

---

## 5. Dataset Design Principles

1. **Iterate in small batches (20–30 scenarios per layer):** Do NOT build a 200-scenario dataset before running the first measurement; large unvalidated datasets encode wrong ground truth in hard cases.
2. **Failures inform dataset expansion:** Every system failure exposes a real gap or ambiguity that informs the next batch.
3. **Pre-registered expectations only:** Expected specialist, tool, args, gate outcome, and rubric criteria are locked before running the eval — never rationalize "the system did X, so X must be correct."
4. **Hard cases from the start:** Include edge intents, negative tool-selection cases, unverified/light/full gating boundaries, and multi-hop checkpoint/resume flows in the initial batches.

---

## 6. Functional & Non-Functional Requirements

- **Functional:** Each of `41.1`–`41.5` produces a versioned dataset/matrix/protocol, a deterministic or rubric-scored evaluator, and a saved measurement report under `benchmarks/results/`.
- **Non-functional:**
  - Protected files (`persistence/db/client.ts`, `persistence/checkpointer/*`, `state/conversation-state.ts`, `routing/events.ts`, `services/conversation-lifecycle.service.ts`) remain untouched.
  - Zero modifications to retrieval, abstention, corpus, taxonomy, or specialist implementations.
  - Test suite count increases monotonically (`>= 799` server tests passing, `npm run lint` and `npm run typecheck` clean).
  - Live LLM calls (classifier, judge) MUST use 4200ms pacing + 3-retry 429 backoff. Any eval script without rate limiting is rejected at Gate 1.

---

## 7. Acceptance Criteria (Phase-Level)

- Each of `41.1`–`41.5` has a dataset (or matrix/protocol), an evaluator, and a measured result.
- Full server test count increases monotonically (never decreases from the `799` baseline).
- Zero modifications to retrieval, abstention, corpus, taxonomy, or specialist implementations.
- Each sub-phase produces its own Gate 1 (design) and Gate 2 (measurement) report.
- End-to-end (`41.5`) judge-human agreement: **Spot-check sample:** 10 cases (33% of ~30 scenarios), stratified to include 3 COMPLETED, 4 WAITING_FOR_USER_INPUT, 3 ESCALATED outcomes. **Agreement metric:** `(10 - disagreements) / 10 ≥ 0.85`. ≤1 disagreement passes; ≥2 fails. **On failure:** rubric rework required, scores not accepted. Iterate rubric and re-run Gate 2e, do not re-sample the same 10 cases (avoids overfitting).

---

## 8. Risks and Mitigations

- **Dataset construction time:** Building datasets is where evaluation phases stall. *Mitigation:* Iterative 15–30 scenario batches; measure early, refine from failures.
- **End-to-end LLM judging cost & subjectivity:** a Pro-tier LLM judge can be expensive or misaligned with human judgment. *Mitigation:* 10-case stratified human spot-check; `>= 2` disagreements triggers rubric rework, not score acceptance.
- **Multi-layer sprawl:** Five layers can drift if opened in parallel. *Mitigation:* Execute `41.1` → `41.5` sequentially with explicit Gate 1 and Gate 2 stops between sub-phases.
- **Accidental re-opening of Phase 40-B/C:** A `41.x` measurement may expose a retrieval or abstention issue. *Mitigation:* Log it as a separate finding; do NOT modify 40-B/C artifacts during Phase 41.
- **Sub-phase measurement below floor:** If a 41.x measurement is below an owner-set floor (specified at that sub-phase's Gate 1), record the result and escalate to owner. Do NOT remediate the system in Phase 41 — Phase 41 measures the agent layer, it does not fix it. A below-floor result is a finding, not a work item. Any remediation opens a new phase (42+) after Phase 41 closes.

---

## 9. Duration Estimate

**8–12 days wall clock** across the 5 sub-phases (`41.1`–`41.5`), accounting for iterative dataset refinement, owner Gate 1/2 reviews, and the Phase 40-B overrun pattern. Dataset design and rubric calibration carry the highest schedule uncertainty.

---

## 10. Open Questions (Grounded in Section 1 Coverage Audit)

1. **What is the current router's behavior?**
   `PARTIAL` coverage. `taxonomy.ts` defines 23 intents across 7 specialists (16 domain intents across 6 domain specialists + 7 `general_assistant` intents). `classifier.test.ts` tests 2 intents (`ORDER_STATUS`, `REFUND_STATUS`) with a mocked LLM; `parent-graph-cross-domain.integration.test.ts` tests 14 scenarios with mocked classifier outputs; `scenarios.ts` has 30 scenarios asserting `expectedTargetSpecialist` (only `SCENARIO-01` sets `expectedIntent`). Systematic unmocked routing accuracy across all 23 intents is unmeasured.
2. **What is the current tool-selection test coverage?**
   `PARTIAL` coverage. Unit tests exist for all query (`31` tests), business (`14` tests), and mutation (`41` tests) tools in isolation, and specialist unit tests include mocked `expect(mockGated).not.toHaveBeenCalled()` checks. However, there is no per-scenario tool-selection + argument + negative-case benchmark across all 16 tools (`evalToolSelectionCorrect` skips empty `expectedTools` and does not check args).
3. **Is checkpoint/resume currently tested?**
   `PARTIAL` coverage. `parent-graph.integration.test.ts` (`loadConversation`) and `parent-graph-account.integration.test.ts` (Scenarios 5, 6, 7) exercise `PostgresSaver` multi-turn state persistence within a single graph instance, but **no test simulates a process restart** (fresh `PostgresSaver` + `buildParentGraph` instance resuming mid-workflow). No checkpointer bugs are documented in `STATUS.md` or `OPEN-DECISIONS.md`.
4. **What is the current end-to-end success rate?**
   **Unknown** (`PARTIAL` evaluation infrastructure). `eval-runner.ts` + `binary-evaluators.ts` run 30 scenarios with 8 binary evaluators, where `RESOLUTION_CORRECT` is a surface heuristic (non-empty text / `?` / escalation keywords). No LLM-as-judge rubric or human spot-check sample exists yet; `41.5` will measure this.
5. **Are there existing labeled scenarios in `REFERENCE.md` / `scenarios.ts`?**
   Yes: `14` named scenarios in `REFERENCE.md` (covered in `parent-graph-cross-domain.integration.test.ts`) and `30` canonical scenarios in `server/src/evaluation/dataset/scenarios.ts` (targeting 6 domain specialists; 1 with `expectedIntent`).

---

## 11. Current Coverage Baseline Summary

| Layer | Classification | Current State |
| :--- | :--- | :--- |
| 1. Routing accuracy | **PARTIAL** | 23 taxonomy intents / 7 specialists; mocked unit/integration tests + 30 `expectedTargetSpecialist` scenarios, no full-taxonomy accuracy benchmark |
| 2. Tool selection | **PARTIAL** | Isolated tool unit tests + mocked specialist `not.toHaveBeenCalled()` checks; no per-scenario args + negative-case benchmark across all 16 tools |
| 3. Tool gating | **PARTIAL** | Exhaustive pure-function matrix in `gate.test.ts` + 5 `gated-execution.test.ts` + 5 account integration scenarios; no graph-level matrix across all destructive tools / `DENIED` paths |
| 4. Checkpoint/resume | **PARTIAL** | Multi-turn `PostgresSaver` exercised in integration tests; no simulated process-restart test mid-workflow |
| 5. End-to-end task success | **PARTIAL** | 30 scenarios + 8 binary evaluators (`RESOLUTION_CORRECT` heuristic only); no LLM-judge rubric or human spot-check |

---

## 12. Docs to Update on Completion

- `docs/STATUS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/OPEN-DECISIONS.md` (at sub-phase and Phase 41 closeout).

## 13. References

- `docs/STATUS.md`, `docs/DECISIONS.md`, `docs/ROADMAP.md`, `docs/REFERENCE.md`, `docs/OPEN-DECISIONS.md`
- `server/src/routing/classifier/taxonomy.ts`
- `server/src/tools/permissions.ts`, `server/src/tools/gate.test.ts`
- `server/src/evaluation/dataset/scenarios.ts`, `server/src/evaluation/evaluators/binary-evaluators.ts`, `server/src/evaluation/runner/eval-runner.ts`

STOP here and request Gate 1 approval before opening Phase 41.1.
