# Code Review: Equipment Picker Gym Types

Diff reviewed: working tree vs `b436803`, files listed in the brief. Read via `git diff`, `Read`, `Grep`; no source edited; `pnpm typecheck`, `pnpm lint`, `pnpm format:check` run (narrow scripts, no `pnpm verify`/Playwright, no DB touch).

## Scope

- `src/lib/onboarding/equipment-presets.ts`, `src/features/onboarding/equipment-picker.tsx`
- `src/app/globals.css` (chips ~862-905, library ~2292-2300, gym-type/equipment ~2403-2487)
- `tests/unit/equipment-presets.test.ts`, `tests/dom/equipment-picker.test.tsx`, `tests/dom/onboarding-form.test.tsx`, `tests/dom/preferences-screen.test.tsx`
- `docs/DESIGN_SYSTEM.md` line 294
- Read-only: plan + 3 phase files, `onboarding-form.tsx`, `preferences-screen.tsx`, `custom-exercise-form.tsx`, `drizzle/0010_categorise-equipment.sql`, `bodyweight-sheet.tsx`, `library-screen.tsx`, `components/controls/button.tsx`

## Overall assessment

Solid rework. The catalog-filtered `gymTypeSelection`/derived-not-remembered `matchesGymType` design is correct and well tested at the unit level; the DOM harness exercises real click flows end to end. The two items you flagged as already-known (`.eqchips .chip` nested-fill restatement, `.btn.xs` ~30px height) are present in the file exactly as described — confirmed, not re-reported. One CSS regression not on that list: the new `.chip::before` hit-area extension creates a real cross-row overlap in every wrapped multi-row chip list, including the picker's own buckets. It's invisible to the test suite (jsdom does no layout), which is itself a coverage gap worth naming under (g).

## (a) Persistence wire

Untouched. `EquipmentPicker` is still `{ catalog, selected, onChange, error }` (`equipment-picker.tsx:34-43`); `onboarding-form.tsx:363-368` and `preferences-screen.tsx:326-333` call it with the same shape, unedited. Tester's existing integration run (25/25, `onboarding-route`/`preferences-route`) confirms slugs still reach `user_equipment`. **OK.**

## (b) Consumer regression — chip `::before` / gap 7→8

`custom-exercise-form.tsx` (shares `.chip` + `equipment-error`), `bodyweight-sheet.tsx`, `library-screen.tsx` all still compile against the unedited `.chip` API — no absolutely-positioned chip children exist anywhere, so `position: relative` on `.chip` is safe, and none of these three files were touched.

**Finding — vertical tap-area overlap in wrapped multi-row chip lists (High).**
`.chip::before { inset: -6px 0; }` (`globals.css:893-897`) extends each chip's hit area 6px above and below its own box (the comment even says "32px tall by design"). Every `.chips.wrap` and the new `.eqchips` use `gap: 8px` (row gap included, flex `gap` is not axis-scoped). When a wrap container has ≥2 rows, row N's pseudo reaches 6px into the gap from above and row N+1's pseudo reaches 6px into the same gap from below: 6+6=12px against an 8px gap, a 4px band where the two hit-regions overlap. Paint order puts the later-DOM row on top, so a tap in that 4px band can land on the wrong row's chip.
This is newly introduced (`.chip::before` did not exist before this diff) and is not scoped to `.eqchips` only — it applies to every `.chips.wrap` list: the picker's own multi-row buckets (commercial-gym has 14 items, will wrap), `custom-exercise-form.tsx` muscle/equipment chips, the day-chips row in `onboarding-form.tsx`, and `/library/new` pickers per the DESIGN_SYSTEM route table. It does **not** affect the single-row horizontal scrollers (`bodyweight-sheet.tsx`, library facet row) since they never wrap.
No test can see this — jsdom doesn't compute box geometry — so it shipped clean through `pnpm test`. Recommend either giving `.chips.wrap`/`.eqchips` a `row-gap` ≥ 12px, or splitting the `::before` inset so it only grows sideways-safe/vertical amounts that fit inside whatever gap value is chosen (e.g. `-3px 0` for an 8px gap, `-6px 0` only if gap is raised to ≥12px).

Everything else in (b): the 7→8px gap change and the two 12→14/10→12 library header margin bumps are just spacing, no functional risk.

## (c) Gym-type slugs vs the catalog

Cross-checked every slug in all four `GYM_TYPES` entries (`equipment-presets.ts:70-169`) against the 39 slugs written by `drizzle/0010_categorise-equipment.sql` (14 commercial-gym + 9 home-basic + 15 specialty + 1 bodyweight = 39). All commercial (26), home (20), hotel (7), minimal (6) slugs exist in the migration — no typos found. `gymTypeSelection` (`equipment-presets.ts:217-227`) filters through the passed-in runtime `catalog`, so even a future typo could only ever drop a slug from the emitted selection, never emit one the catalog lacks — the mechanism is structurally safe, not just currently correct. **OK.**

## (d) `matchesGymType` correctness

