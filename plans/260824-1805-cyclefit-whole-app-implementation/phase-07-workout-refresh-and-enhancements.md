---
phase: 7
title: "Workout Refresh and Enhancements (M6 — post-MVP)"
status: completed
priority: P3
effort: "2w+"
dependencies: [6]
---

# Phase 7: Workout Refresh and Enhancements (M6 — post-MVP)

## Overview

Novelty-driven accessory refresh (stable compounds preserved), interest
scoring, saved-inspiration ranking; then optional enhancements (push
notifications, workout importers, analytics, more progression strategies).

## Assumptions

**(Deepest revision-pass exposure — this file is intentionally the least
file-path-specific; expect rewrites. Escape hatch: if 2 consecutive revision
passes rewrote >50% of Phase 6/7 tasks, this phase drops to outline depth.)**

- Novelty preference (consistent/balanced/fresh/experimental) stored since
  onboarding (user_profiles.novelty_preference) — unused until now by design.
- user_exercise_preferences populated by Phase 3+ usage (times_performed,
  last_performed_at) and Phase 6 approvals (interest_score).
- Refresh logic is deterministic eligibility (domain) + AI selection among
  allowed options — same safety chain as Phase 5; novelty NEVER overrides
  safety/equipment/progression/recovery/goals.
- Push: iOS installed-PWA push works (16.4+, no silent push — research
  report); VAPID via web-push lib; push_subscriptions table shape fixed.

## Requirements

