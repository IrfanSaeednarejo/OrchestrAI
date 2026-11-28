# Phase 40-A — Seed Label Re-authoring Against 42-Doc Corpus — PLAN (status: DRAFT)

---

## 1. Goal and how it fits the architecture

The Phase 38 Known Limitations section (committed 2026-11-27, `9f3d3ed`)
establishes that 3 of the 40 scoped hit@3 failures were diagnosed as
**gold-label staleness**: the retriever returns a more specific answer from a
Day 2 doc while the gold label points to a broader section in a Day 1 doc
authored when only 12 docs existed. The 96 seeds were written against the
12-doc corpus; the corpus is now 42 docs. This phase re-authors those 96
seeds against the full 42-doc corpus through an **independent, retriever-
blind labeling process**, produces a v3.1.0 golden dataset, and re-runs the
eval to measure the honest lift from re-labeling.

No code, retriever logic, schema, or DB content is changed. The only
deliverables are updated eval files, a new eval results artifact, and updated
docs. The phase is pure measurement and documentation.

---

## 2. Dependencies satisfied / missing

**Satisfied:**
- Phase 37 complete: 516 chunks / 42 docs / 12 topics in production DB
  (`phase/37-corpus-scale`, merged to `main` by owner).
- Phase 38 complete: v3.0.0 baseline established — Scoped Hit@3 = 83.9%
  (209/249), Unscoped = 65.1% (162/249). Known limitations documented.
  Rule A metric documented in DECISIONS.md. (`phase/38-eval-calibration`)
- Phase 39 complete: `specialist-scope.ts` updated to `{ domain, topics:
  readonly string[] }` for all 5 RAG specialists; all 12 corpus topics
  activated; 772 tests passing. (`phase/39-specialist-scope`)
- Embed cache warm: 263 cached embeddings in `server/scripts/.embed-cache/`
  (confirmed 263 JSON files). Zero API calls needed for retriever queries
  during 40-A.4.
- `eval/seed-labels.json` (96 seeds, fields: `seed_id`, `doc`, `page`,
  `snippet`, `multi_gold_snippets`) — present and readable.
- `eval/seed-labels-resolved.v3.json` (96 resolved seeds with UUIDs and
  chunk_keys) — present.
- `eval/knowledge-golden-dataset.v3.json` (302 queries: 249 active + 14
  negative + 39 excluded) — authoritative; must NOT be overwritten until
  Gate 4 cleared.

**Missing / blocked:**
- **Blocked on merge (OD-40A-a Option B):** Phase 37, 38, and 39 branches must
  be merged to `main` by the owner before `phase/40a-relabel` is created. Do
  not start any branch setup, script creation, or DB work until owner confirms
  merge complete.
- Owner must approve the updated plan (Gate 0 / Gate 1) before any script
  file is created.

---

## 3. Scope IN / scope OUT

**IN:**
- `server/scripts/relabel-candidates.ts` — new script, read-only DB access
  via plain SQL (no retriever functions called).
- `eval/relabel-pool.json` — labeling pool read by the pre-labeling prompt
  (contains ONLY `seed_id`, `query`, `domain`, `topic`, `candidates[]`; NO
  `current_gold_chunk_id` field).
- `eval/relabel-candidates.json` — superset containing everything in
  `eval/relabel-pool.json` PLUS `current_gold_chunk_id` per seed (for owner
  review and alignment check only; never shown to the labeler).
- `eval/relabel-prompt.txt` — canonical labeling prompt created at Gate 1 and
  reviewed by owner before any labeling runs (byte-identical across Gate 2
  and Gate 3).
- `eval/relabel-proposals.json` — Antigravity's pre-labels for all 96 seeds.
- `eval/relabel-owner-decisions.json` — owner's accept/reject/adjust
  decisions on CHANGED and NO_GOOD_CANDIDATE seeds.
- `eval/seed-labels-resolved.v3.1.json` — updated seed resolutions after
  owner decisions.
- `eval/knowledge-golden-dataset.v3.1.0.json` — new golden dataset built
  from approved final_chunk_ids.
- `benchmarks/results/retrieval-eval-v3.1.0-scoped-*.json` — per-query
  results.
- `benchmarks/results/retrieval-eval-v3.1.0-unscoped-*.json`.
- `benchmarks/results/retrieval-ablation-v3.1.0-*.json`.
- `benchmarks/results/retrieval-eval-v3.1.0-summary.md`.
- `docs/STATUS.md` update on completion.

**OUT (must not touch):**
- `docs/knowledge-base/src/*.md` — 12 frozen markdown docs, untouched.
- `server/src/knowledge/` — retriever, chunker, ingest — no changes.
- `server/src/persistence/db/schema.ts` — no schema changes.
- Any migration file.
- `eval/knowledge-golden-dataset.v3.json` — preserved as the v3.0.0
  baseline; v3.1.0 is a NEW file, not an overwrite.
