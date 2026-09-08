# Phase 2C — actions, explanations, deterministic next cycle

Section C of `phase-02-metrics-actions-and-records-domain.md`. Pure domain only:
no DB, no Next, no `src/server/` import in any source file.

## Files

Created (nothing else touched):

- `src/domain/review/inputs.ts` — the plain records the service assembles:
  `ReviewCycleStructure` / `ReviewCycleDay` / `ReviewPlannedExercise` /
  `ReviewCycleGroup` / `ReviewDayCompletion` / `ReviewPrescriptions`.
- `src/domain/review/explanations.ts` — `EXPLANATIONS: Record<ReasonCode, …>`,
  `explain`, `ExplanationArgs`.
- `src/domain/review/allowed-actions.ts` — `assembleAllowedActions`, plus the
  exported target payload shapes (`DayPlacement`, `DayLength`,
  `DayExerciseCount`, `CycleRest`, `CycleShape`) and `currentBundle` /
  `prescribedBundle` / `nearestRestDayIndex`.
- `src/domain/review/next-cycle.ts` — `buildDeterministicDraft`.
- `src/domain/review/index.ts` — one import surface.
- `tests/unit/review/{explanations,allowed-actions,next-cycle}.test.ts`.

## Decisions the spec left open

1. **Every exercise gets the whole nine-kind exercise palette**, the engine's
   choice unblocked and the rest blocked with a reason. Forced by two lines of
   the spec that cannot both hold otherwise: "all thirteen kinds appear for any
   cycle with at least one exercise" and "`increase_sets` blocked with
   `insufficient_history`" (nothing to block unless it is always emitted).
   Thirteen = 9 per exercise + `move_workout`/`shorten_workout` per training day
   - `add_recovery`/`introduce_inspiration_exercise`/`keep` at cycle scope.
2. **One action set per exercise, at its first appearance** in day/position
   order. The metrics envelope is per exercise, so one exercise trained on two
   days has one decision; emitting it twice would let a consumer apply two
   halves of it.
3. **Prescription → kind is classified by which field moved**, not by policy:
   set count grew → `increase_sets`; duration grew → `increase_repetitions`
   (there is no duration kind in the thirteen); load grew (and the strategy
   allows load to move) → `increase_weight`; rep target grew →
   `increase_repetitions`. A deload that names a load or a duration is
   `decrease_weight`; one that names a lower set count is `decrease_sets`. The
   spec's "rep-climb deload → `decrease_sets`" is unreachable today — the
   engine's rep-climb branch only ever returns `hold` or `up` — so it is coded
   but not exercised.
4. **Reason codes come from the policy, never from copy matching.** Greyskull
   `up` is always `amrap_beat_target` (that policy's only route to `up`), double
   is `top_of_range`, linear is `every_set_hit`, timed is `held_full_time`. The
   pain hold is detected by identity against the exported `PAIN_HOLD_WHY`, and
   the bodyweight ceiling by `MAX_BW_SETS` plus a hold at the top of the range.
   All nineteen reason codes are reachable.
5. **`change_rep_range`** carries `proposed = current` always (the engine has no
   rule for choosing a range) and `reasonCode` `stalled` when the exercise
   stalled, `rep_range_unchanged` otherwise. Stall = the envelope's `stalls`
   list or `stallCount >= DELOAD_AFTER[policy]`, so an exercise with no
   envelope row is not read as fresh.
6. **`move_workout` does not reuse `rotate-rest-day.ts`**: that swaps with a
   _future_ rest day relative to today, and every day of a reviewed cycle is
   past. Nearest rest day inside the same cycle week, earlier offset winning a
   tie. A trained day, or a week with no rest day, gets the action blocked with
   `no_change_needed` so the kind still appears.
7. **`shorten_workout`** proposes one exercise fewer, from the end — the same
   priority order `template-first-cycle.ts` trims a day by.
8. **The draft carries no load, because a draft never has.** `PlanDraftExercise`
   has no load field, so an `increase_weight` shows up as `allowedActionId` plus
   `sourceType: "progression"`, and the prescribed weight stays on the allowed
   action's `TargetBundle`. Reps/sets/duration are applied to the row.
9. **Rep ranges keep their width** (`repMin` moves, `repMax` is the wider of old
   top and new target), unlike `edit-permissions.ts`, which collapses a bundle
   to a single number. A stored plan's range is read by next cycle's engine; a
   range collapsed to `8–8` is a double progression that can never climb.
10. **Uniform `plannedSets` are rebuilt** when a target moved (the logger reads
    the sequence first, so a stale sequence would contradict the row); a
    warm-up/varying sequence is left alone and produces the `warnings` entry the
    spec asks for.
11. **A superset whose members stop sharing a set count is dropped** with a
    warning, rather than holding back the set the engine awarded. Group rounds
    must equal every member's sets for the gates to accept the day.
12. `buildDeterministicDraft` **throws** when a review offers one exercise two
    unblocked target-moving actions — that is a review disagreeing with itself,
    not something to resolve by picking one.
13. `reviewId` is accepted on the input and unused: the payload has no field for
    it, and the caller records it on the draft row. Accepted so a phase-3 call
    site passing it does not trip excess-property checks.

## Validation the draft passes in tests

`first-cycle-generation` runs `validateFirstCycle` before `insertDraft`, whose
gate 8 is `cyclePlanSchema.safeParse(toCyclePlan(draft, …))`. The draft test
runs exactly that, plus `planDraftSchema` (the wire shape a draft is stored as),
and pins the local `MAX_CYCLE_TITLE_LENGTH` against the schema's constant. The
other gates need a candidate pool and a profile, which belong to the phase-3
service, not to a pure builder.

## Commands

| Command                                | Result                      |
| -------------------------------------- | --------------------------- |
| `pnpm typecheck`                       | pass                        |
| `pnpm lint`                            | pass                        |
| `pnpm exec prettier --check src tests` | pass                        |
| `pnpm test` (unit + dom)               | 154 files, 2028 tests, pass |

New tests: 52 (`tests/unit/review/`) — 24 explanations (exhaustive over
`REASON_CODES`, with and without arguments), 16 assembly (every kind emitted,
contract parse, `blocked ⇔ blockingReasons`, ordering, determinism, pain rule,
thin history, manual progression, move/shorten/recovery triggers), 12 draft
(structure day for day, both schemas, targets moved as prescribed, pain hold,
`allowedActionId`, set-sequence rebuild, group kept and group dropped, summary
counts, contradictory-review refusal).

No integration, Playwright, `db:*`, or build script was run.

Status: DONE
Summary: `src/domain/review/` now turns the engine's prescriptions into all
thirteen allowed-action kinds with a reason and a sentence each, and builds a
deterministic next-cycle payload that passes the schemas a stored draft has to
survive.
Concerns: two things phase 3 should know — the draft cannot carry the prescribed
load (no such field in `PlanDraftPayload`), so the allowed action's bundle stays
the authority for the new working weight; and a timed deload is reported as
`decrease_weight` because the thirteen kinds have no duration action.
