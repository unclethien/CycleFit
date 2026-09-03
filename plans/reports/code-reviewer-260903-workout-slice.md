# Code Review: Workout slice (openGym rebuild, D6 phase 3 step 2)

Reviewed uncommitted changes on `main` @ 4bf4b03. Read-only; nothing edited/staged.

## Scope

- Files reviewed (all core + supporting files listed in the task, diffed against `git diff HEAD`):
  `workout-screen.tsx`, `exercise-card.tsx`, `set-row.tsx`, `substitute-picker.tsx`, `work-timer.tsx`,
  `timer-bar.tsx`, `finish-workout.tsx`, `bodyweight-sheet.tsx` (new), `failed-operations.tsx`,
  `today-sync-badge.tsx`, `checkin-form.tsx`, `today-screen.tsx`, `checkin-operation.ts` (new),
  `active-session.ts`, `snapshot.ts`, `workout-summary.ts` (new), `local-date.ts` (new),
  `workout-snapshot.ts` (server), `globals.css` (workout blocks + hit areas), plus test diffs
  (`workout-prompts.test.tsx` new, `workout-summary.test.ts` new, `workout-logger`, `set-modality-rows`,
  `work-timer-rows`, `finish-workout`, `offline-cold-start`, `active-session` unit test) and
  `e2e/offline-workout.spec.ts`.
- Verified unchanged (write path / shared infra, confirmed via `git status`): `set-operations.ts`,
  `session-operations.ts`, `exercise-operations.ts`, `sheet-store.ts`, `sheets.tsx`, `rest-timer.ts`,
  `work-timer.ts` (lib), `modality.ts`, `use-active-session.ts`, `use-wake-lock.ts`.
- ~2,250 insertions / ~1,020 deletions across 38 tracked files, plus 5 new files.
- Focus: acceptance criteria (a)–(g) from the task brief.
- Type/lint: `npx tsc --noEmit -p tsconfig.json` — clean. `pnpm exec eslint` over every changed
  `src/` file listed above — clean. Did not run `pnpm verify`/integration/e2e (per constraint).

## Overall Assessment

High quality overall — the slice reads as a deliberate, well-documented rewrite, and the architectural
concerns the task brief called out (hook-ordering, ref-vs-effect choices, PR-toast-once semantics,
remove-pops-last, bodyweight-once-per-visit, additive schema change, sheet/engine threading,
`force-static`, 44px hit areas) all check out cleanly against the actual code and tests. `tsc`/`eslint`
are clean.

A second, deeper pass (a parallel `/code-review` run over the same diff, cross-checked by me against
source before inclusion) surfaced one real High-severity functional bug and several Medium items in
exactly the areas that are easy to miss in review: a brand-new stepper control whose empty-state
default is inverted for the app's default effort scale, a docstring/behavior mismatch on the bodyweight
skip path, an error-swallowing sheet action, and a dropped AGPL attribution header on a file that still
carries the copied CSS grammar it was attributed for. None of these are architectural — they're all
"the code does something slightly different from what its own comment promises" — but at least one
(the RIR stepper inversion) will visibly misrecord data for every user on the default effort scale who
uses the +/- buttons from an empty box, and should be fixed before merge.

## Critical Issues

None found.

## High Priority Findings