- `server/scripts/run-retrieval-eval.ts` — eval runner unchanged.
- Rule A logic — unchanged (it is a metric; relabeling does not affect it).
- Any source file touched by Phase 37, 38, or 39.

---

## 4. Open decisions this phase must resolve

### OD-40A-a: Branch for Phase 40-A — **[APPROVED: Option B]**

**Question:** Should Phase 40-A operate on its own branch
(`phase/40a-relabel`) branched from `phase/39-specialist-scope` (the latest
unmerged branch), or wait until all three pending phases are merged to `main`
first?

**Options:**
- A: Create `phase/40a-relabel` from `phase/39-specialist-scope` now.
- B (**APPROVED**): Wait for owner to merge phases 37/38/39 to `main`, then
  branch `phase/40a-relabel` from `main`. Do not start any work until owner
  confirms merge complete.

### OD-40A-b: Seed unit of re-labeling — **[APPROVED: Option A]**

**Question:** Re-label at the **seed level** (96 seeds, each seed's
resolution propagated to all its query variants that share `variant_of`),
or at the **query level** (249 answerable queries individually)?

**Options:**
- A (**APPROVED**): Seed level. Each seed `s-X-NNN` resolves to one chunk;
  all query variants (`-p1`, `-p2`, `-m`) inherit that chunk. Matches original
  labeling methodology.
- B: Query level (249 items). Triples owner review burden and splits variants.

### OD-40A-c: Cache source for retriever queries — **[APPROVED: Option A]**

**Question:** For retriever queries during the Gate 4 alignment check, use:
- A (**APPROVED**): Cache-warm `.embed-cache/` embeddings (0 API calls). Note:
  with the whole-bucket candidate pool design, embeddings are no longer used
  for candidate selection at all — cache source is used only by the alignment
  check at Gate 4.
- B: Call the Gemini embedding API (rejected; incurs Tier 2 API cost).

---

## 5. Steps (ordered, with files and failure cases)

### Step 40-A.0 — Branch setup (after Gate 0/1 approval AND owner merge confirmation)

**Files:** none modified.
```
git checkout main
git pull
git checkout -b phase/40a-relabel
```
**Gate 0:** Updated plan approved. Do not start until owner confirms `main` merge is complete.

---

### Step 40-A.1 — Build `relabel-candidates.ts` & `eval/relabel-prompt.txt` (Gate 1)

**Files:**
- NEW: `server/scripts/relabel-candidates.ts`
- NEW: `eval/relabel-pool.json` (labeling prompt input — NO `current_gold_chunk_id`)
- NEW: `eval/relabel-candidates.json` (superset with `current_gold_chunk_id` — owner/alignment use only)
- NEW: `eval/relabel-prompt.txt` (canonical labeling prompt, reviewed by owner at Gate 1 before any labeling runs)

**Design (corrected whole-bucket design, pending Gate 1 confirmation):**

The script reads from the production DB via plain SQL using `pg.Client` with
`DATABASE_URL`. It does NOT import or call `searchDenseScoped`,
`searchSparseScoped`, `searchHybridScopedCTE`, `fuseRrf`, or any retriever
function. It does NOT use `drizzle-orm` queries that invoke the retriever
path. It does NOT compute any lexical overlap or embedding similarity. It is
a **pure SQL + file-read** tool.

**Candidate pool construction per seed (whole-bucket, unranked):**

Actual Phase 37 bucket sizes: `orders/returns: 50`, `orders/shipping: 51`,
`payments/payments: 51`, `payments/refunds: 51`, `account/account_security: 51`,
`account/privacy: 51`, `orders/exchanges: 36`, `payments/methods: 36`,
`account/data_deletion: 35`, `account/notifications: 35`,
`orders/cancellations: 35`, `payments/disputes: 35`.

