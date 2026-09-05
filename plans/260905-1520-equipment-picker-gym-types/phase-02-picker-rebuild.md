---
phase: 2
title: "Picker rebuild"
status: completed
priority: P1
effort: "4h"
dependencies: [1]
---

# Phase 2: Picker rebuild

## Overview

Rebuild `EquipmentPicker` around the gym types: a 2x2 grid of gym buttons, a
toolbar carrying the count and select-all/clear-all, and every category's chips
below it, always visible. Add the CSS these need, on the house spacing scale,
with touch targets that survive a thumb.

## Requirements

- Functional: pressing a gym type replaces the selection with its kit and reads
  as active only while the selection still equals it exactly.
- Functional: every chip toggles independently; Select all ticks all, Clear all
  empties; the count and the per-group counts follow the selection.
- Functional: still presentation-only — `catalog`, `selected`, `onChange`,
  `error` in, no form library, no fetching. Onboarding and settings keep their
  current call sites unchanged.
- Non-functional: 390px first. No horizontal scroll, no clipped chip, every
  interactive element at least 44px tall to the touch, `aria-pressed` on every
  toggle, one focus treatment.

## Architecture

```
┌ What equipment can you reach? ────────────────── .sect-t
│ ┌ .card ──────────────────────────────────────┐
│ │ Pick your gym, then adjust.                 │  .small.dim
│ │ Picking another gym starts over.            │
│ │ ┌───────────────┬───────────────┐           │  .gymtypes (grid 1fr 1fr, 8px)
│ │ │ Commercial gym│ Home gym      │           │  .btn.sm.tinted, .on when matched
│ │ │ Racks, bars…  │ Bar, bench…   │           │  .gymtype-hint
│ │ ├───────────────┼───────────────┤           │
│ │ │ Hotel gym     │ Minimal       │           │
│ │ └───────────────┴───────────────┘           │
│ │ 18 of 39 selected      Select all  Clear all│  .eqbar (.row.between), .btn.xs
│ │ Commercial gym · 12/14                      │  h4.sec + count
│ │ [Barbell] [Bench (Flat)] [Cable] …          │  .eqchips (flex wrap, 8px)
│ │ Home basics · 3/9                           │
│ │ …                                           │
│ └─────────────────────────────────────────────┘
```

State: none beyond what the parent already owns. `revealed` and its
`bucketsOf` recomputation go away — every group renders, so nothing can be
ticked and invisible. Active gym type is derived per render with
`matchesGymType`, which is why customising a preset silently deactivates its
button instead of lying about it.

Copy: "Picking another gym starts over." replaces the old warning that lived
inside the button labels ("Start from …"), which is why the labels can now be
plain gym names.

### CSS (`src/app/globals.css`, onboarding section)

New classes, all inside the existing `@layer components`:

| Class            | Rules                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| `.gymtypes`      | `display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 12px 0 0`                                  |
| `.gymtypes .btn` | `width: 100%; flex-direction: column; align-items: flex-start; gap: 2px; min-height: 52px; text-align: left` |
| `.gymtype-hint`  | `font-size: 12px; font-weight: 400; color: inherit; opacity: .7`                                             |
| `.eqbar`         | `display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 16px 0 4px`           |
| `.eqbar .acts`   | `display: flex; gap: 6px`                                                                                    |
| `.eqchips`       | `display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 16px`                                               |

`.presets` and `.card > .btn.more` are deleted with their markup. The chip grid
does **not** use `.chips.wrap`: `.chips` is a horizontal scroller and the third
screenshot shows the picker's chips clipped at the card edge, which is the
scroller's behaviour. Before writing any of this, load `/onboarding` in a fresh
reload and check whether `.chips.wrap` is winning — the CSS served by the dev
server today does contain `.chips.wrap { flex-wrap: wrap }`, so the screenshot
may simply be a stale page. Either way the new class removes the argument.

The chips themselves stay `.chip`, exactly as today — only their container is
new. Their 44px tap area is the shared `.chip` rule Phase 3 adds; if Phase 3
has not landed when this one is cooked, add that rule here and strike it from
Phase 3 rather than writing a second copy.

Gym-type buttons are `.btn.sm.tinted`, gaining `.on` (accent fill) while
matched — reuse `--acc`/`--on-acc` exactly as `.chip.on` does, no new colour.

