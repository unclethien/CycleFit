# Progression Engine

Deterministic. Pure functions in `src/domain/progression/`, ported from
openGym's `frontend/src/lib/{progression,history,onerm,effort}.js` (AGPL,
per-file origin headers; see `NOTICE.md`). No IO, no AI, no React. Every
prescription is reproducible from the workout log; nothing is written back into
a finished workout, and nothing is persisted about a decision — the next target
is derived from history every time it is needed, so a corrected set or a changed
strategy is reflected on the next snapshot with no counter to drift.

## Modules

| File                   | Role                                                                                                                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `policies.ts`          | The five policies, which logging modes each may drive, deload thresholds, default increments, `policyFor`.                                                                                    |
| `next-prescription.ts` | `readSession` → `sessionsFor` → `stallCount` → `nextPrescription`; `applyPrescription` lays a prescription over logged sets.                                                                  |
| `one-rm.ts`            | Epley / Brzycki estimates and the rep cutoff.                                                                                                                                                 |
| `effort.ts`            | RIR ↔ RPE and effort labels.                                                                                                                                                                  |
| `strategy-map.ts`      | CycleFit's `progression_strategy` enum → an openGym policy (below).                                                                                                                           |
| `from-cyclefit.ts`     | The adapter: history rows → engine entries, planned targets → engine config, muscle groups → increment size, and `prescribe`, which adds the one rule the engine does not know (pain, below). |

## Policies

| Policy      | Up when…                                                                    | Deload after | Deload to          |
| ----------- | --------------------------------------------------------------------------- | ------------ | ------------------ |
| `off`       | never                                                                       | —            | —                  |
| `linear`    | every set hit the target reps                                               | 3 misses     | 90 %, snapped      |
| `greyskull` | the final AMRAP set beat the target; twice the target takes a double jump   | 1 miss       | 90 %, snapped      |
| `double`    | every set reached the top of the rep range; reps go back to the bottom      | 3 misses     | 90 %, at the floor |
| `time`      | every set was held for the full duration; the target grows by the increment | 3 misses     | 90 %, snapped      |

A **miss** is a completed session that did not meet its policy's criterion: a set
below target, an unticked set, or fewer sets than prescribed. Missed workouts
never enter history at all, so absence is never a failure. Deloads snap to the
increment, always land strictly lower, and never go below one increment.

**Bodyweight work** (logged load ≤ 0, or a strategy that fixes the load) climbs
reps instead: one rep at a time to the top of the range, then a set is added and
reps return to the bottom, up to six sets — past that the prescription holds and
says load or a harder variation is the next step. There is nothing to deload to.

**Increments.** An exercise's own `progression_config` wins (`incrementKg`,
`incrementLb` — converted if the user's unit differs — or `incrementSeconds`).
Otherwise the default is 2.5 kg / 5 lb, or 5 kg / 10 lb when a target muscle is
in the heavy set (back, quadriceps, hamstrings, glutes, calves, shins,
hip-flexors, adductors, abductors — `HEAVY_TARGET_GROUPS`). Unilateral work
steps its rep target by two, so each side gets a whole rep.

## Strategy mapping

| `progression_strategy`   | Policy                | Note                                                                    |
| ------------------------ | --------------------- | ----------------------------------------------------------------------- |
| `manual`                 | `off`                 | Targets stay where the plan put them.                                   |
| `linear`                 | `linear`              |                                                                         |
| `double_progression`     | `double`              |                                                                         |
| `amrap_based`            | `greyskull`           | Final set to failure, judged against the target.                        |
| `time_progression`       | `time`                |                                                                         |
| `bodyweight_progression` | `double`              | Takes the rep-climb branch by logging no load.                          |
| `repetition_progression` | `double` + `repsOnly` | Rep-climb branch regardless of load; copy never suggests adding weight. |

A policy that makes no sense for the exercise's mode (a time policy on a reps
exercise, anything but `off` on cardio) resolves to `off`.

**Rep target.** Weighted double progression is judged against the top of the
range — that is where the weight goes up. Every other policy is judged against
the bottom: a linear 8–12 means "hit 8", so a clean 3 × 10 is not scored as a
miss. Sessions carry no target of their own, so every past session is judged
against the current plan.

