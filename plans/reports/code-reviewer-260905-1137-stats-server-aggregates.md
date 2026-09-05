# Code Review: Stats Server Aggregates (Phase 6, server slice)

Scope: `src/domain/muscles/body-regions.ts`, `src/server/stats/repository.ts`,
`src/lib/stats/e1rm-series.ts`, `src/app/api/stats/**`, their unit/integration
tests, and the `tests/fixtures/exercise-catalog.ts` / `exercise-list.test.ts`
rename. Read-only review; no integration tests or `pnpm verify` run (shared
test DB). Ran `pnpm exec tsc --noEmit` (clean), `pnpm exec eslint` on all
listed files (clean), `pnpm exec vitest run --project unit` on
`body-regions.test.ts` + `e1rm-series.test.ts` (23/23 pass) and
`derived-file-headers.test.ts` (2/2 pass, confirms the `body-regions.ts`
header is compliant).

## Overall assessment

Solid. Ownership scoping is consistent everywhere, the SQL is correct for
what it claims, the anatomy mapping is careful and self-documenting, and the
integration tests genuinely exercise the risky arithmetic (warm-ups,
unfinished sets, cross-day timezone bucketing, cross-user isolation, region
folding). One real correctness bug in the heatmap's bodyweight-volume
arithmetic, one real test-coverage regression in the modified fixture/rename,
one unbounded-history scalability concern, and one behavioral design question
in the e1RM metric selection worth a decision.

## High Priority Findings

0. **`src/server/stats/repository.ts:77-83` — `readHeatmap`'s `volumeKg` drops
   bodyweight-only sets to zero volume.** The SQL sums
   `(loadKg + addedLoadKg − assistedLoadKg) × reps` — it never reads
   `set_logs.bodyweight_kg`. A pull-up or dip logged the way the schema
   intends (`loadKg` null, `bodyweightKg` set, `addedLoadKg`/`assistedLoadKg`
   null or zero) contributes `(0+0-0)*reps = 0` to that day's volume,
   regardless of how many reps were done. This is not a novel ambiguity: the
   codebase already has an established, accepted convention for exactly this
   case — `effectiveLoadKg` in `src/lib/workouts/workout-summary.ts:68-77`,
   backing that file's own `volumeKg()` (the number shown on the post-workout
   summary), falls back to `bodyweightKg + addedLoadKg − assistedLoadKg` when
   `loadKg` is null. `readHeatmap`'s `volumeKg` instead matches
   `loggedWeightKg` in `from-cyclefit.ts:92-94` — a _different_,
   also-intentional convention, but one built for the progression engine's
   own purpose (tracking added/assisted _external_ load delta across
   sessions where bodyweight is a constant, per that function's own
   comment). Reusing the progression convention for a user-facing "volume
   this day" heatmap silently under-reports every bodyweight movement's
   contribution. No test in `stats-repository.test.ts` exercises a
   bodyweight-only set (every case sets `loadKg`), so this passes today.
   Fix: add `+ coalesce(${setLogs.bodyweightKg}, 0)` conditioned the same
   way `effectiveLoadKg` does (bodyweight only counts when `loadKg` is
   null), or explicitly document why the heatmap intentionally excludes
   bodyweight if that's the actual intent.

1. **`tests/integration/exercise-list.test.ts:239-248` — the rename broke the
   test's own stated purpose.** `bySpecific` still queries
   `muscle: ["quadriceps"]` (same as `byGroup`) instead of the new child slug
   `"quadriceps-femoris"`. Before the rename, `byGroup` used the group slug
   `"legs"` and `bySpecific` used `"quadriceps"` — two different slugs,
   proving the "either taxonomy level" claim. Now both variables query the
   identical string, so the assertion still passes (group and child map to
   the same exercise set 1:1 in this fixture) but the specific-level slug path
   is never exercised. If the repository's slug filter ever stops matching
   the child-level muscle, this test will not catch it.
   Fix: `const bySpecific = await listExercises(params({ muscle: ["quadriceps-femoris"] }));`
   (expected count stays the same, since the fixture pairs the group and its
   child 1:1).

## Medium Priority Findings

