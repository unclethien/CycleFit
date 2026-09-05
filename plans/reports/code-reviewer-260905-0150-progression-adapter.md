# Code Review: progression adapter slice (strategy-map, from-cyclefit, repsOnly)

## Scope

- Files reviewed: `src/domain/progression/strategy-map.ts` (new, 56 lines),
  `src/domain/progression/from-cyclefit.ts` (new, 267 lines),
  `src/domain/progression/next-prescription.ts` (repsOnly change only, of 511
  lines), `tests/unit/progression/strategy-map.test.ts` (50),
  `tests/unit/progression/from-cyclefit.test.ts` (372), reps-only `describe`
  block in `tests/unit/progression/next-prescription.test.ts` (lines 597-640).
- Context read: `policies.ts`, `plan-input.ts` (PROGRESSION_STRATEGIES),
  `load-units.ts`, `operations.ts` (ENTRY_UNITS/zod check),
  `server/db/schema/workouts.ts` (233-402), `server/repositories/sessions.ts`
  (1010-1105), `server/db/schema/exercises.ts` (37-70, 130-230),
  `tests/fixtures/exercise-catalog.ts` (55-72), `src/server/imports/exercise-database/normalize.ts`
  (slugify), `docs/EXERCISE_IMPORT.md`, `plans/260903-0934-opengym-look-on-cyclefit/phase-04-progression-port.md`,
  upstream `opengym/lib/progression.js` (lines 150-244, the `w <= 0` branch).
- Review focus: the two new adapter modules end-to-end, the `repsOnly`
  adaptation in the modified file, and the tests that prove all of it.
- Lines of code analyzed: ~1,960 across the six target files.
- Updated plans: none (report only, per task — no plan file was named as the
  "given plan" to update; the phase-04 plan file was read as acceptance
  criteria, not edited).

## Overall Assessment

Solid, careful work. Pure functions, browser-safe dependency direction
verified, numeric edge cases (NaN, negative/assisted loads, unit rounding)
handled and tested with concrete expected values rather than snapshots. `tsc
--noEmit`, `eslint src/domain tests/unit/progression`, and `vitest run
--project unit tests/unit/progression` are all clean (208/208 tests pass, 0
lint/type errors). The `repsOnly` change is minimal and mostly well covered by
five new behavioral tests, including the "repsOnly AND weight=0" edge case
that pins the label overriding the trigger — but a second, independent pass
(see below) surfaced one real copy bug the first pass missed inside the exact
branch this slice touches, which changes the verdict from "no high-severity
issues" to one confirmed high finding.

**Correction after a second-pass review**: a parallel review of the same
slice flagged several candidates; each is re-verified below against the
actual code rather than taken at face value.

## Critical Issues

None.

## High Priority Findings

1. **CONFIRMED — the "out of sets" why-message contradicts `repsOnly`'s own
   premise.** `next-prescription.ts:367-377`, inside the branch the `repsOnly`
   diff touches:
   ```
   why: [
     "{0} sets of {1} — time to add weight or move to a harder variation.",
     sets - 1,
     goal,
   ],
   ```
   Unlike the other two `label`-aware messages in this same branch (lines 342
   and 385, both `` `${label} — ...` ``), this one is the openGym original,
   untouched by the `repsOnly` adaptation. For a genuine bodyweight exercise
   this is correct advice. For a `repsOnly` ("Fixed load") exercise — whose
   entire point, per this file's own doc comment on `ExerciseConfig.repsOnly`,
   is "the accessory where adding load is impractical and the plan says so
   explicitly" — telling the user to "add weight" directly contradicts the
   plan's own setting. Concrete failing input: `ask(hist([[20,12,12,12],
[20,12,12,12], [20,12,12,12], [20,12,12,12], [20,12,12,12], [20,12,12,12]],
{sets:6, reps:12}), {sets:6, reps:10, repsMax:12, policy:"double",
repsOnly:true})` — six clean sessions at the rep ceiling with `sets`
   already at `MAX_BW_SETS` (6) — returns `kind:"hold"` with
   `why: ["{0} sets of {1} — time to add weight or move to a harder
variation.", 5, 12]`, never mentioning "Fixed load" and actively
   recommending the one thing this exercise's strategy forbids. (The sibling
   "add a set" message at line 362 is fine as-is — it never mentions load
   type, so it needs no `label`.) Not caught by tests: neither the reps-only
   `describe` block nor the pre-existing bodyweight tests exercise the
   `MAX_BW_SETS`-exceeded path at all (this is the same branch flagged as an
   untested gap below — the missing test is exactly why the bug shipped).
   Fix: prefix this message with `label` too, and reword it so the
   `repsOnly` phrasing doesn't say "add weight" (e.g. "time to reassess reps
   or the variation" for the fixed-load case vs. "time to add weight" for
   genuine bodyweight).

