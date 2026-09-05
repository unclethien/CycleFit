# Code Review: server prescriptions in the snapshot

## Scope

Uncommitted slice on `main` @ `b0d8d53` (read-only review; nothing edited, staged, or reverted).

Files reviewed (`git diff` + direct read):

- `src/domain/progression/policies.ts`, `next-prescription.ts` (`PRESCRIPTION_KINDS` tuple change)
- `src/server/repositories/sessions.ts` (`findExerciseHistory`)
- `src/server/repositories/exercises.ts` (`findExerciseProgressionFacts`)
- `src/server/repositories/cycles.ts` (`findPlannedExerciseProgressionConfigs`)
- `src/server/services/workout-prescriptions.ts` (new)
- `src/lib/workouts/snapshot.ts` (`snapshotPrescription` zod schema)
- `src/server/services/workout-snapshot.ts` (wiring)
- `tests/unit/workout-snapshot-contract.test.ts` (new case + populated fixture)
- `tests/integration/workout-prescriptions.test.ts` (new — statically reviewed; Docker daemon confirmed down on this machine, `docker info` fails)
- Spot-checked mechanical `prescription: null,` diffs in the 17 existing unit/dom test fixtures
- Read for context: `from-cyclefit.ts`, `strategy-map.ts`, `load-units.ts`, `docs/PROGRESSION_ENGINE.md`, `docs/PRODUCT_SPEC.md` §14, `tests/fixtures/{workout-plan,exercise-catalog}.ts`

Lines of code analyzed: ~450 net new/changed across the 8 non-test source files, plus the ~230-line new integration test.