```
Input per seed:
  seed_id, doc (doc_id), snippet (verbatim text), primary_chunk_id (UUID from
  seed-labels-resolved.v3.json), primary_chunk_key, domain, topic
  (derived from knowledge_doc_versions WHERE doc_id = seed.doc)

Candidate pool (35-53 chunks, deduplicated by chunk_id):

  Slot 1 (1 chunk, mandatory — for owner/alignment reference only):
    The current gold chunk (primary_chunk_id from seed-labels-resolved.v3.json),
    if status = 'active'. If the chunk no longer exists as active, slot 1 is
    empty; record in relabel-candidates.json as current_gold_chunk_id = null.
    (Note: in relabel-pool.json, this chunk is shuffled into candidates[]
    like any other chunk with zero indication that it is the current gold.)

  Slot 2 (EVERY active chunk in the seed's (domain, topic) bucket, unranked):
    SQL: SELECT kc.id AS chunk_id, kdv.doc_id, kc.chunk_key, kc.section_path, kc.content
         FROM knowledge_chunks kc
         JOIN knowledge_doc_versions kdv ON kdv.id = kc.version_id
         WHERE kc.domain = $domain AND kc.topic = $topic AND kc.status = 'active'
         ORDER BY kc.id;
    Exclude the slot-1 chunk to avoid duplication. Do NOT filter, do NOT rank,
    do NOT select a subset — include ALL active chunks in the bucket (35-51
    chunks per seed, depending on topic).

  Slot 3 (1-2 distractor chunks, from adjacent topics):
    Fixed distractor mapping (deterministic, not retriever-based):
      domain=orders, topic=returns    → distractor from topic=shipping
      domain=orders, topic=exchanges  → distractor from topic=cancellations
      domain=orders, topic=shipping   → distractor from topic=returns
      domain=orders, topic=cancellations → distractor from topic=exchanges
      domain=payments, topic=payments → distractor from topic=refunds
      domain=payments, topic=refunds  → distractor from topic=disputes
      domain=payments, topic=disputes → distractor from topic=payments
      domain=payments, topic=methods  → distractor from topic=payments
      domain=account, topic=account_security → distractor from topic=privacy
      domain=account, topic=privacy   → distractor from topic=account_security
      domain=account, topic=data_deletion → distractor from topic=notifications
      domain=account, topic=notifications → distractor from topic=data_deletion
    SQL: SELECT kc.id AS chunk_id, kdv.doc_id, kc.chunk_key, kc.section_path, kc.content
         FROM knowledge_chunks kc
         JOIN knowledge_doc_versions kdv ON kdv.id = kc.version_id
         WHERE kc.domain = $distractor_domain AND kc.topic = $distractor_topic
           AND kc.status = 'active'
         ORDER BY RANDOM() -- seeded: setseed($seed_index/96)
         LIMIT 2;
    One distractor from a different topic in same domain (always present),
    one from an adjacent domain (optional — include only if the seed's topic
    has a confusable adjacent topic; see distractor map above). Do not include
    cross-domain distractors for account seeds (too obviously wrong; defeats
    the purpose).

Randomize order: shuffle the full deduplicated candidate list (Slots 1 + 2 + 3)
using a seeded Fisher-Yates shuffle with seed = seed_id string hash. This
makes presentation order deterministic and reproducible while giving the labeler
zero structural hint about which candidate is "current gold" or "best match".

Tractability note: 35-51 bucket chunks + 1-2 distractors = 35-53 candidates
per seed (~25-40K chars per seed pool, ~6-10K tokens; ~3.4M chars total across
all 96 seeds). Well within Gemini's 1M+ token context window (<1% of context
per seed).

Canonical prompt file (`eval/relabel-prompt.txt`, Gate 1 deliverable):
- Created at Gate 1 and shown to owner for review before any labeling runs.
- Instructs the labeler to:
  1. Read every candidate's full content, not just `section_path`.
  2. Base the decision ONLY on whether candidate content answers the query
     asked — no reference to position, rank, score, or retriever.
  3. Explicitly warn that picking a distractor-topic candidate requires a
     full paragraph of justification.
  4. Select `chosen_candidate_index` (or `NO_GOOD_CANDIDATE`) with 2-3
     sentences of reasoning citing `section_path` and content. (Post-step maps
     `chosen_chunk_id` vs `current_gold_chunk_id` in `relabel-candidates.json`
     to `UNCHANGED` / `CHANGED` / `NO_GOOD_CANDIDATE` so the labeler never sees
     `current_gold_chunk_id`.)
- Any change to `eval/relabel-prompt.txt` after Gate 2 requires re-running the
  pilot before Gate 3. No exceptions.

Output schemas (split to prevent current_gold_chunk_id leakage):

1. eval/relabel-pool.json (READ BY PRE-LABELING PROMPT):
{
  "seed_id": "s-returns-001",
  "query": "<snippet from seed-labels.json — the verbatim source text>",
  "domain": "orders",
  "topic": "returns",
  "candidates": [
    {
      "candidate_index": 1,       // 1-based, in randomized order
      "chunk_id": "uuid",
      "doc_id": "pol-orders-returns-001",
      "chunk_key": "01",
      "section_path": "What is the return eligibility window?",
      "content": "<full chunk content>"
    },
    ...
  ]
  // NO current_gold_chunk_id, NO rrf_score, NO cosine_sim, NO rank, NO similarity, NO distance
}

2. eval/relabel-candidates.json (OWNER REVIEW & ALIGNMENT CHECK ONLY — NEVER SHOWN TO LABELER):
{
  "seed_id": "s-returns-001",
  "query": "<snippet from seed-labels.json — the verbatim source text>",
  "domain": "orders",
  "topic": "returns",
  "current_gold_chunk_id": "uuid or null",
  "candidates": [ ... ] // identical candidates[] array as relabel-pool.json
}
```

**Protected files affected:** none.
**Failure cases:**
- DB unreachable: script exits with non-zero; no output written.
- Seed has fewer active chunks in domain+topic than expected: candidate pool
  may have < 5 items; note in output as `candidate_count_warning: true`.

**Gate 1:** Owner reviews the updated whole-bucket design described above
(not the code output) and confirms before script creation. STOP here.

---

### Step 40-A.2 — Build tool, run, spot-check, pilot 10 seeds (Gate 2)

