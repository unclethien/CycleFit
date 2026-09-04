---
phase: 3
title: "Gym screens: Today, Workout, Plan"
status: in-progress
priority: P1
effort: "5d"
dependencies: [2]
---

# Phase 3: Gym screens: Today, Workout, Plan

## Overview

Rebuild the three screens a user touches every training day in openGym's
grammar: Today as openGym's Home, the guided Workout flow with sheets and
timers, and the Plan screens (cycle list, cycle editor, day cards) as
openGym's Plan and RoutineEdit. Same data, same queries, same offline
behaviour, new markup and interaction patterns. This phase ends the
"gym screens" leg of the sequence; the 4b UI phase then renders its banner
and draft review with the primitives established here.

## Requirements

- Functional:
  - **Today (`today-screen.tsx`)** as openGym `Home.jsx`: greeting + date
    header, hero card for today's session (day label, exercise summary,
    est. duration, `Start`/`Resume` button, `start-workout` test id kept),
    check-in as a compact Row list (`checkin-form.tsx` moves into a sheet
    opened from a Row: energy, soreness, sleep quality scales and
    bodyweight, as today), "This cycle"
    strip (day 3/14, sessions done, streak), rest-day and no-cycle cards
    (`new-cycle-link` kept on the empty state), sync badge as a small
    status pill. Still a `force-static` shell hydrating from the offline
    snapshot; no server components introduced.
  - **Workout (`workout-screen.tsx` and children)** as openGym `Workout.jsx`
    and its sheets: sticky header (day label, elapsed clock, `Finish`), one
    `ExerciseCard` per planned exercise with `.set-grid` rows, tap a set →
    `LogSetSheet` (NumberField weight/reps/seconds/distance by modality,
    effort segmented RIR or RPE per profile, warm-up toggle, `Done`);
    supersets/circuits rendered as a grouped card with the connector strip;
    bodyweight prompt as a `center` sheet on the first bodyweight set when
    `bodyweight_entries` has no row for today (the check-in writes that
    table; the sheet reuses its mutation); rest timer auto-starts after a logged
    <!-- Updated: Validation Session 1 - bodyweight source verified -->
    set (existing behaviour) in the Phase 2 bar; work timer for timed sets
    (`work-timer.tsx`) becomes openGym's `WorkTimer` centre sheet;
    substitute picker (`substitute-picker.tsx`) becomes a search sheet;
    failed operations list becomes a toast + Row detail; Finish → `center`
    summary sheet (volume, sets, PRs, note) with `finish-workout` test id
    kept; PR toast using the existing session summary data. All writes stay
    on `set-operations.ts` / `session-operations.ts` / Dexie queue; the
    snapshot is never written by the UI.
  - **Plan (`cycle-list.tsx`, `cycle-editor.tsx`, `day-card.tsx`,
    `exercise-picker.tsx`)** as openGym `Plan.jsx` and `RoutineEdit.jsx`:
    cycle list as cards with status pill and `Active`/`Draft`/`Done`
    sections; editor as a 14-slot day list (two-week grid, openGym's
    `.day-row` look) where each day card expands to its exercises; exercise
    row shows sets×reps/time and strategy chip; add exercise → search sheet
    (`exercise-picker.tsx` moves into a sheet with the same result test
    ids); per-exercise settings → sheet with Stepper/Segmented for sets,
    reps, rest, strategy, effort target; superset/circuit grouping via
    the existing group operations rendered as openGym's group bracket;
    activate/duplicate/delete in a `SelectRow` action sheet. Test ids for
    the planning e2e journey preserved (`grep -n getByTestId
e2e/planning.spec.ts`), any renamed id changed in the spec in the same
    commit.
  - Screenshots of all three screens in both themes into
    `plans/260903-0934-opengym-look-on-cyclefit/reports/screens-phase-03/`.
- Non-functional: `/today` and `/workout` still static and precached;
  `offline-workout.spec.ts` green; all tap targets ≥ 44 px; every existing
  DOM test updated rather than deleted; no new client state library.

## Architecture

```
today-screen.tsx      Home grammar; checkin → sheet; hero → /workout
workout-screen.tsx    header + ExerciseCard list + FinishSheet
  exercise-card.tsx   .set-grid, opens LogSetSheet per set
  log-set-sheet.tsx   NEW: modality field set + effort + warm-up
  bodyweight-sheet.tsx NEW: center prompt, writes via the check-in bodyweight mutation
  work-timer.tsx      center sheet
  substitute-picker.tsx  search sheet
  finish-workout.tsx  center summary sheet
cycles/cycle-list.tsx, cycle-editor.tsx, day-card.tsx
  exercise-picker.tsx    search sheet
  exercise-settings-sheet.tsx NEW
```

