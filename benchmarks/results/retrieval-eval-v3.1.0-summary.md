# OrchestrAI: Retrieval Evaluation Report (v3.1.0)

**Execution Date:** 2026-11-28  
**Corpus:** 516 active chunks across 42 policy/FAQ documents in PostgreSQL (`knowledge_chunks`)  
**Evaluator Dataset:** `eval/knowledge-golden-dataset.v3.1.0.json` (263 active: 249 answerable + 14 negatives; 39 excluded)  
**Embedding Model:** `gemini-embedding-001` (768-dim, taskType `RETRIEVAL_QUERY`)  
**Cache Location:** `scripts/.embed-cache/`  

---

## 0. v3.0.0 vs v3.1.0 Comparison & Label Audit Summary

### Comparison Table (`v3.0.0` → `v3.1.0`)

| Metric | v3.0.0 | v3.1.0 | Δ |
|---|---:|---:|---:|
| **Scoped hit@3** | 83.94% (209/249) | **92.77% (231/249)** | **+8.84 pp** (+22) |
| **Scoped hit@1** | 34.54% (86/249) | **60.64% (151/249)** | **+26.10 pp** (+65) |
| **Scoped MRR** | 0.562 | **0.750** | **+0.188** |
| **Unscoped hit@3** | 65.06% (162/249) | **82.73% (206/249)** | **+17.67 pp** (+44) |
| **Unscoped hit@1** | 28.92% (72/249) | **50.60% (126/249)** | **+21.69 pp** (+54) |
| **Unscoped MRR** | 0.445 | **0.649** | **+0.204** |
| **Scoped hit@3 — keyword (n=79)** | 78.48% (62/79) | **87.34% (69/79)** | **+8.86 pp** (+7) |
| **Scoped hit@3 — paraphrase (n=122)** | 88.52% (108/122) | **96.72% (118/122)** | **+8.20 pp** (+10) |
| **Scoped hit@3 — hard (n=48)** | 81.25% (39/48) | **91.67% (44/48)** | **+10.42 pp** (+5) |
| **Negatives (14) abstention (Rule A)** | 100.0% (14/14) | **100.0% (14/14)** | **0.0 pp** |

### Transition Matrix Verification (108 Active Queries Across 43 ACCEPTed Seeds)

| Transition Category | Predicted | Actual | Notes |
|---|---:|---:|---|
| **FAIL→PASS** | 23 | **23** | 100% of predicted flips materialized |
| **PASS→PASS** | 84 | **83** | 1 query (`s-notifications-002-p2`) shifted to FAIL |
| **PASS→FAIL** | 0 (after KEEP_OLD) | **1** | `s-notifications-002-p2` (seed was X20 rank 4–20) |
| **FAIL→FAIL** | 1 | **1** | `s-notifications-002-m` |
| **Net Δ on hit@3** | +23 | **+22** | `209 + 22 = 231/249` (92.77%), 0 unexpected diffs outside 43 ACCEPTed seeds |

### Why Labels Changed

- **43 of 96 seeds (44.8%)** were re-labeled from stale overview chunks (authored against the original 12-doc corpus) to specific policy/FAQ sections added in the 42-doc corpus expansion, via an independent, retriever-blind LLM labeling run (`gemini-4-hydrogen`, prompt SHA-256 `50ae4cd1c3bedce8e7a2ba2160040239931c871fac7f1110b1e90b8b73fae020`).
- **49 seeds** were unchanged.
- **3 seeds** were retained via owner `KEEP_OLD` decisions (`s-exchanges-002`, `s-methods-002`, `s-data-deletion-007`), and **1 seed** (`s-payments-007`) was excluded from relabeling due to having no active query variants in `v3`.

### Independence Evidence