2. **`src/lib/stats/e1rm-series.ts:99-103` — metric selection is exercise-wide
   history, not per-recent-log, contradicting its own comment.** The comment
   says the metric is chosen "the same way openGym reads the mode off the
   most recent log," but the code does
   `entries.some(({ sets }) => bestEstimateOf(sets) !== null)` over the
   _entire_ history. One old or mis-entered session that happens to carry a
   weight + rep count under `REP_CAP` permanently flips the whole curve to
   `"e1rm"` mode; every other session — genuinely bodyweight/duration work —
   then contributes no point (since `bestEstimateOf` is null for them), and
   the chart silently degrades to a near-empty e1RM series instead of the
   duration/rep curve the lifter actually has. This is exactly the kind of
   "session that should not produce a point" the phase asked to check for.
   It may be intentional (strength readings outrank rep/duration readings by
   design), but the comment's "most recent log" framing doesn't match the
   implementation, and the failure mode (one anomalous row hides an entire
   history) is worth a product decision rather than silent acceptance.
   Suggested fix if the "most recent" framing is the intended contract: base
   the metric on the last N sessions (or just the most recent), not `.some()`
   over all time. Not covered by any test — all `e1rm-series.test.ts` cases
   use a single metric consistently throughout their fixture rows.

2b. **`src/server/stats/repository.ts:203-238` — `readExerciseSets` has no
bound on rows returned, unlike this codebase's existing per-exercise
history reader.** `findExerciseHistory` in
`src/server/repositories/sessions.ts:1122-1173` caps rows per exercise via
a `sessionsPerExercise` window-function limit specifically so a
long-lived staple lift doesn't pull its whole history into JS.
`readExerciseSets` has no equivalent — every completed set of an exercise
ever logged is fetched and grouped in JS by `buildExerciseSeries`. Loading
raw rows here (rather than aggregating in SQL) is itself intentional and
reasonable — the whole point is reusing Phase 4's `bestEstimateOf`/
`toLoggedEntry` rather than growing a second estimator in SQL — but an
unbounded full-history pull for a chart is exactly the "a year of logs is
not a payload" scaling concern this file's own top-of-file comment raises
for the other three queries. A user with years of squat sessions (2-3x/wk
× years = thousands of set rows) pays that cost on every chart open. Worth
a session/date cap (mirroring `readMuscleLoad`'s window approach, or a
`sessionsPerExercise`-style limit) before this ships to the Exercises
screen, though not blocking for this server-only slice.

## Low Priority / Notes

2c. **`src/app/api/stats/muscles/route.ts:43-44` — redundant fold.**
`loadByRegion(rows)` and `contributorsByRegion(rows)` each independently
call the internal `foldExercises(rows)` helper
(`body-regions.ts:263, 279-283`), so every `/api/stats/muscles` request
folds the same rows twice. Harmless at today's row counts (bounded by a
≤365-day window), but easy to avoid — call `foldExercises` once and pass
the folded result to both, or have the route derive both from one call.

3. **DESIGN_SYSTEM.md doc not yet updated with the mapping-table rationale.**
   Phase 6's risk assessment calls for the `MUSCLE_REGIONS` mapping decision
   (and the "drop tertiary" choice) to be "documented in DESIGN_SYSTEM.md";
   currently that file only lists `body-paths.js`/`BodyMap.jsx` as phase-6
   inventory (`docs/DESIGN_SYSTEM.md:302`), not the anatomy decisions
   documented inline in `body-regions.ts`. Likely deferred intentionally
   since this is the server-only slice and the body map UI is next — flagging
   so it isn't dropped when the screens land.
4. **`src/server/stats/repository.ts:96` rounds `volumeKg` to the nearest
   whole kilogram** (`Math.round`) before returning it. Harmless for a
   heatmap tooltip; noting only because nothing else in the stats payloads
   rounds display numbers server-side (e1RM values keep one decimal via
   `estimate1RM`). Not a bug, just an inconsistency worth a glance if a
   future screen wants fractional volume.

## Verification of the specific checks requested

