# Phase 40-C.2 — Pre-Retrieval Classifier Evaluation (Design Document)

## 1. Purpose and current state

Phase 40-B shipped the post-retrieval abstention gate (`threshold + gradeAbstention`) at `PASS_WITH_CAVEAT`:
- **Negatives abstained:** `32/33` (`96.97%`, target `>= 80%`)
- **False-abstention:** `17/249` (`6.83%` strict) / `10/249` (`4.02%` answerability-aware, target `<= 5%`)
- **Production latency (Phase 40-C.1, Railway `us-east4` → Gemini, `N = 30`, `errorCount = 0`):** `p50 = 466.25ms`, `p95 = 888.3ms`, `min = 355.96ms`, `max = 939.73ms`, `mean = 509.5ms`.

Why evaluate a pre-retrieval classifier at all? Two reasons: (1) `466ms` p50 is acceptable (`200–500ms` band) but still adds ~`466ms` on top of `~21ms` retrieval; (2) Gate 2 designated a pre-retrieval query classifier as Plan B if post-retrieval latency or accuracy proved unacceptable. This document evaluates whether replacing or fronting the post-retrieval gate with a pre-retrieval classifier is justified.

---

## 2. What the pre-retrieval classifier is

- **Definition:** An LLM (or hybrid) classifier that runs **before** `retrieveKnowledge`, inspects only the customer query (plus a static corpus-scope summary), returns `{ answerable: boolean }`, and abstains immediately without touching Postgres/pgvector if `answerable === false`.
- **Contrast with current post-retrieval gate:** The current gate runs **after** `retrieveKnowledge` (`~21ms` in-region) and `0.60` cosine pre-filtering, and asks `gradeAbstention(query, hits)` whether the **actual retrieved chunks** contain enough information to answer the query.

---

## 3. Latency analysis — the honest part

- **The floor:** Any Gemini API call from Railway `us-east4` has a `~350ms` minimum round-trip floor (measured `min = 355.96ms` in Phase 40-C.1).
- **Cost of the current post-retrieval gate:** `466.25ms` p50 / `888.3ms` p95 (measured in 40-C.1).
- **Cost of a pre-retrieval classifier:** Subject to the **same network + model floor**.
  - If it uses the same model (`gemini-3.5-flash-lite`), expect `~400–500ms` p50.
  - If it uses a smaller/faster model (e.g., `gemini-2.5-flash` or `gemini-2.0-flash` if available on the API key), expect `~200–300ms` — **this is an assumption that requires direct measurement, not a guarantee**.
- **Net latency change:**
  - Same model → **net `~0ms`**.
  - Faster model (if proven) → **net `100–200ms` savings**.
  - Parallelized with retrieval → saves **only retrieval latency** (`~21ms` in-region per Phase 36).
- **Reality check:** Earlier estimates of *"~250ms vs 466ms gate = 490ms saving"* (or `~50ms` vs `+740ms` Pakistan-measured) are **falsified by the Gate 2 measurement**. Because `~356ms` is the Railway → Gemini floor for `gemini-3.5-flash-lite`, a pre-retrieval classifier on the same model saves **effectively zero latency** (`~0ms`) on in-scope queries and only saves `~21ms` of DB retrieval on out-of-scope queries.

---

## 4. Failure mode comparison

- **Post-retrieval gate failure modes:**
  - **(a) False-abstain on answerable queries where retriever found the gold chunk:** `10/249 = 4.02%` measured (plus `7` where retrieval itself missed top-3).
  - **(b) False-pass on negative queries where retriever found topically adjacent chunks:** `1/33 = 3.03%` measured (`absent-layaway-plan` at `0.6158`).
- **Pre-retrieval classifier failure modes:**
  - **(a) False-abstain on answerable queries** where the classifier misjudges corpus scope from the query alone.
  - **(b) False-pass on negative queries** where the classifier overestimates corpus coverage (e.g., assumes an e-commerce store has a layaway, price-match, or military-discount policy).
  - **Information asymmetry:** The pre-retrieval classifier sees **only the query**, whereas the post-retrieval gate sees **query + actual top-3 chunks**. Having less information makes **worse precision/recall** on the same `282`-query set likely; a calibration run is required to measure this rather than guessing.