1. **`EffortCell`'s empty-box stepper direction is inverted for RIR, the default effort scale.**
   `src/features/workouts/set-row.tsx:660-669`:
   ```ts
   const next =
     from === null
       ? direction > 0
         ? range.min
         : range.max
       : ...
   ```
   with `EFFORT_RANGES = { rir: { min: 0, max: 5 }, rpe: { min: 6, max: 10 } }` (line 141-144). The
   comment directly above (lines 137-139) promises "up from nothing is the easiest effort, down from
   nothing the hardest." That holds for RPE (min 6 = lightest exertion on the RPE scale, so `+` from
   empty correctly lands on 6). It is **backwards for RIR**: RIR 0 means "no reps left, trained to
   failure" (hardest), RIR 5 means "5 reps still in the tank" (easiest) — so `range.min` (0) is the
   _hardest_ value, not the easiest, and pressing `+` on an empty RIR box records the hardest possible
   effort. `preferences.effortScale` defaults to `"rir"` (`workout-snapshot.ts:132`,
   `DEFAULT_PREFERENCES`), so this is the default experience, not an edge case. Confirmed this is new
   code: `EffortCell`/`EFFORT_RANGES` do not exist at HEAD — the prior row used a `<select>` populated
   from explicit `RIR_OPTIONS`/`RPE_OPTIONS` arrays (`git show HEAD:...set-row.tsx:60-62,385`), which
   had no directionality to get backwards. No test exercises the empty-box `+`/`-` press for RIR
   specifically (`tests/dom/set-modality-rows.test.tsx` and `workout-prompts.test.tsx` don't cover it).
   **Fix:** the two scales run in opposite directions (RIR: lower = harder; RPE: higher = harder), so
   `move()` needs a per-scale "which end is easiest" answer instead of assuming `min` always is —
   e.g. `const easiest = scale === "rir" ? range.max : range.min`.

## Medium Priority Improvements

1. **Typed effort values bypass the scale's clamp entirely.** `set-row.tsx:684-693`: the effort
   `<input>`'s `onChange` calls `onChange(event.target.value)` directly with no range check — only the
   `move()` stepper buttons clamp to `range.min`/`range.max`. The docstring at 641-642 says the cell is
   "clamped to its scale," which is true only of the buttons. Typing `"20"` into an RIR box or `"3"`
   into an RPE box parses fine (`entryFrom` → `nullableNumber`, a finiteness check only) and is accepted
   server-side too: `src/lib/workouts/operations.ts:91-92` allows `rir: 0-30` and `rpe: 0-10`, both
   wider than the UI's intended `0-5`/`6-10`. Old code structurally prevented this (a `<select>` could
   only offer `RIR_OPTIONS`/`RPE_OPTIONS`); the new free-text box does not. Not a crash, but silently
   stores an effort value outside what the scale means.

2. **`BodyweightSheet`'s "Skip" docstring overstates what Skip actually does.**
   `bodyweight-sheet.tsx:29-30` says "Skipping is one tap: the sets then record no bodyweight rather
   than a stale one" — but the value fed to every set row comes from `resolveKnownBodyweightKg`
   (`active-session.ts:43-61`), which is **date-unaware**: it returns the newest known weight
   (queued check-in, else `preferences.bodyweightKg`) with no comparison against `date`. Skip
   (`bodyweight-sheet.tsx:174-182`, `onClick={close}`) writes nothing and does not clear this value, so
   if the user has _any_ prior measurement — even weeks old — every set completed after Skip silently
   embeds that stale weight, the opposite of the documented guarantee. The guarantee is true only when
   there was no known weight at all before the prompt. `tests/dom/workout-prompts.test.tsx:224-240`
   asserts Skip closes the sheet and queues nothing, but does not assert what a subsequently-completed
   set records, so this gap isn't caught by the suite. Either fix the behavior (null out the value fed
   downstream after Skip, for sets completed in the rest of this visit) or fix the docstring/product
   intent — a call for the plan owner.

3. **`FailedOperationsSheet.run()` swallows a write failure and closes the sheet regardless.**
   `failed-operations.tsx:165-176`: `catch {}` around the discard/retry action, followed by an
   unconditional `close()`. Every other write path touched in this diff surfaces a failure inline
   (`SetRow.write` → `set-row.tsx:371-372`, `ExerciseCard.run` → `exercise-card.tsx:167-168`,
   `BodyweightSheet.save` → `bodyweight-sheet.tsx:92-93`); this one is the odd one out — a failed
   "Discard this change" tap dismisses the sheet with no visible error, and the only remaining signal is
   that the Row/badge behind it (re-derived after `refreshState()`) still shows the count. Given this
   screen exists specifically for recovering from failures (§11), a silent close-on-failure here
   undercuts its own purpose more than it would elsewhere. Consider showing an inline error and keeping
   the sheet open on failure, matching the pattern used everywhere else in this diff.

