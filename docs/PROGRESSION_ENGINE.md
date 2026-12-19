# Progression Engine

Deterministic. Pure functions in `src/domain/progression/`, ported from
openGym's `frontend/src/lib/{progression,history,onerm,effort}.js` (AGPL,
per-file origin headers; see `NOTICE.md`). No IO, no AI, no React. Every
prescription is reproducible from the workout log; nothing is written back into
a finished workout. The next target is derived from history every time it is
needed, with no counter to drift; starting a workout captures the displayed
target as immutable evidence of that session’s intention.

## Modules

| File                   | Role                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `policies.ts`          | The nine policies, which logging modes each may drive, deload thresholds, default increments, the wave schedule and the share bounds, `policyFor`.                                                    |
| `next-prescription.ts` | `readSession` → `sessionsFor` → `stallCount` → `nextPrescription`; `applyPrescription` lays a prescription over logged sets.                                                                          |
| `one-rm.ts`            | Epley / Brzycki estimates, the rep cutoff, and `trainingMaxOf` — a maximum discounted to the number percentages are taken of.                                                                         |
| `effort.ts`            | RIR ↔ RPE, effort labels, the Hard / Right / Easy buckets and the cutover instant.                                                                                                                    |
| `feel-rule.ts`         | `applyFeel`: a Hard last set holds or lowers an "up" (Effort, below).                                                                                                                                 |
| `finish-misses.ts`     | `missesIfFinished`: which exercises of an open workout would be graded a miss if it ended now, read through `toGradingEntry` and `readSession`, and what a miss does to the next target.              |
| `strategy-map.ts`      | CycleFit's `progression_strategy` enum → an openGym policy (below), and which strategies need an exercise logged with a load and reps.                                                                |
| `from-cyclefit.ts`     | The adapter: history rows → engine entries, planned targets → engine config, muscle groups → increment size, and `prescribe`, which adds the rules the engine does not know (pain and effort, below). |

## Policies

| Policy       | Up when…                                                                                       | Deload after | Deload to                             |
| ------------ | ---------------------------------------------------------------------------------------------- | ------------ | ------------------------------------- |
| `off`        | never                                                                                          | —            | —                                     |
| `linear`     | every set hit the target reps                                                                  | 3 misses     | 90 %, snapped                         |
| `greyskull`  | the final AMRAP set beat the target; twice the target takes a double jump                      | 1 miss       | 90 %, snapped                         |
| `double`     | every set reached the top of the rep range; reps go back to the bottom                         | 3 misses     | 90 %, at the floor                    |
| `time`       | every set was held for the full duration; the target grows by the increment, to 60 s on a hold | 3 misses     | 90 %, snapped                         |
| `percentage` | every set hit the target at its share of the estimated max                                     | 2 misses     | 90 % of the reference, then the share |
| `tm`         | every set hit the target at its share of the training max                                      | 2 misses     | 90 % of the reference, then the share |
| `volume`     | every set clean; a set is added, and only at the ceiling does load move                        | 3 misses     | 90 %, back to the plan's sets         |
| `wave`       | the week advances on each session that goes well, a miss repeats the week                      | by schedule  | the light week                        |

A **miss** is a completed session that did not meet the rep or duration target
the workout captured for that day: a set below it, an unticked set, or fewer sets
than prescribed. A session that met its own target is a hit even when the policy
adds no load for it (see _Rep target_ below). Missed workouts never enter history
at all, so absence is never a failure. Deloads snap to the
increment, always land strictly lower, and never go below one increment.

**Bodyweight work** (logged load ≤ 0, or a strategy that fixes the load) climbs
reps instead: one rep at a time to the top of the range, then a set is added and
reps return to the bottom of the range (`repsMin`: 8 for an 8 to 12 plan, not
12), up to six sets — past that the prescription holds and
says load or a harder variation is the next step. There is nothing to deload to.

