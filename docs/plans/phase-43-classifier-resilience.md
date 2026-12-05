# Phase 43 — Classifier Resilience Measurement & Acceptance Bar Refinement — PLAN (status: DONE)

> **Closeout note:** 47c deferred-armed; 43.1 complete; 43.2 deferred with armed trigger per OPEN-DECISIONS item 47c.

## 1. Goal
Post-Phase-42 100% verification (27/27 e2e) demonstrated Fix A (client.ts 503 retry) + Fix B (runner contamination retry) resolve the 503→fallback contamination path fully. Phase 43's remaining work is:
1. Measure real classifier unavailability rate over 24h to determine if circuit breaker (47b) is ever needed
2. Refine the 41.5 acceptance bar to distinguish transient API/quota contamination from real failures

## 2. Scope IN
- **47c — 24h production failure rate measurement:** Measure classifier 503/unavailability frequency over 24h to confirm Fix A is sufficient at production rates, or to quantify residual failure rate to inform 47b.
- **47d — 41.5 acceptance bar refinement:** Update 41.5 acceptance criteria documentation to separate transient API/quota contamination from real customer/agent failures (only count as failure if persists after 503-retry exhaustion).
- Phase 42 docs supersession note: record 27/27 = 100% post-fix result in DECISIONS.md.

## 3. Scope OUT (Parked, reopening requires owner approval)
- **47a (fallback target investigation):** Park. Fix A resolved the practical fallback path. Reopen only if 47c shows >1% post-retry classifier unavailability.
- **47b (circuit breaker design):** Park. Reopen only if 47c shows >1% post-retry classifier unavailability.
- Modifying classifier behavior, `parent-graph.ts` fallback logic, taxonomy, or specialists.
- Frozen Phase 40-B/C abstention gate.
- Locked Phase 42 items (42a–h).

## 4. Sub-phases

### 43.1 — Acceptance Bar Refinement (47d) + Docs Supersession
- Update `eval/e2e-rubric-v1.md` (or a new acceptance-bar doc) to explicitly distinguish:
  - "Real failure" = case fails after all retries exhausted (503, contamination, or behavior)
  - "Contamination" = case fails due to transient API/quota event that would succeed on retry
- Update Phase 42 DECISIONS entry with 27/27 addendum (already done by this prompt's §2).
- Gate 1: doc review. Gate 2: commit verification.

### 43.2 — 24h Production Classifier Measurement (47c)
- Instrument: add temporary counter for `classifyMessage` fallback events (or use existing telemetry).
- Measure over 24h production traffic on the live deployment.
- Report: failure rate, error distribution, whether >1% threshold triggers 47a/47b reopening.
- Gate 1: measurement design review. Gate 2: results review + decision (park 47a/b or reopen).

## 5. Dependencies
- Satisfied: Phase 42 merged (7bdaf46) and tagged (phase-42-done); Fix A + Fix B at af2e314; post-fix 100% verification at commit to follow this plan's commit.
- Pending: 43.2 needs 24h of production traffic (no quota block; just wall clock).

## 6. Functional Requirements
- Acceptance bar doc must be unambiguous: which test failures count as "real" vs "contamination."
- Production measurement must be non-invasive: no source changes, only telemetry reading.

## 7. Non-Functional Requirements
- No protected file changes without explicit OPEN-DECISIONS approval.
- No changes to classifier, taxonomy, specialists, or abstention gate.
- Test count unchanged (baseline 812).

## 8. Acceptance Criteria (Phase 43)
- 43.1 complete: acceptance bar doc exists, distinguishes contamination vs real failure.
- 43.2 complete: 24h measurement collected, decision documented (park 47a/b OR reopen with specific thresholds).
- Phase 43 closes with either "Fix A sufficient, 47a/b remain parked" OR "47a/b reopen with data-backed design brief."

## 9. Risks & Stop Conditions
- **Risk 1 (no production traffic):** 24h measurement on live deployment needs real traffic. If <100 queries over 24h, the measurement is statistically weak — accept and re-run at higher-traffic window, OR deprioritize 43.2 to Phase 44.
- **Risk 2 (measurement reveals >1% failure):** 47a/b reopen, expanding Phase 43 scope. Accept — this is the correct outcome of measurement.
- **Stop condition:** If 43.2 measurement can't reach statistical significance, close Phase 43 after 43.1 with a "pending higher traffic" note.

## 10. Docs to Update on Phase 43 Closeout
- `docs/DECISIONS.md`, `docs/STATUS.md`, `docs/ROADMAP.md`, `docs/OPEN-DECISIONS.md` (item 47)

## 11. Estimated Duration
**0.5–1 day** (43.1: 1 hour; 43.2: wall-clock 24h but only ~1 hour active work). Reduced from initial 2–3 day estimate due to Phase 42 post-fix verification.

STOP here and request Gate 1 approval.
