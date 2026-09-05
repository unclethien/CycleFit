---
title: Porting the progression engine and prefilling the workout from it
date: 2026-09-05
summary: "Phase 4 of the openGym look: engine port, server prescriptions in the snapshot, set-row prefill with chip and why, pain hold, and the review findings that reshaped it"
---

# Porting the progression engine and prefilling the workout from it

## What happened

Phase 4 of the openGym-look plan: the progression engine port and the workout
prefill, shipped in two commits.

- `b0d8d53` ported openGym's `progression.js`, `history.js`, `onerm.js` and
  `effort.js` as typed pure modules under `src/domain/progression/`, with
  per-file AGPL origin headers and every translated test case carrying the
  same expected numbers.
- `a8769ae` put the engine to work. `getPrescriptions` runs on the server per
  planned exercise from the last eight finished sessions, the exercise's
  modality and target muscles and its `progression_config`, and the workout
  snapshot ships the result as `prescription` in the profile's unit. The set
  row seeds from it ahead of last time; a chip names the verdict (`↑ Up`,
  `= Hold`, `↓ Deload`) and the why opens in a sheet.

The user chose the default load increment by target muscle group: 5 kg / 10 lb
for the heavy set (back, quads, hamstrings, glutes, calves, shins, hip flexors,
adductors, abductors), 2.5 kg / 5 lb otherwise, with the exercise's own
increment winning when set.

## What the reviews caught

Four reviewer/tester pairs across the phase. The ones that changed code:

- The integration fixture's "up" and "hold" exercises were unilateral, so each
  set was two rows and the rep lists were wrong. `makeBilateral` now forces
  the laterality in the DB and in the fixture's own view.
- The rep goal was the top of the range for every policy, scoring a clean
  linear 3 × 10 on an 8–12 plan as a miss. Only weighted double progression
  climbs to the top now; everything else is judged at the floor.
- The timed deload backed off by the default 5 s regardless of the exercise's
  own increment.
- `set-row.tsx` re-seeded only when the stored set changed, so a snapshot
  refresh that changed the prescription under a mounted row never reached the
  box. The screen gates on the first live fetch, so the cold-start race the
  reviewer described cannot happen; a §6 drain refetch can. The seed key now
  includes the prefill, with a DOM test that fails against the old guard.
- The prescription only fed `load`, never `addedLoad`, so a belted dip on
  `bodyweight_progression` got an "Up" chip and a stale input.
- The e2e second-session check waited on `start-workout` being visible, which
  the cached snapshot can satisfy; it now waits on the snapshot response — the
  same lesson the spec already recorded a few lines above.

Added beyond the plan text: `prescribe()` implements PRODUCT_SPEC §17 — a
pain-flagged latest session is left out and the prescription from before it is
returned as a hold, neither a hit nor a miss.

## Where the plan text was wrong

No "deload after" config key (per-policy `DELOAD_AFTER`); no snapshot version
bump (`prescription` is `.nullable().default(null)` guarded by the contract
test); no `LogSetSheet` (prefill lives in `set-entry.ts` / `set-row.tsx`);
`repetition_progression` is `double` + `repsOnly`; the e2e assertion belongs
in `offline-workout.spec.ts`, not the API-only `workouts.spec.ts`.

## Verification

`pnpm verify` green (94 files / 1151 unit+dom, fresh compile), integration
23 files / 412 tests, e2e 30/30 including the second-session prefill journey.

## Next steps

- Phase 5, remaining screens.
- Follow-ups recorded in the plan: history carries no per-set target so
  rep-climb and timed goals do not advance session to session; a policy/mode
  mismatch resolves to `off` silently; `perSide` rep stepping is not wired
  from laterality; `findExerciseHistory` duplicates `findPreviousPerformance`'s
  dense_rank scaffolding.
- Nine unpushed commits on main.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
