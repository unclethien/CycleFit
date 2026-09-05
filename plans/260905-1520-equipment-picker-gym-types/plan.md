---
title: "Equipment picker: gym types, and a header that breathes"
description: "Replace the reveal-on-preset equipment picker with four gym-type presets over a categorised chip grid, and open up the cramped spacing in the onboarding and library headers."
status: completed
priority: P1
effort: "1d"
tags: [frontend, onboarding, settings, design]
created: 2026-09-05
blockedBy: []
blocks: []
---

# Equipment picker: gym types, and a header that breathes

## Overview

Three screenshots, two problems.

**The picker is the wrong shape.** Today the card offers three "Start from …"
buttons that each replace the selection and reveal only the buckets they
touched; everything else stays hidden behind "Add more equipment". The user
asked for the opposite: name the gym you train in, see the whole categorised
list with that gym's kit already ticked, and adjust from there. Four gym types
(Commercial, Home, Hotel, Minimal), a select-all/clear-all pair, and a running
count of what is selected.

**Two headers are cramped.** The preset buttons sit 8px apart while stretching
to fill the row, so two long pills read as one fused control. In the library,
the Keyword/Meaning segment, the search field and the filter chips are 10px
apart, tighter than the 12px rhythm the rest of the app uses
(`docs/DESIGN_SYSTEM.md` §6).

Nothing changes below the component. Both screens already write the selection
through `equipmentSlugsSchema` to `user_equipment`, which is exactly the set the
pending AI planner reads as its hard candidate filter
(`plans/260902-1955-phase-03-slice-4b-ai-first-cycle/phase-01-start.md`, gate
4). "Save it so the generator only recommends compatible exercises" is already
wired; this plan must not disturb that wire.

## Goals

| #   | Goal                                                                                      | Priority |
| --- | ----------------------------------------------------------------------------------------- | -------- |
| 1   | Four gym-type presets that preselect a defensible kit and can be customised before saving | P1       |
| 2   | The whole equipment catalog visible and toggleable, grouped by category, on one card      | P1       |
| 3   | Select all / clear all, and a visible count of what is selected                           | P1       |
| 4   | 12px rhythm and real 44px touch targets in the picker and the library header              | P1       |
| 5   | The wire to `user_equipment` — and the AI planner's filter — unchanged                    | P1       |

## Phases

| #   | Phase                                                          | Status |
| --- | -------------------------------------------------------------- | ------ |
| 1   | [Gym-type presets](./phase-01-gym-type-presets.md)             | Done   |
| 2   | [Picker rebuild](./phase-02-picker-rebuild.md)                 | Done   |
| 3   | [Library header spacing](./phase-03-library-header-spacing.md) | Done   |

Phase 1 is data and pure functions; Phase 2 is the component and the CSS that
consumes them; Phase 3 is independent CSS and can be cooked in either order.

## Design read

Product register, preserve mode. The look is openGym's, copied under the AGPL
and inventoried in `docs/DESIGN_SYSTEM.md`; that document is the contract here,
so no new font, no new palette, no new radius system. Dials inferred from the
existing screens: variance 3, motion 2, density 6.

The one dimension escalated is **legibility of state**: a live "18 of 39
selected" readout plus a per-group count turns a 39-chip wall into something a
reader can hold in their head. That readout is the memorable element, and it
exists because the user asked to "see which equipment is currently selected".

Spacing moves onto the house scale (8px inside a group, 12px between blocks,
16px between a group and the next heading), which is the actual fix for both
"too close together" complaints.

## Decisions

1. **Gym types are curated slug lists in code, not a database column.** A
   preset is product copy that changes with taste; membership is many-to-many
   (a hotel gym has dumbbells and a bench but no rack), which the single
   `equipment.category` column cannot express. `EQUIPMENT_CATEGORIES` stays as
   the grouping axis for the chip list; the gym types sit beside it as their
   own map, pinned to the real slugs by a unit test the way the buckets already
   are.
2. **"Everything" becomes "Select all".** The old third preset was a select-all
   with a preset's wording. The user asked for select all and clear all
   explicitly, so the concept lands once, in the right place.
3. **No more progressive reveal.** Every category renders as soon as the card
   does. The reveal existed to keep 39 chips off a first-time screen; the user
   has asked to see the list, and losing `revealed`/`bucketsOf` removes the
   component's only piece of derived visibility state.