- Gate 4 alignment check (`searchHybridScopedCTE`, `k=20`) across the 43 `ACCEPT`ed seeds (`-m` variants):
  - **Top-1 (`X1`):** `33 / 43` (76.7%)
  - **Top-3 not top-1 (`X3`):** `9 / 43` (20.9%)
  - **Top-20 not top-3 (`X20`):** `1 / 43` (2.3%) — `s-notifications-002`
  - **Outside top-20 (`Xmiss`):** `0 / 43` (0.0%)
- **10 of 43** re-labeled chunks were **not** the retriever's top-1 (9 at rank 2–3, 1 at rank 4–20), proving the labeler chose based on content specificity rather than following retriever scores.

### Known Limitations

- **Corpus gap (`s-data-deletion-007`):** No single chunk in the 42-doc corpus directly answers whether stored payment methods remain accessible when an account is reactivated during the 30-day deletion grace period (requires cross-policy inference). Retained as `KEEP_OLD` (`NO_GOOD_CANDIDATE`) to preserve $n=249$ comparability; documented as a corpus gap for future expansion.
- **Excluded seed (`s-payments-007`):** Retained current gold permanently (no active query variants in `v3`).

### Latency Context

- `search_ms` p50 (`240.8ms` scoped, `1043.8ms` unscoped) reflects Pakistan → Neon WAN round-trip latency from the local evaluation runner, not co-located production database latency.

---

## 1. Execution Telemetry & Cache Performance

| Metric | Scoped Mode | Unscoped Mode | Total |
|---|---|---|---|
| Total Queries Evaluated | 263 | 263 | 526 |
| Answerable Queries ($n$) | 249 | 249 | 249 distinct |
| Negative Queries ($n$) | 14 | 14 | 14 distinct |
| Cache Hits | 263 | 263 | 526 |
| Cache Misses | 0 | 0 | 0 |
| Total Gemini API Calls | 0 | 0 | 0 |
| Cache-Hit Rate | 100.0% | 100.0% | 100.0% |
| Wall-Clock Time | 90.10s | 287.91s | 378.01s |

---

## 2. Confidence Intervals (Wilson 95% Score Interval)

Formula:
$$\hat{p} = \frac{x}{n}$$
$$\text{CI}_{95\%} = \frac{\hat{p} + \frac{z^2}{2n} \pm z \sqrt{\frac{\hat{p}(1-\hat{p})}{n} + \frac{z^2}{4n^2}}}{1 + \frac{z^2}{n}} \quad (z = 1.959964, z^2 = 3.8416)$$

### Overall hit@3 Confidence Intervals:
- **Scoped Mode ($n=249$):**
  - Numerator: $\hat{p} + \frac{z^2}{2n} = 0.9354 ± 0.0331$
  - Denominator: $1 + \frac{z^2}{n} = 1.0154$
  - Point Estimate: $\hat{p} = 92.77\%$ (231/249)
  - **Wilson 95% CI:** **92.8% [88.9%, 95.4%]**
- **Unscoped Mode ($n=249$):**
  - Numerator: $\hat{p} + \frac{z^2}{2n} = 0.8350 ± 0.0476$
  - Denominator: $1 + \frac{z^2}{n} = 1.0154$
  - Point Estimate: $\hat{p} = 82.73\%$ (206/249)
  - **Wilson 95% CI:** **82.7% [77.5%, 86.9%]**

*(Note: Confidence intervals are computed for buckets with $n \ge 30$; buckets with $n < 30$ report raw counts and note $n < 30$ per methodology guidelines).*

---

## 3. Scoped Retrieval Evaluation (Domain + Topic Filter)

