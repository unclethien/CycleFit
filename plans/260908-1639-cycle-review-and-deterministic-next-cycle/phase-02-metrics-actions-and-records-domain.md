---
title: "Phase 2: Metrics, actions and records domain"
status: completed
---

# Phase 2: Metrics, actions and records domain

## Overview

Three agents in parallel on disjoint directories, all pure except the records
service. A: records (domain + service + finish hook + backfill). B: the six
metrics. C: allowed actions, explanations and the deterministic next-cycle
payload builder. Everything consumes `src/domain/progression/` as it stands
and the contract from phase 1.

## Requirements

### A — Records (`src/domain/records/`, `src/server/services/records.ts`)

- `src/domain/records/e1rm.ts`: from a completed working set of a strength
  modality (see `sessionModeFor` in `from-cyclefit.ts`; only `reps` mode with
  logged load > 0 qualifies; bodyweight rows use `loggedWeightKg`), an
  `estimate1RM` with the default formula and the rep cap from `one-rm.ts`.
  Returns null for anything the formula does not cover.
- `src/domain/records/prs.ts`: `recordCandidates(modality, sets)` → the
  category/value/secondary/setLogId tuples a session offers:
  `highest_load` and `most_reps_at_load` (reps mode, load > 0),
  `highest_e1rm` (from e1rm.ts), `longest_duration` (time mode),
  `longest_distance` and `fastest_pace` (cardio, distance and duration
  present; pace as seconds per km, lower is better). `beats(current, candidate)`
  decides replacement per category (pace lower wins; most_reps_at_load wins
  when load is higher, or equal load and more reps).
- `src/server/services/records.ts`: `refreshSessionRecords(tx, userId, sessionId)`
  reads the session's completed working sets, writes `estimated_1rms` rows
  (insert, skip existing set_log_id) and upserts `personal_records` when a
  candidate beats the stored best. Called from `finishSession` in
  `src/server/repositories/sessions.ts` after the status update, inside the
  same transaction. Idempotent: a replayed finish changes nothing.
- `scripts/backfill-records.ts` (node, same env loading as `db-migrate.ts`):
  iterates completed sessions oldest first and calls the same service; prints
  counts; safe to rerun.
- Tests: unit for both domain files (each category, the rep cap, bodyweight,
  pace direction); integration `tests/integration/records.test.ts` using
  `tests/fixtures/workout-plan.ts` and the ops route helpers: finish a session
  → rows; finish a second better session → record replaced, old e1RM rows kept;
  replay → unchanged. `workout-ops-appliers.test.ts` untouched unless a hook
  assertion is natural there.

### B — Metrics (`src/domain/metrics/`)

- Inputs are plain records the service assembles (types in
  `src/domain/metrics/inputs.ts`): the cycle (`startsOn`, `endsOn`,
  `timeZone`, days with `isRest`, planned exercises with the engine's
  `PlannedTargets` and `progressionStrategy`, `plannedSets` when present),
  sessions of the cycle (status, `workoutDayId`, `startedAt`, `completedAt`,
  `estimatedMinutes` of the day, exercise logs with `HistorySetRow` sets and
  `painFlag`), check-ins in the window (soreness), records achieved in the
  window (count).
- `adherence.ts`: scheduled = days with `isRest === false`; completed = distinct
  workout days with a `completed` session (a second session on the same day
  counts once); abandoned counted separately. `adherencePct = completed /
scheduled × 100`, two decimals, 0 when nothing scheduled. A session whose
  `workoutDayId` no longer exists in the cycle (day deleted by an edit) counts
  as completed but not against a day: exposed as `unscheduledSessions`.
- `completion.ts`: over completed sessions only: plannedSets = the planned
  exercise's working set count (`plannedSets.length` without warm-ups when
  present, else `sets`), completedSets = ticked non-warm-up set rows capped at
  planned per exercise log (extra sets do not inflate); substituted logs count
  against the planned exercise they replaced. `setCompletionPct`.
- `trends.ts`: per exercise, first and last completed session inside the
  window: e1RM best (`bestEstimateOf`) for reps mode with load, else best load,
  duration for time mode, reps for load-free work; `null` when fewer than two
  sessions.
- `effort.ts`: `avgRir` from `src/domain/progression/effort.ts` over all
  completed working sets with a rating; RPE rows converted with `toScale`.
  `missingData` gains `effort` when fewer than half the sets are rated.
- `review.ts`: `computeReviewMetrics(input): ReviewMetrics` assembling the
  envelope; per-exercise `status` and `stallCount` come from `prescribe` /
  `stallCount` over the cycle's sessions of that exercise (history newest
  first, as `workout-prescriptions.ts` feeds them), `pain` when any session in
  the window carries the flag; `stalls` when `stallCount >= DELOAD_AFTER[policy]`.
- Tests (`tests/unit/metrics/`): hand-computed fixtures written out in the
  test with the arithmetic in comments; a rest-day rotation case (a day moved,
  still one scheduled day); a DST case (window 2026-10-25 → 2026-11-07,
  America/Chicago, a session at 01:30 on 2026-11-01 counted once); an
  abandoned session; extra sets not inflating completion; a substituted
  exercise; `missingData`.

### C — Actions, explanations, next-cycle payload (`src/domain/review/`)