**Files:**
- `server/scripts/relabel-candidates.ts` (built from Gate-1-approved design)
- `eval/relabel-pool.json` (labeler input — NO `current_gold_chunk_id`)
- `eval/relabel-candidates.json` (owner/alignment superset)

**Spot-check to report at Gate 2:**
1. Candidate count per seed: `{min, max, median}`:
   - `min` candidates per seed `>= 30` (bucket sizes all `>= 35`; if any seed shows `< 30`, **HALT** — bucket was truncated by an unexpected filter).
   - `max` candidates per seed `<= 55` (largest bucket is `51` + `2` distractors = `53`).
   - `median` should be `40–50`.
2. Fraction of seeds where `current_gold_chunk_id` appears in candidates (checked against `relabel-candidates.json`).
3. Confirm: `eval/relabel-pool.json` contains ZERO `current_gold_chunk_id` fields.
4. Confirm: zero fields named `rrf_score`, `cosine_sim`, `rank`,
   `retriever_position`, `similarity`, or `distance` in any candidate object
   in either JSON file.
5. Confirm: script imported no functions from `knowledge.repository.ts`,
   `rrf-reranker.ts`, `hybrid-retrieval.ts`, or any retrieval path.

**Pilot 10 seeds (byte-identical prompt parity with Gate 3):**
The Gate 2 pilot reads ONLY `eval/relabel-pool.json` and uses `eval/relabel-prompt.txt`
(created and owner-reviewed at Gate 1), **byte-identical** to the prompt used for the
Gate 3 full run of 96 seeds. No extra pilot-only guidance may be added or dropped
between Gate 2 and Gate 3. If the pilot reveals a prompt issue, fix `eval/relabel-prompt.txt`
and re-run the pilot before proceeding to Gate 3. No exceptions.
Selection spread: at least 1 seed from each of the following buckets:
- `orders/returns` (the highest-volume topic)
- `orders/exchanges` (s-exchanges-005 is a diagnosed failure)
- `orders/shipping` (s-shipping-004 is a diagnosed failure)
- `payments/payments` (s-payments-008 is a diagnosed failure)
- `payments/refunds`
- `payments/disputes`
- `account/account_security`
- `account/privacy`
- One of the 4 soft-match seeds (`s-exchanges-004`, `s-exchanges-006`,
  `s-notifications-002`, `s-notifications-007`)
- One additional seed from any domain

For each of the 10 seeds, Antigravity reports:
```
Seed: s-X-NNN
Query: "<snippet>"
Chosen candidate_index: N
Reasoning: "Query asks [X]. Candidate N's section_path is '[Y]' and content
  covers [Z]. This directly addresses [X] because [specific evidence from
  content]. Current gold (index M, section_path '[W]') covers [V], which is
  a [different/broader/narrower] question."
Classification: UNCHANGED | CHANGED | NO_GOOD_CANDIDATE
```

**Gate 2:** Owner reviews all 10 pre-labels. Three checks:
1. Reasoning is about content vs. query — not about retriever behavior.
2. **At least 3 CHANGED out of 10 total, AND all 3 of the diagnosed failures
   (`s-shipping-004`, `s-exchanges-005`, `s-payments-008`) must be classified
   `CHANGED`.** If any of those 3 come back `UNCHANGED`, **HALT** — the labeler
   isn't finding what V3 diagnosis told us exists.
3. Candidate pool for at least some seeds includes chunks from different docs
   (not all slots from the same doc as the original seed).

---

### Step 40-A.3 — Full pre-labeling, write proposals, owner diff review (Gate 3)

**Files:**
- `eval/relabel-proposals.json` (new, all 96 proposals)
- `eval/relabel-owner-decisions.json` (created by owner, or by Antigravity
  as a template for owner to fill)

**Pre-labeling:** Antigravity labels all 96 seeds reading ONLY
`eval/relabel-pool.json` and using the **exact, byte-identical prompt file**
validated in Gate 2 (no changes, no extra or dropped guidance). Output per seed:
```json
{
  "seed_id": "s-returns-001",
  "chosen_candidate_index": 1,
  "chosen_chunk_id": "uuid",
  "reasoning": "...",
  "classification": "UNCHANGED | CHANGED | NO_GOOD_CANDIDATE"
}
```

**Summary reported to owner:**
- UNCHANGED: N seeds (kept current gold)
- CHANGED: M seeds (proposed different chunk)
- NO_GOOD_CANDIDATE: K seeds (none of the candidates directly answer query)
- **Cross-topic changes:** C of M `CHANGED` seeds where the new gold chunk's
  `(domain, topic)` differs from the seed's original `(domain, topic)` bucket
  (expected `0–3/96`; if `>5`, stop and investigate whether the prompt is
  over-encouraging cross-topic picks or distractors are too prominent; if `0`,
  report no cross-topic signal).

**Gate 3 — Owner review interface:**

Owner reviews ONLY the M CHANGED seeds + K NO_GOOD_CANDIDATE seeds.

