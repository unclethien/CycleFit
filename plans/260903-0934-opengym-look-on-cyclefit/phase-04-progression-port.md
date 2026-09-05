---
phase: 4
title: "Progression engine port and workout prefill"
status: done
priority: P1
effort: "3d"
dependencies: [3]
completed: 2026-09-05
---

# Phase 4: Progression engine port and workout prefill

## Overview

Port openGym's `lib/progression.js`, the session-reading part of
`lib/history.js`, `lib/onerm.js` and `lib/effort.js` into
`src/domain/progression/` as typed modules with openGym's test file
translated one for one, add an adapter from CycleFit's logged sets, and use
`nextPrescription` to prefill the next set targets in the Workout screen
with a "why" line. This delivers the deterministic engine the whole-app plan
scheduled as its Phase 4 and that the AI planner (4b) treats as ground truth.

## Requirements

- Functional:
  - `src/domain/progression/policies.ts`: `POLICIES` (off, linear,
    greyskull, double, time) with the same thresholds; `DELOAD_AFTER`,
    `MAX_BW_SETS = 6`, `defaultIncrement(unit, isUpper)`.
  - `src/domain/progression/next-prescription.ts`: `readSession`,
    `sessionsFor`, `stallCount`, `nextPrescription(input) → { policy, kind:
'first'|'up'|'hold'|'deload'|'off', weight?, reps?, sets?, sec?, why:
[template, ...args] }`, `applyPrescription`. Pure functions, no I/O,
    `why` templates kept as string keys and rendered by
    `src/lib/progression/why-copy.ts`.
  - `src/domain/progression/one-rm.ts` (Epley, `REP_CAP = 12`) and
    `src/domain/progression/effort.ts` (RIR ↔ RPE mapping, effort
    adjustments) ported verbatim.
  - **Strategy mapping** (verified at HEAD: `PROGRESSION_STRATEGIES` in
    `src/lib/cycles/plan-input.ts` and the `progression_strategy` enum in
    `schema/workouts.ts` both already contain `manual`, `linear`,
    `double_progression`, `amrap_based`, `time_progression`,
    `bodyweight_progression`, `repetition_progression`; no migration
    needed): `manual → off`, `linear → linear`, `amrap_based → greyskull`,
    `double_progression → double`, `time_progression → time`,
    `bodyweight_progression → double` with the bodyweight branch,
    `repetition_progression → double` with weight increments disabled.
    Mapping lives in `src/domain/progression/strategy-map.ts` with a test
    asserting every enum member is mapped.
  - **Adapter** `src/domain/progression/from-cyclefit.ts`: builds the
    engine's session history for one planned exercise from CycleFit
    `set_logs` under `exercise_logs` (loadKg, addedLoadKg, assistedLoadKg,
    reps, durationSeconds, rir/rpe, isWarmup, completed, bodyweightKg) plus
    the planned exercise's
    <!-- Updated: Validation Session 1 - table names verified -->
    `progressionConfig` (increment, deload after, rep range). Warm-ups
    excluded; incomplete sets count as misses; unit conversion via the
    existing unit helpers.
  - **Server surface** (validation decision): the snapshot writer
    `src/server/services/workout-snapshot.ts` computes one prescription per
    planned exercise and adds a single new versioned field `prescription`
    (nullable) next to `previousPerformance` in `src/lib/workouts/snapshot.ts`.
    This is the one exception to the "no new snapshot key" constraint; the
    snapshot schema version bumps and
    `tests/unit/history-snapshot-migrations.test.ts` gains the case. No
    separate endpoint; the Workout shell prefills offline from the snapshot.
    The engine needs several sessions, which `previousPerformance` (one
    session) does not carry, so the server reads the history and ships only
    the result.
    <!-- Updated: Validation Session 1 - prescriptions ship in the snapshot -->
  - **Workout prefill**: `LogSetSheet` defaults to the prescription's
    weight/reps/sec; `ExerciseCard` shows the `kind` chip (↑ up, = hold,
    ↓ deload, first) and a tappable "why" line that opens a small sheet with
    the rendered explanation. Users can still override any value.
  - `docs/PROGRESSION_ENGINE.md` rewritten around the ported engine: policy
    table, stall/deload rules, strategy mapping, adapter rules, where the
    prescription is computed and cached.