## Pain

PRODUCT_SPEC §17: pain blocks progression. When the most recent session of an
exercise carried a pain flag, `prescribe` leaves that session out and holds
whatever the engine prescribed before it — kind `hold`, with its own why. A pain
flag is neither a hit nor a miss, so it neither raises the target nor counts
toward a deload. With nothing before it the hold names no numbers and the row
seeds from what was lifted.

## Where it runs

`src/server/services/workout-prescriptions.ts` computes one prescription per
planned exercise of the day — three queries: the last eight finished sessions per
exercise (`findExerciseHistory`, keeping unticked sets), modality and target
muscles (`findExerciseProgressionFacts`), and `progression_config`
(`findPlannedExerciseProgressionConfigs`) — and the workout snapshot ships the
result as `prescription` on each planned exercise (`docs/OFFLINE_SYNC.md` §2).
Computed on the server because the engine needs several sessions and the
snapshot deliberately carries one; shipped as a few numbers per exercise, in the
user's unit with the unit alongside. Every planned exercise gets one — `manual`
reads as `kind: "off"` — and `null` means only that the snapshot predates
prescriptions.

The prescription is `{ policy, kind: first | up | hold | deload | off, unit,
weight, reps, sets, seconds, why }`. `why` is a template and its arguments,
rendered by `src/lib/progression/why-copy.ts`, so copy can change without the
engine or the snapshot knowing.

**On the card** (`src/features/workouts/exercise-card.tsx`): the set row seeds
from the prescription ahead of last time (`src/lib/workouts/set-entry.ts`:
recorded → progression → individual planned target → previous → scalar plan), a chip names the kind, and the why
opens a sheet with the target and the sentence. Progression that is off shows
neither.

Individual planned sets are separate from the engine's computed prescription.
Uniform working targets feed their explicit reps/seconds into the existing
engine. Warm-ups or varying reps/duration/tempo require manual progression;
the service emits `off` with an explanation and the editor displays why. The
logger also guards against applying an old repeated progression result to such
a sequence. Historical warm-up loads never seed working sets or vice versa.
No per-set load is generated, and recorded values always win.

## Estimated 1RM and effort

`one-rm.ts`: Epley `w × (1 + r/30)` (default) and Brzycki `w × 36/(37 − r)`;
reps above twelve are not estimated. `effort.ts` converts RIR and RPE and labels
effort.

## Records at finish

Records are not the engine's output; they are the log's. `refreshSessionRecords`
([service](../src/server/services/records.ts)) runs inside the transaction that
finishes a session ([`finishSession`](../src/server/repositories/sessions.ts)),
so a completed workout and the records it set commit together or not at all —
never a record for a workout that was rolled back, never a finished workout
whose best set is missing from the review that reads it a fortnight later.

Both writes are idempotent, so a replayed finish is free: an estimate is one row
per set keyed by `set_log_id`, and a record is replaced only when a candidate
BEATS the stored best, with a tie leaving the row and its timestamp alone.

A record attaches to the exercise that was PERFORMED — `exercise_logs.exercise_id`,
which a substitution rewrites — not to the planned slot, and the modality comes
from the log's own snapshot. A later correction to an exercise definition
therefore cannot reinterpret a plank as a barbell lift. Sessions completed
before this shipped are filled in by `pnpm db:backfill-records`
([script](../scripts/backfill-records.ts)), which calls the same function per
session rather than reimplementing the rules.

## Known limits

- History carries no snapshot of the per-set target, so a policy whose goal moves session to
  session (rep climbs, timed holds) is judged against the plan's target each
  time; a historically captured target or computed prescription would let the goal
  advance.
- A policy/mode mismatch resolves to `off` silently; the plan editor does not
  yet prevent picking one.

## Tests

`tests/unit/progression/`: every translated openGym case with the same expected
numbers, plus edge cases, the strategy map over the whole enum, the adapter and
the pain rule. `tests/integration/workout-prescriptions.test.ts` drives fixture
exercises to up / hold / deload / pain-hold through real logged sessions and
checks the snapshot carries the result in the profile's unit.
