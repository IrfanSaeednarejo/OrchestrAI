# Phase 40-B — Production Abstention Gate & Hybrid Default-Off — PLAN (status: DRAFT)

> **Amended 2026-11-30:** Three amendments applied per Gate 1 prep: (1) one-sided tolerance in 40-B.0 acceptance; (2) mandatory ambiguous_zone_size reporting in 40-B.1 calibration; (3) abstention-prompt.txt as Gate 3 deliverable with the 'one sentence inside a 700-char chunk' owner test. Pre-amendment content preserved in the pre-amendment draft.

## 1. Goal and how it fits the architecture

Phase 40-B ships a production retrieval abstention gate and aligns production retrieval with our Phase 40-A ablation findings. First (`40-B.0`), we disable hybrid RRF by default behind a config flag (`retrieval.hybridEnabled = false`) because Phase 40-A Gate 6 proved dense-only matches or beats hybrid RRF (`93.2%` vs `92.8%` scoped, `83.5%` vs `82.7%` unscoped) with zero tuning sensitivity. Second (`40-B.1`–`40-B.5`), we calibrate score distributions on the shipping dense-only mode against `v3.1.0` (`249` answerables + `14` negatives) and implement a fail-safe abstention gate in `scoped-retrieval.ts` (`server/src/knowledge/abstention.ts`) that returns `ToolResult` with `error.code = 'NO_RELEVANT_KNOWLEDGE'` instead of passing low-confidence chunks to specialists—honoring the `AGENTS.md` rule *"Never answer policy questions from model memory when retrieval returns nothing."*

---

## 2. Dependencies satisfied / missing

- **Satisfied:**
  - Corpus scaled to `516` active chunks / `42` docs / `12` topics (`docs/STATUS.md`, Phase 37).
  - Golden dataset `eval/knowledge-golden-dataset.v3.1.0.json` (`249` answerable + `14` negatives) and warm `.embed-cache/` (`263` entries) complete (Phase 40-A).
  - Baseline `v3.1.0` metrics locked: Scoped `hit@3 = 92.77%`, `hit@1 = 60.64%`, `MRR = 0.750`; Unscoped `hit@3 = 82.73%`; Rule A hypothetical negative abstention = `14/14` (`100%`).
  - Phase 40-A Gate 6 ablation complete (`benchmarks/results/retrieval-ablation-v3.1.0-2026-11-28.json`): dense-only >= hybrid RRF by `0.4–0.8 pp`.
- **Missing / Action Required Before Execution:**
  - `git tag -l "phase-40a*"` currently returns empty and `phase/40a-relabel` has not yet been merged into `main` (`main` is at `b85728a`). **Owner must merge `phase/40a-relabel` to `main` and tag `phase-40a-done`** before creating the `phase/40b-abstention` branch from `main`.

---

## 3. Scope IN / Scope OUT

### Scope IN
- **40-B.0:** Add `retrieval.hybridEnabled` (default `false`) to `server/src/shared/config.ts`; gate hybrid vs dense-only in `scoped-retrieval.ts` / `retrieval.ts`; verify `v3.1.0` eval + ablation parity (one-sided tolerances: `hit@3 >= 92.27%`, `hit@1 >= 60.14%`, `MRR >= 0.745`); record in `docs/DECISIONS.md`; commit before `40-B.1`.
- **40-B.1:** Build `server/scripts/calibrate-abstention.ts` and measure positive (`n=249`) vs negative (`n=14`) score distributions (`RRF`, `cosine`, `top-3 mean RRF`) in shipping mode (dense-only).
- **40-B.2:** Implement `server/src/knowledge/abstention.ts`, config in `server/src/shared/config.ts`, integration in `server/src/knowledge/scoped-retrieval.ts`, and unit tests in `server/src/knowledge/abstention.test.ts`.
- **40-B.3:** Extend `server/scripts/run-retrieval-eval.ts` to report `abstention_rate_negatives`, `false_abstention_rate_positives`, and `ambiguous_zone_count`.
- **40-B.4:** Re-run `v3.1.0` eval with abstention gate enabled and compare against `v3.1.0` without-gate baseline.
- **40-B.5:** Update `docs/STATUS.md`, `docs/DECISIONS.md`, and `benchmarks/results/retrieval-eval-v3.1.0-abstention-summary.md`; final commit.

### Scope OUT
- Modifying the corpus, database schema, chunker, or embeddings.
- Modifying the retrieval algorithm beyond gating `hybridEnabled` on/off.
- Modifying `eval/knowledge-golden-dataset.v3.json` or `eval/knowledge-golden-dataset.v3.1.0.json`.
- Specialist-level refusal copy changes (specialists already handle `ToolResult` errors; this gate returns `NO_RELEVANT_KNOWLEDGE`).