| Category / Bucket | $n$ | hit@1 | hit@1 (%) | hit@3 | hit@3 (%) | recall@3 | MRR | search_ms (mean) | search_ms (p50) | Wilson 95% CI (hit@3) |
|---|---|---|---|---|---|---|---|---|---|---|
| **Overall (All Active Answerable)** | **249** | **151** | **60.6%** | **231** | **92.8%** | **0.928** | **0.750** | **280.3ms** | **240.8ms** | **92.8% [88.9%, 95.4%]** |
| Difficulty: keyword | 79 | 46 | 58.2% | 69 | 87.3% | 0.873 | 0.715 | 295.6ms | 240.3ms | 87.3% [78.2%, 93.0%] |
| Difficulty: paraphrase | 122 | 80 | 65.6% | 118 | 96.7% | 0.967 | 0.794 | 277.6ms | 246.1ms | 96.7% [91.9%, 98.7%] |
| Difficulty: hard | 48 | 25 | 52.1% | 44 | 91.7% | 0.917 | 0.698 | 262.1ms | 236.5ms | 91.7% [80.4%, 96.7%] |
| Variant: paraphrase | 154 | 87 | 56.5% | 140 | 90.9% | 0.909 | 0.719 | 283.2ms | 240.8ms | 90.9% [85.3%, 94.5%] |
| Variant: messy | 95 | 64 | 67.4% | 91 | 95.8% | 0.958 | 0.802 | 275.7ms | 244.0ms | 95.8% [89.7%, 98.4%] |

### Scoped Performance by Document:

| Document ID | $n$ | hit@1 | hit@1 (%) | hit@3 | hit@3 (%) | recall@3 | MRR | search_ms (mean) | Wilson 95% CI |
|---|---|---|---|---|---|---|---|---|---|
| `faq-account-data-deletion-001` | 20 | 13 | 65.0% | 20 | 100.0% | 1.000 | 0.808 | 304.4ms | n < 30 |
| `faq-account-notifications-001` | 21 | 8 | 38.1% | 19 | 90.5% | 0.905 | 0.619 | 319.7ms | n < 30 |
| `faq-account-security-001` | 22 | 13 | 59.1% | 20 | 90.9% | 0.909 | 0.720 | 254.4ms | n < 30 |
| `faq-orders-exchanges-001` | 19 | 12 | 63.2% | 18 | 94.7% | 0.947 | 0.772 | 270.0ms | n < 30 |
| `faq-orders-shipping-001` | 23 | 14 | 60.9% | 21 | 91.3% | 0.913 | 0.754 | 246.1ms | n < 30 |
| `faq-payments-methods-001` | 23 | 18 | 78.3% | 23 | 100.0% | 1.000 | 0.870 | 274.9ms | n < 30 |
| `faq-payments-terms-001` | 21 | 11 | 52.4% | 18 | 85.7% | 0.857 | 0.691 | 251.1ms | n < 30 |
| `pol-account-privacy-001` | 19 | 12 | 63.2% | 18 | 94.7% | 0.947 | 0.772 | 287.2ms | n < 30 |
| `pol-orders-cancellation-001` | 19 | 8 | 42.1% | 18 | 94.7% | 0.947 | 0.667 | 265.9ms | n < 30 |
| `pol-orders-returns-001` | 22 | 13 | 59.1% | 19 | 86.4% | 0.864 | 0.705 | 360.5ms | n < 30 |
| `pol-payments-disputes-001` | 17 | 11 | 64.7% | 15 | 88.2% | 0.882 | 0.745 | 260.8ms | n < 30 |
| `pol-payments-refunds-001` | 23 | 18 | 78.3% | 22 | 95.7% | 0.957 | 0.862 | 266.9ms | n < 30 |

---

## 4. Unscoped Retrieval Evaluation (Full 66-Chunk Corpus)

