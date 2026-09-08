---
title: "Cycle review metrics domain"
date: 2026-09-08
status: complete
---

# Cycle review metrics (`src/domain/metrics/`)

## Files

| File                                        | Role                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/metrics/inputs.ts`              | Plain input records (`ReviewCycleInput`, `ReviewSessionInput`, `ReviewExerciseLogInput`, `ReviewSetInput`, day/planned/check-in), plus the window readings every metric shares: `localDateOf`, `isWithinWindow`, `sessionsInWindow`, `completedSessionsInWindow`, `checkinsInWindow`, day/position ordering, `historyRowsOf`. |
| `src/domain/metrics/adherence.ts`           | `computeAdherence` → scheduled / completed / abandoned / `unscheduledSessions` / `adherencePct`; exports `reviewPercent`, the rounding both review percentages share.                                                                                                                                                         |
| `src/domain/metrics/completion.ts`          | `computeCompletion` → cycle and per-exercise planned/completed sets, `setCompletionPct`; `workingSetCount`.                                                                                                                                                                                                                   |
| `src/domain/metrics/trends.ts`              | `computeTrend(modality, sessions)` → contract trend, e1RM → load → duration → reps.                                                                                                                                                                                                                                           |
| `src/domain/metrics/effort.ts`              | `summariseEffort`, `isLoadable`, `hasLoggedLoad`, `computeMissingData`.                                                                                                                                                                                                                                                       |
| `src/domain/metrics/review.ts`              | `computeReviewMetrics(input): ReviewMetrics` and `computeReview(input): ReviewComputation` (envelope + the two `cycle_reviews` percentage columns + `unscheduledSessions`).                                                                                                                                                   |
| `tests/unit/metrics/review-metrics.test.ts` | 33 tests, every expected number derived in a comment from the fixture.                                                                                                                                                                                                                                                        |

No file outside those was modified. Pure TypeScript: no DB, no Next, no `src/server/` import.

## Decisions where the spec left room

- **Timezone helper.** `src/server/time/zone.ts` is `server-only` and reads validated env, so the Intl approach is copied into `inputs.ts`. An unusable zone throws (`RangeError`) rather than falling back to UTC: the stored envelope records the zone its numbers were framed in, and silently reframing which days those numbers covered is exactly what the contract's comment warns against. The service resolves the zone first.
- **Window filtering.** Sessions and check-ins are filtered by local calendar date inside `[startsOn, endsOn]`, inclusive. That is what makes the repeated 01:30 hour on 2026-11-01 one day.
- **Planned slot vs performed exercise.** Set completion is attributed to the planned slot (`plannedExerciseId`), substitutions included, as specified. The engine status/stall count, the trend and the effort average read the _performed_ exercise, so a substitute's loads never drive the planned exercise's prescription. `sessions` on an exercise row is slot attendance (it pairs with `plannedSets`/`completedSets`).
- **`completedWorkouts`.** Distinct cycle day ids with a completed session; a session whose `workoutDayId` is null or gone counts as `unscheduledSessions`. `reviewPercent` caps at 100 so an extra completed day can never read above full adherence.
- **`abandonedWorkouts`** counts abandoned _sessions_ in the window (two on one day are two abandonments).
- **Repeat sessions on one day.** Completion iterates every completed session, so a day done twice contributes its plan twice — each is a real performance. Adherence still counts the day once.
- **Trend metric choice.** One metric per exercise: the highest-priority one _both_ ends can answer, so a first session too heavy for an honest estimate compares loads instead of comparing an estimate to nothing. `duration` is offered for timed and cardio work (not rep work, which is measured by its load). The reps trend is total ticked reps, not the best set, because load-free work grows by adding a set.
- **`missingData`.** `effort` when performed working sets exist and fewer than half carry a rating (exactly half is not missing); `load` only when a _loadable_ exercise (reps mode, not bodyweight) was performed with no external load; `checkins` when the window holds none. Emitted in the contract's own order.
- **Pain.** Counted over every session in the window, including abandoned ones — a workout abandoned because something hurt is the clearest pain signal there is (§17) — and credited both to the exercise performed and to the slot it replaced, so a substitution that hurt still blocks that slot.
- **Stalls.** `stallCount` is read exactly as `nextPrescription` reads it (`sessionsFor` against the exercise's current plan, filtered to its mode). `stalls` lists exercises whose count reached `DELOAD_AFTER[policy]`; a policy of `off` has no threshold and never stalls.
- **`records`** is passed through, clamped to a non-negative integer so the envelope always parses.
- **`ReviewSetInput`** is `HistorySetRow` minus the four fields derivable from its log and session, plus `RatedSet` (rir/rpe, which the engine's row does not carry). `historyRowsOf` rebuilds the engine row, so a caller cannot key a set to the wrong exercise.

## Commands

| Command                                | Result                                                                                                                                                        |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                       | pass                                                                                                                                                          |
| `pnpm lint`                            | pass                                                                                                                                                          |
| `pnpm exec prettier --check src tests` | pass for `src/domain/metrics` and `tests/unit/metrics`; three `src/domain/review/*` files (another agent's, in progress) are unformatted and were not touched |
| `pnpm test`                            | 152 files, 2000 tests, pass (33 of them new)                                                                                                                  |

## Test coverage

Baseline 14-day cycle (6 scheduled, 4 completed → 66.67; 24 planned sets, 23 done → 95.83), a day completed twice, a rest-day rotation applied through `previewRestDayRotation` leaving adherence identical, the DST window 2026-10-25 → 2026-11-07 in America/Chicago with both halves of the repeated hour reading as 2026-11-01 and the window's last local day held while the next is dropped, an abandoned session, an ad-hoc session, a bonus set not inflating completion, a substitution scored against the slot it replaced, warm-ups excluded both from an individual set sequence and from a log, e1RM/reps/duration/no-data trends, RIR and RPE averaging, each `missingData` datum including the exactly-half boundary, engine status/stall/why for linear and the bodyweight branch, a three-miss deload reaching `stalls`, progression off never stalling, pain replacing a prescription, and the envelope parsing against `reviewMetricsSchema`, echoing the window, ordering exercises by day then position, and being identical across two runs.

## Unresolved questions

- Phase 3 must decide the `unit` it hands in: trends and loads are always kilograms (the column and the contract), while `unit` only reaches the engine's steps and `why` arguments. Passing the user's entry unit gives them a `why` in their own unit; passing `kg` gives metric steps to an imperial user.
- An exercise performed only in an unscheduled session has history (trend, effort, status) but `sessions: 0` and no planned sets, since there is no plan left to score it against.
