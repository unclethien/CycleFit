---
title: "Phase 6: Progression strategies"
status: completed
---

# Phase 6: Progression strategies

## Overview

Four strategies — `percentage_based`, `training_max`, `volume_progression`,
`wave_531` — as engine policies with rules, bounds, copy, editor support and
gate acceptance. Enum values from phase 1. One agent in wave B.

## Requirements

- `policies.ts`: `Policy` gains `percentage | tm | volume | wave`;
  `POLICIES`, `POLICIES_FOR.reps`, `DELOAD_AFTER` (`percentage: 2, tm: 2, volume: 3, wave: 0`
  — the wave deloads by schedule), `POLICY_NAME`, `POLICY_DESC`, and
  `MAX_SETS` if absent (read `PLANNED_TARGET_BOUNDS.sets`).
- `strategy-map.ts`: the four strategies map to the four policies
  (`repsOnly: false`); `mapStrategy` unchanged otherwise.
- `one-rm.ts`: `trainingMaxOf(reference, factor = 0.9)`; `next-prescription.ts`:
  `ExerciseConfig` gains `referenceMaxKg`, `percentOfMax`, `trainingMaxKg`
  (each `number | null`) and `sessionIndex: number`
  (completed sessions of the exercise in the cycle so far, computed by the
  caller from `entries`). Rules exactly as `plan.md` §"Design contracts ›
  Progression"; `why` templates for each outcome; `first` with a "needs a
  reference max" template when neither a stored e1RM nor a training max
  exists. `applyPrescription` handles percentage loads rounded to the unit's
  plate step (`defaultIncrement`).
- Callers: wherever `nextPrescription` is fed (`src/server/services/cycle-review.ts`
  prescriptions, the workout screen's next-target path, the deterministic
  next cycle) pass `referenceMaxKg` from the user's best stored `estimated_1rms`
  for the exercise and `trainingMaxKg` from `planned_exercises.training_max_kg`.
  Read how `prescribedBundle` and `currentBundle` in `allowed-actions.ts` map
  a prescription to an action and make sure the new kinds produce
  `increase_weight` / `keep` / `decrease_weight` / `increase_sets` sensibly
  (a `wave` week change is `keep` with the wave's `why`). Phase 2 edits
  `allowed-actions.ts` for refresh; touch only `prescribedBundle` there if
  you must, and say so in your report.
- Lib and planning: `labels.ts` names and descriptions; `plan-input.ts`
  `trainingMaxKg` optional on a planned exercise; `edit-permissions.ts`
  (a training max is editable like a load); `validate-first-cycle.ts` and
  `validate-next-cycle.ts` accept the strategies for loaded reps exercises
  only and refuse them for bodyweight, time and cardio modalities;
  `plan-draft.ts` and both prompts' strategy lists (the model may choose them
  only where the modality allows); `template-first-cycle.ts` keeps its current
  defaults.
- Editor: `exercise-settings-sheet.tsx` lists the new strategies for loaded
  reps exercises, shows the `training-max` field (kg/lb per profile) for
  `training_max` and `wave_531`, and `percent-of-max` for `percentage_based`;
  the sheet's copy explains each in one line.
- Tests: `tests/unit/progression-percentage.test.ts`,
  `progression-training-max.test.ts`, `progression-volume.test.ts`,
  `progression-wave.test.ts` table-driven (first, up, hold, deload, bounds,
  unit rounding, no reference); `tests/unit/edit-permissions.test.ts` and
  `cycle-plan-schema.test.ts` extended; DOM test for the sheet's conditional
  fields; integration `tests/integration/progression-strategies.test.ts`
  (a cycle with a `training_max` exercise and two logged sessions → the
  review's prescription and action) against `cyclefit_test_p6` only.
- e2e: extend `e2e/planning.spec.ts` (written not run) with one test that
  picks `training_max` in the sheet, enters a training max, activates and sees
  the Today target derived from it.
- Docs: `docs/PROGRESSION_ENGINE.md` "Policies" and "Strategy mapping"
  tables, a "Reference maxes" paragraph; `docs/PRODUCT_SPEC.md` §15 and
  journey 37.

## Implementation Steps

1. Read `plan.md`, every file in `src/domain/progression/`, `allowed-actions.ts`
   (`prescribedBundle`, `currentBundle`, the decision table), the callers of
   `nextPrescription` (grep), `exercise-settings-sheet.tsx`, `plan-input.ts`,
   `edit-permissions.ts`, both validators, `docs/PROGRESSION_ENGINE.md`,
   existing `tests/unit/*progression*` and `next-prescription` tests.
2. Policies and rules with tests; callers; lib and validators; editor and
   DOM; journey; docs.
3. `pnpm typecheck`, `pnpm lint`, prettier, unit + dom, integration once
   against your own database.

## Todo

- [x] Four policies with table-driven tests and bounds.
- [x] Callers pass reference and training maxes; actions derive sensibly.
- [x] Editor fields, validators, prompts, journey, docs.

## Evidence (2026-09-09)

- Report: `plans/reports/fullstack-260909-progression-strategies.md`; commits `bd3d862`, `519946a`.
- Unit: table-driven first/up/hold/deload rows per policy inside `PLANNED_TARGET_BOUNDS`; gate 7 refuses `training_max` on a bodyweight row; scheduled policies never read as stalled and a light week reads as `keep`.
- Browser (`e2e/planning.spec.ts`): the settings sheet withholds loaded-reps rules on a bodyweight exercise, and a training max entered on a barbell exercise becomes today's opening weight.
- Follow-up fix in `519946a`: the first run offered `training_max` on the starter template's bodyweight row and activation refused the plan; modality now reaches the sheet and the rules are withheld there.
- Open: `PUT /api/cycles/:id` still accepts a loaded rule on a bodyweight row of a manual cycle, which activation does not re-gate.
- Controller gates on `519946a`: format:check, lint, typecheck clean; unit + dom 190 files / 2720 tests; integration 53 files / 923 tests on `cyclefit_test`; Next build in a throwaway worktree; full Playwright suite 68 passed (`chromium` + `chromium-ai`) against that build.

## Success Criteria

- Every new strategy has a first, up, hold and deload row under test and never leaves `PLANNED_TARGET_BOUNDS`; a bodyweight exercise cannot select one; the first-cycle and next-cycle gates accept a valid loaded row and refuse an invalid modality.