1. **SQL correctness (`readHeatmap`, `readMuscleLoad`).**
   - `localDay` (repository.ts:52-55) is built once and reused as the same
     JS expression object in `select`, `groupBy`, and `orderBy`
     (repository.ts:74,89-90), so Postgres groups/orders on the identical
     expression text — valid, and covered by
     `stats-repository.test.ts:181-196`'s "files a session under the local
     day it was recorded in" case (a 02:00 UTC / Chicago session lands on the
     prior date).
   - `count(distinct workoutSessions.id)` (repository.ts:75) is correct:
     because the join fans out to one row per completed working set, a plain
     `count()` on the session id would over-count; `distinct` is required and
     present. Tested by "adds up two sessions that fall on the same day"
     (stats-repository.test.ts:159-179).
   - Volume arithmetic (repository.ts:77-83) —
     `(loadKg + addedLoadKg − assistedLoadKg) × reps`, summed — matches
     `loggedWeightKg` in `from-cyclefit.ts:92-94` exactly (assisted work
     subtracts, added load adds), so the heatmap and the progression engine
     never disagree about what a set's load was. Tested directly
     (`stats-repository.test.ts:138-157`, 600 kg for 2×5@60).
   - `readMuscleLoad`'s `perExercise` subquery is grouped by
     `exerciseLogs.exerciseId` only (correctly scoped by `workingSetOf` +
     `since` inside the subquery, repository.ts:123-133) and joined once per
     `(exercise, muscle, role)` row afterward. `exercise_muscles`' primary key
     is `(exercise_id, muscle_id, role)` (schema/exercises.ts:224), so this
     join cannot multiply rows — it fans out to exactly one row per muscle
     claim, which is the documented, intended shape (`sets` repeats per
     muscle row so the domain layer can fold per-exercise). Confirmed by
     `foldExercises`/`loadByRegion` taking the max claim per exercise per
     region rather than summing (body-regions.ts:237-255), and tested by
     "folds an exercise's own claims onto one region rather than double
     counting" (stats-repository.test.ts:238-252, three sets stay three
     effective sets across a target+primary pair on the same region).

2. **Ownership.** Every repository function takes `userId` and threads it
   through a `workoutSessions.userId` predicate: `workingSetOf` (used by
   `readHeatmap` and the `readMuscleLoad` subquery), and explicit
   `eq(workoutSessions.userId, userId)` in `readLoggedExercises` (via
   `workingSetOf`) and `readExerciseSets` (repository.ts:227). No read path
   skips it. All four routes call `requireApiUser()` first and pass
   `auth.user.id` into the repository, never a client-supplied id. Cross-user
   isolation is asserted directly in both integration suites (e.g.
   `stats-repository.test.ts:198-214, 254-270, 331-341, 371-381`).

3. **Missing index on `set_logs.completed_at`.** Not run empirically (would
   touch the shared DB); reasoned from `schema/workouts.ts`'s existing
   indexes instead, per the phase file's own gate ("only if EXPLAIN shows a
   seq scan"). The heatmap/muscle-load query path is:
   `workout_sessions(user_id, started_at desc)` (workouts.ts:310-313) to seek
   the user's sessions in the window → `exercise_logs(session_id)`
   (workouts.ts:353) to join down → `set_logs(exercise_log_id, set_number)`
   (workouts.ts:397-400) to join down → filter `completed`/`is_warmup` as
   plain boolean predicates on the now-small, already-narrowed row set. That
   is an index-driven nested-loop from the user's own session count, not a
   scan of `set_logs`. A separate index on `set_logs.completed_at` isn't used
   by either query (`completed_at` isn't filtered on at all here — the filter
   is on `completed`/`is_warmup`), so it would not help this slice regardless.
   Plain conclusion: **no index change is needed for these four queries**
   given the existing schema; the phase file's gate should be exercised
   against the dev dataset before committing to one, not assumed from this
   reasoning alone.

