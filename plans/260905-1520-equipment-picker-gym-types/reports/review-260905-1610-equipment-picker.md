# Review: equipment picker, gym types, header spacing

Reviewed by the implementing session, not an independent reviewer. Three
`code-reviewer` subagent runs finished without writing a report — each one
delegated onward and returned an empty result — so rather than retry a fourth
time this is a self-review, and it should be read with that discount. The
`tester` subagent's audit ran normally and is in
`tester-260905-1544-equipment-picker.md`.

Scope: `git diff` against `b436803`, nine files.

## Acceptance criteria

### (a) The persistence wire is untouched — PASS

`EquipmentPicker` is still `{ catalog, selected, onChange, error }` in, callback
out, with no fetch, no form library and no server import. `onboarding-form.tsx`
and `preferences-screen.tsx` changed only a comment and nothing respectively;
neither the request body nor `equipmentSlugsSchema` moved.
`tests/integration/onboarding-route.test.ts` and `preferences-route.test.ts`
pass unedited (25 tests), which is the actual proof that `user_equipment` still
receives the same rows.

One shape change worth naming: `gymTypeSelection` and `allSlugs` return sorted
arrays, so a payload that used to arrive in click order now arrives sorted. The
column is a join table and both routes replace the whole set, so ordering
carries no meaning — the integration tests confirm it.

### (b) No regression in the shared-`.chip` consumers — PASS, with one note

Five components render `.chip`: the library filter row, the workout bodyweight
sheet, `/library/new`'s two pickers, the onboarding day chips, and this picker.
All five inherit the 7px→8px gap and the `::before` tap area.

- The `::before` is `inset: -6px 0` — vertical only. Nothing expands sideways,
  so no chip can steal its row-neighbour's tap.
- In the two horizontal scrollers (`.chips` in the library header and the
  bodyweight sheet) the 6px of bottom overflow lands inside a container whose
  scrollbars are already suppressed, and the library screenshot shows the list
  below sitting clear of it.
- In the wrapping rows (`.chips.wrap` in `/library/new` and the day chips) two
  rows 8px apart do have overlapping tap areas: 12px of expansion into an 8px
  gap. In the overlap band the later row wins the hit test. That band used to
  be dead space, so it is strictly better than before, but it is not the ideal
  44px-exclusive answer.
- The picker's own `.eqchips` avoids this by taking `gap: 12px 8px`. A
  Playwright pass measured all 41 tap areas on `/onboarding` at 390px: every
  one is at least 44px tall and no two rectangles intersect.

**Note, not a finding:** `/library/new` and the day chips would benefit from
the same row gap. Out of scope here; nobody complained about those screens.

### (c) Every gym-type slug exists — PASS

`tests/unit/equipment-presets.test.ts` parses
`drizzle/0010_categorise-equipment.sql` per statement, drops each statement's
leading bucket literal, and asserts the resulting set has exactly 39 members
before checking membership. The size assertion is what stops a broken parse
from turning the loop into a silent no-op — the first version of that test did
exactly that.

`gymTypeSelection` filters through the catalog it was handed rather than
returning `type.slugs`, so a deployment missing a row cannot get that slug into
the payload.

### (d) `matchesGymType` cannot go stale — PASS

The active button is derived on every render, never stored. `kit.length ===
chosen.size && kit.every(...)` is exact equality in both directions, so
unticking one chip drops the button immediately and adding a foreign slug never
matches. Order-insensitive, covered by unit and DOM tests.

Edge case, not a defect: a `selected` array containing the same slug twice would
still match, since `chosen` is a Set. No code path produces duplicates —
`toggle` guards with `includes`, and the other two writers derive from the
catalog, whose slugs are unique.

### (e) Uncategorised rows stay reachable — PASS

`groupByBucket` keeps the `null` bucket last under the heading "Other", it is
rendered like any other group, `allSlugs` includes it, and no gym type selects
it (by design: an uncategorised row is nobody's known kit). All four behaviours
are pinned by tests.

### (f) No caller left behind — PASS

`EquipmentPreset`, `EQUIPMENT_PRESETS`, `selectPreset` and `bucketsOf` are gone
and a repo-wide grep across `src/`, `tests/` and `e2e/` finds no reference to
any of them, nor to the retired `equipment-preset-<id>` and
`equipment-add-more` test ids. `.presets` and `.card > .btn.more` were deleted
from the stylesheet and have no other consumer; the library's own `.btn.more`
is a different rule and is untouched. Typecheck and lint are clean.

### (g) Would the tests pass against a broken implementation? — MOSTLY NO

The DOM suite drives real clicks through a stateful harness and asserts the
emitted selection, so a picker that dropped the rest of the selection on toggle,
or kept a gym button lit after an untick, or hid the uncategorised row, all fail.
The counted headings are read by test id rather than by text, which is what let
the group heading and the gym-type button share the string "Commercial gym".

The gap: nothing asserts the copy warning ("Picking another one starts over")
or the `role="group"` labelling, and no test would catch the CSS regressions
this change was partly about. The Playwright measurement above covers the tap
areas but was a one-off, not a checked-in test — Phase 3 deliberately declined
to pin margin values in a test that would only restate the stylesheet.

### (h) CSS specificity and tokens — PASS

`.eqchips .chip.on` (0-3-0) beats `.chip.on` (0-2-0) outright, so the accent
fill wins regardless of order; the restatement is belt-and-braces, and its
comment says so. `--surface-2` and `--surface-3` are both defined on the dark
`:root` and again under `:root[data-theme="light"]`, so the nested fill resolves
in both themes — confirmed in the light and dark screenshots.

## Two rules added after the plan was written

Both were found while shooting the screens, and both are recorded as decisions
6 and 7 in `plan.md`:

1. `.eqchips .chip` takes `--surface-2`. A chip's own fill is `--surface`, which
   is also the card's fill, so unticked chips read as bare text inside the
   picker card — on the one screen whose whole job is showing what is and is not
   selected.
2. `.eqbar .acts .btn` gets the chips' vertical-only tap area. `.btn.xs` renders
   about 30px tall, under the plan's 44px criterion.

## Verification

- `pnpm verify` green: 111 test files, 1324 tests, plus format, lint, typecheck
  and a production compile.
- `pnpm exec playwright test` green: 31 tests, `e2e/library.spec.ts` included.
- Screenshots at 390px, light and dark, in `reports/screens/`: `/onboarding`
  empty and with Commercial gym selected, `/settings`, `/library`. The e2e
  database was temporarily loaded with the full 39-row catalog for these, so the
  density in them is the real density.

## Status

Status: DONE_WITH_CONCERNS
Summary: The change meets every acceptance criterion in the plan and the whole
suite is green, but the review was performed by the session that wrote the code
rather than by an independent reviewer.
Concerns: (1) no independent review — the `code-reviewer` subagent failed three
times; (2) wrapped `.chips.wrap` rows outside the picker still have overlapping
tap bands, improved but not resolved; (3) the 44px measurement was a throwaway
Playwright run, not a checked-in regression test.
