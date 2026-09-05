# Review: equipment picker, gym types, header spacing

Written by the implementing session while the `code-reviewer` subagent appeared
to have failed three times over. It had not: two runs landed late, after this
report was filed, and their findings are in
`code-reviewer-260905-1543-equipment-picker.md` and
`code-reviewer-260905-1600-equipment-picker.md`. Read those first — they are the
independent reviews, and each carries an implementer's resolution note at the
end. This one stands as the implementer's own pass. The `tester` audit is in
`tester-260905-1544-equipment-picker.md`.

Both independent reviews found something this pass had missed, and the second
found that a rule this pass had defended should never have existed. Sections (b)
and (d) below were rewritten after the fact; where they now disagree with an
earlier version of themselves, the later text is the measured one.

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

### (b) No regression in the shared-`.chip` consumers — PASS, after a revert

Five components render `.chip`: the library filter row, the workout bodyweight
sheet, `/library/new`'s two pickers, the onboarding day chips, and this picker.
All five inherit the 7px→8px gap, and that is now the whole of what they
inherit.

**The `::before` tap area this diff added is gone, along with the row gaps that
existed to accommodate it.** The reasoning that produced it — mine in Phase 3,
and a second reviewer's arithmetic afterwards — was wrong at the premise. Both
read the chip as painting about 30-32px and therefore missing the plan's 44px
criterion. `globals.css:277-281` has carried a global `button, [role="button"] {
min-height: 44px }` since the openGym port; every chip and every `.btn` is a
`<button>`; a browser measurement puts a library chip and an equipment chip at
exactly 44px. There was nothing to grow.

What the rule did cost was real. Two hit areas 6px past each edge overlap across
any 8px row gap, which is what the first review correctly flagged — and the
repair I reached for (widen the row gaps, first in `.eqchips`, then in
`.chips.wrap` too) treated a symptom of a rule that should not have existed.
Inside `.chips`, whose `overflow-x: auto` makes `overflow-y` compute to `auto`,
the overflowing pseudo-element also added 4px of phantom scroll — 6px of
overflow, 2px of it absorbed by the scroller's own `padding-bottom`. All of it is
reverted: no `position: relative` on `.chip`, no `::before` anywhere, and
`.chips.wrap` and `.eqchips` are back to a plain `gap: 8px`.

The evidence is a Playwright pass over the reverted stylesheet that reads every
chip's and bulk action's bounding box at 390px on `/onboarding`, `/library` and
`/library/new`: every tap area at least 44px tall, no two rectangles
intersecting. That measurement, not the arithmetic, is what closes both this
criterion and the first review's finding.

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

### (d) `matchesGymType` cannot go stale — PASS, after a guard

The active button is derived on every render, never stored. `kit.length ===
chosen.size && kit.every(...)` is exact equality in both directions, so
unticking one chip drops the button immediately and adding a foreign slug never
matches. Order-insensitive, covered by unit and DOM tests.

The second independent review found the hole this pass had walked past: set
equality alone calls an empty selection equal to an empty kit. A catalog holding
none of a gym type's slugs filters that kit to nothing, and all four buttons
would sit lit on a blank form claiming gyms nobody can select. `matchesGymType`
now requires `kit.length > 0`. A unit case and a DOM case pin it, and both were
mutation-checked — they fail with the guard removed.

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

## One rule added after the plan was written, and one withdrawn

Both are recorded as decisions 6 and 7 in `plan.md`:

1. **Kept.** `.eqchips .chip` takes `--surface-2`. A chip's own fill is
   `--surface`, which is also the card's fill, so unticked chips read as bare
   text inside the picker card — on the one screen whose whole job is showing
   what is and is not selected.
2. **Withdrawn.** `.eqbar .acts .btn` was given the chips' vertical-only tap
   area on the belief that `.btn.xs` renders about 30px tall. It does not; the
   global `button { min-height: 44px }` already applies, and measurement
   confirms it. The rule is removed.

## Verification

- `pnpm verify` green: 111 test files, 1326 tests, plus format, lint, typecheck
  and a production compile.
- `pnpm exec playwright test` green: 31 tests, `e2e/library.spec.ts` included.
- Screenshots at 390px, light and dark, in `reports/screens/`: `/onboarding`
  empty and with Commercial gym selected, `/settings`, `/library`. The e2e
  database was temporarily loaded with the full 39-row catalog for these, so the
  density in them is the real density.

## Status

Status: DONE
Summary: The change meets every acceptance criterion in the plan and the whole
suite is green. The independent review's substantive finding — a cross-row tap
overlap introduced by this diff's own `.chip::before` — is closed by deleting
the rule that caused it, once measurement showed the 44px targets it was meant
to create already existed.
Concerns: the 44px measurement remains a throwaway Playwright run rather than a
checked-in regression test, so nothing in CI would notice if a future edit made
a tap target genuinely short. jsdom does no layout, so the unit and DOM suites
cannot cover it either. This whole detour started from an unmeasured claim about
a pixel height in a plan; the standing lesson is to measure before styling
around a number.