4. **`work-timer.tsx` dropped its "Derived from openGym" attribution header despite still carrying
   openGym-derived CSS grammar.** At HEAD the file's header read: "the bar body reuses openGym's rest
   bar layout; the work timer it shows is CycleFit's own" (`git show HEAD:...work-timer.tsx:1-7`). The
   current file starts directly at `"use client"` with no header at all. The `.worksheet .bar`/`.bar i`
   rules added in this diff (`globals.css:1614-1624`, explicitly labeled `/* --- work timer sheet
(CycleFit) --- */`) are structurally identical to the openGym-derived `#timer .bar`/`.bar i` rules
   (`globals.css:1681-1691`: same height, `background: var(--surface-3)`, `border-radius: 99px`,
   `overflow: hidden`; same `i` rule). `tests/unit/derived-file-headers.test.ts` scans for files whose
   header _already_ contains the `Derived from openGym` marker — it structurally cannot catch a marker
   that was removed, so this slipped past the enforcement mechanism the project relies on for AGPL
   attribution. Whether the vertical-to-sheet rearrangement still counts as "derived" enough to need the
   header is a judgment call for whoever owns the openGym-derivation policy, but the header's removal
   looks like an oversight from moving the work timer out of `timer-bar.tsx` rather than a deliberate
   call, and it's worth a deliberate one either way given the project's explicit AGPL-provenance
   requirement.

5. **`FailedOperations`'s toast-dedupe ref can double-announce across a session-state transition.**
   `failed-operations.tsx` is mounted at two structurally different points in `workout-screen.tsx`: in
   `<Shell>` when `active === null` (line 340, nested inside `<main className="page"><div
className="hdr">…`) and directly as a child of the bare `<main className="page">` when active (line
   517). Both branches instantiate `<FailedOperations>` with no `key`, and the surrounding element trees
   differ, so switching between them (a queued `start_session` resolving, or an end op the server
   refuses resolving the session back to `null` — the exact scenario the component's own comment at
   lines 52-56 describes) is a structural change React will remount across, resetting the `announced`
   ref (line 75) to 0 and re-firing "N changes could not be saved" for failures already surfaced. Low
   impact (a duplicate toast, not a data issue) but worth a `key` on the two call sites or hoisting
   `announced` state above the remount boundary if it matters to the product.

6. **The new header `Elapsed` clock has no visibility/pageshow/focus resync, unlike its sibling timers
   added in the same diff.** `workout-screen.tsx`'s `Elapsed` component (new in this diff — absent from
   `git show HEAD:...workout-screen.tsx`) only has a bare `setInterval` tick. `work-timer.tsx:54-66` and
   `timer-bar.tsx` (rest anchor) both explicitly add `visibilitychange`/`pageshow`/`focus` listeners to
   redraw immediately after an iOS-throttled background tab/screen-lock resumes, with comments
   explaining why (PWA.md §3). `Elapsed` — the workout's own header clock, introduced in this same
   diff — doesn't have the same treatment, so after a screen lock it will show a stale elapsed time
   until its next (possibly throttled) tick, while the rest bar and work timer next to it snap to the
   correct time immediately. Minor (self-corrects within a second or two once ticks resume), but it's
   inconsistent with the pattern its neighbors established in this very change.

7. **No test exercises the truly-omitted (not merely `null`) `bodyweightRecordedOn` field.**
   `src/lib/offline/db.ts:210` (`workoutSnapshotSchema.safeParse`) does correctly default an absent
   field via `snapshot.ts:251` (`bodyweightRecordedOn: localDate.nullable().default(null)`), so a
   real pre-D6 cached row is handled — verified by reading the schema and `readSnapshot`, not by a
   test. Every test fixture (`offline-cold-start.test.tsx:112`, `workout-prompts.test.tsx:183`, etc.)
   explicitly sets the key to `null` rather than omitting it, so the "older cached snapshot" cold-start
   path from acceptance criterion (b) is verified by source reading, not by a regression test. Low
   risk since the mechanism (zod `.default()`) is generic and already exercised elsewhere in the
   schema, but a one-line test (`delete candidate.preferences.bodyweightRecordedOn` before
   `safeParse`) would close the gap for future schema-additive changes of this shape.

