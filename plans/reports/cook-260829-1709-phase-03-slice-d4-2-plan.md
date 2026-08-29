# Phase 3 Slice D4.2 — the superset UI, the work timer, and one timer-bar owner

Planned 2026-08-29 17:09 America/Chicago, on `5af9233` (pushed).
Predecessor: `plans/handoffs/phase-03-slice-d4-2-supersets-and-work-timer-20260829-1704.md`,
whose Current state section was verified against the repo before this plan was written.

## Outcome

A superset reads as one group on the logger, a timed exercise can be timed
rather than estimated, and the sticky bar at the top of the screen has exactly
one owner that decides between work and rest.

## Constraints

- `src/lib/offline/` is not modified.
- No migration, no new operation kind, no new snapshot key. Every input already
  ships: `groups` (`kind`, `label`, `rounds`, `restSecondsAfter`, `position`) and
  `plannedExercises` (`groupId`, `groupPosition`, `targetDurationSeconds`).
- No new route — the compile must still show `/workout` as `○ (Static)` and
  precache 35 URLs.
- `pnpm verify` green throughout; `pnpm format` before each gate.
- Each commit staged with explicit paths and verified in isolation with
  `git stash --keep-index --include-untracked`.

## Non-goals

- `substitute_exercise` and `flag_pain` — those are D4.3.
- Re-splitting a session's rows when a substitution changes modality (risk 5).
- Hardware verification — the user chose to fold it into one D5 pass.
- Persisting the work timer's start instant (decision below).

## Accepted decisions

**1 — The work timer's start instant is component state.** User decision, taken
before the UI exists. `completedAt − durationSeconds` already reconstructs the
start, so a persisted field would be redundant with data on the wire. Cost,
accepted: iOS discarding a backgrounded page loses a running work timer and the
user types the duration into the box that is already there.

**2 — A running work timer beats a live rest anchor.** The previous set's rest
is over the moment the user starts the next set; a bar counting rest overrun
while somebody is holding a plank is showing them a number about the past. So
the bar renders work when a work timer runs and rest otherwise.

**3 — Stop fills the duration; it does not complete the set.** A cardio row
carries distance, speed and incline alongside duration, so the row must keep
ownership of the payload. Completing from the bar would either drop those fields
or duplicate the write path that `set-row.tsx` already owns.

**4 — A running work timer is cleared when its set becomes completed**, and
otherwise only by Stop. No staleness rule: a rest starts implicitly and so must
be able to retire itself, but a work timer was deliberately started and
auto-dismissing one mid-plank would be wrong.

**5 — Grouping segments the existing order; it does not re-derive it.** The
screen keeps sorting logs by `log.position` and wraps consecutive runs of logs
sharing a `groupId` into a group block. Session order stays authoritative for
what is being performed, and a group whose members are not consecutive renders
as separate blocks — which is an honest picture of what the user is doing. An
exercise log with no plan row (substituted, or begun before the plan) falls
through as ungrouped rather than disappearing.

## Commits

### 1 — `refactor(workouts): give the sticky timer bar a single owner`

`RestTimer` hardcodes `sticky top-0 z-10` on its own `<section>` and is wired
straight into `workout-screen.tsx` (risk 7). A second sticky section would stack
rather than replace.

- New `src/features/workouts/timer-bar.tsx` owns the sticky container and the
  work/rest decision.
- `RestTimer` loses its container and returns bar content.
- `workout-screen.tsx` mounts `TimerBar`.

Pure refactor. `tests/dom/rest-timer.test.tsx` must pass unchanged — that is the
proof there is no behaviour change.

### 2 — `feat(workouts): compute a work timer from the instant a set was started`

New `src/lib/workouts/work-timer.ts`, pure, mirroring `rest-timer.ts`:
`workStateAt({ startedAtMs, now, targetSeconds })` →
`{ elapsedSeconds, remainingSeconds, overrunSeconds, isOver }`. Arithmetic over
absolute instants, never a decremented counter (PWA.md §3), so a throttled tab
costs a redraw and not a second. `formatRest` is imported rather than
reimplemented.

`tests/unit/work-timer.test.ts` — elapsed across a simulated background gap,
countdown against a target, count-up with no target, overrun.

### 3 — `feat(workouts): time a set whose modality measures duration`

Rows where `variantHasField(variant, "duration")` — `timed`, `isometric`,
`distance`, `cardio` — get a Start/Stop control.

- `workout-screen.tsx` holds `runningWork: { setId, startedAtMs } | null` and
  passes it plus `onStartWork`/`onStopWork` through `ExerciseCard` to `SetRow`.
- `SetRow` shows Start, or Stop when it is the running row. Stop computes elapsed
  from the `startedAtMs` it was handed and writes it into its own `duration`
  draft.
- `TimerBar` renders work mode: the exercise name, elapsed, and the countdown
  against `targetDurationSeconds` when the plan set one.

`tests/dom/work-timer-rows.test.tsx` — Start appears only on duration variants;
Stop fills the duration box; the bar shows work while rest is live (decision 2);
completing the set clears the running timer (decision 4).

### 4 — `feat(workouts): show a superset as one group with its rounds and partners`

- `workout-screen.tsx` segments the sorted logs into group blocks per decision 5.
- A block header carries the label (`A`, or the group's own `label`) and its
  rounds; each card inside carries `A1`/`A2` from `groupPosition`.
- The "go to the next partner now" cue sits on the card whose set was just
  completed, when `restSecondsFor` owes zero and a partner follows. **Not on the
  timer** — D3 decision 1.

`tests/dom/superset-grouping.test.tsx` — a superset day renders one block with
both partners labelled; rounds shown; the cue appears between partners and not
after the last; a `normal` group and an ungrouped exercise render flat as today.

## Verification

Per commit, in isolation: `pnpm verify` (baseline this session: exit 0, 44 files,
518 tests). At the end of the slice: `pnpm test:integration` (expect 20 files,
292 tests unchanged) and the production compile, checking `/workout` is still
static and precache is still 35 URLs.

Every regression test is confirmed to FAIL against the unfixed code before it is
counted, per the standard this project has held since D4.1.

`pnpm test:e2e` is not run — no e2e journey covers the logger until D5.

## Risks carried into this slice

- Risk 2 (nothing offline tested on hardware) is now explicitly deferred to a
  single D5 pass, by user decision, on the reasoning that the work timer reuses
  the rest timer's design and adds no new iOS assumption.
- Risk 4 (`substitute_exercise` re-minting `plannedExerciseId` breaking group
  membership) is D4.3's to pin. This slice makes it worse in one way worth
  naming: group membership now decides LAYOUT as well as rest, so a broken link
  visibly ungroups a superset rather than only changing its rest.