For each **CHANGED** seed, Antigravity displays:
```
Seed: s-X-NNN  |  Domain: X  |  Topic: Y
Query (snippet): "..."

CURRENT GOLD:
  doc_id: ...    chunk_key: XX
  section_path: "..."
  content (first 200 chars): "..."

PROPOSED NEW GOLD:
  doc_id: ...    chunk_key: XX
  section_path: "..."
  content (first 200 chars): "..."

Antigravity reasoning: "..."

Owner decision: [ ACCEPT CHANGE ] [ REJECT — keep current ] [ ADJUST → specify chunk_id ]
```

For each **NO_GOOD_CANDIDATE** seed, Antigravity displays:
```
Seed: s-X-NNN
Query (snippet): "..."
All candidates (section_path + first 100 chars each): [listed]
Antigravity note: "None of these candidates directly answer the query."

Owner decision: [ Select candidate_index N ] [ Keep current gold ] [ Flag for future re-authoring ]
```

Owner logs decisions to `eval/relabel-owner-decisions.json`:
```json
[
  {
    "seed_id": "s-X-NNN",
    "decision": "accept | reject | adjust | keep | future",
    "final_chunk_id": "uuid",
    "notes": "optional owner note"
  }
]
```

**Estimated owner time:** Pilot review ~20 min + UNCHANGED spot-check
(10 samples) ~20 min + CHANGED/NO_GOOD_CANDIDATE diffs (est. 25-40 items × 2
min) ~50-80 min = **~90-120 min total**.

---

### Step 40-A.4 — Build v3.1.0 dataset, run alignment honesty check (Gate 4)

**Files:**
- `eval/seed-labels-resolved.v3.1.json` (updated from owner decisions)
- `eval/knowledge-golden-dataset.v3.1.0.json` (NEW — do NOT overwrite v3.json)
- `eval/alignment-check-v3.1.0.json` (honesty table)

**Build v3.1.0:**
1. Start from `seed-labels-resolved.v3.json`.
2. Apply all owner-approved `final_chunk_id` values from
   `relabel-owner-decisions.json`.
3. Propagate each seed's final chunk to all its query variants in the
   golden dataset (all entries WHERE `variant_of = seed_id`).
4. Write `knowledge-golden-dataset.v3.1.0.json` with `dataset_version:
   "v3.1.0"` and `built_at` timestamp. Keep all other fields identical to
   v3.0.0 (same 302 queries, same exclusions, same negatives — only
   `gold_chunk_ids` may change for affected queries).

**Alignment honesty check (BEFORE re-running eval):**

For each seed where classification = CHANGED and owner decision = accept:
1. Retrieve the top-20 chunks from the retriever using the cached embedding
   for the seed's first query variant. This uses the existing
   `searchDenseScoped` + `searchSparseScoped` + `fuseRrf` path with k=20
   (temporarily increase from k=3 for this diagnostic pass only).
   **Cache-warm confirmation required before this step:**
   `assert: (Get-ChildItem server/scripts/.embed-cache/*.json).Count >= 263`
2. Record:
   - `in_top1`: true if new gold chunk is the #1 result
   - `in_top3`: true if new gold chunk is in results 1-3
   - `in_top20`: true if new gold chunk is in results 1-20

Report the alignment table:
```
Total CHANGED + accepted:                M
  New gold in retriever top-1:           X1  (X1/M %)
  New gold in retriever top-3 not top-1: X3  (X3/M %)
  New gold in retriever top-20 not top-3: X20 (X20/M %)
  New gold NOT in retriever top-20:      Xmiss (Xmiss/M %)
```

Interpretation rules (enforced, not advisory):
- **X1 = M (all changes = retriever top-1): HALT.** Red flag. Require owner to
  spot-check 5 changed seeds for content-based reasoning. If any reasoning
  references retriever position or scores, reject and redo labeling.
- **X1 + X3 = M but X1 < M (all in top-3, spread across ranks 1/2/3): PROCEED**
  with explicit note in eval summary: `"labels align with retriever top-3 but
  not top-1; distribution heterogeneous across ranks 1-3."`
- **Xmiss ≥ 0.2 × M:** Evidence of genuine independent judgment. **PROCEED.**
- **0 < Xmiss < 0.2 × M:** **PROCEED.** Report the ratio honestly (some
  alignment is expected because the retriever is sometimes right).
- **Xmiss = 0 AND X1 + X3 < M:** Some labels outside top-1/3 but all
  within top-20. Report ratio honestly; owner decides whether to proceed.

**Gate 4:** Owner reviews the alignment table. Explicit "PROCEED" required
before Step 40-A.5 begins.

---

### Step 40-A.5 — Re-run eval + ablation with v3.1.0, update docs (Gate 5)

**Files:**
- `benchmarks/results/retrieval-eval-v3.1.0-scoped-<date>.json`
- `benchmarks/results/retrieval-eval-v3.1.0-unscoped-<date>.json`
- `benchmarks/results/retrieval-ablation-v3.1.0-<date>.json`
- `benchmarks/results/retrieval-eval-v3.1.0-summary.md`
- `docs/STATUS.md` (Phase 40-A entry)