## Related Code Files

- Modify: `src/features/onboarding/equipment-picker.tsx`
- Modify: `src/app/globals.css` (onboarding section; delete `.presets`,
  `.card .chips.wrap`, `.card > .btn.more` if unused elsewhere — check first)
- Modify: `tests/dom/equipment-picker.test.tsx`
- Modify: `tests/dom/onboarding-form.test.tsx` (3 references)
- Modify: `tests/dom/preferences-screen.test.tsx` (4 references)
- Modify: `docs/DESIGN_SYSTEM.md` §6 Onboarding row
- Read only: `src/features/onboarding/onboarding-form.tsx`,
  `src/features/settings/preferences-screen.tsx` (call sites must not change)

## Implementation Steps

1. Confirm the `.chips.wrap` question above in a browser, then write the CSS.
2. Rewrite the component: gym grid, `.eqbar`, groups with counted headings,
   chips. Keep `data-testid="equipment-picker"`, `pick-equipment-<slug>`,
   `equipment-error`. Add `equipment-gym-<id>`, `equipment-select-all`,
   `equipment-clear-all`, `equipment-count`.
3. Keep the section heading and the `FieldError` exactly where they are.
4. Update the three dom test files. `equipment-preset-*` and
   `equipment-add-more` disappear; the onboarding and preferences tests only
   need their two clicks re-pointed at `equipment-gym-commercial` and a chip.
5. Screenshot `/onboarding` and `/settings` at 390px, light and dark, into
   `plans/260905-1520-equipment-picker-gym-types/reports/screens/`.
6. Update `docs/DESIGN_SYSTEM.md` §6.

## Tests

`tests/dom/equipment-picker.test.tsx`, rewritten around the new behaviour:

- All four gym buttons and all 39 chips render before any press; nothing is
  hidden.
- Pressing Commercial gym selects exactly its kit and marks only that button
  active.
- Unticking one chip leaves the selection otherwise whole and deactivates the
  gym button.
- Pressing a second gym type replaces the selection wholesale.
- Select all selects every catalog slug, uncategorised included; Clear all
  empties and no gym button is active.
- The count reads "N of M selected" and follows a toggle.
- A group heading shows selected/total for its bucket.
- A selection arriving after mount (settings seeding from a query) shows as
  ticked without a press.
- The field error still renders under `equipment-error`.

Regression: `tests/dom/onboarding-form.test.tsx` and
`preferences-screen.test.tsx` still prove the same payloads reach the API.
`tests/integration/onboarding-route.test.ts` and
`tests/integration/preferences-route.test.ts` must pass untouched — if either
needs an edit, the wire changed and that is a bug in this phase.

## Success Criteria

- [x] Every plan success criterion about the picker holds on screen at 390px.
- [x] No `revealed` state, no "Add more equipment", no `.presets` rule left.
- [x] Onboarding and settings call sites are byte-identical.
- [x] `pnpm verify` green; both integration suites above green and unedited.
- [x] Screenshots checked in, light and dark.

## Risk Assessment

**39 chips is a long card.** At 390px the four groups run roughly ten rows.
Signal: the screenshots read as a wall. Response: the counted headings are the
first mitigation; if that is not enough, collapse the two least-used groups
behind their heading — a scope addition to raise with the user, not to slip in.

**Test-id churn.** Three test files reference the ids being removed; missing
one breaks a suite that has nothing to do with equipment. Response: grep for
`equipment-preset` and `equipment-add-more` before declaring the phase done.

**Tap areas over a wrapping grid.** ~~A `::before` inset on both axes would make
neighbouring chips overlap and steal each other's taps. The inset is vertical
only for exactly that reason.~~ Struck: there is no inset. The premise that
chips need their hit area grown was false — `globals.css` already applies
`button, [role="button"] { min-height: 44px }` to every chip — and even the
vertical-only version overlapped across rows, which is what the risk predicted.
The rule was reverted; see decision 7 in `plan.md`. What remains true is the
verification: measure two adjacent chips on two different rows rather than
reasoning about the boxes.

## Rollback

Component, CSS block and three test files; revert the commit. Phase 1's data
stands on its own and does not need reverting with it.