- Non-functional: unit tests are the translated `progression.test.js`
  (every case, same numbers) plus adapter tests; `pnpm verify` green; no
  new dependency; the engine is importable by the 4b planner service without
  React or DB imports.

## Architecture

```
exercise_logs / set_logs (+ planned_exercises.progression_config)
   → from-cyclefit.ts (adapter: sessions[] per exercise)
   → next-prescription.ts (pure)  ← policies.ts, one-rm.ts, effort.ts, strategy-map.ts
   → workout-snapshot.ts: `prescription` per planned exercise (new versioned field)
   → workout-screen: prefill + why chip
   → (4b) planner context: prescriptions are inputs the AI may not override
```

## Related Code Files

- Create: `src/domain/progression/policies.ts`,
  `src/domain/progression/next-prescription.ts`,
  `src/domain/progression/one-rm.ts`, `src/domain/progression/effort.ts`,
  `src/domain/progression/strategy-map.ts`,
  `src/domain/progression/from-cyclefit.ts`,
  `src/lib/progression/why-copy.ts`,
  `src/server/services/workout-prescriptions.ts`
- Create tests: `tests/unit/progression/next-prescription.test.ts`
  (translated), `tests/unit/progression/one-rm.test.ts`,
  `tests/unit/progression/effort.test.ts`,
  `tests/unit/progression/strategy-map.test.ts`,
  `tests/unit/progression/from-cyclefit.test.ts`,
  `tests/integration/workout-prescriptions.test.ts`,
  `tests/dom/exercise-card-prescription.test.tsx`
- Modify: `src/features/workouts/exercise-card.tsx`,
  `src/features/workouts/log-set-sheet.tsx`, the workout snapshot/bootstrap
  payload (`src/lib/workouts/snapshot.ts` schema + version) and writer
  (`src/server/services/workout-snapshot.ts`),
  `tests/unit/history-snapshot-migrations.test.ts`, `docs/OFFLINE_SYNC.md`,
  `docs/PROGRESSION_ENGINE.md`, `docs/ARCHITECTURE.md` (domain layer),
  `docs/DATA_MODEL.md` (progressionConfig keys used)
- Delete: any placeholder progression stub found under `src/domain/` or
  `src/lib/progression/` (verify first; keep if referenced)

## Implementation Steps

1. Read the pinned openGym `progression.js`, `progression.test.js`,
   `history.js`, `onerm.js`, `effort.js` (scratch copies exist from the
   brainstorm; re-fetch at the pinned sha). Port with origin headers; keep
   function names; add types; translate tests. Green before any CycleFit
   wiring.
2. `strategy-map.ts` + test over the enum. `from-cyclefit.ts` + tests with
   fixtures built from the integration fixture builders (warm-up exclusion,
   miss handling, bodyweight, timed sets, unit conversion).
3. Server: compute prescriptions for a session's planned exercises; include
   in the snapshot payload; integration test with a seeded history that
   expects `up`, `hold` and `deload` for three exercises.
4. Workout UI: prefill + chip + why sheet; DOM test; `workouts.spec.ts`
   extended with one assertion that the second session prefills the higher
   weight.
5. Docs; `pnpm verify`; integration; e2e. Commits: `feat(progression): port
the openGym progression engine as typed pure modules`, `feat(workout):
prefill set targets from the progression engine`.

## Success Criteria

- [x] Every translated openGym test case passes with the same expected
      numbers. Met: `src/domain/progression/{policies,next-prescription,one-rm,effort,strategy-map,from-cyclefit}.ts` + unit tests, `pnpm verify` green (94 files / 1151 unit+dom).
- [x] Every `PROGRESSION_STRATEGIES` member maps to a policy (test). Met:
      `strategy-map.ts` + test.
- [x] Prescriptions ship inside the workout snapshot; offline Workout shows
      prefilled targets and the why line. Met: `set-entry.ts` four-source
      prefill (recorded → prescription → previous → plan), `exercise-card.tsx`
      chip + why sheet.
- [x] `docs/PROGRESSION_ENGINE.md` describes the ported engine and mapping.
      Met: rewritten this phase.