- `explanations.ts`: `EXPLANATIONS: Record<ReasonCode, (args) => string>` and
  `explain(reasonCode, args)`; unit test iterates `REASON_CODES` and asserts a
  non-empty sentence for each (exhaustiveness).
- `allowed-actions.ts`: `assembleAllowedActions(metrics, prescriptions,
cycle)` → `AllowedActionView[]` (ids from a `newId` callback so the function
  stays pure). Per exercise, from the engine's prescription kind:
  `up` → `increase_weight` (or `increase_repetitions` for rep-climb / repsOnly,
  or `increase_sets` when the bodyweight branch adds a set); `hold` → `keep`;
  `deload` → `decrease_weight` (rep-climb: `decrease_sets`); `off` → `keep`
  with `progression_off`; `first` → `keep` with `insufficient_history`.
  Always also emit `change_rep_range` (proposed = current, `rep_range_unchanged`,
  blocked unless the exercise stalled), `substitute_exercise` (unblocked,
  proposed null) and `no_change`. Pain (`status === "pain"` or
  `painSessions > 0`): every action except `substitute_exercise`,
  `add_recovery`, `no_change` blocked with `pain_reported`. Fewer than two
  completed sessions of the exercise: `increase_sets`, `change_rep_range`
  blocked with `insufficient_history`. Per workout day: `move_workout` for a
  day never completed (`workout_never_done`, proposed = the nearest rest day
  offset in the same week, reuse `rotate-rest-day.ts` if it fits), and
  `shorten_workout` when completed sessions of that day averaged more than
  125 % of `estimatedMinutes` (`workouts_ran_long`). Per cycle: `add_recovery`
  (unblocked when pain or soreness average ≥ 4, else blocked
  `no_change_needed`), `introduce_inspiration_exercise` (always blocked,
  `inspiration_pipeline_absent`), `keep` at cycle scope (`keep_structure`).
  `current`/`proposed` for exercise actions are `TargetBundle`s from
  `src/domain/planning/edit-permissions.ts`.
- `next-cycle.ts`: `buildDeterministicDraft(previous, actions, startsOn,
reviewId)` → `PlanDraftPayload` (`src/domain/planning/contract.ts`,
  `PLAN_DRAFT_SCHEMA_VERSION`): same days, groups, order, rest pattern and
  strategies as the previous cycle; for each exercise apply its single
  unblocked progression action (`increase_*`, `decrease_*`) to the targets,
  otherwise keep; `allowedActionId` set; `sourceType` `progression` when
  changed, `established` otherwise; `explanation` from the action;
  `summary` names how many exercises moved up, held, deloaded, and how many
  were held for pain; `warnings` lists exercises with `progression_off`
  varying-set sequences (manual only, per PROGRESSION_ENGINE). Loads in kg in
  the payload as today's drafts do; reps/duration as integers.
- Tests: unit for assembly (every kind present, pain rule, insufficient
  history, move/shorten/recovery triggers) and for the draft (structure
  preserved day for day, targets moved exactly as prescribed, pain hold,
  payload validates against whatever schema `first-cycle-generation` uses
  for drafts — read `validate-first-cycle.ts`/`toCyclePlan` and reuse the
  `cyclePlanSchema` check).

## Implementation Steps

1. Each agent reads phase 1's contract module and the files named in its
   section; nothing outside its directories is modified except A's single
   hook in `sessions.ts` and the backfill script.
2. Unit tests first where the arithmetic is hand-computed; then the code.
3. `pnpm typecheck`, `pnpm lint`, unit (+ dom unaffected); only A runs the
   integration project, and only its own new file plus
   `workout-ops-appliers.test.ts`.

## Todo

- [x] A: e1RM and PR domain, records service, finish hook, backfill, tests.
- [x] B: six metrics with hand-computed, rotation and DST cases.
- [x] C: explanations exhaustive, thirteen kinds assembled, deterministic payload builder, tests.

## Success Criteria

- All three report green typecheck/lint/unit; A's integration file passes.
- No file is touched by two agents; no schema change outside phase 1.

## Checkpoint 2026-09-08

Three parallel agents, disjoint files, no conflicts. A: `src/domain/records/`
(`e1rm.ts`, `prs.ts`), `src/server/services/records.ts` called inside the
`finishSession` transaction, `scripts/backfill-records.ts` behind
`pnpm db:backfill-records`; records attach to the exercise actually performed.
Two engine helpers (`sessionModeFor`, `loggedWeightKg`) are restated because the
backfill runs under plain Node, which cannot resolve `@/` imports; both are
test-pinned to the originals. B: `src/domain/metrics/` six modules,
`computeReview` also returns the two percentage columns and
`unscheduledSessions`; an unusable time zone throws rather than reframing days.
C: `src/domain/review/` emits all thirteen kinds per cycle (every exercise gets
the nine exercise-scope kinds, the engine's choice unblocked); a timed deload is
reported as `decrease_weight`; `rotate-rest-day.ts` not reused because it swaps
with a future day. Found: `PlanDraftPayload` carries no load, so the built draft
cannot yet carry an `increase_weight`; phase 3 adds an optional load to the
draft exercise and passes it through activation. Gates: typecheck, lint,
prettier, unit+dom 154 files / 2028 tests; integration `records.test.ts` +
`workout-ops-appliers.test.ts` 88 tests (run once by A). Reports:
`plans/reports/fullstack-260908-phase-2{a-records,b-metrics,c-actions-and-next-cycle}.md`.
