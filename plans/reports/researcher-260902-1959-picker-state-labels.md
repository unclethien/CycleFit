---
type: researcher
date: 2026-09-02
time: "20:05 America/Chicago"
subject: "D6 review follow-up: equipment visibility, saved state, media labels"
---

# Research Report: Picker Visibility, Saved State, and Media Labels

## Summary

All three findings are real and local:

- `EquipmentPicker` deliberately renders no catalog rows initially and hides non-preset buckets; every rendered `ChipField` also owns a `max-h-48 overflow-y-auto` scroller.
- Settings renders `Saved` from `save.isSuccess` alone, so the banner remains after the form diverges from what the server accepted.
- Exercise detail renders `item.kind` directly while `ExerciseMediaDetail.kind` widens the database enum to `string`; the D6 label sweep therefore missed `external_demo_url`.

Recommended scope: make the picker stateless with every non-empty category visible, keep presets as replacement actions only, let this picker opt out of `ChipField`'s height constraint, compare schema-normalized current settings with the latest successful response, and give media kinds one browser-safe tuple plus exhaustive label map. No API, database value, migration, or payload change.

## Evidence

### Equipment picker hides rows and creates nested scrolling

- `src/features/onboarding/equipment-picker.tsx:45-67` owns `revealed`, derives `visible`, and exposes `revealEverything`; `:98-120` filters groups and renders `Add more equipment`.
- `src/features/onboarding/equipment-picker.tsx:52-53` explicitly says a first visit starts with nothing revealed. This is policy, not a loading defect.
- `src/features/forms/fields.tsx:113` applies `max-h-48 overflow-y-auto` to every `ChipField` option wrapper. Because the picker renders one `ChipField` per category, commercial/specialty sections can become internal scroll regions instead of extending the page.
- Both page owners already permit normal document growth: onboarding uses an unconstrained `min-h-dvh` column (`onboarding-form.tsx:160-176`); Settings does the same (`preferences-screen.tsx:44-45,118-130`).
- `selectPreset` already provides the desired replacement value: it filters by preset bucket and returns sorted slugs (`equipment-presets.ts:113-124`). `applyPreset` passes that complete array to `onChange` (`equipment-picker.tsx:60-63`), so replacement semantics need no domain redesign.
- `groupByBucket` keeps curated category order, places unknown/NULL rows under `Other`, and omits only empty categories (`equipment-presets.ts:95-111`). It remains useful when all groups render.
- Current tests encode the superseded design: no chips initially (`equipment-picker.test.tsx:45-53`), only preset buckets visible (`:55-68`), hidden rows after switching (`:84-96`), and reveal-on-demand/saved-bucket behavior (`:98-168`). Onboarding also presses a preset solely to expose Dumbbell (`onboarding-form.test.tsx:161-183`).

### Settings “Saved” is mutation history, not current-state truth

- `preferences-screen.tsx:215-222` shows the banner whenever `save.isSuccess`; no form value participates. TanStack mutation success remains the last mutation outcome after later form edits.
- `onSuccess` updates query data but does not establish a comparison baseline for the live form (`preferences-screen.tsx:107-115`).
- `equipmentSlugsSchema` de-duplicates and sorts (`profile.ts:68-77`), the route returns the parsed/canonical body (`api/settings/preferences/route.ts:48-55`), and repository reads sort by slug (`profile.ts:160-169`). A raw array comparison would therefore report a false difference when the form's click order differs from the saved order.
- The existing Settings DOM happy path already creates this ordering case: saved `dumbbell`, then click `barbell` (`preferences-screen.test.tsx:33-50,156-180`). The resolver submits `barbell,dumbbell` although the live click order can remain `dumbbell,barbell`.
- Calling `form.reset(saved.preferences)` on success is unsafe. If request A is pending and the user edits to B, resetting to A when the response lands would erase B. The server response and the current form must remain separate values.

### Media kinds bypass the D6 label contract