**Holds** (`isometric`) progress by time, 5 s at a time unless the exercise's
config says otherwise, and stop at `HOLD_CEILING_SECONDS` = 60 s, which sits
beside `DEFAULT_SEC_INCREMENT` in `policies.ts`. `from-cyclefit.ts` sets the
engine config's `maxSeconds` for every isometric exercise, dead hangs included;
a `timed` custom exercise gets none and keeps growing. When every set held the
goal, the next target is the goal plus the increment, capped at 60 s (58 s goes
to 60 s). At or above 60 s the target stays at the goal as kind `hold`, with the
exported `HOLD_CEILING_WHY`: "Held {0}s on every set. Add weight or move to a
harder variation." A goal above 60 s that the lifter set is never lowered by
the ceiling, and a deload works as on any time row. A hold's performed weight is
its added_load_kg, read once.

**A heavier hold starts a new baseline.** For automatic isometric work the
engine compares the heaviest completed working weight with the one before
(no weight counts as zero). When it went up, the new goal comes from the
shortest completed working hold, with a positive duration, at the new heaviest
weight. Skipped sets, warm-ups, incomplete side pairs and lighter back-off sets
never set it, and with no such set there is no new baseline. That duration is
rounded down to the increment, kept at one increment at least, and capped at
60 s unless the lifter's goal was already higher: 60 s at no weight followed by
42 s at +10 kg gives 40 s, and 40 s held at +10 kg then gives 45 s. The why is
the exported `HEAVIER_HOLD_WHY`: "Heavier hold. Build back up from {0}s." The
miss streak resets at that workout, both in progression and when the review
recomputes it, so only misses after the heavier hold count toward a deload.
The paired-side, manual and non-evaluable safeguards apply unchanged.

The cycle review reads a hold at its ceiling, or at an unchanged baseline, as
`no_change_needed`, never as `missed_target`, and adds no new reason code, so
stored reviews still read. A revised hold time, including a ceiling reached during
the cycle or a heavier hold's new baseline, is carried explicitly into the review's proposal and the next cycle's
draft, deterministic or AI-assisted, because a `keep` action alone would lose
it. It is explained as a new baseline, never as a miss, a weight decrease or a
deload.

A workout with nothing ticked is not bodyweight work. Its sets hold no logged
load, so the engine reads the load each set was asked for in the workout's
captured targets: a loaded lift stays loaded and takes the missed-session
path (same weight again, a deload after repeated misses). A set that was ticked
at 0 is still bodyweight.

The reset reaches the workout too. The cycle review adds the set, and the next
session still reads the clean session that earned it, which used fewer sets than
the plan has now. When the plan's set count is above the one the last session
used, the engine does not ask for another set: it starts the new count at
`repsMin` (3 × 12 clean, review adds a set, the plan is 4 × 8 to 12, the first
session is 4 × 8) and says the extra set was added. From the second session on
the counts match and the reps climb as usual.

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
| `percentage_based`       | `percentage`          | A share of the best stored estimate; default 75 %, bounds 30–100 %.     |
| `training_max`           | `tm`                  | A share of a training max the plan states; default 90 %.                |
| `volume_progression`     | `volume`              | Sets climb to six, then load moves and the sets reset.                  |
| `wave_531`               | `wave`                | Fives, threes, a single, then a light week, off a training max.         |

A policy that makes no sense for the exercise's mode (a time policy on a reps
exercise, anything but `off` on cardio) resolves to `off`, with one exception:
on an exercise logged in seconds, an automatic rule the row itself names
(`linear`, `double`, `bodyweight_progression` and the rest) runs as `time`
(`policyFor`). A hold the AI planner, the editor or a carried row gave a reps
rule therefore still progresses, with no prompt change. `manual`, `off`, a rule
this build does not know, and a cycle-wide default the row never chose stay
`off`.

