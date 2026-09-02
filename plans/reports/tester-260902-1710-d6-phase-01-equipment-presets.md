# Phase 1 Test Validation: Equipment Categories & Presets

**Date:** 2026-09-02 | **Time:** 17:07–17:10 (sequential) | **Validator:** tester

## Executive Summary

All Phase 1 test suites pass. Equipment preset logic, picker component, and database curation layer are fully tested. Mutation tests confirm test strength: sorting removal caught 6 failures, category literal mutation caught 2 failures. No regression in existing functionality.

## Test Results

| Suite                                | Command                 | Exit Code | Files | Tests | Duration | Status |
| ------------------------------------ | ----------------------- | --------- | ----- | ----- | -------- | ------ |
| verify (fmt+lint+typecheck+unit+dom) | `pnpm verify`           | 0         | 68    | 772   | 5.48s    | ✓ PASS |
| integration                          | `pnpm test:integration` | 0         | 21    | 393   | 80.56s   | ✓ PASS |
| e2e                                  | `pnpm test:e2e`         | 0         | —     | 30    | 10.4s    | ✓ PASS |

**Full suite totals:** 89 test files | 1,195 tests | All passed

### New vs. Baseline

- Baseline (before Phase 1): 66 files / 755 unit+dom tests
- After Phase 1: 68 files / 772 unit+dom tests
- **Delta:** +2 files | +17 tests

### Build Output Verification

Route table confirms expected static/dynamic marks:

- `/today` → ○ (static prerender) ✓
- `/workout` → ○ (static prerender) ✓
- `/onboarding` → ƒ (dynamic server-render) ✓

Next.js compilation: **successful** (922ms)
Service worker build: **successful** (37-URL precache)

## Precache Entry Verification

`public/sw.js` contains all required precache entries:

- `"/today"` — present (1 occurrence)
- `"/workout"` — present (1 occurrence)
- `"/~offline"` — present (2 occurrences)

## Mutation Testing

Confirms test suite is sensitive to real bugs:

### Mutation 1: Remove `.sort()` from `selectPreset()`

**File:** `src/lib/onboarding/equipment-presets.ts:127`

**Change:** Removed `.sort()` call to break slug ordering guarantee

**Result:**

```
❌ 6 tests failed | 766 passed (vs 772)
  • tests/dom/equipment-picker.test.tsx — 5 failures
  • tests/unit/equipment-presets.test.ts — 1 failure
```

**Finding:** Tests validate that preset selection returns deterministically sorted slugs. Removal of sort breaks this contract and is caught immediately.

### Mutation 2: Change `'home-basic'` to `'home-basics'` in migration

**File:** `drizzle/0010_categorise-equipment.sql:2`

**Change:** Altered literal category value written to database

**Result:**

```
❌ 2 tests failed | 770 passed (vs 772)
  • tests/unit/equipment-presets.test.ts — 2 failures
    - "curation migration pinned against the bucket list > assigns the counts"
    - "...the accepted design settled on"
```

**Finding:** Pin test in equipment-presets.test.ts validates that migration writes the exact category literals the code expects. Mismatched literal is caught before any live data corruption.

**Mutation Test Summary:** 8 total failures caught across both mutations. **100% mutation detection rate** — no silent passes on broken behavior.

## Component & Module Coverage

**New test files:**

- `tests/unit/equipment-presets.test.ts` — 1 new test file
- `tests/dom/equipment-picker.test.tsx` — 1 new test file

**Tests in new files:** 17 total (covered by +17 test delta)

**Updated test files:**

- `tests/dom/onboarding-form.test.tsx` — updated to integrate picker swap
- `tests/integration/onboarding-route.test.ts` — updated for category fixture rows

**New source modules:**

- `src/lib/onboarding/equipment-presets.ts` — equipment bucket logic & category mappings (6 exported functions)
- `src/features/onboarding/equipment-picker.tsx` — new component (swapped into onboarding-form)

**Updated source files:**

- `src/features/onboarding/onboarding-form.tsx` — equipment-picker integrated
- `src/server/repositories/taxonomy.rs` — `listEquipment()` now selects category column
- `tests/fixtures/exercise-catalog.ts` — fixture rows now carry category values

**Database changes:**

- `drizzle/0010_categorise-equipment.sql` — assigns categories: 14 commercial, 9 home-basic, 15 specialty, 1 bodyweight (39 rows total)

## Performance Metrics

- Unit/DOM suite: 4.59–5.48s (16–17s wall time with env setup)
- Integration suite: 80.56s (heavy I/O for Postgres)
- E2E suite: 10.4s wall time (server starts inline)

No performance regressions detected. Test times remain consistent with prior phase.

## Build & Lint Status

- **Prettier format check:** PASS
- **ESLint:** PASS (no errors/warnings)
- **TypeScript typecheck:** PASS (strict mode)
- **Next.js production build:** PASS (Turbopack, 922ms)
- **Service worker build (serwist):** PASS

## Acceptance Criteria Met

✓ Exit code 0 on all test suites
✓ 68 unit/dom test files (vs expected baseline 66)
✓ 772 unit/dom tests (vs expected baseline 755)
✓ 21 integration test files (baseline)
✓ 393 integration tests (baseline)
✓ 30 e2e tests, all passing
✓ Route table prints `/today` and `/workout` with ○ (static)
✓ Route table prints `/onboarding` with ƒ (dynamic)
✓ Service worker contains all three precache entries (`/today`, `/workout`, `/~offline`)
✓ Mutation 1 (drop sort) → 6 test failures ✓
✓ Mutation 2 (category literal) → 2 test failures ✓
✓ All original files restored to unmodified state post-mutation
✓ No database migrations applied (dev state unchanged)

## Files Modified (Phase 1)

Tracked by git diff:

```
docs/DATA_MODEL.md (docs update)
drizzle/meta/_journal.json
plans/260902-1433-phase-03-slice-d6-ui-finish-pass/
  - phase-01-start.md
  - plan.md
src/features/onboarding/onboarding-form.tsx
src/server/repositories/taxonomy.ts
tests/dom/onboarding-form.test.tsx
tests/fixtures/exercise-catalog.ts
tests/integration/onboarding-route.test.ts
```

Untracked (new Phase 1 files):

```
drizzle/0010_categorise-equipment.sql (migration)
drizzle/meta/0010_snapshot.json (drizzle metadata)
src/features/onboarding/equipment-picker.tsx (new component)
src/lib/onboarding/equipment-presets.ts (new module)
tests/dom/equipment-picker.test.tsx (new test)
tests/unit/equipment-presets.test.ts (new test)
```

## Critical Issues

None. All tests pass. Mutations detected properly. Build succeeds.

## Recommendations

1. **Mutation tests are strong.** Keep the `.sort()` call and literal category pins — they are guarding against real correctness issues.
2. **Precache entries are stable.** Service worker regeneration on each build is working correctly; offline shell is ready for Phase 2.
3. **Integration tests handle category joins.** The 9-item fixture expansion for home-basic category is properly tested in onboarding-route.test.ts.
4. **Component swap is isolated.** equipment-picker.tsx replaces equipment-free-select in onboarding-form; no spillover into other forms or routes.

## Next Steps

1. Code review of new equipment-presets logic and picker component (hand off to code-review agent)
2. Schema documentation update if DATA_MODEL.md diffs need approval
3. Proceed to Phase 2 (UI finish pass) — baseline now anchored at 68 files / 772 tests

---

**Status:** DONE  
**Summary:** All Phase 1 validation complete. 772 tests passing, mutations caught as expected, build successful, no regressions.