**Commands (cache-warm, 0 API calls):**
```
npm run eval:retrieval -- --dataset v3.1.0   # (or npx tsx scripts/run-retrieval-eval.ts)
npm run eval:ablation  -- --dataset v3.1.0   # (or npx tsx scripts/run-retrieval-ablation.ts)
```
*(Exact invocation may require a minor flag addition to run-retrieval-eval.ts
to accept a dataset version argument. If the script hard-codes the golden
dataset path, the path will be updated to point at v3.1.0.json — this is
the only permitted touch to the eval runner in this phase.)*

**Comparison table to report:**

| Metric | v3.0.0 (baseline) | v3.1.0 (new) | Δ |
|---|---|---|---|
| Scoped hit@3 | 83.9% (209/249) | ? | ? |
| Scoped hit@1 | 34.5% (86/249) | ? | ? |
| Scoped MRR | 0.562 | ? | ? |
| Unscoped hit@3 | 65.1% (162/249) | ? | ? |
| Scoped hit@3 — keyword | ? | ? | ? |
| Scoped hit@3 — paraphrase | ? | ? | ? |
| Scoped hit@3 — hard | ? | ? | ? |

**Transition matrix:**
```
Of 40 v3.0.0 failures: N now pass in v3.1.0  (label fix)
                        K still fail          (genuine retrieval miss)
Of 209 v3.0.0 passes:  P now fail in v3.1.0  (label regression — expected small)
                        Q still pass
```

**Dense-only vs. hybrid ablation:** re-run to confirm whether the Phase 38
null result (Δ = -0.8 pts) holds at v3.1.0 labels.

**Commit:** `"phase 40a: re-author seed labels against 42-doc corpus, v3.1.0
golden dataset, re-run eval and ablation"`

---

## 6. Functional requirements

1. The candidate-selection script reads chunks exclusively via raw SQL. It
   calls no function from `knowledge.repository.ts` or any file in
   `server/src/knowledge/`.
2. `eval/relabel-pool.json` (read by the labeler) and
   `eval/relabel-candidates.json` (owner/alignment superset) contain zero
   fields that communicate retriever rank, RRF score, cosine similarity, or
   distance to the query. `eval/relabel-pool.json` also omits
   `current_gold_chunk_id` completely.
3. Candidate order within each seed is randomized deterministically by
   seed_id (same run = same order; re-runs = same order).
4. The current gold chunk always appears in the candidate pool if it exists
   as `status='active'` in the DB. If it does not, `current_gold_chunk_id`
   is set to `null` in `relabel-candidates.json` and a warning is emitted.