---

## 4. Open decisions this phase must resolve

1. **Gate 1 (Plan Approval): LLM Gate Measurement Strategy in `40-B.4` Eval**
   - *Options:* (a) Fully mocked LLM in eval; (b) Fully live Gemini calls in eval; (c) **Mocked eval for deterministic full-suite CI/re-run + 1 live spot-check of 20 ambiguous/boundary queries**.
   - *Recommendation:* Option (c) — deterministic, `$0` / 0-quota-risk for full `263`-query eval, while validating real Gemini prompt behavior on 20 live queries.
2. **Gate 2 (Post-Calibration): Signal, Threshold(s), and Gate Mode**
   - *Options:* Threshold-only (`cosine` or `rrf`) vs Two-tier (`threshold+llm` with `[lowThreshold, highThreshold)`).
   - *Ground-Truth Rule:* **40-B.1 calibration may force a change to any predicted threshold or mode choice.** The empirical separability verdict from `calibrate-abstention.ts` is the ground truth, not any pre-calibration assumption.

---

## 5. Steps (ordered, with gates)

> **Protected files affected:** None (`persistence/db/client.ts`, `persistence/checkpointer/*`, `state/conversation-state.ts`, `routing/events.ts`, `services/conversation-lifecycle.service.ts` remain untouched).
> **State ownership:** None. The gate operates purely on `ToolResult<KnowledgeHit[]>` inside `scoped-retrieval.ts` and never mutates `ConversationState`.

### Step 40-B.0 — Hybrid Flag Off (Sub-task, prerequisite to 40-B.1)
- **Files:** `server/src/shared/config.ts`, `server/src/knowledge/scoped-retrieval.ts` (and `retrieval.ts` if passing `hybridEnabled`), `docs/DECISIONS.md`.
- **Action:** Add `retrieval: { hybridEnabled: boolean }` (default `false`); gate hybrid path on flag (dense-only when `false`, hybrid when `true`). Run `v3.1.0` eval + ablation (cache-warm, 0 API calls) to verify scoped & unscoped metrics meet the one-sided tolerances:
  - `hit@3(dense) >= hit@3(hybrid) - 0.50 pp` (i.e. >= 92.27%)
  - `hit@1(dense) >= hit@1(hybrid) - 0.50 pp` (i.e. >= 60.14%)
  - `MRR(dense)   >= MRR(hybrid)   - 0.005`   (i.e. >= 0.745)
  - Direction: dense is EXPECTED to be higher than hybrid per the Phase 40-A Gate 6 ablation (+0.4 pp scoped, +0.8 pp unscoped). The tolerance is one-sided; a lower bound protects against regression, an upper bound would incorrectly flag the good case as failure.
  Add locked entry to `docs/DECISIONS.md`.
- **Commit:** `"phase 40b: disable hybrid RRF by default (ablation shows no benefit)"`.
- **Stop:** Owner reviews metric verification before starting `40-B.1`.

### Step 40-B.1 — Calibration Measurement (**GATE 2**)
- **Files:** NEW `server/scripts/calibrate-abstention.ts`.
- **Action:** Run cache-warm retrieval (`0` API calls) in shipping mode (dense-only) over all `249` answerables + `14` negatives from `v3.1.0`. Record top-1 RRF, top-1 cosine similarity, top-3 mean RRF. Report min/P10/P25/median/P75/P90/P95/max for both populations, overlap zone, candidate threshold table (`false_abstention_rate` vs `abstention_rate`), optimal threshold (`>= 80%` negative abstention, min false abstention), separability verdict (`single-threshold separable` vs `distributions overlap`).
- **Mandatory calibration output — `ambiguous_zone_size`:** The calibration script MUST include the following line in its output:
  ```
  ambiguous_zone_size: { count: N, pct: X% }
  ```
  where `N` and `X` are computed over the `263` total queries (`249` positives + `14` negatives) as the count and percentage whose top-hit similarity falls in the overlap zone between the positives and negatives distributions.
- **Flag rule (verbatim):** "If `ambiguous_zone_size.pct > 15%`, flag explicitly as `'LLM gate required'` in the calibration output and record the implication (latency tax on >15% of queries) in the Gate 2 decision memo. Without this number, the Gate 2 mode choice (threshold-only vs threshold+LLM) is a vibe, not a decision."
- **GATE 2 STOP:** Owner reviews calibration distribution, separability verdict, and `ambiguous_zone_size` (do not proceed without this number); selects signal (`rrf` / `cosine` / both), threshold value(s), and mode (`threshold` vs `threshold+llm`).