4. **Body-region mapping.** Read the full `MUSCLE_REGIONS` table
   (body-regions.ts:97-171) against standard anatomy: no misplacements found
   (e.g. `biceps-femoris` → hamstring, `adductor-magnus` → adductors,
   `erector-spinae` → lower-back, `tibialis-anterior/posterior` +
   `extensor-digitorum/hallucis-longus` → tibialis, all correct). Rotator
   cuff muscles and `teres-minor`/`teres-major` are deliberately folded into
   `deltoids`/`upper-back` with an inline comment explaining there's no
   dedicated region — a documented simplification, not an error. Coverage is
   guarded by an integration test that every DB muscle slug is a
   `MUSCLE_REGIONS` key (`stats-repository.test.ts:273-286`) and a unit test
   that every region named is drawable (`body-regions.test.ts:36-42`).
   Dropping `tertiary` and taking max-per-region-per-exercise (rather than
   summing target+primary+secondary) is explained in the `ROLE_WEIGHTS`
   comment (body-regions.ts:183-193) and directly tested
   (`body-regions.test.ts:79-125`) — defensible and documented in the source
   file, though not yet cross-linked from `docs/DESIGN_SYSTEM.md` (see Low
   finding #3).

5. **e1RM metric selection / record marking.** `bestEstimateOf` correctly
   reuses Phase 4's `estimate1RM`/`REP_CAP`; no second estimator introduced.
   Record marking (`e1rm-series.ts:136-137`, `point.value > running`) is
   strictly-greater, so a tie is correctly not a record — tested
   (`e1rm-series.test.ts:130-169`, sessions 2 and 3 both hit 70 kg, only
   session 2 marks true). Warm-ups and unfinished sets are excluded correctly
   (via `toLoggedEntry`'s `!row.isWarmup` filter plus the repository's own
   `completed = true` predicate) — tested
   (`e1rm-series.test.ts:85-97`, `171-186`). The one real concern is the
   whole-history `.some()` metric selection, filed as Medium finding #2 above.
   Units: everything stays in kilograms end-to-end by design comment
   (e1rm-series.ts:18-21) and the route (`e1rm/route.ts:14-16`); no unit
   conversion happens anywhere in this slice, consistent with "unit is a
   display preference the chart already knows."

6. **Route validation / status codes.** All four routes call
   `requireApiUser()` before touching the DB and return its 401 on failure.
   `heatmap` and `muscles` use `z.coerce.number().int().min().max()` on a
   _bounded_ range (1-104 weeks, 1-365 days); a non-numeric string coerces to
   `NaN`, fails `int()`, and correctly 400s (`stats-routes.test.ts:130-135,
166-171`) — coercion cannot smuggle junk into a `Date`, because the schema
   rejects non-numeric strings before the date arithmetic ever runs.
   `exercise/:id/e1rm` validates the path param as `z.string().uuid()`
   (400-tested at `stats-routes.test.ts:234-241`). No SQL injection surface —
   Drizzle builds parameterized queries throughout; the raw `sql` tags only
   reference typed column objects, never interpolate user input directly.

7. **Test quality.** Reviewed all four suites line by line. They are not
   trivial: `stats-repository.test.ts` and `stats-routes.test.ts` each assert
   concrete counts/values that would fail under a broken join, a missing
   `completed`/`isWarmup` filter, a broken timezone bucketing, or a missing
   ownership predicate (see cross-user cases). `body-regions.test.ts` and
   `e1rm-series.test.ts` cover the folding arithmetic and metric edge cases
   thoroughly, including the rep-cap refusal and record-marking tie case. The
   one real gap is finding #1 above (the fixture rename silently weakened
   `exercise-list.test.ts`'s taxonomy-level assertion) — everything else
   checked out.

## Positive observations

- Every repository function and its docstring explains _why_ (warm-ups
  excluded, timezone snapshotting, sets-not-kilograms for the body map), which
  made verifying intent against implementation straightforward.
- The `MUSCLE_REGIONS` table calls out and deliberately avoids inheriting the
  raw import workbook's own miscategorizations (e.g. `soleus` filed under
  quadriceps in the source data) rather than reproducing them — a real
  anatomical correctness win over a naive derivation from `muscles.region`.
- `foldExercises` cleanly separates "per-exercise strongest claim" from
  "sum across exercises," which is exactly the subtlety a body-map query like
  this tends to get wrong, and it's independently exercised by both the unit
  and integration suites.

## Metrics

- Type check: clean (`pnpm exec tsc --noEmit`, no output).
- Lint: clean (`pnpm exec eslint` on all 13 reviewed files, no output).
- Unit tests run: `body-regions.test.ts` (13), `e1rm-series.test.ts` (10),
  `derived-file-headers.test.ts` (2) — 25/25 pass.
- Integration tests: not run (shared test DB per instructions); read in full
  instead.

## Unresolved questions

- Is the whole-history `.some()` metric selection in `buildExerciseSeries`
  (finding #2) intentional product behavior, or should it read off only the
  most recent session(s) as its comment claims? Worth a decision before the
  Exercises screen ships on top of it.
- Should `docs/DESIGN_SYSTEM.md` get the mapping-table/tertiary-drop
  rationale now, or is that explicitly deferred to the body-map UI phase?

Status: DONE_WITH_CONCERNS
Summary: Server aggregates are correctly scoped and mostly arithmetic-correct
and well tested; found one real correctness bug (`readHeatmap` drops
bodyweight-only sets to zero volume), one real test-coverage regression from
the muscle-slug rename, an unbounded-history read worth a cap before the
Exercises screen ships, and a metric-selection design question — the first
is worth fixing before this slice ships, the rest are non-blocking.
