---
phase: 2
title: "Daily training flow"
status: complete
priority: P1
effort: "2d"
dependencies: [1]
---

# Phase 2: Daily training flow

## Overview

Make Start actionable, activate only the plan the user has saved, and add the
user-approved focused workout mode with an overview of the full session.

## Requirements

- `/workout` with no active session presents today's planned workout and its
  existing start action, rather than only returning the user to Today.
- Preserve rest-day/no-plan/no-cache states and failed-operations recovery.
  Starting must use the existing durable start operation and duplicate guards.
- Draft activation must never silently activate stale saved data. Require an
  explicit successful save before activation whenever visible edits are dirty.
- Default active workouts to focused mode: one exercise or whole superset/circuit,
  Previous/Next, position/progress and overview toggle. Overview shows all units
  and lets the user focus a chosen unit. No new freestyle or routine model.
- Switching focus/overview never submits a set, loses drafts, resets a timer,
  splits a superset, or changes logger operation ordering.

## Architecture

Reuse `WorkoutCard`/`startWorkout` behavior on the idle route. Extract a shared
start component only if needed to avoid duplicated lifecycle logic. The existing
snapshot supplies the plan; do not fetch a new authoritative plan before allowing
offline start. Resume always outranks starting a second session.

Gate cycle activation on pristine saved form state and no in-flight save. Save
success establishes the baseline for the submitted values only. Capture the
submitted payload and edit revision: if later edits exist, preserve current
values, keep activation disabled and avoid navigation/reset that discards them.
Clear dirty state only when current normalized values match the saved payload.
For a newly created cycle retain the returned ID for subsequent saves without
losing newer edits. Failed saves leave edits intact and activation disabled.
Prevent saving and activation from overlapping, and retain server activation
validation and error messages.

Derive focus units from the logger's existing `blocks`, not a second grouping
algorithm. Use stable exercise/group keys. Keep each keyed set editor mounted
when switching units/modes, with inactive units actually hidden from layout,
focus and accessibility. `SetRow` owns unfinished draft text; conditional
unmounting would lose it. If mounting all units proves too expensive, propose
an explicitly scoped draft-lifting design before changing this contract.

Focus selection is session-local UI state, not a new database field. On a fresh
mount choose the first unfinished unit, or the final unit when all are complete.
Within the session retain selection until the user navigates or that unit no
longer exists; then select a valid neighbor. View switching is not auto-advance.
Keep rest/work timers, finish/abandon and failed operations outside hidden units.

Completing a set shows its saved/pending feedback without automatically changing
the focus unit or jumping to another superset partner. Keep keyboard focus on
the completion action when it remains available, otherwise a visible control
in that row. Previous/Next changes whole units; overview selection returns to
the chosen unit. Preserve existing timer-start rules during these transitions.

## Related Code Files

- Modify: `src/features/workouts/workout-screen.tsx`,
  `src/features/today/workout-card.tsx`, `src/features/cycles/cycle-editor.tsx`.
- Create if separation is useful: `src/features/workouts/workout-focus-controls.tsx`.
- Read/protect: `src/features/workouts/set-row.tsx`, `exercise-card.tsx`,
  `start-workout.ts`, `use-active-session.ts`, `src/lib/workouts/` grouping and
  snapshot helpers, `src/features/navigation/bottom-nav.tsx`.
- Modify shared CSS only for required focus/hidden layout rules in
  `src/app/globals.css`; use existing tokens and controls.
- Tests: `tests/dom/workout-logger.test.tsx`, `workout-card.test.tsx`,
  `cycle-editor.test.tsx`, `finish-workout.test.tsx`;
  `e2e/workouts.spec.ts`, `planning.spec.ts`, `offline-workout.spec.ts`.
- Source reference: pinned `frontend/src/views/Workout.jsx` and `RoutineEdit.jsx`.

## Implementation Steps

1. Protect dirty-form activation, duplicate start and set-draft retention with
   tests. Record baseline Start → workout route steps.
   Use one representative workout with a superset and timed work as the first
   training integration example. Demonstrate start, partial input, overview,
   logging, rest, resume and finish with pending writes before applying broad
   visual polish. The remaining test matrix and screen inventory still apply.
2. Reuse the shared start surface on the idle route, keeping all recovery and
   no-plan states. Verify offline start/resume still use the same database owner.
3. Gate activation during dirty/saving state and show a nearby save-first reason.
   Test delayed persistence: submit A, edit to B, resolve A; B stays visible and
   unsaved, and activation stays unavailable. Cover new and existing cycles.
4. Add focus controls over the existing block tree. Keep both views on one
   stable component tree so uncompleted and corrected set text survives. Hidden
   editors must not remain keyboard-reachable; verify computed visibility.
5. Exercise Next/Previous boundaries, overview selection, supersets/circuits,
   unilateral pairs, substituted exercises, empty/completed sessions, running
   work timer and rest timer. Assert exact blank/partially typed strings across
   focus → overview → another group → original group, including a queue refresh.
   Assert operation IDs/count and timer origin remain unchanged. Move keyboard
   focus to a visible destination before hiding the previous unit.
6. Inspect all tests that assume every exercise is visible. Update them to
   explicitly use overview or focus navigation; do not remove multi-exercise,
   timed or offline assertions. Run affected DOM and browser journeys.

## Todo

- [x] Start destination starts today's session without a detour to Today.
      `tests/dom/workout-idle-start.test.tsx` ("starts the workout from here,
      durably, before it navigates"); capture `16-workout-idle`.
- [x] Unsaved or saving drafts cannot activate stale persisted values.
      `tests/dom/cycle-editor.test.tsx` ("closes starting while an edit is
      unsaved, and says why"); capture `13-plan-activate-needs-save`.
- [x] Failed save retains edits; successful save allows correct activation.
      Same suite: "keeps the edits and stays closed when the save is refused",
      "opens starting again once the edit has been saved", "keeps newer edits
      when a save resolves after them".
- [x] Focus/overview preserve typed unfinished and corrected values across
      navigation. `tests/dom/workout-focus.test.tsx` ("returns the exact numbers
      typed into a set that was never completed").
- [x] Supersets/circuits remain indivisible focus units with existing timer rules.
      "keeps a superset whole, as one unit with both partners on screen" and
      "offers a superset as one choice, on the group rather than a partner",
      plus `tests/dom/superset-grouping.test.tsx`.
- [x] Repeated navigation/taps add no duplicate session or set operations.
      "writes nothing to the queue however much the user navigates".
- [x] Keyboard/touch controls and timer/finish/recovery remain reachable at 375px.
      "hands keyboard focus to the bar when the control it used disappears" and
      "keeps the way out and the session's own surfaces in both views"; the
      375 px audit is `captures/interaction-audit-375.json`.

## Success Criteria

Fresh before/after captures plus DOM/browser tests demonstrate the complete
focused/overview, save/start and offline sequences without data-path changes.

## Risk Assessment

Unseen input loss is the principal risk: set-row drafts are local React state.
Do not solve focus with destructive mount/unmount or by implicitly completing
sets. Existing dirty-form normalization can produce false positives; test
saved, untouched and edited drafts. Preserve original activation API semantics.
Rollback by reverting the focused frontend slice, with no database rollback.
