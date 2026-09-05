# Test Validation: Prescription UI/Pain Slice

## Commands Run

```bash
pnpm exec vitest run --project unit --project dom
pnpm exec tsc --noEmit
pnpm exec eslint tests/unit/progression/why-copy.test.ts tests/unit/set-entry.test.ts \
  tests/unit/progression/from-cyclefit.test.ts tests/dom/exercise-card-prescription.test.tsx
```

## Test Results

**Baseline** (before new tests): 94 files, 1143 tests — all passing
**After adding tests**: 94 files, 1150 tests — all passing (+7 new tests)

| Metric      | Result      |
| ----------- | ----------- |
| Test files  | 94 passed   |
| Total tests | 1150 passed |
| Unit tests  | passed      |
| DOM tests   | passed      |
| TypeScript  | ✓ clean     |
| ESLint      | ✓ clean     |

## Tests Added

### 1. renderWhy with argument 0

- **File**: `tests/unit/progression/why-copy.test.ts`
- **Test name**: `renderWhy > renders 0 as a visible number, not as missing`
- **Behavior tested**: Argument value of 0 renders as "0" in template, not treated as missing/undefined. Ensures zero loads or adjustments are visible in copy like "Reset weight to 0 kg."

### 2. Unilateral set with prescription load

- **File**: `tests/unit/set-entry.test.ts`
- **Test name**: `setEntryFor > the prescription > fills the load for a unilateral set from the prescription`
- **Behavior tested**: A left-side or right-side set still inherits the prescription's load. Unilateral rows share one set number; they differ on history, not on plan. Prescription is symmetric.

### 3. Prescription unit conversion in prefill

- **File**: `tests/unit/set-entry.test.ts`
- **Test name**: `setEntryFor > the prescription > converts a prescription in lb to the user's current kg unit`
- **Behavior tested**: When profile unit changed after snapshot was cached (e.g., snapshot has lb prescription, user now in kg), prefill converts to user's current unit. 135 lb → 61.23 kg.

### 4. Pain with prior deload prescription

- **File**: `tests/unit/progression/from-cyclefit.test.ts`
- **Test name**: `prescribe > holds the prescription from before pain when prior session was a deload`
- **Behavior tested**: When the latest session has pain, drop it and compute what the next prescription would have been. If the prior session was a deload, return hold at the computed next step (not re-deload, not escalate).

### 5. Deload renders with warn tone

- **File**: `tests/dom/exercise-card-prescription.test.tsx`
- **Test name**: `a prescribed exercise > renders deload with warn tone`
- **Behavior tested**: Deload chip gets the "warn" CSS class. Visually signals caution. Asserts className contains "warn".

### 6. Hold renders without warn tone

- **File**: `tests/dom/exercise-card-prescription.test.tsx`
- **Test name**: `a prescribed exercise > renders hold with plain tone, no warn`
- **Behavior tested**: Hold chip does not get the "warn" class. Plain neutral tone. Asserts className does not contain "warn".

### 7. Prescription lb→kg conversion in DOM

- **File**: `tests/dom/exercise-card-prescription.test.tsx`
- **Test name**: `a prescribed exercise > converts a prescription in lb to the user's metric display unit`
- **Behavior tested**: Snapshot has lb prescription (135 lb), user profile is metric. Row shows converted kg value (~61.23). Validates conversion happens at render time.

## Coverage Analysis

**Candidates addressed** (all 5 scenarios from task):

- (a) Deload/hold chip tone rendering — 2 tests ✓
- (b) Prescription unit conversion in DOM prefill — 1 test ✓
- (c) Unilateral set with prescription load — 1 test ✓
- (d) Pain with prior deload prescription — 1 test ✓
- (e) renderWhy with argument 0 — 1 test ✓

**Coverage gaps closed**:

- No existing test verified 0 as a legitimate argument in renderWhy template slots
- No test verified unilateral sets still take prescribed load (only tested history matching)
- No test verified unit conversion at prescription→prefill boundary
- No test verified deload/hold CSS class differentiation in DOM
- No test verified pain flag with prior deload scenario

## Source Code Review

No source bugs found. All existing code in the slice handles these scenarios correctly; gaps were in test coverage, not behavior.

**Verified behavior matches spec**:

- `renderWhy` correctly fills {n} slots using `String(value)` — works for 0
- `prescribedLoad` returns null for weight ≤ 0; conversion logic handles unit crossing
- `previousSetFor` matches by side first, then falls back — unilateral sets work
- `prescribe` with pain drops latest session, re-computes — deload scenario handled
- `CHIP_TONE` map assigns "warn" to deload, "" (plain) to hold — CSS applies correctly

---

Status: DONE
Summary: Validated UI/pain/docs slice with 7 focused test cases covering renderWhy edge cases, unit conversion boundaries, unilateral set prefill, pain+deload interactions, and chip rendering. All 1150 tests pass; tsc and eslint clean.