### Step 40-B.2 — Gate Design & Implementation (**GATE 3**)
- **Files:** NEW `server/src/knowledge/abstention-prompt.txt`, NEW `server/src/knowledge/abstention.ts`, MODIFIED `server/src/knowledge/scoped-retrieval.ts`, MODIFIED `server/src/shared/config.ts`, NEW `server/src/knowledge/abstention.test.ts`.
- **Action:**

  #### 40-B.2.0 — Create `server/src/knowledge/abstention-prompt.txt` (Gate 3 pre-requisite — BEFORE any code)

  Create `server/src/knowledge/abstention-prompt.txt` and present it to the owner at Gate 3 BEFORE implementing `abstention.ts`. The prompt must contain, verbatim:

  - (i)   "Answer YES only if the passages contain enough information to fully answer the query."
  - (ii)  "Answer NO if passages are topically related but do not contain the specific answer."
  - (iii) "Do not use prior knowledge. Answer only from the passages."
  - (iv)  "Respond with only YES or NO."
  - (v)   One YES example (short query whose answer is one specific sentence inside a longer passage) and one NO example (topically adjacent but no specific answer).

  **Owner review test:** "Owner applies the 'one sentence inside a 700-char chunk' test at Gate 3: if the owner judges the prompt would cause an LLM to answer NO to a query whose answer is one specific sentence inside an otherwise adjacent passage, the prompt must be revised before any code is written. The prompt IS the gate; it is not an implementation detail."

  #### 40-B.2.1 — Implement abstention gate
  - Add `abstention` config block (`enabled`, `mode`, `thresholdSignal`, `thresholdValue`, `lowThreshold`, `highThreshold`).
  - Implement `evaluateAbstention(hits, query, config)` returning `{ abstain: boolean, reason: string, code: 'NO_RELEVANT_KNOWLEDGE' }`.
  - If `mode === 'threshold+llm'` and score ∈ `[lowThreshold, highThreshold)`: call Gemini via existing LLM client using `abstention-prompt.txt` (`10s` timeout, `1` retry); fail-safe to `abstain: true` on error/timeout.
  - In `scoped-retrieval.ts`, call gate after retrieval; if `abstain`, return `{ success: false, error: { code: 'NO_RELEVANT_KNOWLEDGE', message: ... } }` without returning low-confidence hits.
  - Add unit tests in `abstention.test.ts` (mocked LLM) covering below-threshold, above-threshold, in-between YES/NO/error, disabled gate, and `NO_RELEVANT_KNOWLEDGE` contract.
- **Failure cases:** Gate never throws; LLM timeout/error defaults to abstain; disabled gate passes hits through unchanged.
- **GATE 3 STOP:** Owner reviews the diff, test coverage, `ToolResult` contract, and **`abstention-prompt.txt`** text before wiring/proceeding. If the prompt changes after Gate 3 approval, re-run Gate 4 (eval).

### Step 40-B.3 — Eval Runner Extension (included in 40-B.2 scope)
- **Files:** MODIFIED `server/scripts/run-retrieval-eval.ts`.
- **Action:** Report `abstention_rate_negatives` (`/14`), `false_abstention_rate_positives` (`/249`), and `ambiguous_zone_count` (`[lowThreshold, highThreshold)`).

### Step 40-B.4 — Eval Re-run with Gate Enabled (**GATE 4**)
- **Files:** Output artifacts in `benchmarks/results/`.
- **Action:** Run `v3.1.0` eval with abstention gate enabled (cache-warm, 0 embedding API calls; LLM gate mocked or per Gate 1 decision). Compare against `v3.1.0` without-gate baseline (`Scoped hit@3 92.8%`, `hit@1 60.6%`, `MRR 0.750`, `Unscoped hit@3 82.7%`, `Negatives >= 11/14 (80%+)`, `False-abstention <= 12/249 (5%)`).
- **GATE 4 STOP:** Owner reviews comparison table; if `hit@3` regresses `> 0.5 pp` or negatives `< 80%`, stop and recalibrate.

### Step 40-B.5 — Final Commit & Docs
- **Files:** `docs/STATUS.md`, `docs/DECISIONS.md`, `benchmarks/results/retrieval-eval-v3.1.0-abstention-summary.md`.
- **Commit:** `"phase 40b: production abstention gate (Rule A threshold + LLM answerability check), 14/14 negative abstention without hit@3 regression"`.

---

## 6. Functional requirements

- Production retrieval defaults to dense-only (`hybridEnabled = false`), with hybrid RRF preserved behind the flag.
- Abstention gate returns `ToolResult` with `success: false` and `error.code === 'NO_RELEVANT_KNOWLEDGE'` when triggered, withholding low-confidence chunks.
- Gate honors `"Never answer policy questions from model memory when retrieval returns nothing"` by surfacing an explicit refusal contract rather than empty context.
- Gate is configurable via `config.abstention` (`enabled`, `mode`, `thresholdSignal`, `thresholdValue`, `lowThreshold`, `highThreshold`).

