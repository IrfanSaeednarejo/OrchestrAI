# Phase 40-C — Abstention Gate Latency & Follow-Ups — PLAN (status: DRAFT)

## 1. Purpose

Phase 40-B shipped the abstention gate at `PASS_WITH_CAVEAT` (`32/33` = `96.97%` negative abstention, `17/249` = `6.83%` strict / `10/249` = `4.02%` answerability-aware false-abstention) with three unresolved items:
1. **Production latency is unmeasured:** `739ms` p50 (`1187ms` p95, `3301ms` max) was measured from Pakistan → Google, not Railway `us-east4` → Gemini.
2. **Wiring-layer unit test coverage is missing:** `abstention.test.ts` covers `gradeAbstention` (LLM wrapper) but not the gate dispatch in `scoped-retrieval.ts` (`OPEN-DECISIONS` item 41).
3. **One negative leaks:** `absent-layaway-plan` (`0.6158`, `payments/methods` bucket).

Phase 40-C addresses these follow-ups and closes stale `OPEN-DECISIONS.md` items (`38`, `29d`, `40`, `41`) without re-opening the Gate 2 abstention design or iterating `abstention-prompt.txt`.

---

## 2. Dependencies satisfied / missing

- **Satisfied:**
  - `main` includes Phase 40-B merge (`c762277 Merge pull request #43 from IrfanSaeednarejo/phase/40b-abstention`).
  - Dense-only retrieval default (`40-B.0`) and threshold+LLM abstention gate (`40-B.3`, `gemini-3.5-flash-lite`, `0.60` pre-filter) shipped; `790` server tests passing (`21` skipped).
  - Clean Gate 4 artifact (`benchmarks/results/abstention-eval-v3.1.0-2026-12-01.json`) and negative audit (`benchmarks/results/absent-negative-audit-2026-12-01.json`) available on `main`.
