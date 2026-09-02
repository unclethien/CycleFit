---
phase: 1
title: "Equipment categories and presets"
status: completed
priority: P1
effort: "1d"
dependencies: []
---

# Phase 1: Equipment categories and presets

## Overview

Backfill `equipment.category` for the 39 catalog rows, expose the category
through the taxonomy read, and replace onboarding's flat 39-chip field with a
preset-first picker that reveals its buckets for trimming. Data plus UI; no
schema change.

## Requirements

- Functional:
  - Three preset buttons above the equipment chips: "Commercial gym",
    "Home / minimal", "Everything". Pressing one REPLACES the current selection
    with the union of that preset's buckets and reveals those buckets as checked
    chips. Button copy reads as a reset ("Start from commercial gym").
  - "Add more equipment" reveals every bucket not in the chosen preset,
    unchecked, including rows whose category is NULL (future imports) under an
    "Other" heading. "Everything" reveals all buckets checked.
  - Every chip keeps `data-testid="pick-equipment-<slug>"` and toggles exactly
    as today. Submitted `equipmentSlugs` are unchanged in shape.
  - Switching preset after manual unchecks replaces the selection; the button
    wording carries the warning, no confirm dialog.
- Non-functional: the picker is presentation only (value + callback), so the
  settings screen (Phase 2) reuses it unchanged.

## Architecture

**Data.** `drizzle/0010_categorise-equipment.sql`, hand-written like
`0006`–`0009`: `UPDATE "equipment" SET "category" = '<bucket>' WHERE "slug" IN
(...)` — four statements, one per bucket, slugs exactly as listed in
`plan.md` decision 2. Idempotent; rows not in the lists are left NULL. Add the
journal entry to `drizzle/meta/_journal.json` and copy the previous snapshot as
`0010_snapshot.json` (no schema delta), following what `0009` did.

**Contract.** `src/lib/onboarding/equipment-presets.ts` (browser-safe, no
Drizzle):

```ts
export const EQUIPMENT_CATEGORIES = [
  "commercial-gym",
  "home-basic",
  "specialty",
  "bodyweight",
] as const;
export const EQUIPMENT_CATEGORY_LABELS: Record<EquipmentCategory, string>;
export const EQUIPMENT_PRESETS = [
  {
    id: "commercial",
    label: "Commercial gym",
    buckets: ["commercial-gym", "bodyweight"],
  },
  { id: "home", label: "Home / minimal", buckets: ["home-basic", "bodyweight"] },
  { id: "everything", label: "Everything", buckets: [...EQUIPMENT_CATEGORIES, null] },
] as const;
export function selectPreset(preset, catalog): string[]; // slugs, sorted
export function groupByCategory(catalog): Map<EquipmentCategory | null, item[]>;
```

`null` in a preset's buckets means "rows with no category". A unit test pins the
migration file against `EQUIPMENT_CATEGORIES` (every `SET "category" = '…'`
literal is a known bucket and every bucket appears once), the same drift guard
`tests/unit/onboarding-schema.test.ts` applies to enums.

**Read.** `listEquipment()` in `src/server/repositories/taxonomy.ts` adds
`category` to its select. `TaxonomyOption` gains `category: string | null`
(only equipment populates it; movement patterns return `null`) — or add a
separate `EquipmentOption` type if widening the shared type is noisier.
`OnboardingCatalogs.equipment` and the `/api/onboarding` GET payload carry it.

**UI.** `src/features/onboarding/equipment-picker.tsx`:

```tsx
<EquipmentPicker
  catalog={catalogs.equipment}          // { slug, name, category }
  selected={equipmentSlugs}
  onChange={(slugs) => form.setValue("equipmentSlugs", slugs, { shouldValidate })}
  error={...}
/>
```

Internals: local state `revealed: Set<category | null>`; preset press sets
`revealed` to the preset's buckets and calls `onChange(selectPreset(...))`;
"Add more equipment" adds the remaining buckets to `revealed`. Each revealed
bucket renders one `ChipField` (existing, `src/features/forms/fields.tsx`) with
the bucket label as legend and the same `testId="equipment"` so chip ids stay
`pick-equipment-<slug>`. On first render with a non-empty `selected` (editing
saved answers), reveal every bucket that contains a selected slug.