The last four need an exercise logged with BOTH a load and reps, and a row
measured in reps rather than seconds. `strategyAllowsModality` answers the first
half from the exercise's modality (planning gate 7 refuses a plank or a treadmill
interval), and `progressionReferenceIssue` the second half from the plan row
alone (`plan-input.ts`, so the editor, the route and the model's draft are all
held to it). The editor is held to the same two answers before a plan is saved:
the exercise's modality reaches the settings sheet through the builder's
`modalities` map, and the four rules are offered only on a rep target of an
exercise that logs a weight — otherwise the sheet says so and withholds them,
rather than letting a plan reach activation for the gates to refuse. Changing
the rule clears whichever reference the new rule does not read.

An assisted exercise logs the assistance in place of a load, so it carries none
of the four, whatever its modality: `strategyAllowsModality` takes the exercise's
`assisted` flag, planning gate 7 and the settings sheet read it, and a hand-written
plan that pairs them is refused on save. A row stored with the pairing anyway is
read as `manual` by `toExerciseConfig`, so the engine states no weight for it; the
review and its metrics pass the flag too, so they read it the same way. Where a row
is copied or moved the rule goes to `manual` with it, never into a refusal: a next
cycle carries the row forward as `manual`, a draft stored before the refusal is
rewritten to `manual` when it is approved, and a Kai substitute that cannot read the
row's rule takes `manual` (and drops the stored maximum) with the swap.

**Rep target.** Weighted double progression earns load at the top of the range
and nowhere else. Every other policy is judged against the bottom: a linear 8–12
means "hit 8", so a clean 3 × 10 is not scored as a miss. These plan rules also
provide the explicitly labelled fallback for legacy history whose original target
is unknown, and for double that fallback is the top of the range. Captured
sessions are judged against their own evaluable targets, and for double the
captured target is the day's rep aim: the bottom of the range on a fresh weight,
the hold aim after that. Meeting it is a hit, not a stall, but the weight goes up
only when every set reaches the top of the range. Below the top the weight holds
and the next aim is one rep step above the weakest set, kept between the bottom
and the top. On 8–12, 40 kg × 8, 8, 8 at
an aim of 8 holds at 40 kg and aims for 9; 12, 12, 12 goes to the next increment
and back to 8. A hold for a met aim carries its own wording, so the cycle review
reads it as a rep climb rather than a miss.

## Historical target evidence

The [history adapter](../src/domain/progression/from-cyclefit.ts) distinguishes
`graded`, `legacy-unknown` and `non-evaluable` evidence. Known homogeneous
working targets can establish success or a miss against what was actually
requested, including moving rep or duration goals. Repeated slots retain their
own log/set/side identities; removed target rows remain required and bonus sets
cannot satisfy another identity. Both sides complete one unilateral logical set.

Legacy absence retains the labelled current-plan fallback; it must never be
presented as a captured prescription. Mixed targets, manual sequences,
unsupported or incomplete evidence, and targets inherited from a different
performed exercise are non-evaluable: preserve the performance, but invent
neither a success nor a stall and never bridge a miss streak across that cohort.
History and review explain captured, inherited and unknown provenance.
The [target contract](../src/domain/workouts/exercise-target-snapshot.ts) owns
that evidence; the [engine](../src/domain/progression/next-prescription.ts)
owns its grading boundary. Records and trends continue to use actual completed
measurements, never intended targets.

A workout logged outside the plan captures a target with no values, so it is
non-evaluable: never a hit or a miss, and it never raises a planned target. When
it is the newest evidence for a planned row, that row holds once with no weight
change; it does not bridge a miss streak. It still feeds records, estimated 1RM
and the pain hold.

Every non-evaluable hold gives one reason, in words that are true whichever of
the causes above made it: "Last time cannot be compared with this target, so it
stays the same." Reasons stored under the earlier wordings read as this one
(`legacy-why.ts`).

Work a shorter version of the workout set aside is evidence of nothing. The
session writes no log for it (`docs/DATA_MODEL.md`, `start_context`), so the
engine never sees it: it is not a missed session, it cannot extend a stall, and
the review counts it as deferred rather than skipped (PRODUCT_SPEC §8, §16).
That distinction is what keeps a fortnight of short days from deloading an
exercise nobody was asked to perform.