4. **The chip grid gets its own class, not `.chips.wrap`.** `.chips` is a
   horizontal scroller with a `.wrap` modifier bolted on; the third screenshot
   shows chips clipped at the card edge, which is what the scroller does when
   the modifier does not win. A dedicated wrapping class cannot lose that
   argument. (Note: the modifier resolves correctly in the CSS this session
   fetched from the running dev server, so the screenshot may be a stale page —
   Phase 2 confirms with a fresh reload before assuming a bug.)
5. **Bodyweight is in every gym type.** Existing rule, unchanged — it is one
   row and it belongs everywhere.
6. **Chips inside the picker card get the nested fill.** Found while shooting
   the screens: a chip's own background is `--surface`, which is also the
   card's, so an unticked chip read as bare text on the one screen whose job is
   showing what is and is not selected. `.eqchips .chip` takes `--surface-2`,
   the nested-fill token, and restates `.on` because `.chip.on` sits earlier in
   the same layer at equal specificity. Scoped to `.eqchips` rather than
   `.card .chip`: `/library/new` has the same latent problem, but fixing a
   screen nobody asked about is not this plan's business.
7. **Nothing needed a bigger tap area, and the rule that gave it one was
   removed.** Both this plan and a reviewer read the chips and the `.btn.xs`
   bulk actions as painting around 30px and short of the 44px criterion, so a
   vertical-only `::before` was added to grow their hit areas. That premise was
   false. `globals.css` has carried a global `button, [role="button"] {
min-height: 44px }` since the openGym port, every chip and every `.btn` is a
   `<button>`, and a browser measurement puts them at exactly 44px. The
   `::before` bought nothing, forced two row-gap widenings to stop the grown
   areas from overlapping across rows, and — inside `.chips`, whose
   `overflow-x: auto` makes `overflow-y` compute to `auto` — added 4px of
   phantom scroll (6px of overflow, 2px of it absorbed by the scroller's own
   `padding-bottom`). All of it was reverted. What proved the point is a Playwright
   pass that reads every chip's and bulk action's bounding box on `/onboarding`,
   `/library` and `/library/new`: all at least 44px tall, none intersecting.

## Constraints

- `src/lib/onboarding/equipment-presets.ts` is browser-safe: no Drizzle import,
  no `server-only`.
- `pick-equipment-<slug>`, `equipment-picker` and `equipment-error` test ids
  stay; `equipment-preset-<id>` and `equipment-add-more` go away with the
  behaviour they named.
- The component stays presentation-only (value in, callback out) so onboarding
  and settings keep driving it from their own form state.
- Section 6 of `docs/DESIGN_SYSTEM.md` describes the onboarding and library
  screens; it is updated in the phase that changes them, not after.

## Non-goals

- **Squat racks, lat pulldowns, leg presses and cardio machines.** The prompt
  names them; the catalog does not have them. All 39 equipment rows come from
  the imported dataset and every one is referenced by at least one exercise
  (`docs/DATA_SOURCES.md`). Adding rows nothing references would give the user
  chips that filter nothing and would quietly shrink the AI planner's candidate
  pool for anyone who ticks them. Widening the equipment vocabulary is a data
  task for the import pipeline, not a picker task.
- Per-category collapse, search within equipment, or an equipment images pass.
- Anything inside the AI planner. This plan only keeps its input intact.

## Success Criteria

- [x] Four gym-type buttons preselect their kit; pressing a second one replaces
      the selection and the copy says so before it happens.
- [x] Every category and all 39 chips are reachable without a reveal step;
      toggling one chip leaves the rest alone.
- [x] Select all ticks all 39, clear all empties, and the count matches the
      selection at all times.
- [x] A gym-type button reads as active only while the selection still equals
      its kit exactly.
- [x] At 390px: no horizontal scroll, no clipped chip, every chip and button at
      least 44px tall to the touch.
- [x] Onboarding and settings still send the same `equipmentSlugs` payload;
      `tests/integration/onboarding-route.test.ts` and
      `preferences-route.test.ts` are untouched and green.
- [x] `pnpm verify` green, plus the two integration suites above.

## Unresolved questions

Both are settled.

1. The gym-type membership table was put to the user before Phase 2 was cooked.
   Answer: keep it as drafted, sleds, battle ropes, slam balls and wall balls
   included — a commercial gym in 2026 has a functional corner, and every one
   of those is one tap from off.
2. `docs/DESIGN_SYSTEM.md` §6's Onboarding row keeps the single-sentence style;
   the picker is described in place, not given its own line.

<!-- slug: equipment-picker-gym-types -->
