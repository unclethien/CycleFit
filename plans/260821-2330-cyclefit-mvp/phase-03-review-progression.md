# Phase 3 — Cycle review + deterministic progression

## Context links

- Parent plan: [`plan.md`](plan.md)
- Decision record: [`docs/IMPLEMENTATION_PLAN.md`](../../docs/IMPLEMENTATION_PLAN.md) — D3 (steps 1–4), D4, D5, D8
- Depends on: Phase 2 (logged history to compute from)
- Blocks: Phase 4 (AI selects among what this phase enumerates), Phase 6 (rotation policy)

## Overview

- **Date:** 2026-08-21
- **Description:** Deterministic cycle metrics, the allowed-action engine with safety blocking, the default-selection policy that *is* the deterministic planner, plan composition, the full validation set, and the review UI.
- **Priority:** P1
- **Effort:** 16h
- **Implementation status:** pending
- **Review status:** not reviewed

## Key insights

- **The deterministic planner ships before any AI code exists.** This is the load-bearing reason it cannot decay into a stub, and the reason "Use deterministic plan" is a real path in Phase 4 rather than a button that calls the model differently.
- `selectDefaultActions` is only "take the defaults". That is deliberate: it forces all the judgement into `deriveAllowedActions`, where each action is a pure, enumerable, unit-testable object rather than buried in a planner heuristic.
- Actions are **fully parameterized and directly executable** — `{type:'increase_load', slotId, from:100, to:102.5}` — never advisory prose. Phase 4's entire validation strategy depends on an action carrying a concrete `proposedValue` to compare against.
- Action `id` is a **stable content hash**, so the same enumeration produces the same ids across a regenerate, and `generation_meta` stays replayable.
- Everything in this phase is a pure function over `CycleMetrics`. No AI, no I/O, no clock reads inside the domain — pass dates in.
- Safety rules (brief §25) are enforced here, independently of AI, and cannot be overridden downstream: pain blocks progression, insufficient history damps it, no simultaneous multi-variable increases, caps are configurable, missed workouts are not punished.

## Requirements

1. `computeCycleMetrics` — every brief §23 value, deterministic, pure, including missing-data warnings.
2. `deriveAllowedActions` — brief §24 action types, each with `id`, `scope`, `currentValue`, `proposedValue`, `reasonCode`, `explanation`, `blocked`, `blockingReasons`; grouped by decision point; exactly one `isDefault` per group.
3. Safety policy (brief §25) enforced inside the engine.
4. `selectDefaultActions` — total over any action set.
5. `composePlan` — deterministic materialization into a `draft` cycle.
6. Full brief §42 validation set as a reusable validator.
7. Cycle review UI (brief §23 output) and a deterministic next-cycle draft + approval transaction.
8. Property tests per D3.
9. `AI_SAFETY.md` written from stub.

## Architecture

```
logged history (immutable)
   ↓ computeCycleMetrics                    pure
CycleMetrics
   ↓ deriveAllowedActions(metrics, prefs, equipment)    pure
AllowedActionSet  — grouped by slot, one isDefault per group, blocked flags set
   ↓ selectDefaultActions                   pure, total       ← the deterministic planner
Selection
   ↓ composePlan(previousCycle, selection)  pure
DraftCycle
   ↓ validatePlan(draft, allowedSet, profile)  ← brief §42, reused verbatim by Phase 4
   ↓ approve → one transaction: archive outgoing → activate draft   (D4 ordering)
```

`generation_source = 'deterministic'`; `generation_meta` stores the `AllowedActionSet` snapshot + selected ids.

## Related code files

| Path | Action | Purpose |
|---|---|---|
| `src/domain/metrics/cycle-metrics.ts` | create | Every §23 value; pure |
| `src/domain/metrics/types.ts` | create | `CycleMetrics`, per-exercise performance, warnings |
| `src/domain/progression/actions.ts` | create | Action discriminated union + content-hash id |
| `src/domain/progression/derive.ts` | create | `deriveAllowedActions` |
| `src/domain/progression/safety.ts` | create | §25 rules: pain block, caps, damping, single-variable |
| `src/domain/progression/select-defaults.ts` | create | `selectDefaultActions` (total) |
| `src/domain/planning/compose-plan.ts` | create | `composePlan` |
| `src/domain/validation/validate-plan.ts` | create | Full §42 set; shared with Phase 4 |
| `src/domain/validation/types.ts` | create | Validation error shapes (machine-readable for repair) |
| `src/server/services/review-service.ts` | create | Assemble review; generate deterministic draft |
| `src/server/services/plan-approval-service.ts` | create | Approval transaction (archive → activate) |
| `src/app/api/cycles/[id]/review/route.ts` | create | `GET` review payload |
| `src/app/api/cycles/[id]/draft/route.ts` | create | `POST` deterministic draft |
| `src/app/api/cycles/[id]/approve/route.ts` | create | `POST` approve draft |
| `src/features/reviews/review-summary.tsx` | create | Cards, not a table |
| `src/features/reviews/plan-diff.tsx` | create | Previous vs proposed diff (reused in Phase 4) |
| `tests/unit/metrics/*.test.ts` | create | Adherence, set completion, RIR, duration trends, skips |
| `tests/unit/progression/*.test.ts` | create | Pain block, caps, damping, single-variable, novelty |
| `tests/unit/planning/compose-plan.property.test.ts` | create | Property tests per D3 |
| `tests/integration/deterministic-approval.test.ts` | create | Approve with AI off; `set_logs` checksum unchanged (D5) |
| `e2e/cycle-review.spec.ts` | create | Flow 9 |
| `docs/AI_SAFETY.md` | modify | Grow from stub |
| `docs/DECISIONS/0003-*.md`, `0004-*.md`, `0005-*.md` | modify | Finalize D3/D4/D5 ADRs |