| Category / Bucket | $n$ | hit@1 | hit@1 (%) | hit@3 | hit@3 (%) | recall@3 | MRR | search_ms (mean) | search_ms (p50) | Wilson 95% CI (hit@3) |
|---|---|---|---|---|---|---|---|---|---|---|
| **Overall (All Active Answerable)** | **249** | **126** | **50.6%** | **206** | **82.7%** | **0.827** | **0.649** | **1095.6ms** | **1043.8ms** | **82.7% [77.5%, 86.9%]** |
| Difficulty: keyword | 79 | 40 | 50.6% | 65 | 82.3% | 0.823 | 0.646 | 1091.8ms | 1041.0ms | 82.3% [72.4%, 89.1%] |
| Difficulty: paraphrase | 122 | 66 | 54.1% | 105 | 86.1% | 0.861 | 0.682 | 1106.3ms | 1046.0ms | 86.1% [78.8%, 91.1%] |
| Difficulty: hard | 48 | 20 | 41.7% | 36 | 75.0% | 0.750 | 0.573 | 1074.4ms | 1041.5ms | 75.0% [61.2%, 85.1%] |
| Variant: paraphrase | 154 | 70 | 45.5% | 124 | 80.5% | 0.805 | 0.607 | 1107.0ms | 1053.5ms | 80.5% [73.6%, 86.0%] |
| Variant: messy | 95 | 56 | 59.0% | 82 | 86.3% | 0.863 | 0.718 | 1077.0ms | 1029.2ms | 86.3% [78.0%, 91.8%] |

### Unscoped Performance by Document:

| Document ID | $n$ | hit@1 | hit@1 (%) | hit@3 | hit@3 (%) | recall@3 | MRR | search_ms (mean) | Wilson 95% CI |
|---|---|---|---|---|---|---|---|---|---|
| `faq-account-data-deletion-001` | 20 | 12 | 60.0% | 20 | 100.0% | 1.000 | 0.767 | 1044.3ms | n < 30 |
| `faq-account-notifications-001` | 21 | 7 | 33.3% | 17 | 81.0% | 0.809 | 0.548 | 1026.3ms | n < 30 |
| `faq-account-security-001` | 22 | 13 | 59.1% | 19 | 86.4% | 0.864 | 0.705 | 1109.3ms | n < 30 |
| `faq-orders-exchanges-001` | 19 | 12 | 63.2% | 18 | 94.7% | 0.947 | 0.772 | 1118.7ms | n < 30 |
| `faq-orders-shipping-001` | 23 | 14 | 60.9% | 20 | 87.0% | 0.870 | 0.732 | 1223.7ms | n < 30 |
| `faq-payments-methods-001` | 23 | 11 | 47.8% | 15 | 65.2% | 0.652 | 0.558 | 1082.8ms | n < 30 |
| `faq-payments-terms-001` | 21 | 9 | 42.9% | 15 | 71.4% | 0.714 | 0.571 | 1061.4ms | n < 30 |
| `pol-account-privacy-001` | 19 | 12 | 63.2% | 16 | 84.2% | 0.842 | 0.719 | 1111.3ms | n < 30 |
| `pol-orders-cancellation-001` | 19 | 6 | 31.6% | 16 | 84.2% | 0.842 | 0.535 | 1117.5ms | n < 30 |
| `pol-orders-returns-001` | 22 | 8 | 36.4% | 16 | 72.7% | 0.727 | 0.530 | 1085.3ms | n < 30 |
| `pol-payments-disputes-001` | 17 | 11 | 64.7% | 14 | 82.3% | 0.824 | 0.726 | 1056.4ms | n < 30 |
| `pol-payments-refunds-001` | 23 | 11 | 47.8% | 20 | 87.0% | 0.870 | 0.659 | 1094.5ms | n < 30 |

---

## 5. Negative Queries & Abstention Analysis (14 Unanswerable Queries)

Negative queries evaluate topics not present in any policy document (e.g. cryptocurrency payments, drone delivery, wedding registry).

### Score Threshold Rules & Results:

