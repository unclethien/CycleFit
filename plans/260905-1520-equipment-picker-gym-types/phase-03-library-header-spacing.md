---
phase: 3
title: "Library header spacing"
status: completed
priority: P2
effort: "1h"
dependencies: []
---

# Phase 3: Library header spacing

## Overview

The library's Keyword/Meaning segment, search field and filter chips sit 10px
apart and the chips are 7px apart at a 32px tap height. Move the stack onto the
12px rhythm the rest of the app uses, give the chips the same invisible 44px
tap area the picker's chips get, and leave the horizontal scroller alone.

## Requirements

- Functional: nothing. This phase changes no behaviour and no markup except
  where a class must be added for the tap area.
- Non-functional: 12px between the segment, the field and the chip row; 8px
  between chips; 44px tappable height on every chip; no horizontal scroll at
  390px; light and dark unchanged in colour.

## Architecture

`docs/DESIGN_SYSTEM.md` §6: "cards and inset-grouped lists, 12px apart". The
library header is the one stack in the app that uses 10px, which is why it
reads tighter than every screen beside it. This is a rhythm correction, not a
redesign.

| Selector        | Now                   | After                 | Why                                        |
| --------------- | --------------------- | --------------------- | ------------------------------------------ |
| `.libmode`      | `margin-bottom: 10px` | `margin-bottom: 12px` | house rhythm                               |
| `.libchips`     | `margin: 10px 0 12px` | `margin: 12px 0 14px` | house rhythm; 14px before the list         |
| `.chips`        | `gap: 7px`            | `gap: 8px`            | 1px off openGym parity, onto the 4pt scale |
| `.chip`         | —                     | `position: relative`  | anchors the tap area                       |
| `.chip::before` | —                     | `inset: -6px 0`       | 32px chip, 44px tappable, no lateral bleed |

The 7px to 8px change is a deliberate deviation from the copied openGym CSS;
the rule gets an inline comment saying so, the way every other adapted rule in
that file does. `.chips` keeps `overflow-x: auto` and its cut-off last chip —
that is the scroller's affordance, and the complaint was the spacing, not the
cut.

`.chip` is shared with the workout weigh-in sheet, `/library/new` and the
rebuilt equipment picker; the expansion applies to all of them, which is a
gain, and the gap change is 1px (the picker's own `.eqchips` container sets its
own 8px gap, so it is unaffected). Check all three while verifying.

## Related Code Files

- Modify: `src/app/globals.css` (chips section, library section)
- Read only: `src/features/exercises/library-screen.tsx` — no markup change
  expected; confirm before editing anything else

## Implementation Steps

1. Apply the five rules in the table, each with a one-line comment where the
   value departs from openGym's.
2. Reload `/library` at 390px, light and dark: measure the three gaps, tap two
   adjacent chips, confirm the scroller still scrolls and the list below has
   not moved into the chips.
3. Check `/library/new` and the workout weigh-in sheet for chip regressions.
4. Screenshot into `plans/260905-1520-equipment-picker-gym-types/reports/screens/`.

## Tests

No new unit or dom test — this is presentation with no behavioural surface, and
a test asserting a margin value would only restate the stylesheet. Coverage is
the existing `e2e/library.spec.ts` (the header must still be operable) plus the
screenshots.

## Success Criteria

- [x] 12px between the segment and the field, and between the field and the
      chips; 14px between the chips and the list.
- [x] Every chip answers a tap at 44px without stealing its neighbour's.
- [x] `/library/new` and the weigh-in sheet look unchanged apart from the gap.
- [x] `pnpm verify` green; `pnpm exec playwright test e2e/library.spec.ts` green.
- [x] Screenshots checked in.

## Risk Assessment

**`.chip` is shared.** Expanding the tap area of a chip inside a scrolling row
is the one place a `::before` can misbehave, and `.chips` is used in the
workout weigh-in sheet. Signal: a tap on one chip selects its neighbour, or the
sheet's row grows a scrollbar. Response: scope the `::before` to
`.libchips .chip` and `.eqchips .chip` instead of bare `.chip`.

## Rollback

One CSS block; revert the commit.
