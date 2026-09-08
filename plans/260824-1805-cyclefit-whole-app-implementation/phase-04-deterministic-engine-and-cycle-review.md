---
phase: 4
title: "Deterministic Engine and Cycle Review (M3)"
status: pending
priority: P1
effort: "2w"
dependencies: [3]
---

# Phase 4: Deterministic Engine and Cycle Review (M3)

## Overview

The differentiator: pure-function progression strategies, stall/deload logic,
PRs, e1RM, cycle review (core 6 metrics), allowed-actions generation with
explanations. Built DURING the Phase 3 dogfooding window so the first real
14-day review lands as soon as data exists.

Scope change (2026-09-03): the progression engine half of this phase (the
strategy registry, stall counting, deload generation, e1RM and effort
functions, workout prefill) is delivered by Phase 4 of
`plans/260903-0934-opengym-look-on-cyclefit/`, which ports openGym's
`progression.js`, `history.js` (session reading), `onerm.js` and `effort.js`
to `src/domain/progression/` with openGym's tests translated one for one. The
`ProgressionStrategy` interface in `docs/PROGRESSION_ENGINE.md` is rewritten
there to describe the ported policies and the `set_logs` adapter. What remains
in this phase is the cycle review: the core six metrics, `cycle_reviews`,
allowed-actions generation and the review UI, all consuming the ported
functions.

## Assumptions

- Phase 3 now plans [coach and plan controls](../260907-1605-ai-coach-and-plan-controls/plan.md).
  Reverify shipped revisions/change audit before review work. Same-week rest rotation
  preserves cycle bounds and workout identity; count completed actual sessions against
  the applicable schedule, not a rest swap as a missed workout or a reset archive as
  a completed cycle. Late recovered logs must invalidate affected cached reviews.
  Preserve original prescription snapshots when comparing actuals with edited plans.
- The amended coach slice also owns on-demand deterministic edit permissions from
  existing per-exercise prescriptions. This is not a cycle review or a persisted
  review `allowed_actions` record. Reuse its bundle/provenance checks where suitable;
  this phase still builds review-wide metrics, guards and action assembly.

- docs/PROGRESSION_ENGINE.md is the design authority (strategies, guards,
  reason codes, config shapes) — unchanged by Phase 3 learnings until the
  Phase 3 revision pass says otherwise.
- Phase 3 shipped: set_logs with effort_scale + pain flags + completed
  sessions; planned_exercises.progression_strategy/config columns populated by
  the manual cycle builder.
- Core 6 metrics first (user-accepted): adherence %, set completion %,
  per-exercise progression status, load/e1RM trend, avg RIR/RPE, stall
  detection. Long tail (boredom, duration trend, energy aggregates) additive
  into cycle_reviews.metrics jsonb later — no migration needed.
- Review computed on demand (button on cycle end + auto when cycle
  window closes at first Today visit) — no cron infra.
- Phase 3 continuation [slice 4c](./workout-planner-knowledge.md) plans desired
  frequency, reviewed policy versions and structured per-set/group targets.
  Verify what actually shipped before implementing review: use compatible
  readers and its explicit progression precedence, not an assumed uniform rep
  target. Completed actual logs remain the metric source; evidence retrieval
  does not compute progression or invent allowed actions.

## Requirements

- Functional: consume the ported progression module in
  `src/domain/progression/` (policies, stall counting, deload generation,
  e1RM and effort functions arrive from the openGym look plan's Phase 4; not
  rebuilt here); global guards (pain, insufficient history);
  per-set-completion PR + e1RM detection (on sync, server-side, using the
  ported `onerm` functions); cycle review computation →
  cycle_reviews row; allowed_actions generation (all 13 action kinds, blocked
  flags, reasons); progression explanations (template per reasonCode);
  next-cycle deterministic draft ("Use Deterministic Plan" path — apply
  unblocked progression decisions to previous cycle structure); review screen
  showing metrics + per-exercise status + explanations.
- Non-functional: 100% pure domain functions (no IO), exhaustive unit tests,
  reproducible decisions (same inputs → same outputs).

## Architecture

`src/domain/progression/*` + `src/domain/metrics/*` pure; services fetch
history via repositories, call domain, persist decisions/reviews/actions.
Review pipeline: cycle completion → metrics calc → per-exercise strategy
evaluation → allowed-actions assembly → persistence → UI.

## Related Code Files

- Create: schema — progression_decisions, personal_records, estimated_1rms,
  cycle_reviews, allowed_actions (DATA_MODEL.md). (ai_runs + plan_drafts +
  the plan_draft_id FK now ship in Phase 3 with the AI first cycle.)