| Metric / Threshold Rule | Scoped Mode | Unscoped Mode |
|---|---|---|
| Total Unanswerable Queries ($n$) | 14 | 14 |
| Positive Queries Top-1 RRF P90 Cutoff | 0.031319 | 0.028986 |
| Positive Queries Top-1 RRF P10 Cutoff | 0.016393 | 0.016393 |
| **Rule A (Rank-based P90: score not in top decile of positives)** | | |
| - Abstention Count | 14 / 14 | 14 / 14 |
| - Abstention Rate | 100.0% | 100.0% |
| - False Positive Rate ($1 - \text{Abstention}$) | 0.0% | 0.0% |
| **Rule B (Rank-based P10: score below bottom decile of positives)** | | |
| - Abstention Count | 0 / 14 | 0 / 14 |
| - Abstention Rate | 0.0% | 0.0% |
| - False Positive Rate ($1 - \text{Abstention}$) | 100.0% | 100.0% |
| **Rule C (Cosine Threshold: similarity < 0.50)** | | |
| - Abstention Count | 0 / 14 | 0 / 14 |
| - Abstention Rate | 0.0% | 0.0% |
| - False Positive Rate ($1 - \text{Abstention}$) | 100.0% | 100.0% |

---

## 6. Scoped vs Unscoped Comparison Summary

| Metric | Scoped Retrieval | Unscoped Retrieval | Delta (Scoped − Unscoped) |
|---|---|---|---|
| **hit@1** | 60.6% (151/249) | 50.6% (126/249) | 10.0% |
| **hit@3** | 92.8% (231/249) | 82.7% (206/249) | 10.0% |
| **recall@3** | 0.928 | 0.827 | 0.100 |
| **MRR** | 0.750 | 0.649 | 0.101 |
| **search_ms (mean)** | 280.3ms | 1095.6ms | -815.3ms |
| **search_ms (p50)** | 240.8ms | 1043.8ms | -803.0ms |

---

## Ablation Results (Gate 6)

*(Scoped mode, $n=249$ answerable + $14$ negatives, cache-warm `263/263` queries, `0` API calls)*

| Config | Scoped hit@3 | Scoped hit@1 | Scoped MRR |
|---|---:|---:|---:|
| Dense-only | **93.2%** | **61.5%** | **0.757** |
| Hybrid RRF | 92.8% | 60.6% | 0.750 |
| Sparse-only | 6.8% | 6.0% | 0.064 |
| ef_search=40 | 92.8% | 60.6% | 0.750 |
| ef_search=100 | 92.8% | 60.6% | 0.750 |
| ef_search=200 | 92.8% | 60.6% | 0.750 |
| k=30 | 92.8% | 60.6% | 0.750 |
| k=60 | 92.8% | 60.6% | 0.750 |
| k=100 | 92.8% | 60.6% | 0.750 |

### Comparison to Phase 38 Ablation (`v3.0.0` vs `v3.1.0`)

| Config | v3.0.0 | v3.1.0 | Δ | Interpretation |
|---|---:|---:|---:|---|
| Dense-only | 84.7% | **93.2%** | +8.5 pp | Tracks scoped eval lift; ranks #1 overall |
| Hybrid RRF | 83.9% | **92.8%** | +8.9 pp | Tracks scoped eval lift; slightly below dense-only |
| Sparse-only | 4.0% | **6.8%** | +2.8 pp | Natural-language queries rarely match exact lexical terms |
| Gap (dense − hybrid) | +0.8 pp | **+0.4 pp** | −0.4 pp | Narrowed within noise; dense-only still ≥ hybrid |

**Verdict — Null Result Confirmed (Outcome A):** Dense-only still beats Hybrid RRF (`93.2%` vs `92.8%`, `+0.4 pp` scoped; `83.5%` vs `82.7%`, `+0.8 pp` unscoped), and all `ef_search` (`40/100/200`) and RRF `k` (`30/60/100`) sweeps remain completely flat at `92.8%`. **Hybrid RRF's contribution is below measurement noise at this corpus size regardless of label quality.**

---

## Known regression (1/249)

`s-notifications-002-p2` moved from PASS to FAIL after relabeling. Seed was the sole X20-alignment case (new gold at retriever rank 4–20 for the `-m` variant). `-m` and `-p1` variants of the same seed were unaffected. Net acceptable cost of an otherwise 22-query net gain.