- **Which failure mode is worse for customers?**
  - **False-abstain on an answerable query** is customer-hostile (breaks working support behavior and forces unnecessary escalation).
  - **False-pass on a negative query** risks confabulation (wrong policy answer).
  - Between the two, **false-abstain on answerable queries** is the more frequent customer-facing regression (`249` positives vs `33` negatives in eval), so any replacement must not regress false-abstention (`<= 5%` target).

---

## 5. Calibration requirements

- **Dataset:** Same `249` positives (`eval/knowledge-golden-dataset.v3.1.0.json`) + `33` negatives (`eval/absent-queries.json`).
- **Metrics:** Negative rejection rate (target `>= 80%`), positive false-rejection rate (target `<= 5%`), and `p50`/`p95` latency on the classifier call.
- **Test protocol:** Run the pre-retrieval classifier on all `282` queries, compare per-query outcomes against the current post-retrieval gate (`benchmarks/results/abstention-eval-v3.1.0-2026-12-01.json`), and report the **transition matrix** (which queries flip `PASS ↔ ABSTAIN`).
- **Acceptance threshold for opening Phase 40-D:**
  - Must **exceed** the current gate on at least one of `(negative rejection rate, false-rejection rate)` without regressing the other by `> 2 pp`, **AND**
  - Must achieve **`p50 <= 350ms`** on Railway `us-east4`.
  - If the classifier cannot clear both bars, **keep the current post-retrieval gate**.

---

## 6. Cost comparison (tokens, complexity)

- **Per-query token cost:**
  - Pre-retrieval classifier prompt: small (query + static scope rules, no chunks) — `~300` input tokens.
  - Post-retrieval gate prompt: larger (query + 3 chunks) — `~1,500–2,000` input tokens.
  - Both are inexpensive at Gemini Flash-Lite rates, so token cost is not a primary driver.
- **Complexity:**
  - Pre-retrieval classifier requires a new code path in `scoped-retrieval.ts` (classify before `retrieveKnowledge`), a new prompt, and a new `282`-query calibration.
  - Post-retrieval gate is already shipped, tested, and calibrated.
- **Operational:**
  - Pre-retrieval classifier could be cached by query hash (unlike the post-retrieval gate, which depends on retrieved chunks), though real customer queries have low exact-match cache hit rates.

---

## 7. Decision framework

- **Recommend opening Phase 40-D (pre-retrieval classifier implementation) when:**
  1. The classifier meets the §5 acceptance threshold (`> current gate` on at least one accuracy metric, `<= 2 pp` regression on the other, AND `p50 <= 350ms`), **AND**
  2. There is a clear architectural reason to skip retrieval on out-of-scope queries, **AND**
  3. The owner judges the failure-mode trade-off acceptable.
- **Recommend keeping the current post-retrieval gate when:**
  1. The classifier cannot meet the §5 acceptance threshold, **OR**
  2. Latency savings are illusory (still `~400–500ms` due to the `~356ms` Gemini floor), **OR**
  3. The failure-mode trade-off is worse (more false-abstains on answerable queries).

---

## 8. Recommendation

**Keep the current post-retrieval gate.**

The Gate 2 Railway measurement (`466.25ms` p50, `355.96ms` min) falsified the premise that a pre-retrieval classifier would save `~490ms`: any `gemini-3.5-flash-lite` call from Railway `us-east4` hits the same `~356ms` floor, making net latency savings `~0ms` (and skipping retrieval only saves `~21ms`). Meanwhile, the post-retrieval gate already achieves `96.97%` negative abstention (`32/33`) and `4.02%` answerability-aware false-abstention (`10/249`) with chunk-level evidence.

**What would change this recommendation:** Empirical evidence that a lighter model/endpoint achieves `p50 <= 350ms` from Railway `us-east4` **and** beats `96.97%` / `6.83%` on the `282`-query transition matrix without regressing either metric by `> 2 pp`.
