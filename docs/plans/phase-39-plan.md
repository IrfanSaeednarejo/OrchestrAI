# Phase 39 — Specialist-Scope Expansion — PLAN (status: DONE)

## 1. Goal and how it fits the architecture
Expand `SPECIALIST_KNOWLEDGE_SCOPE` in `server/src/knowledge/specialist-scope.ts` from 1 topic per specialist to multi-topic domain scoping (`topics: readonly string[]`) so all 12 corpus topics (42 docs / 516 chunks) are reachable at runtime by the 5 RAG-enabled specialists without changing the RAG Permission Matrix boundary (`profile` and `general_assistant` remain `null`).

## 2. Dependencies satisfied / missing
- **Satisfied**: Phase 37 (`516` active chunks across 12 `(domain, topic)` buckets) and Phase 38 (`v3.0.0` eval + 100% negative rejection).
- **Missing**: Owner merge of `phase/37-corpus-scale` and `phase/38-eval-calibration` into `main` (currently `main` is at `b85728a` / `phase-36-done`), and approval of `OD-39` + this plan.

## 3. Scope IN / scope OUT
- **IN**:
  - Update `KnowledgeScope` in `server/src/knowledge/specialist-scope.ts` to `{ domain: KnowledgeDomain; topics: readonly string[] } | null` per `OD-39`.
  - Update `searchKnowledgeForSpecialist` in `server/src/knowledge/scoped-retrieval.ts` to pass `topics: [...scope.topics]`.
  - Update unit tests in `server/src/knowledge/specialist-scope.test.ts` and `server/src/knowledge/scoped-retrieval.test.ts` (including boundary checks that `profile` and `general_assistant` remain `null` / `NO_KNOWLEDGE_ACCESS` and no cross-domain leakage occurs).
  - Run `npm run lint`, `npm run typecheck`, `npm test` (and verify new topics retrieve cleanly).
- **OUT**:
  - No new specialists, no router/intent taxonomy changes, no schema changes, no protected file edits.

## 4. Open decisions this phase must resolve
- **OD-39** (logged in `docs/OPEN-DECISIONS.md`): Multi-topic `SPECIALIST_KNOWLEDGE_SCOPE` mapping (Option A recommended).

## 5. Steps (small, ordered)
1. **Branch**: Create `phase/39-specialist-scope` from `main` (after owner merges `phase/37-corpus-scale` and `phase/38-eval-calibration`, or from `phase/38-eval-calibration` if approved).
2. **Update scope & retrieval**: Edit `server/src/knowledge/specialist-scope.ts` and `server/src/knowledge/scoped-retrieval.ts` per `OD-39`.
3. **Update unit tests**: Update `server/src/knowledge/specialist-scope.test.ts` and `server/src/knowledge/scoped-retrieval.test.ts` to assert all 12 topics are covered with strict domain isolation.
4. **Verify**: Run `npm run lint`, `npm run typecheck`, `npm test`.
5. **Docs & closeout**: Update `docs/STATUS.md`, `docs/ROADMAP.md` (`[x] 39+ Specialist-Scope Expansion`), `docs/DECISIONS.md`, and `docs/OPEN-DECISIONS.md` (mark `OD-39` resolved).

## 6. Functional requirements
- All 12 topics in `docs/knowledge-base/` are mapped to exactly one specialist within their matching `domain`.
- `profile` and `general_assistant` remain `null` (`NO_KNOWLEDGE_ACCESS`).

## 7. Non-functional requirements
- Zero cross-domain retrieval leakage; `retrieveKnowledge` contract unchanged.

## 8. Acceptance criteria
- `npm run lint` (0 errors)
- `npm run typecheck` (0 errors)
- `npm test` (all tests pass, test count >= 768)

## 9. Risks and what would make you stop and ask
- Any existing integration test or specialist prompt assuming single-topic retrieval fails due to multi-topic expansion.

## 10. Docs to update on completion
- `docs/STATUS.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md`, `docs/OPEN-DECISIONS.md`, `docs/plans/phase-39-plan.md`.

STOP here and request approval.