- Reuse (delivered by the openGym look plan's Phase 4, not created here):
  `src/domain/progression/*` — ported policies, strategy map, `set_logs`
  adapter, `onerm`, `effort` and their translated tests. This phase adds only
  `src/domain/progression/guards.ts` (pain, insufficient history) if the
  port does not already cover it.
- Create: `src/domain/metrics/{adherence.ts,completion.ts,trends.ts,`
  `effort.ts,review.ts}` + tests
- Create: `src/domain/records/{prs.ts,e1rm.ts}` + tests
- Create: `src/server/services/{cycle-review.ts,allowed-actions.ts,`
  `deterministic-plan.ts,records.ts}` + repositories
- Create: `src/app/(app)/review/[cycleId]/page.tsx`, `src/features/reviews/*`
- Modify: workout-ops service — hook PR/e1RM detection into set-op apply
- Modify: Today screen — cycle-ending state + review entry point

## Implementation Steps

1. Confirm the ported progression module (openGym look plan, Phase 4) is in
   place; add guards (pain, insufficient history) where the port has none,
   with tests.
2. Explanations for the review (exhaustiveness test: every reasonCode has a
   template), mapping the port's `why` tuples to CycleFit reason codes.
3. PR + e1RM detection wired into op apply path; backfill command for the
   dogfood data already logged (`scripts/backfill-records.ts`).
4. Metrics: core 6, versioned jsonb envelope; unit tests incl. timezone/
   cycle-boundary edges (America/Chicago DST inside a 14-day window).
5. Cycle review service + allowed-actions assembly (pain-override rules);
   persistence; integration test on seeded cycle.
6. Deterministic next-cycle draft builder (structure-preserving, applies
   unblocked decisions) → plan_drafts row with ai_run_id null.
7. Review UI: metrics summary, per-exercise cards (status, decision,
   explanation), allowed-actions list; "Use Deterministic Plan" creates draft
   AND approves it via Phase 3's transactional approval service (already
   built for the AI first cycle) — closes the ENABLE_AI=false full loop and
   lets dogfood cycle 2 activate without manual transcription.
8. Run against REAL dogfood data as soon as 14 days elapse; sanity-review
   every decision by hand; fix discrepancies.

## Success Criteria

- [x] The ported progression module's translated openGym tests stay green and PROGRESSION_ENGINE.md describes the ported policies (the strategy test matrix is owned by the openGym look plan's Phase 4)
- [x] Pain flag on an exercise blocks all progression options except substitute/recovery/no_change
- [x] PR + e1RM rows appear from real logged sets via the ported `onerm` functions; categories correct per modality
- [ ] Cycle review on real 14-day data: adherence/set-completion match hand-computed values exactly
- [x] Every allowed action carries reasonCode + explanation; blocked actions carry reasons
- [x] Deterministic draft produced AND transactionally approved with ENABLE_AI=false — cycle 2 activates without AI (goal 3)
- [x] Zero breaking migrations to Phase 2-3 tables (plan-level criterion)
- [x] `pnpm verify` green

## Risk Assessment

- **Decisions look wrong on real data** (config defaults mis-tuned): signal =
  hand-review disagreement; response = adjust config defaults (data), never
  special-case strategy code; log in Revision Log.
- **14-day gate slips** (dogfood started late): engine ships tested on seeded
  fixtures; real-data validation moves to Phase 5 window — do NOT block Phase 5
  code on it, only block AI-draft approval on a real review existing.
- **Metric-scope creep**: >6 metrics before first real review = stop signal;
  additive later.

## Revision Log

### 2026-09-08 — cycle review and deterministic next cycle shipped

The child plan
[Cycle review and deterministic next cycle](../260908-1639-cycle-review-and-deterministic-next-cycle/plan.md)
completed the same day (`4d2acd4` … `db3c74c`): records and e1RM rows at
finish with a backfill, the six metrics, all thirteen actions with reasons,
the review screen with Today and plan-list entry points, and a next cycle
drafted from the review and approved on the plan screen with no model — the
old cycle completes and the new one activates in one transaction, proven in a
browser journey. Every criterion above is checked except the real-data one,
which waits for fourteen days of the user's logs. The `pnpm verify` line is
evidenced by its parts: format, lint, typecheck and tests in the repo and the
production build from a worktree, since the user's dev server holds `.next`.

### 2026-09-08 — child plan for the remaining scope

The unbuilt half of this phase (records, the six metrics, allowed actions with
explanations, the review screen and the deterministic next cycle) is planned in
[Cycle review and deterministic next cycle](../260908-1639-cycle-review-and-deterministic-next-cycle/plan.md),
four phases: schema and contract, pure domain, services and routes, interface
and journeys. `progression_decisions` is not created: the engine stays stateless
and the persisted `allowed_actions` rows carry each decision and its reason. No
criterion above is checked by this planning revision; the real-data gate stays
open until fourteen days of the user's logs exist.

### 2026-09-07 — account for explicit plan changes

The new Phase 3 child plan adds user-requested changes, not computed progression.
This phase still owns the six metrics and allowed actions. Review calculations
must distinguish rest rotation, untouched-cycle archival and real missed workouts.
No review implementation or real-data gate was completed by this planning update.

Subsequent readiness amendment: user accepted a bounded on-demand edit-permission
layer in Phase 3 that reuses existing deterministic prescriptions. The preceding
distinction means no new cycle-review progression pipeline, not that the coach may
choose numeric targets without deterministic permission. Persisted review actions
and the real-review acceptance gate remain here.

### 2026-09-05 — consume Phase 3 planner-knowledge contracts

Slice 4c was added to the ongoing Phase 3 by user decision. This phase still
owns cycle review and allowed actions, not research tooling or a second policy
store. Preserve its new prescription fields in deterministic next-cycle drafts
and show unsupported nonuniform progression explicitly. No Phase 4 criterion
is checked by this planning revision; real-data verification remains open.
