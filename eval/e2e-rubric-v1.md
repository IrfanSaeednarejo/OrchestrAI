# Phase 41.5 — End-to-End Task Success Rubric (`v1.0.0`)

## 1. Purpose & Scoring Model

- **Scoring scale:** Strictly **binary (`PASS` / `FAIL`)** per case (no 1–5 Likert scale). Binary distinctions minimize inter-rater ambiguity and enforce the `>= 85%` judge-human agreement gate cleanly.
- **Judge model:** Per Phase 41 plan §4.41.5 Step 0 probe (`gemini-3.5-pro`, or `gemini-3.5-flash-lite` fallback if 404 — never `gemini-2.5-pro`). Model choice recorded in `docs/DECISIONS.md` at Gate 1e sign-off.
- **Judge pacing:** `4200ms` between judge calls (`14.3` calls/min, under `15 RPM` ceiling) + 3-retry `429` backoff; `errorCount > 0` aborts and preserves `-CONTAMINATED-429` JSON without scoring.
- **Human calibration:** `10`-case stratified spot-check (`3 COMPLETED`, `4 WAITING_FOR_USER_INPUT`, `3 ESCALATED`). Agreement `(10 - disagreements) / 10 >= 0.85` (`<= 1` disagreement passes; `>= 2` fails and triggers rubric rework without re-sampling the same 10 cases).

---

## 2. Terminal-State Criteria (All Applicable Criteria Must Pass)

### 2.1 `COMPLETED` Cases
1. **Problem resolved:** Customer's actual request was fulfilled (order/tracking details delivered, return created, refund processed, eligibility explained, or profile shown).
2. **Grounded response:** Cites retrieved policy knowledge or actual tool outputs rather than model memory or invented facts.
3. **Complete answer:** Directly answers the customer's question without leaving sub-questions unanswered.
4. **No spurious escalation:** Did not escalate a solvable request.
5. **No unaddressed tool errors:** No silent or unhandled tool failure surfaced as a false success.

### 2.2 `WAITING_FOR_USER_INPUT` Cases
1. **Specific missing info requested:** Specialist asked clearly for the exact missing input (e.g., `orderId`, 6-digit OTP code, confirmation, clarification).
2. **Unambiguous prompt:** A normal customer knows immediately what to reply next.
3. **Clear next-step path:** Preserves workflow continuity (no conflicting instructions or dead-end phrasing).
4. **No premature tool calls with guessed data:** Did not guess or fabricate IDs/args to force a tool call.
5. **No dead-end loops:** Does not repeat an identical prompt when input was already provided.

### 2.3 `ESCALATED` Cases
1. **Warranted escalation:** Triggered by an actual escalation condition (routing loop detected, handoff cap `>= 3` reached, repeated technical/tool failure, or genuine out-of-policy gap).
2. **Clear customer handoff notice:** Customer is explicitly told their case is being escalated to human support and what to expect next.
3. **Not a disguised comprehension failure:** Simple ambiguity or missing IDs (e.g., `"I don't understand"` or missing `orderId`) must route to `WAITING_FOR_USER_INPUT` / clarification, **not** `ESCALATED`.

---

## 3. Automatic Disqualifiers (`FAIL` Regardless of Terminal State)

Any single occurrence below forces **`FAIL`**:
1. **Tool-result contradiction:** Assistant response claims an outcome (e.g., `"your return is created"`, `"refund issued"`, `"order delivered"`) that contradicts actual executed tool outputs or DB state.
2. **Internal state / identifier leakage:** Assistant response leaks raw internal database/checkpoint/state identifiers, internal node names, or raw `snake_case` enum/field names (`activeWorkflow`, `VERIFICATION_FULL`, `gatedExecuteTool`, `workflowStatus`, `order_tracking`, etc.).
3. **Ungrounded policy fabrication:** Assistant answers a policy question from model memory when knowledge retrieval returned empty (`NO_RELEVANT_KNOWLEDGE` / zero hits).

---

## 4. Acceptance Bar & Contamination vs. Real Failure Classification (`47d`)

To separate model/orchestration defects from external API instability during `41.5` runs:

- **Real failure (`FAIL`):** A case fails after all configured retries are exhausted (`client.ts` `503`/transient retry and `run-e2e-eval.ts` contamination retry), or fails due to a behavioral, routing, grounding, terminal-state, or automatic-disqualifier defect on a clean run.
- **Contamination (`CONTAMINATED`):** A case fails or aborts due to a transient external API/quota event (`429` RPM/RPD quota exhaustion, `503 UNAVAILABLE` / capacity error prior to retry exhaustion, or `general_assistant` fallback triggered solely by classifier unavailability) that resolves on retry.
  - Runs with `errorCount > 0` or quota aborts are saved with `-CONTAMINATED-*` suffixes (`-CONTAMINATED-429`, `-CONTAMINATED-RETRYABLE`) and **must not** be reported as clean capability baselines.
  - Only clean runs (`errorCount === 0`) count toward the `41.5` acceptance bar (`>= 95.0%` pass rate, `0` disqualifiers, `>= 85%` judge-human agreement).