- The database enum has five closed values (`schema/exercises.ts:98-104`), but `ExerciseMediaDetail.kind` is `string` (`repositories/exercises.ts:426-433`). The repository query itself retains the narrower Drizzle value (`:581-592`) and then loses it at the exported type boundary.
- `exercise-detail.tsx:152-168` prints `item.kind` for both linked and unlinked media; the fixture therefore displays `external_demo_url`.
- The integration test correctly proves the repository wire/domain value remains `external_demo_url` (`exercise-detail.test.ts:43-53,142-155`). User-facing labeling belongs above that persistence contract.
- The D6 sweep searched selected onboarding/cycle tuples and interpolations (`code-reviewer-260902-1918-d6-phase-04-check-in-scales-and-readable-labels.md:119-127`); the widened `string` type and direct `item.kind` path evaded its exhaustiveness checks.
- `tests/unit/labels.test.ts:29-40` already provides the project pattern: a browser-safe enum tuple plus exhaustive `Record` label map, checked for exact keys.

### Plan-record status

- The old hidden-bucket decision is recorded in:
  - `plans/reports/plan-260829-1808-ui-ux-finish-pass.md:108-140`.
  - `plans/260902-1433-phase-03-slice-d6-ui-finish-pass/plan.md:66-69,119-122`.
  - `plans/260902-1433-phase-03-slice-d6-ui-finish-pass/phase-01-start.md:14-32,80-97`.
  - `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md:215-227`.
- The over-broad “no raw enum” completion claim is in the D6 plan (`plan.md:133-134`), Phase 4 (`phase-04-check-in-scales-and-readable-labels.md:171-181`), and reviewer report (`code-reviewer-260902-1918-d6-phase-04-check-in-scales-and-readable-labels.md:119-127`).
- Whole-app `plan.md:53-63` explicitly makes completed phase files immutable. Preserve the completed D6 plan, phase, and reports as point-in-time evidence; supersede them from the new follow-up plan and append a new dated entry to the still-active whole-app Phase 3 revision log. Do not retro-edit the historical decision or QA reports.

## Recommendation

### 1. Render the complete catalog immediately

In `src/features/onboarding/equipment-picker.tsx`:

1. Remove `useState`, `revealed`, `visible`, `hasHiddenBuckets`, `revealEverything`, the `bucketsOf` import, filtering, and `Add more equipment`.
2. Render every entry from `groupByBucket(catalog)` in its current curated order on the first render. This includes `Other` whenever imported/unknown rows exist.
3. Keep `applyPreset` as `onChange(selectPreset(preset, catalog))`; do not merge with the current selection. Every row stays mounted and merely changes `aria-pressed`.
4. Use this exact helper copy: **“All equipment is shown below. Choosing a preset replaces your current selection.”** Keep existing action labels (`Start from commercial gym`, `Start from home / minimal`, `Start from everything`) and test IDs; “Start from” continues to read as a reset.
5. Keep category legends. They make 39 visible choices scannable and preserve the reachable `Other` bucket.

In `src/features/forms/fields.tsx`, add a narrow presentation prop such as `constrainHeight?: boolean` defaulting to `true`; omit `max-h-48 overflow-y-auto` when false. Pass `constrainHeight={false}` from `EquipmentPicker`. Default preservation avoids changing the larger muscle/equipment fields in the custom-exercise form. Do not duplicate `ChipField` markup in the picker.

In `src/lib/onboarding/equipment-presets.ts`, remove only now-dead `bucketsOf`. Retain buckets, grouping, labels, `toBucket`, and `selectPreset`; category data still determines presets and headings.

Preset semantics:

- Commercial → exactly commercial-gym + bodyweight slugs.
- Home / minimal → exactly home-basic + bodyweight slugs.
- Everything → exactly every catalog slug, including `Other`.
- Pressing any preset after manual edits replaces all checks; it never hides, collapses, filters, or changes row order.
- Individual chips continue to toggle one slug without reclassifying an active preset; presets are commands, not persistent modes.