## Medium Priority Improvements

1. **Plan text promises a `progression_config` "deload after" key that
   nothing reads.** `phase-04-progression-port.md` line 54 says the adapter
   builds from "`progressionConfig` (increment, deload after, rep range)".
   `readIncrement` (`from-cyclefit.ts:198-212`) reads only
   `incrementKg`/`incrementLb`/`incrementSeconds`; `toExerciseConfig` never
   reads a deload-threshold key, and `ExerciseConfig`/`policies.ts` have no
   field for a per-exercise deload override at all — `DELOAD_AFTER` (
   `policies.ts:64-69`) is a fixed `Record<Policy, number>` ported verbatim
   from openGym, with no per-exercise override mechanism in the engine to
   plug into. This is a real gap against the accepted plan text, not a bug
   against any current test (no test asserts deload-from-config behavior).
   Judgment: acceptable to ship as-is — the engine intentionally keeps one
   deload threshold per policy (matches openGym exactly, and the plan's own
   Risk Assessment section only asks for a rep-floor fallback for
   greyskull, not a config-driven deload override) — but the plan text
   should be corrected to drop "deload after" from the adapter's promised
   keys, or a follow-up item should be opened before phase-04 is marked
   complete, so this isn't silently forgotten.

2. **`HEAVY_TARGET_GROUPS` slugs (`from-cyclefit.ts:172-184`) are hand-authored,
   not verified against real import data.** The comment says these are
   "openGym's list ... in CycleFit's taxonomy slugs", and slugs are produced
   at import time by `slugify(name)` (`src/server/imports/exercise-database/normalize.ts:113-120`,
   lowercase + non-alnum→hyphen) applied to the workbook's `Target Muscle
Group` column. `docs/EXERCISE_IMPORT.md:131` only confirms three of these
   values exist in the real data ("Abdominals, Chest, Glutes, ..."); the
   other eight slugs in the list (`lower-back`, `quadriceps`, `hamstrings`,
   `calves`, `hips`, `hip-flexors`, `adductors`, `abductors`) are plausible
   but unconfirmed against the actual seeded `muscles` table. Failure mode is
   low-severity — `isUpperBody` (`from-cyclefit.ts:187-189`) defaults unknown
   groups to upper body, which is documented in `policies.ts:90-91` as the
   deliberately safe/smaller-increment guess — so a mismatched slug degrades
   to "uses the smaller default increment" rather than anything unsafe. Still
   worth a quick query against the real `muscles.slug` values (or a fixture
   test asserting the constant is a subset of the seeded slugs) before this
   ships, since the adapter is intentionally DB-free and so has no other way
   to catch drift.

3. **PLAUSIBLE, pre-existing (not caused by `repsOnly`) — `applyPrescription`'s
   set-growing may seed a new set from stale, already-logged values instead
   of the new prescription.** `next-prescription.ts:505-509`:
   ```
   const wanted = prescription.sets ?? 0;
   if (wanted > out.length && out.length > 0) {
     const seed = out[out.length - 1]!;
     while (out.length < wanted) out.push({ ...seed, done: false });
   }
   ```
   `out`'s map step only rewrites a set's `weight`/`reps`/`seconds` when
   `!set.done` (line 488: `if (set.done) return set;`); a `done: true` set is
   returned unchanged. So if every set already logged in the array is
   `done: true` at call time, `seed = out[out.length - 1]` still carries the
   **old** logged values, and the newly pushed set inherits those stale
   values rather than the prescription's new ones. Concrete failing input:
   `applyPrescription([{weight:20,reps:12,done:true} x3], {policy:"double",
kind:"up", weight:20, reps:10, sets:4})` (exactly the shape
   `nextPrescription` returns for the reps-only "ceiling" case tested at
   `from-cyclefit`/`next-prescription.test.ts:614-617`) yields a 4th set of
   `{weight:20, reps:12, done:false}` — the stale ceiling reps (12), not the
   prescribed `10`. Whether this is reachable in practice turns on a call
   site this slice doesn't include yet (nothing imports these modules): the
   function's own doc comments ("freshly built sets... only on sets that
   have not been logged yet"; "a session in progress must not lose a set it
   has logged") suggest it's meant to run against a session that already has
   some `done: true` sets, which is exactly the failure condition — so this
   is not purely theoretical. Recommend re-verifying (or fixing, e.g. seed
   from a fresh row shape rather than the last array element, or overwrite
   the pushed row's fields the same way the map step does) before the
   workout-prefill phase wires a caller to this function, since by the time
   that caller exists this file will no longer be "accepted, don't touch."

## Low Priority Suggestions

1. The fourth `repsOnly` branch — `hold` when `sets` would exceed
   `MAX_BW_SETS` (`next-prescription.ts:367-377`, see High Priority #1 above)
   — isn't exercised by the new reps-only `describe` block at all; that gap
   is exactly how the copy bug above shipped unnoticed. A sixth test on that
   branch (both the wrong-copy fix and the returned numbers) would close it.
2. `ExerciseFacts` carries no laterality, so `toExerciseConfig` never sets
   `perSide`, and `repStep` (`policies.ts:119-121`) always defaults to `1`
   for adapter-built configs even for `unilateral`/`contralateral` exercises
   (`exercise_laterality` enum, `schema/exercises.ts:46-52`). Outside this
   phase's stated acceptance criteria (not mentioned in the "Adapter"
   bullet), so not a defect in this slice, but worth a tracked follow-up
   before the workout-prefill phase assumes unilateral reps step correctly.
3. **PLAUSIBLE, very low real-world risk** — `mapStrategy`
   (`strategy-map.ts:50-56`) does a bracket lookup into a plain object cast
   to `Record<string, StrategyMapping | undefined>`:
   `(STRATEGY_POLICIES as Record<...>)[strategy ?? ""] ??