- [x] Whole-app plan Phase 4 row points here and is marked delivered by this
      phase (sync-back done in Phase 1, status flipped now).

## Delivered (2026-09-05)

Two commits: `b0d8d53 feat(progression): port the openGym progression engine
as typed pure modules` (steps 1-2: policies, next-prescription, one-rm,
effort, strategy-map, from-cyclefit + unit tests) and `a8769ae feat(workout): prefill
set targets from the progression engine` (steps 3-5:
`workout-prescriptions.ts` server surface, snapshot `prescription` field,
`why-copy.ts`, `set-entry.ts` prefill, `exercise-card.tsx` chip/sheet, docs,
tests). Verified: `pnpm verify` green (94 files / 1151 unit+dom), integration
412 pass, e2e 30/30. Two code-reviewer + two tester passes per slice
(`plans/reports/code-reviewer-260905-{0150,0220,0400}-*.md`,
`plans/reports/tester-260903-2035-*.md`,
`plans/reports/tester-260905-{0150,0300,0400}-*.md`).

**User decision recorded:** default load increment chosen by target muscle
group (heavy 5 kg / 10 lb for back, quadriceps, hamstrings, glutes, calves,
shins, hip-flexors, adductors, abductors; else 2.5 kg / 5 lb); an exercise's
own `progression_config` increment wins.

## Deviations from this file's plan text (reality wins, not rewritten away)

(a) No "deload after" config key exists; deload thresholds are per policy in
`DELOAD_AFTER` (linear 3, greyskull 1, double 3, time 3).
(b) No snapshot version bump, no `history-snapshot-migrations.test.ts`
change. The new field is `prescription: nullable().default(null)`,
guarded instead by `tests/unit/workout-snapshot-contract.test.ts`
(server↔client mutual assignability + "reads a snapshot cached before
prescriptions existed").
(c) No `LogSetSheet`. The prefill lives in `src/lib/workouts/set-entry.ts`
and `src/features/workouts/set-row.tsx` (re-seed key now includes the
prefill).
(d) `repetition_progression` maps to `double` with `repsOnly` (rep-climb
branch regardless of load); `bodyweight_progression` maps to `double`
and takes the rep-climb branch by having no load — not two separate
"bodyweight branch" / "weight increments disabled" mechanisms as
originally written above.
(e) The e2e assertion (journey 15) went into `e2e/offline-workout.spec.ts`
(the UI journey), not `e2e/workouts.spec.ts` (API-only) as step 4 said.
(f) Added beyond this file's scope: the pain rule (`prescribe()` in
`from-cyclefit.ts` — a pain-flagged latest session is excluded and the
prior prescription returned as `hold`, PRODUCT_SPEC §17), and the
prescription also seeds `addedLoad` for belted bodyweight work.

## Follow-ups (not done, deliberately — carry into a later phase or backlog)

- History carries no per-set target, so rep-climb and timed goals are judged
  against the plan each time (documented under "Known limits" in
  `docs/PROGRESSION_ENGINE.md`).
- A policy/mode mismatch resolves to `off` silently; plan editor validation
  would prevent picking one.
- Unilateral `perSide` rep stepping is not wired from laterality.
- `findExerciseHistory` and `findPreviousPerformance` duplicate dense_rank
  scaffolding in `src/server/repositories/sessions.ts`.

## Risk Assessment

- **Semantic mismatch openGym session ↔ CycleFit sets.** openGym stores a
  per-exercise entry per routine day; CycleFit has sets across days in a
  14-day cycle. Assumption: "the last N sessions of this exercise" is the
  right window regardless of cycle boundary. Signal: adapter test with
  history spanning two cycles. Response: window by exercise, not by cycle;
  document.
- **Snapshot size and version.** One small object per planned exercise
  (≤ ~12); the version bump must keep older stored snapshots readable
  (`prescription` nullable, migration test). No action unless the PWA spec
  flags size.
- **Greyskull ≠ amrap_based exactly.** Both are AMRAP-last-set linear
  schemes; if CycleFit's `progressionConfig` lacks a rep floor, use
  openGym's default. Signal: strategy-map test; documented in the mapping
  table.