### 2. Derive “Saved” from the latest confirmed value

Add an exported comparator in `src/lib/settings/preferences.ts`, e.g. `preferencesEqual(left: unknown, right: unknown): boolean`:

1. Parse both operands with `preferencesSchema.safeParse`.
2. Return false if either is invalid.
3. Compare the four scalars directly and compare the parsed `equipmentSlugs` arrays element-by-element. Parsing canonicalizes de-duplication and ordering before comparison.

In `PreferencesForm`:

- Subscribe to all current values with `useWatch({ control: form.control })`.
- Hold `lastSaved: Preferences | null`, initially `null` so the screen does not announce a new save merely because GET loaded.
- On successful PUT, set `lastSaved` from `saved.preferences`; do not reset the form.
- Render the banner only when `lastSaved !== null`, `!save.isPending`, and `preferencesEqual(currentValues, lastSaved)`.

This handles the critical race: submit A → edit to B while A is pending → A succeeds. `lastSaved` becomes A, the form remains B, and no `Saved` claim appears. If the user edits back to A, the banner may truthfully reappear because the displayed form again matches persisted state.

### 3. Give media kinds one typed browser-safe owner

Create `src/lib/exercises/media.ts` as the sole value/label owner:

```ts
export const EXERCISE_MEDIA_KINDS = [
  "thumbnail",
  "image",
  "gif",
  "video",
  "external_demo_url",
] as const;

export type ExerciseMediaKind = (typeof EXERCISE_MEDIA_KINDS)[number];

export const EXERCISE_MEDIA_KIND_LABELS: Record<ExerciseMediaKind, string> = {
  thumbnail: "Thumbnail",
  image: "Image",
  gif: "Animated image",
  video: "Video",
  external_demo_url: "External demonstration",
};
```

- `src/server/db/schema/exercises.ts` imports `EXERCISE_MEDIA_KINDS` for `pgEnum`; this removes duplicate enum literals instead of adding a drift-prone second tuple.
- `src/server/repositories/exercises.ts` types `ExerciseMediaDetail.kind` as `ExerciseMediaKind`.
- `src/features/exercises/exercise-detail.tsx` renders `EXERCISE_MEDIA_KIND_LABELS[item.kind]` as link/plain text. Do not change stored values or the repository response.

### Files and records

Modify:

- `src/features/onboarding/equipment-picker.tsx`
- `src/lib/onboarding/equipment-presets.ts`
- `src/features/forms/fields.tsx`
- `src/features/settings/preferences-screen.tsx`
- `src/lib/settings/preferences.ts`
- `src/features/exercises/exercise-detail.tsx`
- `src/server/repositories/exercises.ts`
- `src/server/db/schema/exercises.ts`
- `tests/unit/equipment-presets.test.ts`
- `tests/dom/equipment-picker.test.tsx`
- `tests/dom/onboarding-form.test.tsx`
- `tests/dom/preferences-screen.test.tsx`
- `tests/unit/preferences-schema.test.ts`
- `tests/unit/labels.test.ts`
- `tests/integration/exercise-detail.test.ts` (retain/assert the raw repository value; type imports as needed)
- `plans/260824-1805-cyclefit-whole-app-implementation/phase-03-workout-logger-with-offline-sync.md` (append a dated follow-up revision entry)

Create:

- `src/lib/exercises/media.ts`
- `tests/dom/exercise-detail.test.tsx` (presentation label coverage)
- New follow-up plan under `plans/260902-1959-fix-d6-review-findings/`.

Do not modify:

- API routes, migrations, equipment curation data, or persistence contracts.
- Evergreen docs: `DATA_MODEL.md` and `EXERCISE_IMPORT.md` remain accurate because enum/category storage is unchanged; `PRODUCT_SPEC.md` does not own this interaction detail.
- Completed D6 plan/phase/reviewer/tester reports. The new plan should name the exact superseded passages listed above; the active whole-app Phase 3 revision entry records the new truth.