5. Each candidate pool includes ALL active chunks in the seed's `(domain,
   topic)` bucket (unranked) plus 1-2 distractors from adjacent topics.
6. `eval/knowledge-golden-dataset.v3.json` is never overwritten. v3.1.0 is a
   new file.
7. If the alignment check at Gate 4 returns X1 = M, execution stops;
   no eval is run until owner spot-checks 5 changed seeds for content-based
   reasoning.
8. All retriever queries during 40-A.4 use the warm embed cache. If any
   cache miss is detected, stop and report to owner before running.

---

## 7. Non-functional requirements

- **Zero Gemini API calls** outside any approved Tier 2 exception. All query
  embeddings come from `.embed-cache/`; chunk embeddings from the DB.
- **No DB writes** except the retriever queries in 40-A.4 (read-only SELECT).
  The candidate-selection script and labeling are entirely read-only.
- **Deterministic:** given the same DB state and seed-labels.json, running
  relabel-candidates.ts twice produces identical output.
- **Reversible:** v3.0.0 baseline is preserved. The v3.1.0 dataset is a new
  file. If the labeling introduces regression, the team can re-run the eval
  against v3.0.0 unchanged.
- **Transparent:** every label change is recorded with a human-readable
  reasoning string and an owner approval decision. No silent changes.

---

## 8. Acceptance criteria

**Gate 1 (plan design & prompt):**
- [ ] Owner confirms corrected whole-bucket candidate-selection design is
  retriever-blind and free of Jaccard/cosine selection.
- [ ] `eval/relabel-prompt.txt` created and reviewed by owner before any
  labeling runs.
- [x] OD-40A-a (`Option B`), OD-40A-b (`Option A`), OD-40A-c (`Option A`) approved.

**Gate 2 (pilot):**
- [ ] `eval/relabel-pool.json` and `eval/relabel-candidates.json` contain
  96 seeds, each with 35–53 candidates (whole bucket 35–51 + 1–2 distractors),
  `min >= 30`, `max <= 55`, `median` 40–50.
- [ ] `eval/relabel-pool.json` contains zero `current_gold_chunk_id` fields.
- [ ] Zero retriever-output fields in any candidate object (verified by grep:
  `Select-String eval/relabel-pool.json, eval/relabel-candidates.json -Pattern "rrf_score|cosine_sim|rank|similarity|distance"` returns no matches).
- [ ] Byte-identical `eval/relabel-prompt.txt` used for Gate 2 pilot (10 seeds)
  and Gate 3 full run (96 seeds).
- [ ] At least 3 of 10 pilot pre-labels are `CHANGED`, AND all 3 diagnosed
  failures (`s-shipping-004`, `s-exchanges-005`, `s-payments-008`) are `CHANGED`.
- [ ] Candidate pool for at least 50% of pilot seeds includes chunks from
  >1 doc.

**Gate 3 (full pre-labels):**
- [ ] `eval/relabel-proposals.json` has exactly 96 entries.
- [ ] Every CHANGED entry has a 2-3 sentence reasoning string.
- [ ] NO_GOOD_CANDIDATE entries have a note explaining why no candidate
  answers the query.
- [ ] Cross-topic change count (`C` of `M` `CHANGED` seeds in a different
  `(domain, topic)` bucket) reported separately (expected `0–3/96`; halt if `>5`).
- [ ] `eval/relabel-owner-decisions.json` contains decisions for all CHANGED
  + NO_GOOD_CANDIDATE seeds (owner filled).

**Gate 4 (honesty check):**
- [ ] Alignment table produced and reported.
- [ ] If X1 = M: execution halted; owner spot-check of 5 changed seeds required.
- [ ] If X1 + X3 = M and X1 < M: proceed with explicit heterogeneity note.
- [ ] If Xmiss ≥ 0.2 × M: proceed flag set.
- [ ] Cache-warm assertion passes before any retriever query.

**Gate 5 (eval re-run):**
- [ ] v3.1.0 scoped + unscoped eval JSON files written.
- [ ] v3.1.0 ablation JSON written.
- [ ] Summary markdown written with both v3.0.0 and v3.1.0 columns.
- [ ] Transition matrix (40 failures × pass/fail in v3.1.0) reported.
- [ ] `docs/STATUS.md` updated.
- [ ] Single commit on `phase/40a-relabel` with message as specified above.

---

## 9. Risks and what would make me stop and ask

| Risk | Likelihood | Mitigation / Stop condition |
|---|---|---|
| Circular labeling bias (Antigravity implicitly biased toward retriever output) | Low-Medium | Gate 4 alignment check is the structural catch. If X1=M, halt unconditionally for 5-seed content spot-check. |
| Candidate pool too small for some seeds | Low | Noted in output; owner sees warning. If any seed has `< 30` candidates (bucket truncated), HALT unconditionally. |
| New gold chunk is from a doc outside the seed's (domain, topic) | Low — by design distractors are from adjacent topics | If Antigravity proposes a cross-topic change, reasoning must explicitly justify why the seed's (domain,topic) scoping is wrong. Flag for owner review even if classified CHANGED. |
| DB returns different active chunks than expected (Phase 37 ingest mismatch) | Very low — V1 confirmed 516 active, 0 null chunk_keys | Before running relabel-candidates.ts, assert `SELECT COUNT(*) FROM knowledge_chunks WHERE status='active'` = 516. |
| Eval runner hard-codes golden dataset path | Low | Minor flag addition to run-retrieval-eval.ts needed; this is the only permitted touch to that file in this phase. If it requires larger refactoring, stop and report. |
| Re-labeling causes large regression (many v3.0.0-passing queries now fail) | Low-medium | Transition matrix will show this. If P > 20 (>8% of passing queries now fail), stop before committing and escalate. That would indicate inconsistent labels. |
| Phase branches not merged before 40-A starts | Medium (scheduling) | Handled by OD-40A-a Option B: wait for owner merge to `main` before branching `phase/40a-relabel`. |

**I will stop and ask if:**
- Any step requires touching a protected file.
- The alignment check shows X1 = M (halt is automatic).
- The candidate pool for >10 seeds has <3 candidates (systematic problem
  with the domain+topic coverage).
- The eval re-run produces a regression of P > 20 previously-passing queries.
- Any DB query during 40-A.4 returns a cache miss.
- Owner review produces an ADJUST decision pointing to a chunk outside the
  candidate pool — I will accept it, but flag it in the alignment check as
  "owner-override, not from candidate pool."

---

## 10. Docs to update on completion

- `docs/STATUS.md`: Phase 40-A entry.
- `docs/DECISIONS.md`: record the final re-labeling decision (OD-40A-a,
  OD-40A-b, OD-40A-c) under a Phase 40-A section.
- `docs/ROADMAP.md`: no checkbox change (Phase 40-A is a sub-phase of an
  unboxed entry in the roadmap).
- `benchmarks/results/retrieval-eval-v3.1.0-summary.md`: primary output.
- `eval/relabel-pool.json`, `eval/relabel-candidates.json`,
  `eval/relabel-proposals.json`, `eval/relabel-owner-decisions.json`,
  `eval/seed-labels-resolved.v3.1.json`,
  `eval/knowledge-golden-dataset.v3.1.0.json`.

---

## Approvals

*(to be filled as gates are cleared)*

- Gate 0 (this plan): `CONDITIONALLY APPROVED` (2026-11-28) — updated with whole-bucket pool, split `relabel-pool.json`, softened alignment check, and pilot-prompt parity; awaiting owner re-review.
- Gate 1 (corrected whole-bucket candidate design): pending owner re-review of updated plan.
- OD-40A-a (branch from `main` after merge): `APPROVED: Option B` (2026-11-28) — do not start until owner confirms merge complete.
- OD-40A-b (seed-level): `APPROVED: Option A` (2026-11-28).
- OD-40A-c (cache-warm, 0 API calls): `APPROVED: Option A` (2026-11-28).
- Gate 2 (pilot 10 seeds): pending
- Gate 3 (full pre-labels + owner diffs): pending
- Gate 4 (alignment check): pending
- Gate 5 (eval re-run): pending

---

## Expected eval impact analysis (3 scenarios)

### Scenario 1 — Best case: Scoped hit@3 → 92%+ (~39 of 40 failures become passes)

Requires: nearly all 40 failures are purely label-staleness (retriever was
correct; gold was wrong). The re-labeled v3.1.0 gold matches what the
retriever already returns. The alignment check would show X1 + X3 close to M.

**However:** if `X1 = M` (all changes equal retriever top-1), this triggers
the Gate 4 circular-warning HALT requiring an owner 5-seed content spot-check.
If `X1 + X3 = M` with `X1 < M` (spread across ranks 1–3), that is a valid
outcome of fixing stale labels and proceeds with an explicit heterogeneity note.

**Verdict:** Valid if `X1 < M` (or if `X1 = M` passes the owner's 5-seed
content-reasoning spot-check).

### Scenario 2 — Middle case: Scoped hit@3 → 87–90% (20–30 failures become passes)

Requires: mixed causes among the 40 failures — some are label-staleness
(the retriever was right), some are genuine retrieval misses (retriever
wrong regardless of label). The alignment check would show Xmiss in the
10–40% range.

**This is the most likely scenario based on the V3 diagnostic pattern.** The 3
sampled failures all showed the retriever returning semantically reasonable
(arguably better) answers from Day 2 docs. If this pattern holds across the
other 37 failures, most are label-staleness. But some failures (especially
hard-difficulty, paraphrase seeds) may be genuine retrieval misses that
re-labeling cannot fix (the retriever would need to rank a correct chunk
higher, not just be pointed at a different correct chunk).

The key diagnostic: of the 17 keyword failures, 14 paraphrase failures, and
9 hard failures — keyword failures are most likely label-staleness (keyword
queries match new doc titles literally), paraphrase failures are mixed, hard
failures are most likely genuine retrieval misses.

**Predicted:** ~20–25 of the 40 label-staleness fixes, ~6–8 genuinely
unrecoverable at this corpus scale. Net scoped hit@3 ≈ 87–90%.

### Scenario 3 — Worst case: Scoped hit@3 → 84–86% (5–10 failures become passes)

Requires: the 40 failures are predominantly genuine retrieval misses — the
retriever's top-3 does not contain the correct chunk regardless of which
correct chunk we label. Re-labeling to Day 2 docs doesn't help because the
retriever can't distinguish them either. The alignment check would show high
Xmiss (many new gold chunks outside top-20).

**Implication if this scenario occurs:** The corpus has an embedding-space
coverage problem or a chunking granularity problem that re-labeling cannot
address. Phase 40-B would need to target the retriever (reranker, embedding
model, or chunk size changes).

**Verdict:** This scenario is the most useful failure mode — it rules out the
label-staleness hypothesis and focuses Phase 40-B correctly.

---

**Most likely prediction:** Scenario 2 (87–90%). The V3 diagnostic showed a
consistent pattern of Day 2 docs outranking Day 1 docs on topically-related
queries — this is a corpus-expansion effect, not a retriever failure. 20–25
of the 40 failures are addressable by re-labeling. The remaining 15–20 are
genuine misses that Phase 40-B must address.

---

## Time estimate

| Activity | Antigravity | Owner |
|---|---|---|
| Step 40-A.0: Branch setup | 5 min | — |
| Step 40-A.1: Build tool | 60–90 min | Gate 1 review: 15–20 min |
| Step 40-A.2: Run tool, spot-check, pilot 10 | 30 min | Gate 2 review: 20 min |
| Step 40-A.3: Full pre-label 96 seeds | 60–90 min | Gate 3 review: 90–120 min |
| Step 40-A.4: Build v3.1.0, alignment check | 30 min | Gate 4 review: 20 min |
| Step 40-A.5: Re-run eval + ablation, docs | 30 min | Gate 5 review: 20 min |
| **Total** | **~4–5 hours** | **~3 hours owner attention** |

**Elapsed calendar time estimate: 2–3 days** (owner review gates dominate;
Antigravity work is fast once gates clear).

---

STOP here and request approval.