## Implementation steps

1. **Metrics.** `computeCycleMetrics` over a cycle's plan + logs: scheduled/started/completed workouts, adherence, planned vs completed working sets, completion %, per-exercise performance and progression, average RIR, duration trend, frequently skipped exercises, substitutions, pain flags, recovery feedback, boredom signals, missing-data warnings. Pure; dates injected. Unit tests per value including empty and sparse history.
2. **Action model.** Discriminated union covering every brief §24 type. Content-hash `id` over `(type, slotId, from, to, reasonCode)`. Group by decision point. `blocked` + `blockingReasons` on the action itself so the UI and the AI prompt see the same truth.
3. **Safety policy.** `safety.ts`: pain on a slot blocks progression actions for that slot; insufficient history (configurable minimum sessions) damps to `keep`; no two difficulty variables increase in the same slot in one cycle unless policy explicitly allows; configurable progression caps (absolute + percentage); missed workouts produce `no_change`, never a punitive decrease. Every rule gets a named unit test.
4. **Derive.** `deriveAllowedActions` composes metrics + preferences + equipment + safety into the grouped set, choosing exactly one `isDefault` per group — smallest safe progression, respecting the novelty dial for rotation candidates. This is where the judgement lives.
5. **Default selection.** `selectDefaultActions` walks groups and takes defaults. Property test: **total** over any generated action set (never throws, never returns a partial selection).
6. **Compose.** `composePlan(previousCycle, selection)` materializes a `draft` cycle: 14 days, unique offsets, targets applied from selected actions, unchanged slots carrying previous values. Property tests: output always passes `validatePlan`; identical inputs produce byte-identical drafts.
7. **Validator.** `validatePlan` implementing brief §42 in full, returning machine-readable errors (Phase 4 feeds them back for repair). Property test: no valid draft is rejected.
8. **Review UI + approval.** Review screen (cards/diffs, not a table) showing every §23 metric with missing-data warnings surfaced honestly. `POST draft` generates deterministically; approval runs the D4 transaction, writing `generation_source='deterministic'` and `generation_meta`. Integration test checksums `set_logs` before and after approval and asserts equality (D5 layer 3).
9. **Docs.** Grow `AI_SAFETY.md`: the safety rules, why they are enforced outside AI, and the no-medical-claims boundary. Finalize ADRs 0003–0005.

## Todo list

- [ ] `computeCycleMetrics` — every §23 value + missing-data warnings, unit-tested
- [ ] Action discriminated union + stable content-hash ids + grouping
- [ ] Safety policy (§25): pain block, caps, damping, single-variable, no punishment
- [ ] `deriveAllowedActions` incl. `isDefault` choice per group
- [ ] `selectDefaultActions` + totality property test
- [ ] `composePlan` + determinism and validity property tests
- [ ] `validatePlan` — full §42 set, machine-readable errors
- [ ] Review UI + deterministic draft + approval transaction + checksum test
- [ ] `AI_SAFETY.md` + ADRs 0003–0005

## Success criteria

- A next cycle is generated and approved with **AI entirely off** (no gateway vars set at all).
- Every §23 metric has a unit test, including empty-history and single-session cases.
- Pain flag on a slot ⇒ no progression action for that slot is `isDefault`, and all progression actions there are `blocked` with a reason.
- Insufficient history ⇒ defaults collapse to `keep`; no aggressive progression.
- No composed plan increases two difficulty variables in one slot in one cycle.
- Missed workouts produce `no_change`, never a decrease framed as a penalty.
- `selectDefaultActions` is total (property test over generated action sets).
- `composePlan` output always passes `validatePlan` (property test).
- Same inputs ⇒ identical draft (determinism property test).
- `set_logs` checksum identical before and after a full plan approval.
- `generation_meta` contains the action-set snapshot and selected ids, sufficient to replay.
- e2e flow 9 green. `pnpm verify` + `pnpm test:integration` green.

## Risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Impoverished action enumeration ⇒ boring plans | Medium | High | Enumerate all §24 types incl. `move_workout`, `shorten_workout`, `add_recovery`; novelty dial drives rotation candidates |
| Safety rule interacts badly with another | Medium | **Critical** | Named unit test per rule + combination tests (pain + stall, pain + novelty, sparse + cap) |
| `selectDefaultActions` partial on some set | Medium | High | Totality property test; a group without a default is a derive-time invariant violation, not a select-time fallback |
| Validator rejects valid deterministic plans | Medium | High | Property test asserting composed plans always validate — catches over-strict rules before Phase 4 |
| Content-hash ids unstable across regenerate | Low | Medium | Hash only semantic fields; explicitly exclude ordering and timestamps |
| Metrics wrong on sparse data, silently | Medium | High | Missing-data warnings are a first-class output, surfaced in the UI |

## Security considerations

- This phase reads pain flags and notes. Metrics output carries **aggregates and flags**, not raw note text, so Phase 4's prompt cannot casually leak free text.
- No medical claims anywhere in `explanation` strings or review copy. Pain blocks progression and says so neutrally; it never diagnoses and never advises training through pain.
- Progression caps are configuration, not user input from the client; cap values are server-side only.
- Review endpoints are ownership-checked; a cycle id from another user returns 404.
- `generation_meta` is stored server-side and never rendered raw to the client; it may contain the full action set but no credentials.

## Next steps

Phase 4 — [AI planner](phase-04-ai-planner.md). It reuses `validatePlan` and `composePlan` verbatim and
adds no new numeric authority.