Sheets are opened through the Phase 2 store; each sheet receives the
mutation callbacks it needs as props so the offline queue path is unchanged.
No component reads the snapshot except through `use-workout-snapshot.ts`.

## Related Code Files

- Create: `src/features/workouts/log-set-sheet.tsx`,
  `src/features/workouts/bodyweight-sheet.tsx`,
  `src/features/cycles/exercise-settings-sheet.tsx`
- Create tests: `tests/dom/log-set-sheet.test.tsx`,
  `tests/dom/bodyweight-sheet.test.tsx`,
  `tests/dom/exercise-settings-sheet.test.tsx`
- Modify: `src/features/today/*.tsx`, `src/features/workouts/*.tsx`
  (screen, exercise-card, set-row, work-timer, substitute-picker,
  finish-workout, failed-operations, timer-bar), `src/features/cycles/*.tsx`,
  `src/app/(app)/today/page.tsx`, `src/app/(app)/workout/page.tsx`,
  `src/app/(app)/plan/**/page.tsx`, existing DOM tests for these screens,
  `e2e/workouts.spec.ts`, `e2e/planning.spec.ts`,
  `e2e/offline-workout.spec.ts` (only if ids changed),
  `docs/DESIGN_SYSTEM.md` (screen grammar), `docs/PWA.md` if shell markup
  moves
- Delete: `src/features/workouts/set-row.tsx` only if fully absorbed by the
  grid (otherwise keep)

## Implementation Steps

1. ✅ Today: rebuild markup with Section/Row/card classes; move check-in into a
   sheet; DOM tests for hero states (session today / rest day / no cycle /
   resume); run `offline-workout.spec.ts`.
2. ✅ Workout: `LogSetSheet` with per-modality fields and effort scale;
   `ExerciseCard` grid; PR toast; bodyweight prompt; finish sheet. DOM
   tests: set logging round-trip through the mocked operations, warm-up
   flag, superset grouping, bodyweight prompt appears once, finish sheet
   totals. Run `workouts.spec.ts` and `offline-workout.spec.ts`.
3. ✅ Plan: cycle list cards; editor day list; exercise settings sheet;
   exercise picker sheet; action sheet. DOM tests updated
   (`tests/dom/cycle-editor.test.tsx` and siblings); run
   `planning.spec.ts`.
4. ✅ Both-theme screenshots via Playwright into `reports/screens-phase-03/`;
   side-by-side note against openGym's demo in the report.
5. ✅ `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e`. Commit per
   screen: `feat(today): rebuild the today screen in the openGym home
grammar`, `feat(workout): guide set logging through sheets and timers`,
   `feat(plan): rebuild the cycle list and editor as day cards`.

## Progress Notes

- **Step 1 (Today) done, 2026-09-03.** The screen is the `Home.jsx` order:
  `.hdr` greeting + device date + gear link, sync pill in `.syncline`, the
  workout card (`.plan-list` exercises, `.today-row` Start / Resume / rest
  tile, empty state keeps `today-plan-link` — the Today empty state never
  carried `new-cycle-link`; that id lives on the cycle list and is untouched),
  a "This cycle" card of `.stat` figures, the check-in as a `Section`/`Row`
  that opens a sheet, then the install guidance card.
- **Decisions.** (a) The cycle figures ride on the offline snapshot:
  `todayPlan.progress { sessionsDone, streakWeeks }` computed server-side
  (`buildCycleProgress`, Monday-based `weekStreak` over a 53-week lookback) and
  defaulted client-side so a snapshot cached before the field existed still
  parses. (b) The check-in sheet receives `engine`/`db` as props because
  `<Sheets/>` mounts outside the screen's `SyncEngineProvider`; it closes on a
  successful enqueue and stays open with the error otherwise. (c) The
  five-point scale's colour steps moved from Tailwind `@theme` colours to plain
  `--scale-1..5` tokens driven by `data-scale-step`, since Tailwind v4 only
  emits theme tokens a utility references.
- **Verification.** Unit + DOM 849 tests green; `tests/integration/workout-snapshot.test.ts`
  41 green; `offline-workout`, `planning`, `pwa` e2e specs green against the
  standalone build; both-theme screenshots in `reports/screens-phase-03/`.

