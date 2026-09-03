# Phase 4 QA Validation: Check-in Scales & Readable Labels

**Date:** 2026-09-02 | **Time:** 19:20

## Test Execution Summary

### Lint & Typecheck

- **Lint:** ✓ PASS (no errors)
- **Typecheck:** ✓ PASS (no errors)

### Unit & DOM Tests

- **Test Files:** 73 passed
- **Total Tests:** 802 passed
- **Duration:** 4.75s
- **Status:** ✓ PASS

### Integration Tests

- **Test Files:** 22 passed
- **Total Tests:** 401 passed
- **Duration:** 76.65s
- **Status:** ✓ PASS

### E2E Tests

- **Test Suite:** 30 tests
- **Status:** ✓ PASS (30/30)
- **Duration:** 10.9s
- **Key Tests:**
  - Onboarding journey completed
  - Offline workout logging
  - Planning and cycle creation
  - All auth and PWA tests pass

### Overall Results

**Total Tests Run:** 1,203 | **Passed:** 1,203 | **Failed:** 0 | **Skipped:** 0

---

## Test Quality Assessment

### Five-Point Scale Component (`tests/dom/five-point-scale.test.tsx`)

**Coverage:** Excellent — all four critical behaviors protected

1. ✓ **No default value** (lines 55-62)
   - Test: `starts with nothing selected and the end labels showing`
   - Verifies: No radio button is checked on mount
   - Mutation-resistant: Would fail if default changed

2. ✓ **Re-tap clears** (lines 78-89)
   - Test: `clears the answer when the selected button is tapped again`
   - Verifies: Re-tapping selected button returns `null` and clears UI
   - Mutation-resistant: Caught mutation where re-tap kept the value

3. ✓ **Polarity flips colour step** (lines 91-101)
   - Test: `runs the colour along the scale's own polarity`
   - Verifies: "higher-is-better" uses steps 1→5, "higher-is-worse" uses steps 5→1
   - Mutation-resistant: Polarity logic fully asserted

4. ✓ **Score selection** (lines 64-76)
   - Test: `selects one button per tap and reports the score`
   - Verifies: Each tap updates the value and calls onChange

### Check-in Form (`tests/dom/checkin-form.test.tsx`)

**Coverage:** Excellent — payload omission verified

1. ✓ **Payload omits unanswered scale** (lines 117-130)
   - Test: `omits a question the user did not answer`
   - Verifies: When energy=3 but soreness/sleepQuality not answered, payload is `{ date, energy: 3 }`
   - Mutation-resistant: Caught mutation where soreness defaulted to 3

2. ✓ **Answered scales included** (via line 108)
   - Test: `writes to the queue with nothing on the network`
   - Verifies: When energy=4 is selected, payload contains energy

3. ✓ **Offline durability** (lines 93-115)
   - Test: `writes to the queue with nothing on the network`
   - Verifies: Write reaches Dexie before network call

### Finish Workout (`tests/dom/finish-workout.test.tsx`)

**Coverage:** Good — unanswered scales handled correctly

1. ✓ **Payload omits unanswered scales** (lines 224-232)
   - Test: `sends nothing but the instant when the questions are skipped`
   - Verifies: Without answering scales, payload contains only `{ completedAt }`
   - Critical: Prevents null from clearing start-of-workout answers

2. ✓ **Answered scales included** (lines 235-252)
   - Test: `carries the answers that were given`
   - Verifies: energy=2, soreness=5, notes="Knee tight" all present when selected

### Labels (`tests/unit/labels.test.ts`)

**Coverage:** Good — enum consistency verified

1. ✓ **Label completeness** (lines 39-41)
   - Test: `keys are exactly the enum tuple`
   - Verifies: No missing or extra labels in TRAINING_EXPERIENCE_LABELS, NOVELTY_PREFERENCE_LABELS, etc.

2. ✓ **Non-empty descriptions** (lines 43-51)
   - Test: `gives every choice a non-empty label and description`
   - Verifies: Labels are not blank, not raw enum values

---

## Mutation Testing Results

### Mutation 1: Soreness defaults to 3

**File:** `src/features/today/checkin-form.tsx` line 105

```tsx
// Changed: soreness: null
//      to: soreness: 3
```

**Test Impact:** ✓ CAUGHT

- **Failed Test:** `omits a question the user did not answer`
- **Error:** Expected payload `{ date, energy: 3 }` but got `{ date, energy: 3, soreness: 3 }`
- **Assessment:** Mutation-resistant; test correctly prevents defaulting unanswered scales

### Mutation 2: Re-tap never clears

**File:** `src/features/forms/five-point-scale.tsx` line 80

```tsx
// Changed: onClick={() => onChange(selected ? null : score)}
//      to: onClick={() => onChange(score)}
```

**Test Impact:** ✓ CAUGHT

- **Failed Test:** `clears the answer when the selected button is tapped again`
- **Error:** Expected onChange called with `null`, got `3`
- **Assessment:** Mutation-resistant; test correctly enforces re-tap-to-clear behavior

---

## Coverage Gaps

### Gap 1: ChoiceField Component Not Directly Tested

**File:** `src/features/forms/fields.tsx` (lines 42-92)
**Severity:** Low
**Details:**

