# Plan slice — review and validation

Scope: the uncommitted Plan screens against `38dd708` (cycle list, cycle
editor, day cards, exercise picker sheet, exercise and group settings sheets,
`describe.ts`, `Stepper` `nullable`, builder CSS, DOM/unit tests, two e2e
specs).

The `code-reviewer` and `tester` subagents were both terminated by an API rate
limit before either wrote a report. The review and the added tests below were
done in the controller session instead; the commands and their counts are real
runs, not delegated claims.

## Findings fixed

- **High — bracket label opted out of the 44px minimum.**
  `src/app/globals.css`, `.exrow .ss-label`. A `min-height: 28px` override beat
  the base `button { min-height: 44px }` rule, so the control that opens a
  group's settings was a 28px target on a gym floor. openGym's margins around
  the label became padding instead, keeping the look and the minimum.
- **Medium — a `Set` filled while rendering decided later output.**
  `src/features/cycles/day-card.tsx`. The first row of each group was chosen by
  mutating a set inside the exercise `map`, and the orphan-group list below read
  that same set, so its output depended on the order the two maps happened to
  run in. Replaced with `bracketRowByGroupId`, computed before anything renders.
- **Low — the start-date box was a raw `input`.**
  `src/features/cycles/cycle-editor.tsx` now uses `TextField` like every other
  field on the form, so the `field` class comes from one place.

## Verified, no change needed

- Test ids: every id `e2e/planning.spec.ts`, `e2e/offline-workout.spec.ts` and
  `tests/dom/cycle-editor.test.tsx` reach for exists on the new components;
  ids that moved into the settings sheet were changed in the specs in this same
  slice.
- Public contracts untouched: `cyclePlanSchema`, the cycle Route Handlers and
  the repository types are byte-identical; `Stepper` only gained an optional
  prop and its existing callers are unaffected.
- Save, activate and discard: POST for a new cycle, PUT for a draft, activation
  still not optimistic, discard now behind a centre confirm that stays open and
  shows the reason when the server refuses.
- A locked cycle: the disabled fieldset stops a tap reaching any sheet, now
  covered by a test rather than assumed.
- Sheet indices: an exercise or group index captured when a sheet opens cannot
  go stale, because a sheet covers the screen and both removals close their own
  sheet before mutating the array.
- Attribution: every derived file opens with the openGym block comment carrying
  the pinned commit, a `frontend/src/...` path and `AGPL-3.0-or-later`.

## Known trade-off, not fixed

`formatDateRange` on the cycle list runs in a Server Component, so its month
names come from the server's locale rather than the browser's. There is no
hydration mismatch, the list is never re-rendered on the client, and the app
stores no per-user locale to pass down. Worth revisiting if the app ever gains
one.

## Tests added

- `tests/dom/cycle-list.test.tsx` — 6 tests: empty state, status grouping,
  sections with no cycles omitted, the accent tag on the active cycle only,
  goal versus fallback title, day and exercise counts.
- `tests/dom/exercise-settings-sheet.test.tsx` — 8 tests: stepper round-trip
  into the saved plan, reps/time swap in both directions, a timed target saved
  free of reps, effort scales staying exclusive, progression rule and its row
  chip, removal, and the picker's empty and error states.
- `tests/unit/cycle-describe.test.ts` — 10 tests over `exerciseLine`,
  `formatDateRange`, `dayDate` and `groupTitle`.
- `tests/dom/cycle-editor.test.tsx` — added a locked-cycle guard and a group
  settings round-trip; existing cases rewritten for the sheet-driven editor.

## Commands run

| Command                 | Result                                    |
| ----------------------- | ----------------------------------------- |
| `pnpm test`             | 85 files, 900 tests passed                |
| `pnpm verify`           | exit 0; `/today` and `/workout` still `○` |
| `pnpm test:integration` | 22 files, 406 tests passed                |
| `pnpm test:e2e`         | 30 passed; port 3100 clear afterwards     |

## Unresolved questions

None.
