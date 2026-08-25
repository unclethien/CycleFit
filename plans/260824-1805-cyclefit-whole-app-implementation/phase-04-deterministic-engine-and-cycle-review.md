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

## Assumptions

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

## Requirements

- Functional: ProgressionStrategy registry (manual, linear, double,
  bodyweight, time, amrap, repetition); global guards (pain, insufficient
  history); per-set-completion PR + e1RM detection (on sync, server-side);
  stall counting; deload option generation; cycle review computation →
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
- Create: `src/domain/progression/{types.ts,registry.ts,guards.ts,`
  `strategies/{linear,double,bodyweight,time,amrap,repetition,manual}.ts,`
  `stall.ts,deload.ts,explanations.ts}` + exhaustive `__tests__/`
- Create: `src/domain/metrics/{adherence.ts,completion.ts,trends.ts,`
  `effort.ts,review.ts}` + tests
- Create: `src/domain/records/{prs.ts,e1rm.ts}` + tests
- Create: `src/server/services/{cycle-review.ts,allowed-actions.ts,`
  `deterministic-plan.ts,records.ts}` + repositories
- Create: `src/app/(app)/review/[cycleId]/page.tsx`, `src/features/reviews/*`
- Modify: workout-ops service — hook PR/e1RM detection into set-op apply
- Modify: Today screen — cycle-ending state + review entry point

## Implementation Steps

1. Domain types + registry + guards; strategy implementations one by one with
   tests written alongside (test matrix in PROGRESSION_ENGINE.md).
2. Stall/deload + explanations (exhaustiveness test: every reasonCode has
   template).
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

- [ ] All strategies pass the PROGRESSION_ENGINE.md test matrix (incl. lb/kg increments, rounding, missed-workout exclusion)
- [ ] Pain flag on an exercise blocks all progression options except substitute/recovery/no_change
- [ ] PR + e1RM rows appear from real logged sets; categories correct per modality
- [ ] Cycle review on real 14-day data: adherence/set-completion match hand-computed values exactly
- [ ] Every allowed action carries reasonCode + explanation; blocked actions carry reasons
- [ ] Deterministic draft produced AND transactionally approved with ENABLE_AI=false — cycle 2 activates without AI (goal 3)
- [ ] Zero breaking migrations to Phase 2-3 tables (plan-level criterion)
- [ ] `pnpm verify` green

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

(empty)