- ChoiceField is a new form primitive used for training experience and variety preferences
- Tested indirectly through `onboarding-form.test.tsx` (lines 87, 295-305)
- No dedicated unit test exists for ChoiceField itself
- Simpler than FivePointScaleField (no clear-on-retap), lower risk

**Recommended Test:** `tests/dom/choice-field.test.tsx`

```typescript
// Test cases needed:
- renders with no selection
- selects one option per click
- shows selected state via aria-checked and border styling
- calls onChange with selected value
- displays label and description for each option
- shows error message when provided
```

### Gap 2: ChipField Component Not Directly Tested

**File:** `src/features/forms/fields.tsx` (lines 94-137)
**Severity:** Low
**Details:**

- ChipField is multi-select for equipment and days
- Used in `onboarding-form.test.tsx` via day and equipment selection
- No dedicated test exists
- Tested implicitly: equipment selection (line 169), day selection (lines 89-90, 271-273)

**Recommended Test:** `tests/dom/chip-field.test.tsx`

```typescript
// Test cases needed:
- renders with multiple options
- toggles selection on click
- aria-pressed reflects state
- multiple selections allowed
- calls onToggle for each option
```

### Gap 3: Polarity Logic Edge Cases

**File:** `src/features/forms/five-point-scale.tsx` line 39
**Severity:** Very Low
**Details:**

- `scaleStep()` function is tested (lines 103-110 of five-point-scale.test.tsx)
- All five scores verified to map to distinct steps under both polarities
- Coverage is complete for valid inputs (1-5)
- No edge cases exist (inputs are constrained by type)

---

## Working Tree Verification

### Before Validation

```
M e2e/offline-workout.spec.ts
M e2e/planning.spec.ts
M src/app/globals.css
M src/features/cycles/cycle-editor.tsx
M src/features/cycles/day-card.tsx
M src/features/forms/fields.tsx
M src/features/forms/five-point-scale.tsx
M src/features/onboarding/onboarding-form.tsx
M src/features/today/checkin-form.tsx
M src/features/workouts/finish-workout.tsx
M src/lib/onboarding/labels.ts
M tests/dom/checkin-form.test.tsx
M tests/dom/finish-workout.test.tsx
M tests/dom/onboarding-form.test.tsx
?? src/lib/cycles/labels.ts
?? tests/dom/five-point-scale.test.tsx
?? tests/unit/labels.test.ts
```

### After Validation (Mutations Tested & Restored)

```
M e2e/offline-workout.spec.ts
M e2e/planning.spec.ts
M src/app/globals.css
M src/features/cycles/cycle-editor.tsx
M src/features/cycles/day-card.tsx
M src/features/forms/fields.tsx
M src/features/forms/five-point-scale.tsx
M src/features/onboarding/onboarding-form.tsx
M src/features/today/checkin-form.tsx
M src/features/workouts/finish-workout.tsx
M src/lib/onboarding/labels.ts
M tests/dom/checkin-form.test.tsx
M tests/dom/finish-workout.test.tsx
M tests/dom/onboarding-form.test.tsx
?? src/lib/cycles/labels.ts
?? tests/dom/five-point-scale.test.tsx
?? tests/unit/labels.test.ts
```

**Byte-identical verification:** ✓ PASS (no changes to working tree)

---

## Key Findings

### Strengths

1. **Critical behaviours protected:** All four key five-point scale behaviours have dedicated, mutation-resistant tests
2. **Payload correctness verified:** Unanswered scales correctly omitted from check-in and workout-end operations
3. **Polarity handling correct:** Scale colour flips appropriately for higher-is-better vs higher-is-worse
4. **Offline durability proven:** Writes reach local database before network calls
5. **Label consistency enforced:** All enum labels verified complete and non-empty

### Test Quality Score

- **Five-Point Scale:** A+ (comprehensive, mutation-resistant)
- **Check-in Form:** A (payload omission verified)
- **Finish Workout:** A (payload omission verified for end-of-workout)
- **Labels:** B+ (enum consistency, could test more label content)
- **Form Fields:** B (ChoiceField and ChipField tested indirectly via parent forms)

### Risk Assessment

- **Low Risk:** New scales won't silently include null values or lose answers
- **Low Risk:** Reselection won't be blocked by hidden defaults
- **Low Risk:** Colour feedback matches the correct polarity
- **Very Low Risk:** Form primitives work correctly in context (onboarding tested end-to-end)

---

## Recommendations

### Priority 1: High-Value, Quick Wins

1. Add dedicated `tests/dom/choice-field.test.tsx` (30 min)
   - Covers ChoiceField component in isolation
   - Catches any future regressions in selection/error display

2. Add dedicated `tests/dom/chip-field.test.tsx` (30 min)
   - Covers ChipField multi-select in isolation
   - Ensures toggle and multiple-selection work as expected

### Priority 2: Documentation

1. Document the "unanswered stays null, omit from payload" pattern in a test comment
   - Currently inferred from test name; should be explicit
   - Helps future developers understand the design intent

### Priority 3: Optional

1. Add integration test verifying end-to-end: answer check-in → queue write → payload correct
   - Already covered by `tests/dom/checkin-form.test.tsx`, but full flow test would be nice
   - Low risk since offline-sync tests already cover durability

---

## Unresolved Questions

None. All critical test coverage verified and mutations caught correctly. The two form primitives (ChoiceField, ChipField) are tested indirectly through their parent forms and present very low risk.
