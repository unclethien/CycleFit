# Phase Implementation Report

## Executed Phase

- Phase: phase-06-progression-strategies
- Plan: `plans/260909-0947-workout-refresh-and-enhancements/`
- Status: completed

## Files Modified

Engine and domain:

- `src/domain/progression/policies.ts` (+97/-3) — `Policy` gains
  `percentage | tm | volume | wave`; `POLICIES`, `POLICIES_FOR.reps`,
  `POLICY_NAME`, `POLICY_DESC`, `DELOAD_AFTER` (percentage 2, tm 2, volume 3,
  wave 0); new `MAX_SETS = 6` (pinned inside `PLANNED_TARGET_BOUNDS.sets` by
  test), `DEFAULT_PERCENT_OF_MAX`, `DEFAULT_TM_WORK_PERCENT`,
  `PERCENT_OF_MAX_BOUNDS`, `WAVE_SCHEDULE`, `WAVE_DELOAD_WEEK`.
- `src/domain/progression/strategy-map.ts` (+61/-7) — the four strategies map to
  the four policies with `repsOnly: false`; `LOADED_REPS_STRATEGIES`,
  `REFERENCE_MAX_STRATEGIES`, `TRAINING_MAX_STRATEGIES`, `needsLoadedReps`,
  `strategyAllowsModality`.
- `src/domain/progression/one-rm.ts` (+32) — `TRAINING_MAX_FACTOR`,
  `trainingMaxOf(reference, factor = 0.9)`.
