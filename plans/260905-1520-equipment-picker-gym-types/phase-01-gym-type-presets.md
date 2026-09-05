---
phase: 1
title: "Gym-type presets"
status: completed
priority: P1
effort: "2h"
dependencies: []
---

# Phase 1: Gym-type presets

## Overview

Replace the three bucket-union presets with four named gym types, each a
curated list of equipment slugs, and give the picker the pure helpers it needs
to count, compare and select. No component changes in this phase.

## Requirements

- Functional: four gym types — Commercial gym, Home gym, Hotel gym, Minimal —
  each resolving to a slug list drawn from the 39 rows the catalog actually
  has; helpers for select-all, clear-all and "does this selection still equal
  that gym type".
- Functional: category grouping (`groupByBucket`, `toBucket`, `bucketLabel`)
  survives unchanged — it is the axis the chip list renders on.
- Non-functional: browser-safe module, no Drizzle, no `server-only`. Every
  gym-type slug pinned against the real catalog by a unit test.

## Architecture

`src/lib/onboarding/equipment-presets.ts` keeps two independent axes:

- **Buckets** (`equipment.category`) — how the chips are _grouped_. Unchanged.
- **Gym types** — what a press _selects_. New, and deliberately not the same
  axis: a hotel gym is dumbbells, a flat bench and a band, which no single
  category expresses.

```ts
export type GymTypeId = "commercial" | "home" | "hotel" | "minimal";

export type GymType = {
  id: GymTypeId;
  /** Button label. */
  label: string;
  /** One line under the label, so the press is predictable before it lands. */
  hint: string;
  slugs: readonly string[];
};

export const GYM_TYPES: readonly GymType[] = [/* table below */];
```

Helpers, all pure:

| Function                                  | Returns                                                          |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `gymTypeSelection(type, catalog)`         | the type's slugs that exist in this catalog, sorted              |
| `matchesGymType(type, catalog, selected)` | true only while the selection equals that selection exactly      |
| `allSlugs(catalog)`                       | every slug, sorted — backs Select all                            |
| `countByBucket(catalog, selected)`        | `Map<EquipmentBucket, {selected, total}>` for the group headings |

`gymTypeSelection` filters through the catalog rather than returning the
literal list: the catalog is what the server sent, and a slug the deployment
does not have must not reach the payload. `selectPreset`, `bucketsOf` and
`EQUIPMENT_PRESETS` are deleted along with the reveal behaviour they served.

### Membership

Every gym type includes `bodyweight`. Counts are of the current 39-row catalog.

| Gym type       | Adds                                                                                                                                                              | Total |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Commercial gym | all 14 commercial-gym rows; ab-wheel, miniband, resistance-band, sliders, stability-ball, superband, suspension-trainer; battle-ropes, slam-ball, wall-ball, sled | 26    |
| Home gym       | barbell, bench-flat, bench-incline, dumbbell, ez-bar, kettlebell, medicine-ball, plyo-box, pull-up-bar, weight-plate; all 9 home-basic rows                       | 20    |
| Hotel gym      | dumbbell, bench-flat, medicine-ball, resistance-band, miniband, stability-ball                                                                                    | 7     |
| Minimal        | resistance-band, miniband, superband, sliders, suspension-trainer                                                                                                 | 6     |

Reasoning worth arguing with: a commercial gym gets the functional corner
(sled, ropes, slam and wall balls) because most chains now have one, but not
the strongman shelf (tire, sledge-hammer, sandbags, clubs, macebell) or the
gymnastics kit (rings, parallettes, climbing rope). A home gym gets a bar, a
bench and plates but no cable, landmine, trap bar or decline bench. A hotel gym
is deliberately thin — dumbbells to a moderate weight, one flat bench, a mat
and a band. Minimal is what fits in a bag.

Hints (the line under each label): "Racks, bars, cables, benches" / "Bar,
bench, dumbbells, bands" / "Dumbbells, a bench, a mat" / "Bands and bodyweight".

## Related Code Files

- Modify: `src/lib/onboarding/equipment-presets.ts`
- Modify: `tests/unit/equipment-presets.test.ts`

## Implementation Steps

1. Add `GymTypeId`, `GymType` and `GYM_TYPES` with the membership above and a
   docstring explaining why gym types are not the category column.
2. Add `gymTypeSelection`, `matchesGymType`, `allSlugs`, `countByBucket`.
3. Delete `EquipmentPreset`, `EQUIPMENT_PRESETS`, `selectPreset` and
   `bucketsOf`. Keep `EQUIPMENT_CATEGORIES`, `toBucket`, `bucketLabel`,
   `groupByBucket`, `UNCATEGORISED_LABEL`, `EquipmentCatalogItem`.
4. Extend `tests/unit/equipment-presets.test.ts`: the migration-pinning cases
   stay; the preset cases are replaced.

## Tests

- Every slug named by every gym type appears in
  `drizzle/0010_categorise-equipment.sql` — the same file the existing bucket
  test parses, and a complete list of the 39 real slugs. A typo in a gym type
  fails here rather than shipping a chip that ticks nothing.
- Every gym type includes `bodyweight` and is non-empty.
- `gymTypeSelection` drops a slug the catalog does not carry, and sorts.
- `matchesGymType` is true right after selection, false after one untick, false
  after one extra tick.
- `countByBucket` counts selected against total per bucket, including a bucket
  with nothing selected, and `null` for uncategorised rows.
- `allSlugs` returns every catalog slug sorted, uncategorised included.

## Success Criteria

- [x] `GYM_TYPES` holds four types with the membership in the table above.
- [x] Every gym-type slug exists in the catalog, proven by test, not by eye.
- [x] The removed exports have no remaining references (`rg EQUIPMENT_PRESETS`
      and `rg selectPreset` come back empty outside git history).
- [x] `pnpm exec vitest run --project unit tests/unit/equipment-presets.test.ts`
      green; `pnpm typecheck` green.

## Risk Assessment

**The membership is a taste call.** If the user disagrees with the commercial
gym's functional corner, the fix is one line in a table and Phase 2 does not
move. Signal: the user says a preset ticks kit they do not have. Response:
edit `GYM_TYPES`, rerun the unit test.

**The catalog can grow.** A future import adds equipment rows with a NULL
category; they land under "Other" in the chip list (already handled) and in no
gym type (correct — an unknown row should not be assumed present). Signal: a
new row appears that clearly belongs to a preset. Response: add it to the table.

## Rollback

Single file plus its test; revert the commit.