- **Step 2 (Workout) done, 2026-09-03.** The screen is `Workout.jsx`'s
  `ActiveWorkout` order: a sticky centred `.hdr` (xmark = abandon, day name +
  elapsed · done/total sets, check = finish), the `.wprog` line, one `.exblock`
  per exercise (name row, "Last time", pain / substituted / cue notes, then a
  `.card` with `.sethead` + `.setrow` rows and a `.setfoot` of Remove set / Add
  set / Flag pain / Substitute), supersets as one `.ss-card` with the `+`
  connector, and a bottom "Finish workout" button that is `primary` only once
  every exercise is done.
- **Deviation from the plan text: no `LogSetSheet`.** Set logging stays inline,
  openGym's own way (`.stp` steppers for load / reps / effort and a `.chk`
  check), decided with the user before this step. Every set-row test id is kept;
  a 4-field cardio row wraps (`.setrow.wrap` with labelled `.stp-w` cells)
  instead of opening a sheet. Sheets carry only what interrupts a set: the
  weigh-in prompt, the work timer (locked centre sheet), the substitute picker
  (search sheet), the finish summary (tiles for duration / volume / sets / PRs
  plus the two five-point questions and a note), the abandon confirm, and the
  failed-operations recovery (toast + `Row` + sheet, also opened from the Today
  sync badge). `src/features/workouts/log-set-sheet.tsx` and its test were not
  created; `tests/dom/workout-prompts.test.tsx` covers the weigh-in prompt and
  the PR toast instead of `tests/dom/bodyweight-sheet.test.tsx`.