- `src/domain/progression/next-prescription.ts` (+424/-3) — `ExerciseConfig`
  gains `referenceMaxKg`, `trainingMaxKg`, `percentOfMax`, `sessionIndex`;
  `percentagePrescription` (`percentage` and `tm`), `wavePrescription`,
  `volumePrescription`, `referenceLoad`, `percentOf`, `workingLoad`,
  `repTarget`, `NEEDS_REFERENCE_WHY`; `applyPrescription` now applies a `first`
  prescription that names numbers (the percentage rules' opening weight) and
  still ignores one that names none.
- `src/domain/progression/from-cyclefit.ts` (+46/-1) — `PlannedTargets` carries
  the two references in kilograms, `readPercentOfMax`, and `sessionIndex`
  computed from the entries the caller passed.
- `src/domain/planning/edit-permissions.ts` (+22/-1) — `EditPlannedExercise`
  takes the two references (optional, kilograms); `prescribedBundle` passes them
  through; the `first` refusal is now conditional on the prescription naming no
  weight, so a percentage rule with a reference offers a bundle.
- `src/domain/planning/validate-first-cycle.ts` (+24) — `GateExercise` accepts a
  strategy; gate 7 refuses a percentage rule on a modality without both a load
  and reps.

Lib, schemas and prompts:

- `src/lib/cycles/plan-input.ts` (+71) — `trainingMaxKg` and `percentOfMax` on a
  planned exercise (nullable, defaulting to null, bounded), exported
  `progressionReferenceIssue`, applied by the existing `superRefine` on
  `progressionStrategy`.
- `src/lib/cycles/labels.ts` (+7/-3) — the four names and one-line hints, plus
  `LOADED_REPS_STRATEGY_NOTE`.
- `src/server/ai/schemas/plan-draft.ts` (+37/-5) — `withProgressionRule` wraps
  both draft exercise schemas with the same row rule; `planDraftJsonSchema`
  still builds (refinements are invisible to `z.toJSONSchema`).
- `src/server/ai/prompts/plan-rules.ts` (+2) — rule 9 now says the four rules
  need an exercise with a load and reps and a rep target. Shared by both plan
  prompts, so first-cycle and next-cycle stay identical.

Editor and callers:

- `src/features/cycles/exercise-settings-sheet.tsx` (+106/-4) — the four rules
  are listed only on a rep target; `training-max-<id>` stepper for
  `training_max` and `wave_531`; `percent-of-max-<id>` bounded picker for
  `percentage_based`; one line of copy under each; switching rule or target mode
  clears the reference the new rule does not read.
- `src/features/cycles/cycle-editor.tsx` (+2) — the two fields into the form
  tree.
- `src/server/repositories/cycle-editor.ts` (+24/-1) — round trip:
  `training_max_kg` selected and written, the share read from and written to
  `progression_config`.
- `src/server/repositories/progression-references.ts` (NEW, 92 lines) —
  `findBestEstimated1RMs` (one formula, `RECORD_FORMULA`) and
  `findPlannedTrainingMaxes`.
- `src/server/services/workout-prescriptions.ts` (+16) — both references per
  day, passed into `prescribe`.
- `src/server/services/cycle-review.ts` (+55 of the file's diff) —
  `withReferenceMaxes` enriches the metrics envelope once, before both
  `computeReview` and `prescriptionsOf`, so the two cannot disagree.

Tests:

- NEW `tests/unit/progression-percentage.test.ts` (13),
  `progression-training-max.test.ts` (13), `progression-volume.test.ts` (12),
  `progression-wave.test.ts` (14), and the shared
  `tests/unit/progression/reference-fixtures.ts`.
- `tests/unit/progression/policies.test.ts` (+57/-1),
  `strategy-map.test.ts` (+60/-1), `from-cyclefit.test.ts` (+5),
  `tests/unit/edit-permissions.test.ts` (+63),
  `tests/unit/cycle-plan-schema.test.ts` (+61),
  `tests/unit/plan-draft-schema.test.ts` (+2),
  `tests/dom/exercise-settings-sheet.test.tsx` (+66).
- NEW `tests/integration/progression-strategies.test.ts` (3 tests) — run only
  against `cyclefit_test_p6`.
- `e2e/planning.spec.ts` (+51) — journey 38, written not run.

Docs:

- `docs/PROGRESSION_ENGINE.md` (+81/-15) — Policies and Strategy mapping rows, a
  "Reference maxes" section, the modality/shape rule, four new known limits, the
  new suites.
- `docs/PRODUCT_SPEC.md` — §15 lists the four strategies and the reference rule;
  journey 38 added.

## Tasks Completed

- [x] Four policies with table-driven tests and bounds.
- [x] Callers pass reference and training maxes; actions derive sensibly.
- [x] Editor fields, validators, prompts, journey, docs.

## Tests Status

- Type check: pass for every path this phase owns (`pnpm typecheck` still
  reports errors in other wave-B areas — reviews contract v2, push client,
  workout imports, fake-gateway faults — none in files listed above).
- Unit + dom: 2617 passed. The 5 remaining failures are phase 2's in-flight
  contract work (`refresh` on the review prompt data, `schemaVersion` 2,
  `tests/unit/reviews/contract.test.ts`); every progression, planning, editor
  and schema suite passes.
- Integration (against `cyclefit_test_p6` only, created and migrated for this
  phase): `progression-strategies` (3), plus `workout-prescriptions`,
  `cycle-review`, `cycle-builder-route`, `deterministic-next-cycle`,
  `first-cycle-generation`, `plan-control-apply`, `plan-edit-proposal`,
  `previous-performance`, `offline-drain`, `ai-next-cycle`, `plan-replacement`
  — 178 passed, 0 failed.
- Lint: clean on every touched file.
- Prettier: clean on every touched file except `docs/PRODUCT_SPEC.md`, where
  prettier wants to renumber journey 38 to 37 because journey 37 (phase 2's
  refresh journey) is not in the tree yet. The number matches `plan.md`; the
  check passes as soon as 37 lands.
- Not run, as instructed: Playwright, `pnpm build`, `pnpm verify`, Docker
  beyond the one `create database` and the migrate.

## Issues Encountered

Deviations and decisions worth a second pair of eyes:

1. **`allowed-actions.ts` untouched.** Not even `prescribedBundle`. `decide()`
   classifies by which bundle field moved, so the new kinds already land on
   `increase_weight` / `increase_sets` / `decrease_weight` / `decrease_sets` /
   `keep` with existing reason codes. Two consequences the phase text would have
   had me change but could not be changed within ownership:
   - a wave WEEK change reads as `increase_weight` (`every_set_hit`) rather than
     `keep` with the wave's why. Making it `keep` needs either a new reason code
     (`REASON_CODES` mirrors an off-limits pgEnum) or a `decide()` branch (phase
     2's file). Returning `hold` from the engine instead would produce
     `missed_target` copy, which is worse than the current, truthful direction.
   - `DELOAD_AFTER.wave = 0` (mandated: the wave deloads by schedule) makes
     `isStalled` in `allowed-actions.ts` true for every wave exercise, so the
     review offers `change_rep_range` on one that has not stalled. A one-line
     guard in `isStalled` ("a policy that deloads on schedule does not stall")
     fixes it in phase 2's file. Documented as a known limit.
2. **`validate-next-cycle.ts` not edited.** `validateNextCycle` runs
   `validateFirstCycle` first and returns early when it fails, so the modality
   rule is inherited rather than duplicated — and phase 2 is editing that file
   concurrently.
3. **Files touched outside the phase's list** (all unowned by other wave-B
   agents, all needed or journey 38 and the editor field would be decorative):
   `src/server/repositories/cycle-editor.ts`, `src/features/cycles/cycle-editor.tsx`
   (the round trip for `training_max_kg` and the share), the new
   `src/server/repositories/progression-references.ts`,
   `src/server/services/workout-prescriptions.ts`,
   `src/server/services/cycle-review.ts` (one enrichment helper, small anchored
   edits), `src/server/ai/prompts/plan-rules.ts` (shared by both prompts, which
   is where the strategy list actually lives — `first-cycle-v1.ts` and
   `next-cycle-v2.ts` carry none of their own), and
   `tests/unit/plan-draft-schema.test.ts` +
   `tests/unit/progression/from-cyclefit.test.ts` (fixtures that had to learn
   the new optional fields).
4. **`percentOfMax` has no column.** It is stored in
   `planned_exercises.progression_config` (`{ percentOfMax }`), which nothing
   else in the app writes today, so a plan save loses nothing. A future writer of
   that column would need the editor to merge rather than replace. No schema
   change was made.
5. **The sheet is kg-only.** The requirement asked for "kg/lb per profile", but
   the sheet receives no unit (its existing load field is hardcoded
   "Load (kg)"), so the training max is labelled "Training max (kg)" for
   consistency. Threading the profile unit through the editor is a separate,
   larger change.
6. **The share is a picker, not a stepper.** A stepper clamping a half-typed "8"
   up to the 30 % floor fights the person typing, and `zodResolver` would
   silently block the save on an out-of-band value (only `startsOn` and `days`
   errors are surfaced). A bounded 30–100 % list in 5 % steps cannot hold a value
   the plan refuses.
7. **The editor restricts by target shape, not modality.** The sheet has no
   modality for the row, so it offers the four rules on any rep target;
   modality enforcement lives in gate 7 and in `strategyAllowsModality`.
8. **A next cycle keeps the strategy but not the training max** — no draft field
   carries one, so the rule falls back to 90 % of the best stored estimate.
   Documented as a known limit.
9. **The wave's week is `sessionIndex`.** The review counts the whole cycle
   exactly; the workout snapshot sees only `HISTORY_SESSIONS = 8` sessions, so an
   exercise trained more often than that restarts at week one. Documented.
10. `cycle-activation.ts` needs no change: it re-parses the persisted rows for
    validation only, and the new fields are optional.

## Next Steps

- Phase 2 owns the two `allowed-actions.ts` follow-ups in item 1.
- `docs/PRODUCT_SPEC.md` prettier check clears once journey 37 exists.
- `e2e/planning.spec.ts` journey 38 needs a Playwright run by whoever runs the
  browser suites.