STRATEGY_POLICIES.manual`. A lookup key of `"constructor"`, `"toString"`,
   or `"__proto__"` would resolve to an inherited `Object.prototype` member
   (truthy, so the `??` fallback never fires) instead of falling through to
   `STRATEGY_POLICIES.manual` as the function's own doc comment promises for
   "a value this build does not know." In that case `toExerciseConfig`
   destructures `{ policy, repsOnly }` off a function/method value, both come
   back `undefined`, and `policyFor` (`policies.ts:128-138`) then falls back
   to `cyclePolicy ?? "linear"` instead of `"off"` — silently turning on
   progression for a strategy that should have none. Real-world risk is low
   because `progression_strategy` is a Postgres `pgEnum` column
   (`schema/workouts.ts:263-265`), so the DB itself constrains stored values
   to the seven real enum members — no one can persist `"constructor"` there
   today. Still, since the function's stated contract is "must not throw" for
   _any_ unrecognized string (explicitly written to tolerate a future enum
   member this build doesn't know about), a `Map` or an `Object.create(null)`
   base (or `Object.hasOwn(STRATEGY_POLICIES, strategy)` before indexing)
   would make that promise actually hold rather than hold "in practice, given
   today's schema."

## Positive Observations

- Dependency direction is exactly right and verified: `from-cyclefit.ts`
  type-imports `Policy`/`SessionMode`/`Unit` from `./policies` and value-
  imports `fromKilograms`/`toKilograms` from `@/lib/workouts/load-units`;
  `load-units.ts` itself only _type_-imports `ENTRY_UNITS` from
  `./operations` (which is the zod-heavy file). Both imports that could drag
  zod into a runtime bundle are `import type`, which TypeScript erases at
  compile time — confirmed by `tsc --noEmit` passing with no errors, so the
  engine really is importable without React, Drizzle, or zod at runtime.
  Same discipline in `strategy-map.ts`'s `import type { PROGRESSION_STRATEGIES
} from "@/lib/cycles/plan-input"` (only its _type_, via `typeof`, is used).
- Numeric handling is careful and tested: `num()` (`from-cyclefit.ts:74-78`)
  floors NaN/garbage text to 0 (tested: `loadKg: "not a number"` → `0`);
  assisted (negative) loads flow through `fromKilograms` correctly (linear
  formula, sign preserved) and are tested at the `loggedWeightKg` level;
  `readIncrement`'s cross-unit conversion is tested with exact expected
  rounding (`incrementLb: 5` in kg → `2.27`, `incrementKg: 2.5` in lb →
  `5.5`).
- `repsOnly` is a genuinely minimal, well-targeted change: one flag threaded
  through `ExerciseConfig` → the bodyweight-branch guard
  (`weight <= 0 || config.repsOnly`) → a label ternary. All four
  bodyweight-branch return sites already used the `weight` variable (not a
  literal `0`) after this change, so genuine bodyweight sessions (where
  `weight` is floored at 0 by `readSession`'s `Math.max(0, ...)`) are
  unaffected, and `repsOnly` sessions now correctly keep the logged load.
  Confirmed against upstream `opengym/lib/progression.js:190-207`, which
  hardcodes `weight: 0` at all four sites — this is a deliberate, documented
  divergence, not an accidental one.
- Comments explain invariants rather than restating code (e.g. the
  `repsOnly` doc comment on `ExerciseConfig`, the `HEAVY_TARGET_GROUPS`
  comment explaining _why_ back is in the heavy list). No plan IDs or phase
  numbers found in any code or test comment. All new files are kebab-case.
- Tests are behavioral throughout — every assertion pins a specific expected
  number/string, not a serialized snapshot of current output — so they would
  actually fail against a broken implementation (e.g. `strategy-map.test.ts`
  asserts `Object.keys(STRATEGY_POLICIES).sort()` equals the live
  `PROGRESSION_STRATEGIES` array, which would fail the moment a new enum
  member ships unmapped).

## Recommended Actions

1. Fix the `MAX_BW_SETS`-exceeded why-message
   (`next-prescription.ts:372-375`) to respect `label`/`repsOnly` instead of
   unconditionally telling the user to add weight, and add a test on that
   branch for both the copy and the numbers (High #1).
2. Re-verify `applyPrescription`'s set-growing seed
   (`next-prescription.ts:505-509`) once a real caller exists — confirm
   whether it can be invoked against an all-`done` set list, and if so fix
   the stale-seed issue before the workout-prefill phase depends on it
   (Medium #3).
3. Reconcile the phase-04 plan text's "deload after" promise with the
   engine's actual per-policy-only deload model — either strike it from the
   plan or open a tracked follow-up (Medium #1).
4. Verify `HEAVY_TARGET_GROUPS` slugs against the real seeded `muscles`
   table (or the import workbook) before shipping to users (Medium #2).
5. Optional: harden `mapStrategy`'s lookup against prototype-chain keys
   (Low #3), and track unilateral `perSide` support for a later phase (Low
   #2).

## Metrics

- Type Coverage: `pnpm exec tsc --noEmit` — 0 errors.
- Test Coverage: `pnpm exec vitest run --project unit tests/unit/progression`
  — 7 files, 208/208 tests passed.
- Linting Issues: `pnpm exec eslint src/domain tests/unit/progression` — 0
  errors, 0 warnings.

## Unresolved Questions

- Is there an existing, verified list of the real `Target Muscle Group`
  values from the imported workbook (beyond the three named in
  `docs/EXERCISE_IMPORT.md`) to check `HEAVY_TARGET_GROUPS` against, or does
  that require a live DB query this review didn't run?
- Should the phase-04 plan file be edited now to drop the "deload after"
  adapter promise, or is that better handled when the phase's full scope
  (server surface, workout prefill) is implemented and the plan is closed
  out?

Status: DONE_WITH_CONCERNS
Summary: tsc/eslint/vitest all green (208/208 tests) and the `repsOnly` numeric logic is correct and well-tested, but a second-pass review caught one confirmed High finding this pass initially missed: the `MAX_BW_SETS`-exceeded why-message still tells a "Fixed load" (`repsOnly`) exercise to "add weight," directly contradicting that exercise's own setting. Three Medium findings (a plausible pre-existing `applyPrescription` seeding bug worth re-checking once a caller exists, an unimplemented "deload after" config key the plan text promises, and unverified `HEAVY_TARGET_GROUPS` muscle slugs) and three Low findings (missing branch test coverage, no `perSide` support yet, and a low-risk prototype-chain lookup gap in `mapStrategy`) round out the list.
Concerns/Blockers: High #1 should be fixed before this ships (small, contained fix + one test). Medium #1 and #2 are judgment calls for the plan owner (scope correction vs. follow-up ticket). Medium #3 needs re-confirmation once a real caller of `applyPrescription` lands, since this slice has none yet.
