# Code Review: Today screen rebuild (openGym look)

## Summary

Reviewed the uncommitted Today-screen slice: `today-screen.tsx`, `workout-card.tsx`,
`checkin-form.tsx` (now `CheckinSection`/`CheckinForm`), `cycle-progress.tsx` (new),
`today-sync-badge.tsx`, `install-guidance.tsx`, `five-point-scale.tsx`,
`globals.css`, plus the new server-side streak/progress plumbing
(`lib/workouts/streak.ts`, `server/repositories/sessions.ts`,
`server/services/workout-snapshot.ts`, `lib/workouts/snapshot.ts`) and matching
tests/docs. Read-only review via `git diff`/Read/Grep; no tests/build/lint run
(verify pipeline running concurrently, per instructions).

Overall the slice is clean, well-tested, and the timezone/streak logic is
correct and covered by integration tests spanning multiple cycles and zones.
One real tap-target regression found; one low-severity lifecycle edge case
worth a note.

## Findings by severity

### Critical

None found.

### High

None found.

### Medium

- **Settings link now under the 44px tap-target floor.**
  `src/features/today/today-screen.tsx:150-157` — the settings link changed
  from a plain underlined text link to `<Link className="iconbtn" ...>`.
  `.iconbtn` (`src/app/globals.css:413-419`) is a fixed `36px × 36px` circle.
  The codebase's global tap-target guard is `button, [role="button"] {
min-height: 44px }` (`globals.css:279-282`), which only matches real
  `<button>`/`role="button"` elements — a plain `<a>` (Next `Link`) is exempt.
  `.iconbtn` has no prior usage anywhere else in `src/**/*.tsx` (verified by
  grep), so this is the first real instance and it ships at 36px, short of
  acceptance criterion 4's "every touched tap target ≥ 44px." Fix: give
  `.iconbtn` an explicit `min-height: 44px; min-width: 44px` (openGym itself
  usually pads the hit area past the visual glyph size for exactly this
  reason), or wrap it with `role="button"`-equivalent sizing.

### Low

- **Sheet can outlive the row that opened it.** `src/features/today/checkin-form.tsx:52-70`
  — `CheckinSection.open()` closes over `setQueued`, `engine`, and `db` from
  the calling render. `<Sheets/>` is a module-singleton mounted once in the
  signed-in layout (`src/app/(app)/layout.tsx`), independent of
  `TodayScreen`'s lifecycle, so if the user navigates away from `/today`
  while the check-in sheet is still open (e.g. history back-button through a
  locked/backdrop-blocked sheet), `onQueued` would call `setQueued` on an
  unmounted `CheckinSection` and `engine?.refreshState()` on a `SyncEngine`
  instance whose `SyncEngineProvider` may already have torn down. In React
  18/19 the stale `setState` is a harmless no-op, so this is not a crash risk,
  but it's worth a one-line comment or a guard if the team wants this
  documented rather than incidental. Not blocking.

## Acceptance criteria

| #   | Criterion                                                                           | Status  | Notes                                                                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Today renders all states, testids preserved                                         | Pass    | All listed testids present; `today-plan-link` moved into the "none" state of `WorkoutCard`, matches new spec and is covered by `tests/dom/today-screen.test.tsx`.                                                                                                                                                                     |
| 2   | Start/check-in flow contracts unchanged                                             | Pass    | `startWorkout` → `refreshState` → `triggerDrain` → push unchanged; check-in enqueue → refresh → close sheet → drain unchanged, error keeps sheet open (`checkin-form.tsx:227-260`, tested).                                                                                                                                           |
| 3   | Snapshot progress semantics (sessionsDone/streakWeeks, cross-cycle streak, default) | Pass    | `countCompletedSessions` scoped to cycle; `findCompletedSessionStarts` scoped to user across cycles; `weekStreak` Monday-based, current-week-doesn't-break logic correct and unit-tested; `.default({sessionsDone:0,streakWeeks:0})` verified by `workout-snapshot-contract.test.ts`; bidirectional type/schema check present.        |
| 4   | No other public-contract regressions; headers; tap targets ≥44px                    | Concern | Derived-file headers on `today-screen.tsx`/`workout-card.tsx` correctly match the pinned commit/path/licence regex. `.today-row`, `.tagbtn`, `.scale button` are real `<button>`s and inherit the global 44px floor (some also declare it explicitly) — compliant. Settings `.iconbtn` link is the one regression (see Medium above). |
| 5   | Accessibility (aria-pressed, fieldset/legend, aria-live, aria-expanded/controls)    | Pass    | Scale buttons keep `aria-pressed`; `fieldset`/`legend` preserved (`five-point-scale.tsx`); sync pill `aria-live="polite" aria-atomic="true"` preserved; failed pill keeps `aria-expanded`/`aria-controls="today-sync-recovery"`.                                                                                                      |

## Positive observations

- Timezone handling is careful and correctly tested: server resolves `today`
  and week boundaries from the profile timezone via `localDate`, falls back
  per-session to a session's own recorded timezone when valid, and the
  integration tests exercise cross-cycle streak continuity and abandoned/
  in-progress session exclusion explicitly (`tests/integration/workout-snapshot.test.ts`).
- `weekStreak` is a small, pure, well-commented function with thorough edge
  case unit tests (Monday boundary, current-week grace, duplicate dates).
- CSS layering for `.syncline .tag` vs `.tag` is specificity-safe (both in
  `@layer components`, `0,2,0` beats `0,1,0`) — no bug despite the flagged risk area.
- `CheckinForm` receiving `engine`/`db` as props (rather than calling
  `useSyncEngine()` inside the sheet) is correctly threaded end-to-end and
  matches the documented architecture (`Sheets` renders outside
  `SyncEngineProvider`).
- Good backward-compat test for a snapshot cached before `progress` existed.

## Unresolved questions

- None — the `.iconbtn` sizing decision is the only item that may need a
  product/design call (accept 36px per openGym convention vs. enforce the
  project's 44px rule); flagged as Medium rather than blocking pending that
  call.

## Verdict

DONE_WITH_CONCERNS — one Medium tap-target finding to address or explicitly accept before merge; everything else (contracts, timezone/streak correctness, accessibility, headers, tests) checks out.