---

## 7. Non-functional requirements & Performance / Cost Analysis

- **Latency:**
  - `threshold` mode: `0 ms` added latency, `$0` API cost.
  - `threshold+llm` mode: `+100–200 ms` per ambiguous query (`[lowThreshold, highThreshold)`), `~$0.001` per ambiguous query at Gemini rates (expected `5–15%` of traffic depending on calibration).
  - Eval re-run (`40-B.4`): `0` embedding API calls (`.embed-cache/`); LLM gate mocked in full eval + optional 20-query live spot-check.
- **Reliability:** LLM call bounded by `10s` timeout + `1` retry; any failure defaults to `abstain: true` (fail-safe).
- **Testability:** Pure unit tests with mocked LLM in `abstention.test.ts`; test count strictly increases; `npm run lint`, `npm run typecheck`, `npm test` pass after every step.

---

## 8. Acceptance criteria

- `npm run lint` and `npm run typecheck` pass with `0` errors.
- `npm test` passes with test count strictly above Phase 40-A baseline (`772` server + `150` client).
- `40-B.0`: Dense-only `v3.1.0` metrics must meet the one-sided tolerances:
  - `hit@3(dense) >= hit@3(hybrid) - 0.50 pp` (i.e. >= 92.27%)
  - `hit@1(dense) >= hit@1(hybrid) - 0.50 pp` (i.e. >= 60.14%)
  - `MRR(dense)   >= MRR(hybrid)   - 0.005`   (i.e. >= 0.745)
  - Direction: dense is EXPECTED to be higher than hybrid per the Phase 40-A Gate 6 ablation (+0.4 pp scoped, +0.8 pp unscoped). The tolerance is one-sided; a lower bound protects against regression, an upper bound would incorrectly flag the good case as failure.
- `40-B.4`: Scoped `hit@3` within `0.5 pp` of `92.8%`, `Negatives abstention >= 11/14 (80%+)`, `False-abstention positives <= 12/249 (<= 5%)`.

---

## 9. Risks and what would make us stop and ask

- **Heavy distribution overlap at `40-B.1`:** If positives and negatives overlap so severely that no single threshold achieves `>= 80%` negative abstention at `<= 5%` false abstention, stop at Gate 2 and adopt `threshold+llm` (or switch signal between `cosine` and `rrf`).
- **Excessive LLM-gate false abstention (`> 20%` on answerables):** If the LLM answerability prompt is overly strict on partial-context chunks, stop at Gate 4 and tighten `lowThreshold`/`highThreshold` or refine the prompt before shipping.
- **Eval `hit@3` regression `> 0.5 pp`:** Stop at Gate 4; halve the false-abstention target (`<= 2%`) or lower the threshold.

---

## 10. Docs to update on completion

- `docs/DECISIONS.md` (Step `40-B.0` hybrid-off entry + Step `40-B.5` final abstention gate entry)
- `docs/STATUS.md` (Phase 40-B complete summary + updated test count)
- `benchmarks/results/retrieval-eval-v3.1.0-abstention-summary.md`

---

## 11. Time Estimate & Owner-Attention Breakdown

| Step | Agent Work | Owner Gate / Attention |
|---|---|---|
| **40-B.0** (Hybrid off + eval verify) | ~45 min | Review parity metrics (~5 min) |
| **40-B.1** (Calibration script + run) | ~30 min | **Gate 2:** Pick signal, threshold(s), mode (~10 min) |
| **40-B.2 + 40-B.3** (Gate + tests + eval ext) | ~60 min | **Gate 3:** Review diff, tests, `ToolResult` contract (~10 min) |
| **40-B.4** (Eval re-run with gate) | ~15 min | **Gate 4:** Review comparison table (~5 min) |
| **40-B.5** (Docs + final commit) | ~15 min | Final sign-off (~5 min) |
| **Total** | **~2.75 hrs** | **~35 min owner review across 4 gates** |

---

## Approvals

- [ ] **Gate 1 (Plan):** Pending owner approval (also requires `phase/40a-relabel` merged to `main` and tagged `phase-40a-done`).
  - **Note:** 40-B.1 (abstention calibration) requires Gate 1 approval of this 40-B plan with three amendments (directional tolerance in 40-B.0 acceptance; ambiguous_zone_size reporting in 40-B.1; abstention-prompt.txt as Gate 3 deliverable). Owner approval pending.
- [ ] **Gate 2 (Calibration):** Pending `40-B.1`.
- [ ] **Gate 3 (Implementation & Tests):** Pending `40-B.2`.
- [ ] **Gate 4 (Eval with Gate):** Pending `40-B.4`.