`kit.length === chosen.size && kit.every(...)` (`equipment-presets.ts:236-245`) is a true set-equality check (size guard blocks the "extra unrelated slug ticked" false-positive; `every` blocks the "kit not fully ticked" false positive). Since the four kits are nested subsets of decreasing size (commercial ⊃ home ⊃ hotel ⊃ minimal) and every slug in each is actually catalog-backed, no two `GYM_TYPES` entries can produce an identical filtered kit against the shipped catalog, so `GYM_TYPES.find` can't return a stale/wrong match under normal use. Selection order doesn't matter (`Set`-based), matching the `.reverse()` unit-test assertion. **OK**, no false positive or staleness found.

## (e) Uncategorised rows

`groupByBucket` iterates `[...EQUIPMENT_CATEGORIES, null]` and keeps any bucket with rows (`equipment-presets.ts:197-208`); `equipment-picker.tsx:108-137` renders every entry of `groups`, unconditionally (the old `visible`/`revealed`/"Add more" gating is gone entirely — confirmed via diff, no leftover `equipment-add-more` or `equipment-preset-*` test ids anywhere in `src`/`tests`/`docs`). `countByBucket` includes the `null` bucket the same way. DOM test `heading("other")` pins it. **OK.**

## (f) Lint/type/format + contract check

- `pnpm typecheck`, `pnpm lint`: clean, no output beyond the command echo.
- `pnpm format:check`: one warning, but it's `plans/260905-1520-equipment-picker-gym-types/reports/tester-260905-1544-equipment-picker.md` — a report file outside the reviewed diff, not touched by this change. No formatting issue in any reviewed file.
- Export diff matches the brief exactly: `git diff` shows only `EquipmentPreset`, `EQUIPMENT_PRESETS`, `selectPreset`, `bucketsOf` removed and `GymType`, `GymTypeId`, `GYM_TYPES`, `gymTypeSelection`, `matchesGymType`, `allSlugs`, `countByBucket` added; every other export (`EquipmentCategory`, `EquipmentBucket`, `bucketLabel`, `toBucket`, `groupByBucket`, `EquipmentCatalogItem`, `UNCATEGORISED_LABEL`) is untouched. Repo-wide grep found zero remaining references to the deleted names. **OK.**

## (g) Test quality

`tests/unit/equipment-presets.test.ts` pins real behavior, not implementation details: it re-parses the migration SQL itself (doesn't just trust the constant), asserts exact slug counts (26/20/7/6) and exact filtered-selection arrays, and directly exercises `matchesGymType`'s boundary cases (exact match, one slug short, one slug extra, empty, reversed order) — a broken `||`/missing-membership-check implementation would fail these. `tests/dom/equipment-picker.test.tsx` drives the component through a real stateful harness (click → `onChange` → re-render), checking `aria-pressed` on both gym buttons and chips, the count string, per-bucket counts, and a post-mount `rerender` (covers the settings-screen async-seed case). This is good coverage of the JS logic and component wiring.

Gap: none of this can catch CSS/layout regressions (see the `::before` overlap finding above) — jsdom doesn't lay out boxes, so a geometry bug in shared classes ships invisibly to this suite. Not a defect in the tests as written for their stated purpose, but worth naming since (b) asked specifically whether the tap-area change "cannot break" the shared consumers — the test suite alone cannot answer that question either way.

## Positive observations

- `gymTypeSelection` filtering through the live catalog rather than trusting the static list is the right defensive shape for criterion (c) — makes a future data-entry typo degrade gracefully instead of corrupting the payload.
- Deriving `active` from `matchesGymType` instead of local `useState` removes a whole class of stale-UI bugs the old preset-reveal design didn't have to worry about.
- The unit test re-deriving `REAL_SLUGS` from the actual migration file (not a copy-pasted list) is the correct way to pin a cross-file invariant; it would have caught the old preset bug class too.

## Recommended actions

1. Fix the `.chip::before` vertical overlap before this ships — either widen the row gap on wrap containers to ≥12px or shrink the pseudo-element's vertical reach so `2×reach ≤ gap` for whatever gap is in effect. Check by eye against the day-chips row and `/library/new` once changed, since that's exactly what (b) asked to verify.
2. (Already known/queued, not new) `.eqbar .acts .btn` (Select all / Clear all) still renders ~30px tall against the 44px target; the `::before` inset only extends the _hit_ area, not the visible target.

## Unresolved questions

- None — all seven acceptance items could be checked directly against source/tests without needing a build or the live app.

Status: DONE_WITH_CONCERNS
Summary: Wire, catalog-slug safety, `matchesGymType` correctness, uncategorised-row visibility, and the export contract all check out clean; typecheck/lint/format are clean on the reviewed files. One new, real issue: `.chip::before`'s -6px/-6px hit-area extension overlaps by 4px between wrapped rows wherever chips wrap onto multiple lines (the picker's own multi-row buckets, day chips, custom-exercise-form chips, /library/new), which the test suite structurally cannot detect.
Concerns: the cross-row `::before` overlap above is a new finding, not one of the two you already flagged; recommend fixing before ship. The two pre-flagged items (`.eqchips` fill token, `.btn.xs` height) were verified present/known and are not repeated as new findings.