8. **`TodaySyncBadge`'s failed state has no toast, only `finish-workout.tsx`/`failed-operations.tsx`'s
   `FailedOperations` does.** `src/features/today/today-sync-badge.tsx:81-115` renders `FailedSyncBadge`
   with only a button that opens the recovery sheet — no `toast()` call, unlike
   `failed-operations.tsx:76-79`'s `announced` ref pattern. The task's acceptance criterion (a) says
   "failed ops as toast+Row+sheet" generically. This is arguably fine — the Today badge already shows
   a persistent `danger` pill the moment the queue goes `failed`, so a toast would be redundant there —
   but it is an asymmetry worth confirming was a deliberate product call and not an oversight, since
   the workout screen's `FailedOperations` still toasts on every new failure while Today's badge does
   not.

## Low Priority Suggestions

1. `src/features/workouts/workout-screen.tsx:181` rebuilds `exercisesById` as a `new Map(...)` on
   every render of `ActiveWorkout` (not memoized). Comment at line 180 says "Built once rather than
   scanned per card" — true relative to per-card lookup, but it is still rebuilt on every parent
   re-render (each set completion refreshes `active`/`snapshot` and re-renders `ActiveWorkout`). For a
   typical workout (a handful of exercises) this is trivial; flagging only because the comment's
   framing ("once") slightly overstates it. Not worth a `useMemo` at this size.
2. `src/features/workouts/set-row.tsx:257` calls `entryFrom(draft)` on every render (parses every
   field through `nullableNumber` unconditionally) even when nothing changed since the last render.
   Cheap (8 fields, string→number), no action needed.
3. **`NumberCell`'s inline column classification disagrees with the exported `columnFor()`.**
   `set-row.tsx:462` uses `field === "reps" ? "r" : "w"` at the call site, while the exported
   `columnFor` (lines 130-134, used by `exercise-card.tsx` for the `.sethead` spacer classes) puts
   `duration`/`distance`/`speed`/`incline` in `"r"`, not `"w"`. Traced through every `SetVariant` in
   `modality.ts`, this is currently cosmetically inert: the only variant that mixes these fields
   (`distance`: `[distance, duration]`) puts _both_ fields in the same (wrong) bucket, so the header and
   body still split 50/50 in the same proportion; single-field variants (`timed`/`isometric`) have
   nothing to be inconsistent with; and the 4-field `cardio` variant renders through the non-compact
   `.wrap` layout where `.stp-w`'s fixed 40% basis makes the inner `.stp.w`/`.stp.r` flex-grow value
   irrelevant to width. It's a landmine rather than a live bug: the moment a future compact (≤3-field)
   variant pairs `reps` with a duration/distance/speed/incline field, the header spacer and the cell it
   labels will size differently. Cheap fix: call site should read `column={columnFor(field)}` so one
   function owns the classification both places use.
4. `exercise-card.tsx:160` (`ExerciseCard.run`, backing Add set/Remove set/Flag pain/Substitute) returns
   silently with no `setError` call when `db === null`, while `SetRow.write` (`set-row.tsx:351-354`) and
   `BodyweightSheet.save` (`bodyweight-sheet.tsx:79-82`) both surface "This device cannot store …
   offline." in the same situation. `db === null` should be rare (a very early render before the sync
   engine initializes), but the silent no-op is inconsistent with the rest of the diff's error-handling
   convention.