- **Decisions.** (a) Removing a set pops the LAST logical set (both sides of a
  unilateral pair) from the card footer, never from a row; the control is absent
  while removing would empty the exercise. (b) The PR toast fires from the row
  on `completeSet` when the load beats `recordThresholdKg` (previous session's
  best or today's best so far), so a record toasts once. (c) The weigh-in prompt
  is gated on `hasBodyweightForDate`, which needed one additive server contract
  change: `preferences.bodyweightRecordedOn` (the `measured_on` of the latest
  entry) rides on the snapshot, defaulted to null client-side so older caches
  still parse. It writes the Today sheet's own `checkin` operation
  (`queueCheckin`). (d) The work timer left the `#timer` bar, which is rest-only
  again; the timer's own one-second tick lives in the sheet.
- **Review fixes.** The code-reviewer report
  (`plans/reports/code-reviewer-260903-workout-slice.md`) found the empty
  effort stepper seeding on an end of the scale, which for RIR is failure;
  the first press now lands on a typical effort (RIR 2 / RPE 8) either way,
  and a typed effort off its scale is refused at write time with a row error.
  The recovery sheet now says so and stays open when a discard or retry could
  not be stored; the weigh-in Skip button names the weight it keeps; the work
  timer sheet carries its openGym attribution again. Declined: resync
  listeners on the header clock (it recomputes from `Date.now()` on the next
  tick) and the failed-ops toast re-firing across a session-state remount (one
  extra toast, only when the workout resolves away while a failure is parked).
  The tester report (`plans/reports/tester-260903-workout-slice.md`) asked
  for the abandon error path, the finish tiles and the failure toast to be
  asserted; those tests were added.
- **Verification.** Unit + DOM 873 green; integration 406 green; `pnpm verify`
  green with `/today` and `/workout` still static; e2e `offline-workout`,
  `workouts`, `pwa`, `planning` 15 green; both-theme screenshots of the workout,
  weigh-in, finish and substitute sheets in `reports/screens-phase-03/`.
- **Steps 4 and 5 done, 2026-09-03.** 23 both-theme screenshots and the
  class-by-class comparison note sit in `reports/screens-phase-03/`. Phase 3
  ships as three commits: `4bf4b03` Today, `38dd708` Workout, `831b61c` Plan.
- **Step 3 (Plan) done, 2026-09-03.** The list is `Plan.jsx`'s routines
  list: `.hdr` "Plan" with a house link, cycles as `.item` links grouped under
  Active / Drafts / Done with a status `.tag`, the `.empty` state keeps
  `no-cycles` and the primary link keeps `new-cycle-link`. The editor is
  `RoutineEdit.jsx`'s shape: a back header with the date range, a card of
  start-date and goal fields, then fourteen `.card.daycard`s whose exercise
  rows are `.item`s (name, `exerciseLine` summary, strategy chip) opening the
  new exercise settings sheet; groups are `.ss-label` brackets over
  `.item.in-ss` rows and open a group settings sheet. The picker is a
  `SearchField` sheet with the same result ids; discard asks first in a centre
  sheet.
- **Deviations.** (a) No duplicate action: there is no duplicate endpoint and
  adding one is outside this phase, so the action row is Start + Discard rather
  than a `SelectRow` action sheet. (b) Days do not collapse: a rest day is a
  single header row and a training day lists its exercises, so every id the
  planning journey clicks stays visible without a disclosure step. (c) Targets
  moved out of the row into the settings sheet, so `sets-`, `rep-min-`,
  `rep-max-`, `load-`, `rest-` are `Stepper`s (`…-value` is the input) and
  `progression-`, `group-`, `group-kind-` are `SelectRow`s (`pick-…-<value>`);
  `e2e/planning.spec.ts` and `e2e/offline-workout.spec.ts` changed in the
  same commit. (d) `Stepper` gained an opt-in `nullable` so an emptied
  optional target still reaches the schema as `null`.
- **Decisions.** (a) Reps and time are one target: switching to Time clears
  the rep range and seeds 45 s, switching back clears the hold and seeds 8–12,
  so a hold never carries reps into the logger. (b) RIR and RPE are exclusive
  in the sheet (setting one nulls the other) because they run in opposite
  directions. (c) The day-level "rest day carries exercises" error is read from
  both `exercises.root` and `exercises.message`: the resolver files it under
  `root` only when it can see registered rows, and the rows here are edited
  through a sheet. (d) The list shows the goal as the title and "Training
  cycle" when there is none; dates print through `Intl` in UTC so the card and
  the editor header agree.
- **Review fixes.** Both subagents were killed by an API rate limit before
  reporting, so the review and the extra tests were done in the controller
  session and recorded in `plans/reports/review-260903-1900-plan-slice.md`.
  Fixed: the group bracket label had overridden the 44px minimum tap target
  down to 28px; the first row of each group was picked by mutating a set during
  render, which the orphan-group list below then read; the start-date box was a
  raw `input` where every sibling field is a `TextField`. Recorded and not
  fixed: the list formats its date range in a Server Component, so the month
  names follow the server's locale — there is no per-user locale to pass down
  and nothing re-renders the list on the client.
- **Verification.** Unit + DOM 900 green across 85 files (new
  `cycle-list`, `exercise-settings-sheet` and `cycle-describe` tests, plus a
  locked-cycle guard and a group round-trip in `cycle-editor`); integration 406
  green; `pnpm verify` green with `/today` and `/workout` still static; the full
  e2e suite 30 green with port 3100 clear afterwards; both-theme screenshots of
  the list, editor and settings sheet plus dark group, picker, empty and actions
  shots in `reports/screens-phase-03/plan-*.png`.

## Success Criteria

- [x] Today, Workout and Plan visually match openGym's Home, Workout and
      Plan/RoutineEdit at 390 px in both themes (screenshots in reports).
      23 shots in `reports/screens-phase-03/`, compared class by class in
      `reports/screens-phase-03/comparison.md`; openGym's demo no longer
      resolves, so the comparison is against its markup and stylesheet at the
      pinned commit.
- [x] Set logging, supersets, timed and bodyweight sets, substitution,
      finish and PR toast all work offline (e2e green).
- [x] Planning journey e2e green with the editor as day cards.
- [x] `/today`, `/workout` still `force-static`; PWA spec green.
- [x] No component writes the offline snapshot; queue path untouched: a diff
      of `src/lib/offline/`, `set-operations.ts` and `session-operations.ts`
      across the whole phase (`3b7f2c3..831b61c`) comes back empty.

## Risk Assessment

- **Sheets inside a static shell.** Assumption: the sheet renderer mounts in
  `(app)/layout.tsx` without making the route dynamic. Signal: `/workout`
  disappears from the static list. Response: move the renderer into the
  client component tree of each page.
- **Effort scale semantics.** RIR vs RPE per profile already exists; the
  sheet must not invert them. Signal: DOM test with both profiles.
- **Editor test ids drift.** Response: change spec and component in the same
  commit; `planning.spec.ts` run after step 3, not at the end.
- **Time.** Five days is the largest phase. If Workout runs long, ship Today
  - Workout first and let Plan cards land as a follow-up commit before the
    4b UI phase starts (Plan is where 4b renders its review).
