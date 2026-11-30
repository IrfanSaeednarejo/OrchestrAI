# OrchestrAI: Retrieval Evaluation Report (v3.1.0)

**Execution Date:** 2026-11-30  
**Corpus:** 516 active chunks across 42 policy/FAQ documents in PostgreSQL (`knowledge_chunks`)  
**Evaluator Dataset:** `eval/knowledge-golden-dataset.v3.json` (263 active: 249 answerable + 14 negatives; 39 excluded)  
**Embedding Model:** `gemini-embedding-001` (768-dim, taskType `RETRIEVAL_QUERY`)  
**Cache Location:** `scripts/.embed-cache/`  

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
| Wall-Clock Time | 90.03s | 271.98s | 362.01s |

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
| **Overall (All Active Answerable)** | **249** | **151** | **60.6%** | **231** | **92.8%** | **0.928** | **0.750** | **288.4ms** | **256.1ms** | **92.8% [88.9%, 95.4%]** |
| Difficulty: keyword | 79 | 46 | 58.2% | 69 | 87.3% | 0.873 | 0.715 | 316.1ms | 257.4ms | 87.3% [78.2%, 93.0%] |
| Difficulty: paraphrase | 122 | 80 | 65.6% | 118 | 96.7% | 0.967 | 0.794 | 282.2ms | 256.1ms | 96.7% [91.9%, 98.7%] |
| Difficulty: hard | 48 | 25 | 52.1% | 44 | 91.7% | 0.917 | 0.698 | 258.3ms | 255.2ms | 91.7% [80.4%, 96.7%] |
| Variant: paraphrase | 154 | 87 | 56.5% | 140 | 90.9% | 0.909 | 0.719 | 292.1ms | 256.3ms | 90.9% [85.3%, 94.5%] |
| Variant: messy | 95 | 64 | 67.4% | 91 | 95.8% | 0.958 | 0.802 | 282.4ms | 256.0ms | 95.8% [89.7%, 98.4%] |

### Scoped Performance by Document:

| Document ID | $n$ | hit@1 | hit@1 (%) | hit@3 | hit@3 (%) | recall@3 | MRR | search_ms (mean) | Wilson 95% CI |
|---|---|---|---|---|---|---|---|---|---|
| `faq-account-data-deletion-001` | 20 | 13 | 65.0% | 20 | 100.0% | 1.000 | 0.808 | 261.9ms | n < 30 |
| `faq-account-notifications-001` | 21 | 8 | 38.1% | 19 | 90.5% | 0.905 | 0.619 | 469.8ms | n < 30 |
| `faq-account-security-001` | 22 | 13 | 59.1% | 20 | 90.9% | 0.909 | 0.720 | 261.3ms | n < 30 |
| `faq-orders-exchanges-001` | 19 | 12 | 63.2% | 18 | 94.7% | 0.947 | 0.772 | 256.7ms | n < 30 |
| `faq-orders-shipping-001` | 23 | 14 | 60.9% | 21 | 91.3% | 0.913 | 0.754 | 273.3ms | n < 30 |
| `faq-payments-methods-001` | 23 | 18 | 78.3% | 23 | 100.0% | 1.000 | 0.870 | 260.6ms | n < 30 |
| `faq-payments-terms-001` | 21 | 11 | 52.4% | 18 | 85.7% | 0.857 | 0.691 | 260.6ms | n < 30 |
| `pol-account-privacy-001` | 19 | 12 | 63.2% | 18 | 94.7% | 0.947 | 0.772 | 268.5ms | n < 30 |
| `pol-orders-cancellation-001` | 19 | 8 | 42.1% | 18 | 94.7% | 0.947 | 0.667 | 258.2ms | n < 30 |
| `pol-orders-returns-001` | 22 | 13 | 59.1% | 19 | 86.4% | 0.864 | 0.705 | 359.9ms | n < 30 |
| `pol-payments-disputes-001` | 17 | 11 | 64.7% | 15 | 88.2% | 0.882 | 0.745 | 264.9ms | n < 30 |
| `pol-payments-refunds-001` | 23 | 18 | 78.3% | 22 | 95.7% | 0.957 | 0.862 | 256.3ms | n < 30 |