5. `src/features/cycles/cycle-editor.tsx:42-47` still carries its own inline copy of the
   `getTimezoneOffset()`-based today-in-local-zone calculation, the same logic this diff extracted into
   the new `src/lib/dates/local-date.ts` and migrated `today-screen.tsx`/`workout-screen.tsx` onto
   (`today-screen.tsx`'s diff removes an identical local `todayLocalDate` in favor of the import). The
   cycle editor is outside this diff's touched-file list, so this isn't a regression from this change,
   but the extraction's point (one implementation) is undercut by the copy it didn't reach. Mechanical
   follow-up: delete the inline copy, import `todayLocalDate` from `@/lib/dates/local-date`.
6. `set-row.tsx`'s `NumberCell` (579-638) and `EffortCell` (644-706) render near-identical
   minus/input/plus stepper markup, differing only in `move()`'s math, container class, and a
   placeholder. A shared internal stepper would trim ~30 lines; not the existing
   `src/components/controls/stepper.tsx`, since that one takes a numeric value rather than draft text.
   Similarly, `eff3`/`timeable` are computed with the identical formula in both `exercise-card.tsx:131-`
   `132` and `set-row.tsx:401-402`, even though `SetRow` already receives `variant`/`compact` as props —
   `exercise-card.tsx` could pass the two booleans down instead of `SetRow` re-deriving them.
7. Narrow race: two sets of the _same_ exercise completed within one `refreshState()` round-trip
   (~60ms per `use-active-session.ts`) can both read the same stale `recordThresholdKg` prop (each
   `SetRow`'s `busy` guard is per-row, not session-wide) and both call `announceRecord`
   (`set-row.tsx:409-414`), producing two "New PR" toasts instead of one. `toast()` replaces rather than
   queues (`sheet-store.ts`), so the visible effect is limited to the message flashing twice rather than
   stacking; low impact, mentioned for completeness against the "PR toast once per record" acceptance
   criterion.

## Positive Observations

- **Hook ordering (criterion d):** `ActiveWorkout` in `workout-screen.tsx` calls all hooks (context,
  `useActiveSession`, four `useState`, `useWakeLock`, two `useRef`, three `useEffect`) unconditionally
  before the `isPending`/`active === null` early returns (lines 113–319 vs. 321/329) — correct React
  19 hook ordering.
- **No ref reads/writes during render, with one deliberate, correctly-justified exception:**
  `set-row.tsx:323-330` calls `setSeenStopKey`/`setDraft` conditionally _during_ render to re-seed the
  duration box from a `Stop`. This is React's documented "adjust state during render" pattern (compare
  current prop-derived key to a `useState` mirror, and call `setState` if it changed) — not a ref
  mutation, and it avoids the double-paint an effect-based re-seed would cause. Correctly reasoned and
  correctly implemented.
- **PR-toast-once correctness:** `recordThresholdKg` (`workout-summary.ts:107-119`) folds in
  `bestLoadKg(log.setLogs)` from the _current_ session, not just the previous session's best, so
  completing a second set at a higher weight in the same exercise does not re-toast for a threshold
  already announced — confirmed by re-reading `exercise-card.tsx:148` (`threshold` recomputed every
  render from live `log.setLogs`) and the dedicated toast tests in `workout-prompts.test.tsx:301-336`.
- **Remove-set semantics regression is intentional and tested.** Old `exercise-card.tsx` (pre-diff, at
  HEAD) let _any_ logical set's primary row offer removal (`set.id === logicalSetLogIds[0]`); the new
  code restricts the control to the exercise's `.setfoot` and only the _last_ logical set
  (`exercise-card.tsx:141-146`), matching the documented openGym convention ("the one most likely to
  have been added by mistake") and covered explicitly by
  `tests/dom/set-modality-rows.test.tsx:463-479` ("offers one removal control, for the last logical
  pair").
- **Bodyweight prompt gating is correct end-to-end.** `hasBodyweightForDate`
  (`active-session.ts:61-81`) checks pending `checkin` ops with a defined `bodyweightKg` OR
  `preferences.bodyweightRecordedOn === date`, exactly matching acceptance criterion (a); unit-tested
  in `tests/unit/active-session.test.ts:111-153` and DOM-tested end-to-end in
  `tests/dom/workout-prompts.test.tsx:223-298` (asks once, skip doesn't re-ask, queued/known-today
  measurement suppresses it, non-bodyweight workout never asks).
- **Sheet architecture matches the described contract.** `(app)/layout.tsx` mounts `<Sheets/>`/`<Toast/>`
  outside any `SyncEngineProvider`; every sheet opened from `workout-screen.tsx`/`exercise-card.tsx`
  correctly threads `engine`/`db` as props (`bodyweight-sheet.tsx`, `work-timer.tsx`'s
  `WorkTimerSheet`, `finish-workout.tsx`'s `FinishSheet`/`AbandonConfirm`, `substitute-picker.tsx`,
  `failed-operations.tsx`'s `FailedOperationsSheet`) rather than calling `useSyncEngine()` inside a
  sheet component.
- **Additive contract change, verified.** `SnapshotPreferences.bodyweightRecordedOn` is additive only
  (`workout-snapshot.ts:114`, `DEFAULT_PREFERENCES` updated, `findLatestBodyweight` return type
  widened but same call sites updated); no operation payload, other snapshot field, or DB schema
  changed in this diff (confirmed `set-operations.ts`/`session-operations.ts`/`exercise-operations.ts`
  are byte-for-byte untouched via `git status`).
- **`force-static` intact.** Both `src/app/(app)/today/page.tsx` and `src/app/(app)/workout/page.tsx`
  still export `dynamic = "force-static"` and are untouched by this diff.
- **44px hit areas verified arithmetically.** `globals.css:2136-2149`: `.setrow .stp button` (32×40)
  gets `inset: -2px -6px` → 44×44; the `eff3` narrow variants (23px, 20px wide) get `-11px`/`-12px`
  insets → 44–45px; `.setrow .setgo` (30px circle) gets `inset: -7px` → 44px. All correctly sized.
- **Derived-file headers correct on the 7 files that carry them.** `bodyweight-sheet.tsx`,
  `exercise-card.tsx`, `rest-timer.tsx`, `finish-workout.tsx`, `set-row.tsx`, `timer-bar.tsx` and
  `workout-screen.tsx` all carry the same 40-hex commit
  (`arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670`), a `frontend/src/...` path and
  `AGPL-3.0-or-later`, satisfying `tests/unit/derived-file-headers.test.ts`'s two regexes. New CycleFit-
  original files (`checkin-operation.ts`/`workout-summary.ts`/`local-date.ts`) correctly carry no such
  header. `work-timer.tsx` is the exception — it used to carry one and no longer does; see Medium #4.
- **`WorkTimerContent` fully retired.** `timer-bar.tsx` no longer imports it; confirmed zero remaining
  references anywhere in `src/`/`tests/` — no dead export left behind after moving the work timer to a
  center sheet.
- **Accessibility:** `role="alert"` on set/card/finish error text, `aria-live="polite"` on the cue and
  on the work-timer's target-reached label (deliberately _not_ on the ticking number, explained
  in-comment), `aria-label` on every stepper button (`"${label} down/up"`), focus capture/restore on
  sheet open/close (`sheets.tsx:34-46`, unchanged infra, confirmed still wired).
- Stale-closure concern on `FinishSheet`'s captured `session` (flagged in the task brief) is a
  non-issue: `.mback` (`globals.css:1738`) is `position:absolute; inset:0` inside the fixed,
  full-viewport `#modal-root`, so the workout screen is inert behind any open sheet — there is no
  window in which the captured `session` could go stale while the sheet is visible.

## Recommended Actions

1. **(High #1 — fix before merge)** Correct `EffortCell.move()`'s empty-box direction for RIR:
   determine "easiest" per-scale (RPE: `min`; RIR: `max`) instead of assuming `min` is always easiest.
   Add a DOM test pressing `+` on an empty RIR box and asserting it lands on 5, not 0.
2. (Medium #1) Clamp the effort `<input>`'s typed value to `range.min`/`range.max` on change (or on
   blur/enqueue), matching what the buttons already do and what the docstring claims; consider also
   tightening `operations.ts:91-92`'s `rir`/`rpe` bounds to match the UI's actual scale.
3. (Medium #3) Decide and fix: either null out `bodyweightKg` fed to rows after Skip when the known
   value predates today (so sets record no bodyweight rather than a stale one, matching the docstring),
   or correct `bodyweight-sheet.tsx:29-30`'s docstring to describe the actual fallback-to-last-known
   behavior. Either way, add a DOM test that completes a set after Skip with a stale known weight and
   asserts what gets recorded.
4. (Medium #4) Show an inline error and keep `FailedOperationsSheet` open on a failed discard/retry,
   matching every other write path's error handling in this diff, rather than closing unconditionally.
5. (Medium #5) Restore (or make a deliberate, recorded call to drop) `work-timer.tsx`'s "Derived from
   openGym" attribution header, given the `.worksheet .bar` CSS it introduces is structurally identical
   to the openGym-derived `#timer .bar` rules it replaced.
6. (Medium #6) Optional: give the two `<FailedOperations>` call sites in `workout-screen.tsx` a stable
   `key`, or hoist `announced` above the remount boundary, so a session-state transition can't
   re-announce already-seen failures.
7. (Medium #7) Optional: add the same `visibilitychange`/`pageshow`/`focus` resync `work-timer.tsx` and
   `timer-bar.tsx` use to the new `Elapsed` header clock, for consistency after a screen lock.
8. (Medium #7/#8 — from the first pass) Optional: add a schema test that deletes
   `bodyweightRecordedOn` from a raw preferences object before `safeParse`; confirm with the plan owner
   whether Today's failed-sync badge intentionally skips the toast the workout screen's
   `FailedOperations` gives.
9. Low items (columnFor/NumberCell mismatch, `cycle-editor.tsx`'s un-migrated `todayLocalDate` copy,
   `ExerciseCard.run`'s silent `db===null` no-op, stepper/formula duplication, the narrow same-exercise
   PR-toast race) are not blocking; worth a follow-up pass but not this one.

## Metrics

- Type Coverage: `tsc --noEmit` clean, 0 errors.
- Test Coverage: not run (constraint); diff includes updated/new unit (`workout-summary.test.ts`,
  `active-session.test.ts`), DOM (`workout-prompts.test.tsx` new + 11 others updated), integration
  (`workout-snapshot.test.ts`) and e2e (`offline-workout.spec.ts`) tests covering most acceptance
  criteria in (a)/(b) by inspection of test bodies — notably, none of them exercise the RIR
  empty-box-stepper direction (High #1) or what a set records after Skip with a stale known weight
  (Medium #3).
- Linting Issues: 0 (18 changed `src/` files checked with `pnpm exec eslint`).

## Unresolved Questions

- Is the Today sync badge's lack of a toast on new failures (vs. the workout screen's toast) an
  intentional UX split, or should it be unified? (Recommended Action #8.)
- Is `bodyweightKg` falling back to a stale known weight after Skip the intended product behavior, or
  should Skip suppress it for the rest of the visit? (Recommended Action #3 — affects what history
  records, so worth a deliberate call rather than a silent fix either way.)
- Does the `.worksheet .bar` CSS in `work-timer.tsx`/`globals.css` still count as "derived from
  openGym" under this project's attribution policy, given it was rearranged from a bar into a sheet?
  (Recommended Action #5.)

Status: DONE_WITH_CONCERNS
Summary: Architecturally sound — every concern named in the task brief (hooks, refs, stale closures,
additive schema, sheet/engine threading, force-static, 44px targets, derived headers on the files that
still have them) checks out. A parallel deeper pass, verified line-by-line against source, surfaced one
real High-severity bug (the new RIR/RPE stepper's empty-box `+`/`-` direction is inverted for RIR, the
default effort scale — records the hardest value when the easiest is intended) plus several Medium
items worth fixing or confirming before merge (unclamped typed effort values, a docstring/behavior
mismatch on the bodyweight-Skip path, a failed-operations sheet that swallows errors and closes anyway,
and a dropped AGPL attribution header on a file that still carries the CSS grammar it applied to).
Concerns/Blockers: High #1 (RIR stepper inversion) should be fixed before merge — it silently
misrecords effort for the default profile scale. Medium #3–#5 are worth a decision or fix; #6–#9 are
optional follow-ups. See Recommended Actions above.