Also independently re-ran (not just trusted the author's report): `pnpm exec tsc --noEmit` (clean), `pnpm exec eslint` on all touched files (clean), `vitest run --project unit --project dom` (92 files / 1111 tests, all pass). All three confirm the author's claims.

Two scoped sub-checks delegated to forked agents: (1) whether any UI consumer of `plannedExercises` breaks from the new key — none does, every consumer destructures named fields it already knew about; (2) whether the client-side Dexie offline cache allowlists snapshot fields — it doesn't, snapshot values are stored as opaque blobs re-validated through the same Zod schema, so `prescription` rides through for free with no code change needed.

## Overall Assessment

Well-structured, tightly-scoped slice that follows established repo conventions precisely — the two new correlated subqueries and the two `dense_rank` history windows are close copies of `aggregateRelations` and `findPreviousPerformance` respectively, including the easy-to-get-wrong "literal `exercises.id`, not `${exercises.id}`" correlation rule. Both new repository functions guard the empty-array case before `inArray`. The Zod schema addition is nullable-and-defaulted so cached snapshots from before this slice still parse (covered by a dedicated test). TS strict + `exactOptionalPropertyTypes` and lint are clean.

However, hand-tracing the new integration test's own fixture math (necessary since Docker is down and it has never run) turns up a real, verifiable-by-arithmetic bug: two of the three exercises the test drives through history are not the laterality the test itself requires, and the test's own guard will throw before any of the interesting assertions run. See Critical below.

## Critical Issues

1. **`tests/integration/workout-prescriptions.test.ts:152–158` — the "up" and "hold" targets are not bilateral, so the test's own guard throws before it gets anywhere.**

   ```ts
   const up = strengthOn(plan, 4);
   const hold = strengthOn(plan, 2);
   const deload = strengthOn(plan, 0);
   for (const target of [up, hold, deload]) {
     if (target.laterality !== "bilateral") {
       throw new Error("fixture strength exercises are expected to be bilateral");
     }
   }
   ```

   Tracing the fixture generator (`tests/fixtures/workout-plan.ts` + `tests/fixtures/exercise-catalog.ts`): `TRAINING_DAY_OFFSETS = [0, 2, 4, 7, 9, 11]`, `EXERCISES_PER_DAY = 3`, `catalogIndex = TRAINING_DAY_OFFSETS.indexOf(dayOffset) * 3 + position`, and `laterality = LATERALITIES[catalogIndex % 5]` where `LATERALITIES = ["bilateral", "unilateral", "contralateral", "ipsilateral", "none"]`. For position 0 (the strength slot every training day):

   | dayOffset    | trainingIndex | catalogIndex | catalogIndex % 5 | laterality      |
   | ------------ | ------------- | ------------ | ---------------- | --------------- |
   | 0 (`deload`) | 0             | 0            | 0                | **bilateral**   |
   | 2 (`hold`)   | 1             | 3            | 3                | **ipsilateral** |
   | 4 (`up`)     | 2             | 6            | 1                | **unilateral**  |

   Verified independently with a small Node script reproducing the exact fixture formulas — confirmed twice. Only `deload` (day 0) is actually bilateral; `hold` (day 2) is `ipsilateral` and `up` (day 4) is `unilateral`. The loop above throws `"fixture strength exercises are expected to be bilateral"` on the first non-bilateral target it hits (`up`), so the whole `it("moves three exercises up, on hold and down...")` test aborts immediately — it never reaches `performSession`, never logs history, and never checks any of the `65/8`, `60/10`, `55/8` prescription numbers the comment block documents. (Independently, `up`'s `unilateral` laterality would _also_ have broken `performSession`'s row-count check: `sidesFor("unilateral")` splits each set into `left`/`right` rows, so `log.setLogs.length` would be 6 against the 3-element `reps` array passed in — a second, separate failure mode behind the first.)

   The numeric progression math itself is correct (hand-verified against `next-prescription.ts`/`policies.ts`): `up` would legitimately compute `weight: 65, reps: 8` (back → heavy 5 kg step) and `deload` would legitimately compute `weight: 55, reps: 8` (chest → 2.5 kg step, `deloadTo(60, 2.5) = 55`) _if_ the exercises actually had the lateralities the test assumes. The bug is purely in which day offsets were chosen to stand in for "bilateral strength exercise", not in the engine or the query code.

   **Fix**: either (a) directly override the exercise's laterality in the DB for the `up`/`hold` targets before logging history — the same pattern the third test already uses to force `progressionStrategy` to `"manual"` (`db.update(plannedExercises)...`, except this needs `db.update(exercises).set({ laterality: "bilateral" })...` since laterality lives on the exercise row, not the planned-exercise row), or (b) pick different day offsets whose `catalogIndex % 5 === 0` — within the six training days, only `catalogIndex` 0 and 15 (`dayOffset` 0 and 11) land on `bilateral` at position 0, and both of those happen to be the `chest` (upper) muscle group, so getting a bilateral **and** heavy-group ("back") exercise for the `up` case actually requires option (a): the two lookups can't be satisfied simultaneously with today's `EXERCISES_PER_DAY`/`TRAINING_DAY_OFFSETS`/muscle-group-stride constants. Recommend (a).

   This is the one thing in this slice standing between "reviewed" and "reviewed and would actually pass once Docker is back" — worth fixing before merging, since it silently defeats the only test that exercises the deload/up/hold branches through real logged history rather than a single session.

## High Priority Findings

None.

## Medium Priority Improvements

1. **Doc comments cite a design doc that describes a different, never-built system.** `src/server/services/workout-prescriptions.ts:20,26,34` cite `docs/PROGRESSION_ENGINE.md` three times ("computed here and shipped in the snapshot", "a few numbers per exercise", the `HISTORY_SESSIONS` rationale). That doc (162 lines, unchanged by this slice, predates the `b0d8d53` openGym port) describes a different, unbuilt design — a `ProgressionDecision` shape with `decision`/`reasonCode`/`explanation` fields, a persisted `progression_decisions` table, config keys like `minHistory`/`stallThreshold`/`roundingKg` — none of which exist in `src/domain/progression/`. The shipped engine uses `policy`/`kind`/`why` templates instead, with no persisted decisions and a fixed `DELOAD_AFTER` per policy. This mismatch predates this slice, but this slice adds three more pointers into a doc that will mislead the next reader trying to understand `kind: "up" | "hold" | "deload" | "first" | "off"` or the `why` template mechanism from it. Not blocking — doesn't affect correctness. Fix: update `docs/PROGRESSION_ENGINE.md` to describe the shipped design, or drop the citations and point at the (already thorough and accurate) code comments instead.

## Low Priority / Nits

1. `sessions.ts:1179` — the outer query's `.orderBy(ranked.exerciseId, ranked.startedAt, ...)` in `findExerciseHistory` is functionally inert: `groupHistory` in `from-cyclefit.ts` re-sorts every session (and every set within it) itself and says so explicitly in its own doc comment. Harmless (cheap for Postgres, aids manual debugging) — just noting it's not load-bearing the way the identical `.orderBy` on `findPreviousPerformance` is (that one's caller trusts SQL order). Not worth changing.
2. `sessions.ts:1177` — `sql\`${ranked.rank} <= ${sessionsPerExercise}\``could use Drizzle's`lte(ranked.rank, sessionsPerExercise)`for consistency with the`eq(ranked.rank, 1)`used one function up in`findPreviousPerformance`. Purely stylistic; the raw-SQL form is correct.

## Positive Observations

- `POLICIES` becoming `as const satisfies readonly Policy[]` plus the derived `PRESCRIPTION_KINDS` tuple is a clean way to remove the duplicated literal union in `PrescriptionKind` while keeping both the array and the type in one place.
- `findPlannedExerciseProgressionConfigs` and `findExerciseProgressionFacts` are deliberately kept separate from `PlannedExerciseRow`/`ExerciseListRow` so the offline snapshot's existing contract shape doesn't shift underneath unrelated callers — good boundary discipline.
- `SnapshotPrescription`/`toSnapshotPrescription` correctly turns every `undefined` from the engine's `Prescription` into an explicit `null`, matching the "manual → `kind: off`, never absent" acceptance requirement and the `.nullable().default(null)` schema, verified against the "still reads a snapshot cached before prescriptions existed" test.
- Good instinct providing exact expected numbers in the handoff — it made static verification against the fixtures possible and worthwhile even without Docker.

## Recommended Actions

1. **(Critical)** Fix `tests/integration/workout-prescriptions.test.ts` so the `up`/`hold`/`deload` targets are actually bilateral (see fix options above) before relying on this test as a merge gate. Once fixed, run it for real (`pnpm exec vitest run --project integration -- workout-prescriptions`) as confirmation — the numeric assertions themselves are correct, only the fixture selection is wrong.
2. **(Medium)** Update or stop citing `docs/PROGRESSION_ENGINE.md` from `workout-prescriptions.ts`'s module comment.
3. **(Low, optional)** Drop the inert `.orderBy` in `findExerciseHistory` or leave a one-line note that it's for debugging only, and/or swap the raw `<=` for `lte(...)` for consistency.

## Metrics

- Type Coverage: `tsc --noEmit` clean (strict + `exactOptionalPropertyTypes`).
- Test Coverage: `vitest --project unit --project dom` 92 files / 1111 tests pass (independently re-run). Integration test present but unrun (Docker down) and, per Critical #1, would not pass as currently written.
- Linting Issues: `eslint` clean on all touched files (0 errors, 0 warnings).

## Addendum: engine-level risks surfaced by a broader pass, activated by this slice

A separate, broader `/code-review` pass (run in background, not scoped to this slice) surfaced several findings across the wider branch. Four of them are in files this slice never touches (`set-row.tsx` effort-field validation, `workout-summary.ts` PR detection, `exercise-card.tsx` set removal, `group-settings-sheet.tsx` duplication) — genuinely out of scope here, not re-verified, not repeated. Six of them, however, are in `src/domain/progression/` modules that predate this slice (committed in `b0d8d53`) but that **this slice is the first caller to actually invoke in production** via `getPrescriptions`. I independently verified each by reading the code directly:

1. **`src/domain/progression/from-cyclefit.ts:245`** — `toExerciseConfig` sets `reps: planned.repMax ?? planned.repMin` as the single pass/fail goal read by every policy, including `linear`/`greyskull`. The doc comment assumes "for linear work the range is a point," but nothing in `plan-input.ts` enforces `repMin === repMax` for those strategies, and the settings sheet shows both steppers regardless of strategy. A linear exercise plotted 8–12 would score a clean 3×10 as a miss (goal=12), and three such sessions would deload a plan that was never actually failing. Confirmed by reading the function; not something this diff can fix without either enforcing the point-range invariant at the plan-input layer or changing the goal derivation per policy.
2. **`src/domain/progression/policies.ts:139`** (`policyFor`) — silently resolves an incompatible policy/modality pairing to `"off"` (`return allowed.includes(pick) ? pick : "off"`), producing a prescription indistinguishable from an intentional manual choice. Nothing in `exercise-settings-sheet.tsx` or `plan-input.ts` currently prevents picking, e.g., `double_progression` on a cardio exercise. Since this slice is what ships `policy` in the snapshot for the first time, a misconfigured plan will now silently read as "no progression" with no signal to the user.
3. **`src/domain/progression/next-prescription.ts:296`** — the timed-policy deload branch calls `deloadTo(last.goal || num(config.seconds), DEFAULT_SEC_INCREMENT)`, the hardcoded 5 s default, instead of the already-resolved `increment` the "up" branch two lines above correctly uses. A plan with `progression_config.incrementSeconds: 15` gets deloads snapped to a 5-second grid instead of its own 15-second one. Confirmed by direct read; one-line fix (`deloadTo(..., increment)`).
4. **`why-copy.ts` doesn't exist.** `src/server/services/workout-prescriptions.ts:53` and `src/lib/workouts/snapshot.ts:84` (both touched by this slice) say the `why` template is "rendered by `src/lib/progression/why-copy.ts`" — confirmed via `find`/`grep` that this path has never existed anywhere in the tree. `docs/PROGRESSION_ENGINE.md` doesn't mention it either. Should have been caught in the original pass — worth fixing now: either write the renderer (a later slice per the handoff's own framing) or point the comment at wherever `why` is actually intended to be consumed.
5. **`src/server/repositories/sessions.ts`** — `findExerciseHistory` (this slice) and `findPreviousPerformance` (pre-existing) run near-identical `dense_rank` scaffolding over the same three-table join on every snapshot build, differing only in the `completed` filter, rank predicate, and projected columns. Not wrong, just a real duplication cost (`buildTodayPlan` fires both per Today refresh) — worth a shared ranked-subquery helper if a third caller ever shows up, not urgent now.
6. **`docs/OFFLINE_SYNC.md`'s snapshot section is missing `prescription`.** Confirmed by `grep -n "prescription" docs/OFFLINE_SYNC.md` returning nothing. The `todayPlan` entry (lines ~106–114) documents `previousPerformance` and explains the `.default()` convention for the sibling `progress` field ("a snapshot cached before it existed still reads") but never mentions the new `prescription` field, its null-before-existed meaning, or the `kind: "off"` vs. `null` distinction — exactly the kind of machine-readable-contract change this repo's docs convention says to update. This should be added in the same commit as the schema change (bump the Medium finding above from "nice to have" to "should do" given this).

None of these six require touching this diff's own logic to fix except #4/#6 (doc-only) — #1–3 are pre-existing engine bugs this slice makes newly load-bearing, worth a decision on whether to fix now or file as follow-up before the later UI-wiring slice ships them to users.

## Unresolved Questions

- None for the shipped source. For the test fix: confirm whether overriding `exercises.laterality` for the two targets (option a above) is preferred over reselecting fixture day offsets (option b) — option (a) is recommended because option (b) cannot simultaneously satisfy "bilateral" and "heavy muscle group" for the `up` case under the current fixture constants.

Status: DONE_WITH_CONCERNS
Summary: Clean, convention-following implementation of server-side prescriptions in the snapshot; tsc/eslint/unit+dom tests independently reconfirmed. One Critical finding: the new integration test's `up`/`hold` fixture targets are not bilateral as the test itself requires, so it throws before exercising any of the deload/up/hold history logic it exists to check — the underlying engine math is correct, only the fixture-day selection is wrong.
Concerns/Blockers: Integration test cannot be run here (Docker daemon down) and, as written, would fail immediately once it can be — recommend fixing the laterality issue and running it for real before merging.