- Refresh system: boredom signal (frequently skipped + declining interest +
  long tenure) into cycle_reviews.metrics; eligibility classifier
  (successful compounds → keep; stalled/disliked accessories → refresh
  candidates; pain-flagged → blocked); saved-inspiration ranking
  (interest_score, novelty fit, muscle-role match); allowed-actions gain
  refresh options; AI explanations for every swap ("kept X because
  progressing; replaced Y with saved Z — same accessory role, you asked for
  variety").
- Enhancements (each independently shippable, priority order):
  1. Push notifications (rest complete, workout reminder, cycle ending, AI
     plan ready, inspiration analyzed) — opt-in, app functional without.
  2. Workout history importers: WorkoutImporter interface (detect/parse) +
     Strong CSV first, then Hevy/FitNotes/generic CSV; unknown exercises →
     mapping review, never dropped.
  3. Analytics views (volume/muscle trends, e1RM charts, PR timeline).
  4. Additional progression strategies (percentage_based, training_max,
     volume, 5/3/1-style) via existing registry.
  5. wger importer (lowest priority; PRODUCT_SPEC.md §4 boundaries: study/
     import-source only, never fork/copy/backend).

## Related Code Files

Child plan: [`260909-0947-workout-refresh-and-enhancements`](../260909-0947-workout-refresh-and-enhancements/plan.md)
(six phases; ownership table there).

- Refresh: `src/lib/reviews/contract.ts`, `src/domain/review/{allowed-actions,explanations}.ts`
  (+ new `exercise-role`, `refresh-eligibility`, `refresh-ranking`),
  `src/server/services/{cycle-review,ai-next-cycle,cycle-activation}.ts`,
  `src/domain/planning/validate-next-cycle.ts`, `src/server/ai/prompts/next-cycle-v1.ts`,
  `src/server/db/schema/exercises.ts` (`user_exercise_preferences`, gaining writers).
- Importer: `src/server/imports/{csv,workouts/*}.ts`, `src/server/services/workout-import.ts`,
  `src/server/db/schema/imports.ts`, `src/app/api/imports/**`, `src/features/history/**`.
- Analytics: `src/server/stats/repository.ts`, `src/app/api/stats/**`, `src/features/stats/**`.
- Push: `src/server/db/schema/notifications.ts`, `src/server/push/**`, `src/lib/push/**`,
  `src/app/api/push/**`, `src/app/sw.ts`, `src/features/settings/notifications-section.tsx`,
  `src/server/env.ts` (`ENABLE_PUSH`).
- Progression: `src/domain/progression/{policies,strategy-map,one-rm,next-prescription}.ts`,
  `src/lib/cycles/plan-input.ts`, `src/features/cycles/exercise-settings-sheet.tsx`,
  `src/server/db/schema/workouts.ts` (`progression_strategy`, `training_max_kg`).

## Implementation Steps (outline depth)

1. Revision pass (mandated) — reconcile with everything shipped.
2. Boredom/interest metrics additive into review jsonb; eligibility domain
   module + tests.
3. Refresh options into allowed-actions; planner prompt v2 (novelty
   instructions); explanation requirements.
4. Dogfood a "fresh"-novelty cycle; evaluate swap quality.
5. Enhancements in priority order, each with own tests; stop where value
   plateaus (user call per item).

## Success Criteria

- [x] With novelty=fresh: compounds preserved, ≥1 sensible accessory refresh proposed with explanation; novelty=consistent proposes none — `tests/integration/cycle-review.test.ts`, `e2e/refresh.spec.ts` (2026-09-09); "sensible" on real data stays a dogfood question
- [x] Pain-flagged/equipment-invalid exercises never enter refresh proposals (gate test) — gate 13 refresh rows in `tests/unit`, `forged_refresh` invalid in `tests/integration/ai-next-cycle.test.ts`; candidates come only from `findPlanningCandidates` plus approved inspirations
- [ ] Push round-trip works on installed iPhone PWA (if built)
- [x] Strong CSV import maps or queues every row — zero silent drops — counts identity in `tests/integration/workout-import.test.ts`, `e2e/workout-import.spec.ts`
- [x] `pnpm verify` green — its components run individually on `519946a`: format:check, lint, typecheck, unit + dom (2720), integration (923), the Next build in a throwaway worktree, and 68 browser journeys against that build

## Risk Assessment

- Refresh quality is subjective: dogfood-driven tuning; deterministic
  eligibility keeps failures explainable.
- Enhancement sprawl: each item independently shippable; no item blocks
  another; user decides where to stop.

## Revision Log

### 2026-09-07 — distinguish rescheduling from boredom

Phase 3 now plans [same-week rest rotation](../260907-1605-ai-coach-and-plan-controls/plan.md).
Moving a workout to another date does not itself indicate dislike, nonadherence or
boredom. Consume actual completion and explicit preference signals; do not count a
successful rest-day swap as a skipped workout in future refresh eligibility.
This remains post-MVP; no implementation or acceptance status changed.

### 2026-09-09 — revision pass and child plan

Scope chosen by the user: the refresh system plus all four enhancements
(Strong CSV importer, analytics gap, push, progression strategies); the wger
importer stays out. Findings that changed the design:

- `novelty_preference` is stored and reaches `PlannerProfile`, but only the
  first-cycle prompt reads it; review, actions and gates ignore it.
- `user_exercise_preferences` has every column the refresh needs and no writer
  anywhere; the assumption that Phases 3–6 populated it was false. The child
  plan adds the writers (session finish, inspiration approval, review
  suggestion stamp, explicit favorite / "Not for me").
- Skips derive from completed sessions whose day planned the exercise and
  logged no completed set; rest rotations move dates, not day membership, so
  the 2026-09-07 rule holds without special handling.
- `cycle_reviews.metrics` is a strict versioned envelope; the refresh signals
  bump it to version 2. `allowed_action_kind` and `planned_exercise_source`
  are pgEnums, so `refresh_exercise` and `refresh` need a migration.
- Records and per-set e1RMs are stored since `0017` with no screen; Stats
  already draws heatmap, tiles, muscle balance and a per-exercise line.
- Push has a documented table shape and nothing else; there is no scheduler,
  so every trigger in the child plan is in-process and reminders depend on a
  device opening the app.
- Imports have `import_runs.kind = workout_history` and nothing else; sessions
  are already nullable on cycle and day for ad-hoc work.
- Progression has five engine policies behind seven strategies; a training max
  does not exist yet.

Delivery: child plan
[`260909-0947-workout-refresh-and-enhancements`](../260909-0947-workout-refresh-and-enhancements/plan.md),
one foundations wave then five parallel phases. The real-device push criterion
and "dogfood a fresh cycle" stay unverifiable here and remain unchecked.

### 2026-09-09 — child plan shipped

Child plan [`260909-0947-workout-refresh-and-enhancements`](../260909-0947-workout-refresh-and-enhancements/plan.md)
completed the same day: migration `0019`, the refresh system, the Strong CSV
importer, records and volume analytics, opt-in Web Push and four progression
strategies (`a43146a`, `bd3d862`, `519946a`). Every wave-B journey runs from a
worktree build. Two criteria stay unchecked by design: the installed-iPhone
push round-trip needs a device, and "dogfood a fresh cycle" needs the user's
own logs. Open items are listed in the child plan's evidence section; the wger
importer was not built.
