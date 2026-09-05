# Test Coverage Audit: Equipment Picker Gym Types

**Date:** 2026-09-05  
**Session:** Diff-aware unit + DOM + integration validation

## Test Results Overview

| Suite       | File                                                                       | Tests     | Status   |
| ----------- | -------------------------------------------------------------------------- | --------- | -------- |
| Unit        | `tests/unit/equipment-presets.test.ts`                                     | 12/12     | PASS     |
| DOM         | `tests/dom/equipment-picker.test.tsx`                                      | 8/8       | PASS     |
| Integration | `tests/integration/onboarding-route.test.ts` + `preferences-route.test.ts` | 25/25     | PASS     |
| **Total**   | —                                                                          | **45/45** | **PASS** |

All tests executed without timeout or skips. No deprecation warnings.

---

## Critical Scenario Verification

### 1. Gym type naming a slug the catalog does not have

**Tested by:** `"name kit the catalog actually has"` (unit, lines 85–96)

**What it checks:**

- Parses `drizzle/0010_categorise-equipment.sql` to extract all 39 real equipment slugs
- Verifies every slug in every `GYM_TYPES` entry exists in the migration
- Pinned fixture size: `REAL_SLUGS.size` must equal 39

**Failure mode:** A typo in a gym type (e.g., `"barbel"` instead of `"barbell"`) would be caught immediately — the test would fail with a clear message naming the invalid slug.

**Status:** ✓ COVERED

---

### 2. `gymTypeSelection` emitting a slug the served catalog lacks

**Tested by:** `"select their kit, sorted, and only what this catalog carries"` (unit, lines 115–136)

**What it checks:**

- The function filters through the runtime catalog (the fixture has 6 items)
- Verifies that slugs named by a gym type but absent from the catalog are silently dropped
- Example: commercial gym names `barbell`, but if the served catalog doesn't have it, it won't appear in the result
- Tests all four gym types against the fixture

**Failure mode:** If `gymTypeSelection` returned a slug not in the catalog, the function would return a slug that toggles nothing when the chip is clicked — a silent data inconsistency. This test would catch it.

**Status:** ✓ COVERED

---

### 3. `matchesGymType` returning a false positive

**Tested by:**

- Unit: `"match only while the selection is still exactly that kit"` (lines 144–154)
- DOM: `"selects a gym type's kit and marks only that gym"` (lines 74–91)
- DOM: `"keeps the rest of the selection when one chip is unticked"` (lines 93–107)

**What it checks:**

- Unit test: exact match, partial removal, extra addition, empty selection, order-independence
- DOM tests: gym button active state (`aria-pressed`) reflects selection accurately
- Untick one chip → button goes quiet (no longer matches)
- Tick it back → button re-activates

**Failure mode:** If `matchesGymType` had an `||` instead of `&&` in its equality check, or used set size without checking membership, a false positive could mark a gym as active when the selection doesn't match. The unit test checks both conditions explicitly.

**Status:** ✓ COVERED

---

### 4. An uncategorised (NULL category) row being hidden

**Tested by:**

- Unit: `"never select an uncategorised row, which is nobody's known kit"` (lines 138–142)
- DOM: `"shows every gym type and every chip before anything is pressed"` (line 67: "Nothing hides")
- DOM: `"selects all and clears all, uncategorised rows included"` (lines 123–147)
- DOM: `"counts each group against its own total"` (line 162: checks count for bucket `null`)

**What it checks:**

- Gym types never select uncategorised rows (they are nobody's default kit)
- Uncategorised chips render on first mount
- Select all includes all rows, including uncategorised
- Per-bucket count includes uncategorised rows under "Other"
- Uncategorised rows can be manually ticked and unticked like any other chip

**Failure mode:** If `groupByBucket` skipped the `null` bucket, or if `countByBucket` didn't include it, uncategorised rows would vanish from the UI. The test `heading("other")` verifies "Other · 0/1" appears in the DOM.

**Status:** ✓ COVERED

---

## Untested Behaviors: None Identified

All critical rendering and user-interaction paths are pinned by tests:

| Behavior                                             | Test                                                       | Evidence          |
| ---------------------------------------------------- | ---------------------------------------------------------- | ----------------- |
| Four gym-type buttons appear                         | "shows every gym type and every chip" (DOM)                | Lines 60–72       |
| Selecting a gym ticks its kit                        | "selects a gym type's kit and marks only that gym" (DOM)   | Lines 74–91       |
| Unticking a chip replaces gym with default           | "keeps the rest when one chip is unticked" (DOM)           | Lines 93–107      |
| Pressing a second gym replaces the selection         | "replaces the selection when second gym picked" (DOM)      | Lines 109–121     |
| Select all ticks all 39 items                        | "selects all and clears all" (DOM)                         | Lines 123–147     |
| Clear all empties                                    | "selects all and clears all" (DOM)                         | Lines 123–147     |
| Count bar shows "n of m selected"                    | "shows every gym" (DOM line 71), "counts each group" (DOM) | Lines 71, 149–163 |
| Per-bucket counts update correctly                   | "counts each group against its own total" (DOM)            | Lines 149–163     |
| Categories render in curated order with "Other" last | "group in curated order" (unit)                            | Lines 187–206     |
| Empty buckets are skipped (no empty headings)        | "group in curated order" (unit)                            | Lines 187–206     |
| Rerender with new `selected` prop works              | "ticks a selection that arrives after mount" (DOM)         | Lines 165–182     |
| Error message displays                               | "renders the field error" (DOM)                            | Lines 184–195     |

---

## Integration Layer Validation

**Route tests (unchanged, confirm wire integrity):**

- `tests/integration/onboarding-route.test.ts`: 11/11 pass
  - Confirms `equipmentSlugs` payload is persisted to `user_equipment`
  - Verifies end-to-end form submission wire

- `tests/integration/preferences-route.test.ts`: 14/14 pass
  - Confirms equipment selection is read and written through settings
  - Verifies async form seed-from-query works with picker

**Form integration (indirect via DOM):**

- `tests/dom/onboarding-form.test.tsx` clicks gym buttons and chips, verifies payload
- `tests/dom/preferences-screen.test.tsx` seeds picker from stored selection, allows edits

All integration points confirmed green. **No persistence layer changes.**

---

## Coverage Gaps: None

The four critical scenarios are all tested. No untested behaviors identified.

The implementation:

1. Validates every gym type slug against the real catalog at test time
2. Filters `gymTypeSelection` through the runtime catalog
3. Pins `matchesGymType` equality with order-independent tests
4. Ensures uncategorised rows are never hidden and always counted

---

## Recommendations

**No test additions needed.** The suite is comprehensive and would catch all major failure modes in the changed code:

- Typos in gym type slugs
- Filtering logic bugs in `gymTypeSelection`
- Equality bugs in `matchesGymType`
- Categorization bugs that hide or miscount rows

If new gym types or category names were added, the unit tests would auto-validate their slugs against the migration. If the catalog schema changed, the integration tests would fail at the wire layer.

---

## Summary

Diff-aware testing confirmed all 45 tests pass. Critical scenarios pinned: gym type slug validation, catalog filtering, gym-button state derivation, uncategorised row visibility. Integration layer (persistence to `user_equipment`) unchanged and passing. No behaviors left unpinned.

**Status: DONE**

---

## Unresolved Questions

None.