---

## 4. Unscoped Retrieval Evaluation (Full 66-Chunk Corpus)

| Category / Bucket | $n$ | hit@1 | hit@1 (%) | hit@3 | hit@3 (%) | recall@3 | MRR | search_ms (mean) | search_ms (p50) | Wilson 95% CI (hit@3) |
|---|---|---|---|---|---|---|---|---|---|---|
| **Overall (All Active Answerable)** | **249** | **126** | **50.6%** | **206** | **82.7%** | **0.827** | **0.649** | **1032.0ms** | **1024.3ms** | **82.7% [77.5%, 86.9%]** |
| Difficulty: keyword | 79 | 40 | 50.6% | 65 | 82.3% | 0.823 | 0.646 | 1034.2ms | 1025.4ms | 82.3% [72.4%, 89.1%] |
| Difficulty: paraphrase | 122 | 66 | 54.1% | 105 | 86.1% | 0.861 | 0.682 | 1032.5ms | 1024.1ms | 86.1% [78.8%, 91.1%] |
| Difficulty: hard | 48 | 20 | 41.7% | 36 | 75.0% | 0.750 | 0.573 | 1027.1ms | 1023.7ms | 75.0% [61.2%, 85.1%] |
| Variant: paraphrase | 154 | 70 | 45.5% | 124 | 80.5% | 0.805 | 0.607 | 1029.2ms | 1024.0ms | 80.5% [73.6%, 86.0%] |
| Variant: messy | 95 | 56 | 59.0% | 82 | 86.3% | 0.863 | 0.718 | 1036.6ms | 1026.0ms | 86.3% [78.0%, 91.8%] |

### Unscoped Performance by Document:

| Document ID | $n$ | hit@1 | hit@1 (%) | hit@3 | hit@3 (%) | recall@3 | MRR | search_ms (mean) | Wilson 95% CI |
|---|---|---|---|---|---|---|---|---|---|
| `faq-account-data-deletion-001` | 20 | 12 | 60.0% | 20 | 100.0% | 1.000 | 0.767 | 1027.0ms | n < 30 |
| `faq-account-notifications-001` | 21 | 7 | 33.3% | 17 | 81.0% | 0.809 | 0.548 | 1028.5ms | n < 30 |
| `faq-account-security-001` | 22 | 13 | 59.1% | 19 | 86.4% | 0.864 | 0.705 | 1026.2ms | n < 30 |
| `faq-orders-exchanges-001` | 19 | 12 | 63.2% | 18 | 94.7% | 0.947 | 0.772 | 1025.7ms | n < 30 |
| `faq-orders-shipping-001` | 23 | 14 | 60.9% | 20 | 87.0% | 0.870 | 0.732 | 1029.4ms | n < 30 |
| `faq-payments-methods-001` | 23 | 11 | 47.8% | 15 | 65.2% | 0.652 | 0.558 | 1024.9ms | n < 30 |
| `faq-payments-terms-001` | 21 | 9 | 42.9% | 15 | 71.4% | 0.714 | 0.571 | 1074.9ms | n < 30 |
| `pol-account-privacy-001` | 19 | 12 | 63.2% | 16 | 84.2% | 0.842 | 0.719 | 1024.0ms | n < 30 |
| `pol-orders-cancellation-001` | 19 | 6 | 31.6% | 16 | 84.2% | 0.842 | 0.535 | 1027.9ms | n < 30 |
| `pol-orders-returns-001` | 22 | 8 | 36.4% | 16 | 72.7% | 0.727 | 0.530 | 1033.8ms | n < 30 |
| `pol-payments-disputes-001` | 17 | 11 | 64.7% | 14 | 82.3% | 0.824 | 0.726 | 1029.5ms | n < 30 |
| `pol-payments-refunds-001` | 23 | 11 | 47.8% | 20 | 87.0% | 0.870 | 0.659 | 1031.1ms | n < 30 |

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
| **search_ms (mean)** | 288.4ms | 1032.0ms | -743.6ms |
| **search_ms (p50)** | 256.1ms | 1024.3ms | -768.3ms |