## Reference maxes

`percentage`, `tm` and `wave` do not read a weight off the last session; they
take a share of a maximum. Two numbers can supply it, both in kilograms and both
passed in — the engine reads no database:

- `planned_exercises.training_max_kg`, the number the person chose. It wins
  wherever it is stated, so an estimate that crept up after one good set cannot
  quietly raise a scheme somebody set deliberately.
- the best `estimated_1rms` row for that exercise and user, by the formula the
  records path writes (`findBestEstimated1RMs`). `percentage` works at a share of
  it directly; `tm` and `wave` discount it first with `trainingMaxOf` (90 %),
  because that discount is what a training max is.

With neither, the prescription is `kind: "first"` with no weight and a why that
asks for a hard set or a training max — never an invented number. The share
itself is `progression_config.percentOfMax`, clamped to 30–100 %, defaulting to
75 % for `percentage` and 90 % for `tm`.

A clean session prescribes one loadable step above the share, which is what
raising the reference by the increment comes to once the numbers are snapped;
two missed sessions cut the reference by 10 % and take the share of that. The
wave ignores both: its week is `sessionIndex` modulo four, where `sessionIndex`
counts the sessions that **went well** (see _The wave's week_ below), so a missed
week is repeated rather than advanced, and the prescription names the week's top
set with the ramp in its why.

### The wave's week

A session goes well when it met the target it captured and no pain was flagged on
it. A miss, a session whose captured target could not be graded, one with nothing
ticked off and a painful one are not counted, so they leave the week where it was
and the next prescription names it again ("run it again"). Pain is treated as in
_Pain_ above: neither a hit nor a miss, so it never advances the week (and
`prescribe` leaves the painful session out before asking).

The sessions the engine is shown are only the latest few (eight for the logger),
so counting them alone would stop the week moving once an exercise had more
sessions than that. `toPrescriptionInput` therefore anchors on the newest session
whose frozen target names a wave week: starting a workout freezes the
prescription's `why` template and arguments into `displayPrescription`
(`WAVE_FIRST_WHY`, `WAVE_UP_WHY`, `WAVE_REPEAT_WHY`, `WAVE_LIGHT_WHY`, read back
by `waveWeekShown`), and `sessionIndex` is that week less one plus the sessions
that went well from the anchor on. A frozen week is recognised by the target's
policy being `wave` with an integer 1 to 4 as the first argument of its why
(`waveWeekShown`); the four wave templates are a secondary check. A session whose
why names no week but whose frozen policy is still `wave` (a pain hold, a weight
the lifter or Kai chose, a target that could not be graded, a wave row with no
maximum) is not an anchor but still counts if it went well, which is how the
session after a pain hold carries on from the week pain held.

Another rule's sessions are not the wave's. Scanning back from the newest, a
session frozen under a policy other than `wave` ends the scan, and it and
everything before it count for nothing, so a first wave session after another
rule starts at week 1 however many linear sessions went before it. With no anchor
and no such session the count starts at zero and counts the sessions shown; this
is also what a legacy history with no frozen target gets (the sessions in view
that went well, nothing ended early). No stored counter and no
migration: a corrected log still lands on the right week, because the newest
session's outcome is recomputed from its sets. Every caller reaches this through
`prescribe`, so the logger, the review, the plan editor's engine option and the
rest run the same rule over whatever sessions they hold. They do not all hold the
same ones: Kai and the plan editor read the 42-day day-name window, so their week
can differ from the logger's, and the plan editor's wave rows have no reference
max there and read "needs a reference" until one is passed. The week must stay
the first argument of every wave template; `tests/unit/progression/wave-weeks.test.ts`
pins the four literal strings so a reword fails there.

A same-day repeat (Today's "Repeat Push" button) counts as its own session:
each performed session that went well advances the wave by what was shown, so
two good sessions in a day move it two weeks. The fold that merges same-day
sessions elsewhere does not touch the wave.

`workout-prescriptions.ts` reads both references for the day's rows; the review
attaches them to every planned row once (`withReferenceMaxes` in
`cycle-review.ts`) so the metrics envelope and the review's actions cannot
disagree about what the maximum was.

## Pain

PRODUCT_SPEC §17: pain blocks progression. When the most recent session of an
exercise carried a pain flag, `prescribe` leaves that session out and holds the
prescription it gave before it: the target the lifter was shown before the
painful session, effort rule included, so a weight held after a Hard last set
stays held rather than going up. `prescribe` asks itself for that, so consecutive
painful sessions peel back to the last target pain did not set and keep it.

The recomputed hold can drift from what was on screen (a raised increment, a
higher estimated max), so when the painful session froze a weight, or for a timed
row seconds, into its target snapshot (`displayPrescription`, converted to the
user's unit), that frozen value is the hold: never above what was shown, and
never lowered below it. Reps are not frozen this way, and a session with nothing
frozen keeps the recomputed hold. The result is kind `hold` with its own why.

A pain flag is neither a hit nor a miss, so it neither raises the target nor
counts toward a deload, and nothing is lowered automatically: if the lifter went
lighter in the painful session the held target is still the shown one, and the
lifter can type any weight in the logger. A weight the lifter or Kai chose
(`target_load_source` `user` or `coach`) that is lower than the hold wins over it
and carries the pain why; a higher one gives way to the hold. The plan editor's
engine option and Kai's weight ceiling follow the same rule, so neither offers a
weight above the lower of the two. The why reads "Pain was flagged last time, so
the target is held, not raised. Keep it, or go easier if it still hurts." with no
numbers so it fits weight, reps and timed rows. With nothing before it the hold
names no numbers and the row seeds from what was lifted.

## Effort

The set logger asks for one optional tap after a ticked set — Hard, Right or
Easy — saved as the set's `rir` (Hard 0, Right 2, Easy 4). `effort.ts` turns any
stored effort, RIR or RPE, back into a bucket with `feelOf`, over half-open
bands so nothing falls between them: **Hard** is RIR below 2 (RPE above 8),
**Right** is 2 up to 4 (RPE 6.5 to 8), **Easy** is 4 and up. A set with no
rating has no feeling; Right means the same as no tap.

`applyFeel` ([`feel-rule.ts`](../src/domain/progression/feel-rule.ts)) runs in
`prescribe` after the engine, and after the pain rule when pain is not what held
the target. It only ever makes an `up` more cautious:

- **Which sessions.** The performed sessions the engine itself reads
  (`isPerformed`, at least one ticked working set) and whose mode matches.
  "Every rep hit" is the engine's own `ok`. Abandoned workouts are not in the
  history query, so their taps never count.
- **Which set.** The highest-numbered completed, non-warm-up set that carries a
  rating. A one-sided set has a row per side; the harder side speaks for it.
  When the final set is unrated, the last rated set decides.
- **Cutover.** Only workouts that started at or after `FEEL_TAPS_SINCE` are read.
  Before the taps existed the logger prefilled effort from the previous set and
  the plan's target and copied it forward, so a stored RIR 0 from then is
  leftover input, not a verdict. Older workouts still feed the review's effort
  averages. The constant is the instant the taps are deployed.
- **Outcomes**, only when the engine said `up`:
  - the last workout ended Hard and the one before it also ended Hard with every
    rep hit, at the same working weight (within half an increment) → `deload`,
    one engine increment lower, snapped; when the weight is not above one
    increment it holds instead;
  - the last workout ended Hard otherwise → `hold` at the last working weight,
    with the reps the engine's own hold would aim for;
  - Right, Easy or no tap → the engine's answer. Easy never adds a second step:
    when the engine says up (for double, every set at the top of the range) it
    already raises the weight one increment.
- **Left alone.** Missed reps, stall countdowns and deloads, pain, and
  non-evaluable history keep their own answer and wording. Only loaded `linear`
  and `double` lifts are covered: `greyskull` (its last set is taken to failure
  on purpose), bodyweight and assisted work, `repsOnly`, timed work, volume,
  percentage, training-max and wave lifts are unchanged. Taps are still saved
  there and feed the review.
- **Increment.** `stepOf` — the plan's own step, or the default for the unit and
  body region — shared with the engine, so a drop lands one step lower, snapped to the step.

The two reasons are exported strings, matched by identity like `PAIN_HOLD_WHY`:
`FEEL_HOLD_WHY` and the `FEEL_DROP_WHY` template. They live in
[`effort.ts`](../src/domain/progression/effort.ts), which imports nothing, so the
client screens that read them do not load the engine. The review maps the first to
`felt_hard` on a `keep`, and the second to a `decrease_weight` with `felt_hard` —
never `missed_target` or `deload_due`.

**On the screens.** The engine calls a Hard drop `kind: "deload"`, so the words
are told apart by the reason:
[`chipOf`](../src/lib/progression/why-copy.ts) reads "↓ Down a step" instead of
"↓ Deload" on the exercise card and the start briefing, the briefing's count
says "step down" beside "deload", the review's status chip and its move say the
same, and the next-cycle summary counts a `decrease_weight` with `felt_hard` as
"stepped down", not "deloaded". The review card shows an exercise's average
effort as its feel word under a "Feel" column, never as a number of reps. A mean
uses `feelOfAverage`, which rounds to the nearest tap (below 1 Hard, below 3
Right, otherwise Easy) so one Hard among three Right does not read Hard; a single
set, the history and the engine keep `feelOf`. The review's "effort" missing-data
flag counts workouts, not sets, and each workout once however many exercises it
held (`summariseEffort` over every performed row of the window): a workout is
rated when any of its performed working sets carries a rating, and the flag is
raised when fewer than half of the performed workouts are, so one tap a workout
does not flag the review. The per-exercise "Not rated" is that exercise's own.
Plans target RIR 2 on every lift that takes an effort and never an RPE, and no
screen shows a target RIR or RPE. A plan row that still holds only an RPE target
reaches a new plan as its RIR (`targetRirOf`: 10 minus the RPE, rounded to a
whole number; a row's own RIR wins) with `target_rpe` empty, in a deterministic
next cycle, a rewrite and a generated draft's step into plan rows. The scale the
profile still stores is read only for history.

Limits: the review sees only its cycle's workouts while Today sees the last
eight, so the two can disagree about the second Hard in a row near a cycle
boundary. A workout finished offline and the next one started before the device
syncs uses the older target, because prescriptions are built on the server and
frozen at start. No progression version is bumped: prescriptions are derived on
read, and cached snapshots keep the old target until they refresh.

## Where it runs

`src/server/services/workout-prescriptions.ts` computes one prescription per
planned exercise of the day — five queries: the last eight finished sessions per
exercise (`findRowHistory`, keeping unticked sets; same-day history, below), modality and target
muscles (`findExerciseProgressionFacts`), `progression_config`
(`findPlannedExerciseProgressionConfigs`), and the two references above
(`findPlannedTrainingMaxes`, `findBestEstimated1RMs`) — and the workout snapshot ships the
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

**On the card** ([exercise card](../src/features/workouts/exercise-card.tsx)):
recorded values overlay the captured target. The [shared resolver](../src/lib/workouts/set-entry.ts)
owns field-specific precedence at capture and the legacy fallback; refreshing
Today must not resolve a started workout's targets again. An empty set's load has
one more source, just below what was recorded: the weight of the nearest earlier
checked set of the same role (and side, where the exercise is logged per side),
so a user who raised the bar on set one is not offered the prescription again on
set two. It outranks the prescription, last time and the plan's target for that
field and never touches a set that holds a value of its own
([`carriedLoadFor`](../src/lib/workouts/set-entry.ts)). A chip names the
prescription kind, and the why opens its explanation. Progression that is off
shows neither.

Individual planned sets are separate from the engine's computed prescription.
Uniform working targets feed their explicit reps/seconds into the existing
engine. Warm-ups or varying reps/duration/tempo require manual progression;
the service emits `off` with an explanation and the editor displays why. The
logger also guards against applying an old repeated progression result to such
a sequence. Historical warm-up loads never seed working sets or vice versa.
No per-set load is generated, and recorded values always win.

## Same-day history and starting weights

A planned row reads the sessions of **its own day name** first. `findRowHistory`
(`src/server/repositories/session-reads.ts`) returns, per exercise, the last eight
finished sessions of days named like the row's day (trimmed, case-insensitive,
exact: "Pull" is not "Pull A"); when no same-named session performed the
exercise it returns the last eight sessions of any day; when none did, nothing.
A session's name is the one it captured, else its plan day's current name, which
is how a session from before names were captured still matches. Only sessions
started within `SEED_HISTORY_MAX_AGE_DAYS` (42) of the caller's clock count, so
past six weeks a lift is a stranger again and the prescription is `first`. The
query takes that cutoff as a parameter and never reads the database clock. The
look-back stays eight sessions, because deload detection depends on how many
sessions the engine is given. Where each exercise sits on one day
name and every session is within the cutoff, this is the any-day history as it
was; it differs when an exercise is trained under two names, and past the cutoff.

**Pain crosses day names.** The engine holds only when the newest session it is
given flagged pain. When same-day history is chosen and the newest session of any
day flagged pain and is not one of the same-day sessions, that one session is
appended, so Upper A still holds a bench lift after pain on Upper B. Only the pain
flag travels: how a lift felt, and how it went, stay with the day that logged it.
The carried session is not counted among the named days ("your last 3 Pull
days"). This holds for Today, the seed, Kai's prescribed weights and the explicit
`user` / `coach` exception below.

**Rules that read a maximum keep the old history.** `percentage_based`,
`training_max` and `wave_531` rows are given every day's last eight sessions with
no cutoff, as before: the wave's week and its count of sessions that went well
are read from the sessions it is handed, and narrowing them by day name or age
would move a lifter's week. Such rows are not
seeded either.

The same function seeds new plans. `startingLoad`
(`src/domain/progression/starting-load.ts`) runs `prescribe` over the row's
history and returns the engine's next weight and where the history came from;
`seedStartingLoads` (`src/server/services/seed-starting-loads.ts`) applies it to
the empty-load rows of a draft, one history query per distinct day name. It
returns nothing for an exercise whose modality has no load field, a row on
`percentage_based`, `training_max` or `wave_531` (their reference is per-row
configuration a new row lacks), a row whose sets follow their own sequence, a
row on `manual`, and a history that leaves the engine with `first`. A row that
already has a load is never touched. The seed equals Today's prescription as long
as nothing is logged in between and the row's rule reads history.

A source is recorded on the row (`planned_exercises.target_load_source`):
`seeded_same_day` and `seeded_any_day` for a seed, `user` for a target the user
typed, `coach` for one Kai set at the user's request. A seeded row's prescription
is the engine's own, with its reason extended by the source ("From your last 3
Pull days", "From your recent Row sessions"); the engine's pain, felt-hard and
non-evaluable reasons keep their exact text. **An explicit source wins in the
logger:** a `user` or `coach` row prescribes `hold` at the row's own target with
"Your own target" or "Kai set this at your request", whatever the history says,
except under a pain hold: there the lower of the row's target and the engine's
held weight wins, and the pain why replaces the source label. No new prescription kind exists, so
a cached client reads the same shape. This also fixes a gap: a user's own target
used to be hidden whenever history existed, because the logger resolves
prescription, then previous, then plan target.

## Estimated 1RM and effort

`one-rm.ts`: Epley `w × (1 + r/30)` (default) and Brzycki `w × 36/(37 − r)`;
reps above twelve are not estimated. `effort.ts` converts RIR and RPE, labels
effort and buckets it (see Effort above).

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

- A policy/mode mismatch resolves to `off` silently; the plan editor does not
  yet prevent picking one — except for the percentage rules, which the editor
  offers only on a rep target and the planning gates refuse outright.
- A prescription carries one weight, so the wave prescribes the week's top set
  and names its ramp in the why rather than prescribing the ramp sets.
- The wave's week comes from the weeks frozen into the sessions the caller can
  see (_The wave's week_ above), so it keeps advancing past eight sessions and
  across cycles. A history with no frozen week (sessions from before the wave)
  counts the sessions that went well from zero, and then only the ones in view; a
  session frozen under another rule ends that count, so a wave begun after one
  starts at week one. A missed light week repeats, and a new cycle continues the
  wave rather than restarting it; both are open product questions.
- Set growth is enacted by the cycle review only. `volume` and bodyweight work
  answer a clean session with one more set, and the plan's set count is what the
  logger and the server's start check keep for the whole cycle. The workout
  snapshot therefore carries a `hold` (same weight and sets, bodyweight reps as
  just reached) whose reason says the cycle review offers the extra set
  (`inCyclePrescription` in `in-cycle.ts`, applied in `workout-prescriptions.ts`),
  while the review, the plan editor's engine option and Kai read the engine's
  answer and still propose `increase_sets`. A pain hold after such a session is
  built from the same in-cycle answer, so it keeps the reps that were shown rather
  than the engine's reset. Snapshots frozen earlier keep the old "4 sets this
  time" wording. In-cycle set growth is not built.
- A next cycle keeps the strategy but not the training max: no draft field
  carries one, so the rule falls back to 90 % of the best stored estimate until
  the number is entered again.
- `DELOAD_AFTER.wave` is zero because the wave deloads on schedule, which reads
  as "stalled" to `allowed-actions.ts` — it offers a rep-range change on a wave
  exercise that has not stalled at all.
- Generated opening lifts are a 15, 12, 10, 10 pyramid, and varying set targets
  require `manual` progression (the planned-set rule above); the app's
  thirty-minute cardio row is `manual` as well, so it carries over unchanged
  ([`prescribe-exercise.ts`](../src/domain/planning/prescribe-exercise.ts),
  [`cardio-block.ts`](../src/domain/planning/cardio-block.ts)). The review
  therefore holds each of them with a `keep` whose reason is `progression_off`,
  and the engine sets no next-cycle load for them: the user adds weight set by
  set, as a main lift's own explanation tells them. This is a trade-off, not
  an oversight: a pyramid cannot be driven by one repeated target.

## Tests

`tests/unit/progression/`: every translated openGym case with the same expected
numbers, plus edge cases, the strategy map over the whole enum, the adapter and
the pain rule. `tests/unit/progression-{percentage,training-max,volume,wave}.test.ts`
take each percentage rule through first, up, hold, deload, both units, the
plan-target bounds and a missing reference. `wave-weeks.test.ts` runs the real
`prescribe` session after session over the logger's window to pin the wave's
week through misses, pain and more than eight sessions; `in-cycle.test.ts` pins
the workout's hold for set growth beside the review's unchanged `increase_sets`,
the pain hold after it and the bodyweight reset once the set is in the plan.
`tests/unit/progression/feel-rule.test.ts` pins the effort rule over `prescribe`.
`tests/integration/progression-strategies.test.ts` puts a training-max exercise
through two logged sessions and a review, with and without a stated max.
`tests/integration/workout-prescriptions.test.ts` drives fixture
exercises to up / hold / deload / pain-hold through real logged sessions,
checks the snapshot carries the result in the profile's unit, and proves the
Hard hold, the Hard drop, the cutover and the abandoned-workout exclusion.