## Related Code Files

- Create: `drizzle/0010_categorise-equipment.sql`, `drizzle/meta/0010_snapshot.json`
- Modify: `drizzle/meta/_journal.json`
- Create: `src/lib/onboarding/equipment-presets.ts`
- Create: `src/features/onboarding/equipment-picker.tsx`
- Modify: `src/server/repositories/taxonomy.ts` (`listEquipment` selects category)
- Modify: `src/features/onboarding/onboarding-form.tsx` (swap `ChipField` for
  `EquipmentPicker`; `OnboardingCatalogs.equipment` type)
- Modify: `tests/fixtures/exercise-catalog.ts` (`EQUIPMENT_ITEMS` gain a
  category so integration tests exercise grouped reads)
- Create: `tests/unit/equipment-presets.test.ts`, `tests/dom/equipment-picker.test.tsx`
- Modify: `tests/dom/onboarding-form.test.tsx` (catalog fixtures carry
  category; existing assertions unchanged), `tests/integration/onboarding-route.test.ts`
  (GET returns category)
- Modify: `docs/DATA_MODEL.md` line 76 (category curated: four buckets)

## Implementation Steps

1. Back up the dev database (`docs/BACKUP_RESTORE.md`), then write
   `0010_categorise-equipment.sql`, journal entry and snapshot copy. Run
   `pnpm db:migrate` against dev; verify with one query that counts are
   14 / 9 / 15 / 1 and zero NULLs.
2. Write `equipment-presets.ts` and its unit test (preset unions, sorting,
   `null` bucket handling, migration-literal pin).
3. Add `category` to `listEquipment()`; update the fixture and the onboarding
   route integration test.
4. Build `EquipmentPicker` with a DOM test: preset checks its union and reveals
   it; a second preset replaces manual unchecks; "Add more equipment" reveals
   the rest unchecked; "Everything" reveals all checked; editing with saved
   slugs reveals their buckets; chip test ids unchanged.
5. Swap it into `onboarding-form.tsx`. `tests/dom/onboarding-form.test.tsx`
   clicks `pick-equipment-barbell` (line 151) and reads
   `pick-equipment-dumbbell` (line 257); with no preset pressed those chips are
   hidden, so those tests first press "Commercial gym", then interact. The e2e
   onboarding flow (`e2e/planning.spec.ts`, `e2e/offline-workout.spec.ts`)
   never picks equipment and needs no change. `custom-exercise-form.tsx` keeps
   the plain `ChipField` (its own test clicks `pick-equipment-sled` directly).
   <!-- Updated: Validation Session 1 - equipment picks live in DOM tests, not e2e -->
6. `pnpm verify`, `pnpm test:integration`, `pnpm test:e2e`. Commit.

## Success Criteria

- [x] Dev DB: `select category, count(*) from equipment group by 1` →
      commercial-gym 14, home-basic 9, specialty 15, bodyweight 1, no NULL.
- [x] Unit test pins migration literals to `EQUIPMENT_CATEGORIES`.
- [x] DOM: preset replaces selection and reveals buckets; add-more reveals the
      rest unchecked; chip ids unchanged.
- [x] `tests/dom/onboarding-form.test.tsx` green with the preset-first flow;
      e2e onboarding specs unchanged and green.
- [x] Submitted `equipmentSlugs` shape unchanged (integration test unchanged).

## Risk Assessment

- **Test databases never see the migration's effect** (fixtures insert their
  own equipment). Mitigation: fixture rows carry categories; the migration pin
  test guards the literal set. Signal it broke: a bucket label renders with no
  chips in dev. Response: fix the SQL, re-run migrate; no replan.
- **Future imports add uncategorised rows.** Handled by the `null` bucket
  ("Other") rather than hidden. `docs/EXERCISE_IMPORT.md` line 135 already says
  category is curated by hand.
- **Preset hides chips the onboarding DOM test reaches by id.** Update that
  test in the same commit (step 5); the e2e specs do not pick equipment.