- **Missing / Action Required Before Execution:**
  - `git tag -l "phase-40b-done"` is currently empty on `main` (PR #43 is merged, tag not yet created). **Owner should tag `phase-40b-done` at `c762277`** before creating the `phase/40c-abstention-followups` branch.

---

## 3. Scope IN / Scope OUT

### Scope IN
- **40-C.1:** Production latency measurement (Railway `us-east4` → Gemini). Temporary header-gated diag route patterned after Phase 36 (deleted after measurement). Measures the actual p50/p95 for `gradeAbstention` calls.
- **40-C.2:** Pre-retrieval classifier evaluation — **DESIGN only**. Produce `docs/plans/phase-40c-pre-retrieval-classifier-evaluation.md`: design, expected latency, calibration requirements, cost. NOT implementation. If the design warrants it, that becomes Phase 40-D (its own plan).
- **40-C.3:** Wiring-layer test coverage — `server/src/knowledge/scoped-retrieval-with-gate.test.ts` with `gradeAbstention` mocked at the module boundary. Covers the `T3`–`T6` spec cases (`enabled: false` bypass, empty `data` → `NO_RETRIEVAL_HITS`, below threshold → `BELOW_PRE_FILTER_THRESHOLD`, LLM called at threshold), plus `T7`–`T8` fallback cases.
- **40-C.4:** `absent-layaway-plan` diagnostic — read the leak against the current corpus, classify as `legitimate_hard_negative` vs `mislabeled` vs `scope_mismatch`, dispose accordingly.
- **40-C.5:** `OPEN-DECISIONS` cleanup — close or carry forward items `38`, `29d`, `40`, `41` with an explicit disposition.

### Scope OUT
- Agent Evaluation (Phase 41) — separate phase, separate plan file.
- Prompt iteration (`40-B.4` declined — not reopened unless production latency measurement reveals a downstream customer-facing regression).
- Corpus changes (chunker, docs, embeddings, schema).
- Hybrid re-enable (`RETRIEVAL_HYBRID_ENABLED` stays `false`).
- Gate design changes (threshold+LLM mode is fixed at Gate 2; pre-filter stays at `0.60`).
- Any specialist code changes.

---

## 4. Sub-steps and gates

### Gate 1 — Plan Approval (before any execution)
- Owner reviews this plan (`docs/plans/phase-40c-abstention-followups.md`) and approves Gate 1 before branching `phase/40c-abstention-followups` or executing `40-C.1`.

### 40-C.1 — Production latency measurement (Gate 2)

**Temporary diagnostic route design:**
- **Path:** `GET /api/diag/abstention-latency`
- **Auth:** header `x-diag-token === ADMIN_DIAG_TOKEN` (same pattern as Phase 36).
- **Failure behavior:** returns `404` on missing/wrong token (no information disclosure).
- **Body:** for `N=30` warm queries (after `5` warmup queries discarded), run `gradeAbstention` on real corpus-retrieved chunks and record `latency_ms`.
- **Output:** `{ p50, p95, min, max, mean, N, measurement_origin: 'railway-<region>' }`.

**Acceptance criteria:**
- Diag route removed entirely after measurement (zero lingering refs).
- Raw output pasted verbatim in the Gate 2 memo.
- Comparison to Pakistan p50 `739ms` documented.
- **Decision rule:**
  - If production `p50 < 200ms` → close latency concern.
  - If `200ms–500ms` → acceptable, document.
  - If `> 500ms` → elevate pre-retrieval classifier to next phase priority.

**Gate 2 (Owner Decision):** Reads the latency measurement, confirms the comparison and decision rule, and either accepts (proceed to `40-C.2`) or flags the pre-retrieval classifier as the next phase's first priority (after `40-C` closes).

---

### 40-C.2 — Pre-retrieval classifier evaluation (design doc, Gate 3)

Produce `docs/plans/phase-40c-pre-retrieval-classifier-evaluation.md` (a design document, not an implementation plan). Required sections:
1. **What the pre-retrieval classifier is:** LLM classifies query as `"answerable from Northvale policy corpus"` or `"out of scope"` BEFORE retrieval. If out of scope → abstain without retrieval. If in scope → retrieval + specialist generates answer (no post-retrieval gate).
2. **Why it might be cheaper:** one LLM call (`~250ms`) vs current pipeline (`~250ms` retrieval + `~740ms` post-retrieval gate).
3. **Why it might be worse:** the classifier sees only the query, not the corpus. It cannot know whether a specific query's answer exists in the specific policy chunk the router would pick.
4. **Calibration requirements:** same `249` positives + `33` negatives. Measure precision, recall, latency. Acceptance: `>= 80%` negative rejection AND `<= 5%` positive false-rejection AND `p95` latency `< 400ms`.
5. **Cost comparison:** tokens, latency, complexity.
6. **Decision framework:** when to recommend `40-D` implementation, when to keep the current post-retrieval gate.

---

### 40-C.3 — Wiring-layer test coverage (Gate 3, bundled with 40-C.2)

**File:** `server/src/knowledge/scoped-retrieval-with-gate.test.ts`
- Mock `gradeAbstention` at the module boundary (`vi.mock('./abstention.js')`) and `retrieveKnowledge` (`vi.mock('./retrieval.js')`) as needed to isolate the wiring layer in `searchKnowledgeForSpecialist`.
- **Required cases:**
  - `T3`: `config.abstention.enabled = false` → `gradeAbstention` not called, result unchanged.
  - `T4`: empty `data: []` from `retrieveKnowledge` → `abstained: true`, `abstentionReason: 'NO_RETRIEVAL_HITS'`, no LLM call.
  - `T5`: top similarity `< threshold` (`0.60`) → `abstained: true`, `abstentionReason: 'BELOW_PRE_FILTER_THRESHOLD'`, no LLM call.
  - `T6`: top similarity `>= threshold` → `gradeAbstention` called once, `abstained` reflects verdict (`LLM_PASSED` vs `LLM_ABSTAINED`).
- **Additive bonus cases:**
  - `T7`: LLM errors with `fallbackOnError = 'pass'` → `abstained: false`, `abstentionReason: 'LLM_ERROR_FALLBACK'`.
  - `T8`: LLM errors with `fallbackOnError = 'abstain'` → `abstained: true`, `abstentionReason: 'LLM_ERROR_ABSTAIN'`.
- **Target:** `8`–`10` new tests, bringing abstention test coverage from "LLM wrapper only" (`abstention.test.ts`, 10 tests) to "LLM wrapper + wiring layer."

**Gate 3 (Owner Review — bundled 40-C.2 + 40-C.3):** Owner reviews `scoped-retrieval-with-gate.test.ts` and `phase-40c-pre-retrieval-classifier-evaluation.md` together (two deliverables, one gate), and decides whether Phase `40-D` (pre-retrieval classifier implementation) opens after `40-C` closes. If "yes", the design doc becomes the basis for `40-D`'s plan; if "no", `40-C` closes and Phase `41` opens.

---

### 40-C.4 — `absent-layaway-plan` diagnostic (Gate 4)

Read the single negative leak against the current `516`-chunk corpus:
- **Query:** `"Do you offer a layaway plan where I can reserve items and pay over time before shipping?"` (`0.6158` cosine, `payments/methods` bucket).
- **Inspect:** capture the exact top-3 chunks returned for `payments/methods`.
- **Judgment:** is the top-1 chunk a legitimate adjacent-but-not-answering match (like `absent-merge-accounts`), or does it partially answer (like the removed `absent-transfer-store-credit` case)?
- **Disposition:**
  - If legitimate hard negative → document, leave in `eval/absent-queries.json`, close item.
  - If mislabeled → remove from `eval/absent-queries.json` (`33 → 32`), document removal with evidence `chunk_id`, note in `docs/DECISIONS.md`.
  - If scope mismatch → document the correct bucket, flag for Phase 41 routing review, leave in set.

---

### 40-C.5 — `OPEN-DECISIONS` cleanup (Gate 4, bundled with 40-C.4)

Proposed dispositions for the four open items:
- **Item 38 (PDF-parser heading heuristic):** recommend *"accept as documented technical debt — Phase 37 mitigation adequate; do not fix in 40-C unless a fresh audit reveals a corpus where it recurs."*
- **Item 29d (golden dataset alignment `eval-q-06`):** recommend *"close as obsolete — v3.1.0 relabel replaced the stale `targetSectionPath`; the question of 'which section is expected' is now answered by the relabeled gold `chunk_id`."*
- **Item 40 (P4 — eval script measures hybrid, production measures dense):** recommend *"close as accepted — the eval script measures the ablation layer (hybrid) for backward compatibility; production is dense per 40-B.0; no divergence in production because the eval script is not a production artifact."*
- **Item 41 (wiring-layer tests):** **CLOSED** by `40-C.3`.

**Gate 4 (Owner Review — bundled 40-C.4 + 40-C.5):** Owner reviews the `absent-layaway-plan` diagnostic and approves the four `OPEN-DECISIONS` dispositions. On approval, `40-C.5` is marked complete and the `OPEN-DECISIONS.md` items are annotated `[RESOLVED]` with a pointer to the commit (not deleted).

---

### Gate 5 — Commit + docs
Owner-executed commit + merge to `main` + tag `phase-40c-done`. Same discipline as `40-B`: single commit if all sub-steps land, or split into sub-commits if the phase spans multiple sessions.

---

## 5. Acceptance criteria (phase-level)

- **40-C.1:** diag route deployed, measured, removed; raw output in Gate 2 memo; decision rule applied.
- **40-C.2:** `docs/plans/phase-40c-pre-retrieval-classifier-evaluation.md` exists, covers the 6 required sections, and has a decision framework.
- **40-C.3:** `8`–`10` new tests, all passing, `server/src/knowledge/scoped-retrieval-with-gate.test.ts` committed alongside the phase.
- **40-C.4:** `absent-layaway-plan` disposition documented and actioned.
- **40-C.5:** all four `OPEN-DECISIONS` items (`38`, `29d`, `40`, `41`) either closed or explicitly carried.
- **Test count:** `790 → 800+` (target), never decreases.
- **Zero modifications to:** `server/src/knowledge/abstention.ts`, `server/src/knowledge/abstention-prompt.txt`, `server/src/shared/config.ts` abstention defaults, the Gate 4 eval JSON artifacts, or the corpus.

---

## 6. Duration estimate

- **40-C.1 (latency):** 2–3 hours (deploy diag route, measure, remove, document)
- **40-C.2 (design doc):** 1–2 hours
- **40-C.3 (wiring tests):** 2–3 hours
- **40-C.4 (diagnostic):** 30 minutes
- **40-C.5 (cleanup):** 30 minutes
- **Owner review time:** 4 gates × 15–30 min each

**Total agent time:** ~7 hours. **Total wall clock:** 3–5 days given the Phase 40-B overrun pattern (estimates ran ~10× long).

---

## 7. Risks

1. **Production p50 still `> 500ms`:** forces priority shift to pre-retrieval classifier as Phase `40-D` immediately following `40-C`.
2. **Wiring tests reveal a real bug in gate dispatch:** would require re-opening `40-B.3` (small scope, requires an owner gate).
3. **Pre-retrieval classifier design doc reveals a fundamentally cheaper architecture:** would justify opening `40-D` quickly.
4. **`absent-layaway-plan` turns out to be mislabeled:** small dataset change, minor recompute of Gate 4 numbers.
5. **Phase stretches across sessions:** some `40-C.N` sub-steps may slip to `40-D`; discipline is not to compress.

---

## 8. References

- Phase 40-B.5 block in `docs/DECISIONS.md`
- Phase 40-B Gate 4 output: `benchmarks/results/abstention-eval-v3.1.0-2026-12-01.json`
- Phase 40-B negative audit: `benchmarks/results/absent-negative-audit-2026-12-01.json` + `benchmarks/results/absent-negative-audit-2026-12-01-classification.json`
- `docs/OPEN-DECISIONS.md` items `38`, `29d`, `40`, `41`
- Phase 36 header-gated diag route pattern (`server/src/api/diag/retrieval-latency.ts` before removal — commit history)