## Tests

Focused baseline run on 2026-09-02: 4 files, 33 tests passed:

```text
pnpm vitest run --project dom tests/dom/equipment-picker.test.tsx \
  tests/dom/onboarding-form.test.tsx tests/dom/preferences-screen.test.tsx \
  --project unit tests/unit/labels.test.ts
```

Those green tests do not clear the findings; picker tests currently require hidden rows and Settings has no post-save-edit assertion.

Required test changes:

- `equipment-picker.test.tsx`: full catalog and all non-empty legends visible before interaction; no `equipment-add-more`; commercial/home presets replace selection while all rows remain visible; manual toggles; Everything includes `Other`; second preset restores its exact sorted set after manual unchecks. Delete reveal/async/saved-bucket-only cases.
- `equipment-presets.test.ts`: remove only `bucketsOf` coverage; preserve migration/category/preset-union/sorted-selection tests.
- `onboarding-form.test.tsx`: choose Dumbbell directly without first pressing a preset; retain PUT payload shape.
- `preferences-screen.test.tsx`: current success case remains the order-normalization guard; add “Saved disappears after any scalar/equipment edit”; add deferred-PUT case proving an edit made while request A is pending survives A's success and does not show Saved.
- `preferences-schema.test.ts`: comparator treats reordered/duplicated equipment as equal, detects scalar/equipment differences, and returns false for invalid/partial values.
- `labels.test.ts`: add media tuple/map to exact-key coverage and assert labels are non-empty/not raw wire values.
- `exercise-detail.test.ts`: continue asserting repository kind `external_demo_url` so presentation work cannot mutate persistence semantics.
- New `tests/dom/exercise-detail.test.tsx`: linked and unlinked media render “External demonstration” (and never `external_demo_url`).

Validation order: focused unit/DOM tests → typecheck/lint → `pnpm verify` → integration. No migration or e2e contract changes, but perform one phone-width browser check on onboarding and Settings: all 39 choices visible through normal page scrolling, no nested equipment scrollbar, preset press does not jump/collapse the page, and the Save banner clears on edit.

## Risks

- **Longer mobile page:** intentional result of the user decision. Category legends and normal browser scrolling mitigate it; 39 buttons is a small fixed render set.
- **Nested scrollbar survives:** removing reveal logic alone is insufficient because `ChipField` still caps height. Guard via the explicit unconstrained prop and a phone-width check.
- **Shared-field regression:** removing the height cap globally would expand custom-exercise muscle lists. Default the new prop to current constrained behavior.
- **False dirty state from slug order:** raw arrays or `JSON.stringify` on unparsed form values can disagree after schema sorting. Compare parsed values.
- **Pending-write data loss:** resetting the form on success can overwrite edits made during the PUT. Store the response separately.
- **Misleading preset mode:** do not add `aria-pressed` to preset buttons; they are replacement actions, not lasting filters. Equipment chips retain `aria-pressed` and native keyboard focus.
- **Enum drift:** a second media tuple beside the schema would require another pin and can drift. Make the browser-safe tuple the input to `pgEnum`.
- **Sweep false confidence:** string-widened domain types defeat exhaustive label maps. Narrow `ExerciseMediaDetail.kind` and add presentation coverage.
- **Performance:** `groupByBucket` performs a few filters over 39 rows; memoization is unnecessary. Keeping all rows mounted also avoids layout churn on presets.

## Unresolved Questions

None. Copy, replacement semantics, visibility, scroll ownership, state comparison, and media labels are fully specified above.

Status: DONE
Summary: Verified all three causes and specified a minimal, race-safe implementation and test/doc reconciliation plan.
Concerns/Blockers: None; completed D6 records should remain immutable and be explicitly superseded by the new follow-up plan.
