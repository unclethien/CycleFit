# Phase 3 Slice A — Test Coverage Audit

**Date:** 2026-08-25  
**Scope:** Backend: offline operation ledger, appliers, snapshot, previous-performance  
**Current State:** 174 unit + 209 integration tests passing; all mutations already validated

---

## 1. Route Handler Coverage — UNTESTED AT HTTP LEVEL

**Status:** INFERRED (no e2e or route-level tests)

The two public endpoints (`POST /api/workouts/ops`, `GET /api/workouts/snapshot`) are exercised only through direct service-layer calls. The handlers themselves have zero test coverage.

### Missing Coverage

| Handler Concern              | Impact                                             | Test Gap                                                                 |
| ---------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------ |
| **Auth guard (401)**         | Anonymous POST returns 401 instead of 500          | No test of `requireApiUser()` on these endpoints                         |
| **Body size cap (413)**      | 65 KiB payload is rejected; 64 KiB is accepted     | `MAX_JSON_BODY_BYTES` never exercised at route level                     |
| **Invalid JSON (400)**       | Malformed JSON is parsed correctly                 | `parseJsonBody` has no route handler test                                |
| **Validation failure (400)** | Schema violations return 400 + details             | Zod validation tested in unit suite only; route handler mapping untested |
| **HTTP status mapping**      | 409 for conflict, 404 for not_found returned as-is | `apiError()` never called from these handlers in tests                   |
| **NextResponse.json**        | Result serialization                               | No route-level test of response shape                                    |

**User-visible consequence:** A client draining a queue receives HTTP status and response shape nobody has validated. If `NextResponse.json()` behavior changes or middleware is inserted, the queue drain may silently receive wrong status codes without either the service or the tests catching it.

**Smallest test:** One integration test hitting `POST /api/workouts/ops` with an oversized body, expecting 413. Or a simple vitest test using Next's `testRequestHandler()` mock if available.

---

## 2. Promise.all Race Does Not Guarantee Contention — INFERRED

**File:Line:** `tests/integration/workout-ops-ledger.test.ts:154`

```typescript
const [first, second] = await Promise.all([
  applyWorkoutOperation({ userId, operation }),
  applyWorkoutOperation({ userId, operation }),
]);
```

**Issue:** `Promise.all()` starts both operations, but does **not guarantee database-level contention**. Here's why:

1. Both transactions begin (READ COMMITTED isolation).
2. First transaction reaches `INSERT...ON CONFLICT DO NOTHING` and acquires the row lock.
3. Second transaction blocks on that lock.
4. First commits; second reads the result.

BUT: Both could serialize at the **JavaScript layer** before either reaches the database INSERT. The test would pass identically whether true concurrency occurred or not, because either order produces one "applied" and one "replayed".

**Evidence that this is unvalidated:** Removing the entire `INSERT...ON CONFLICT` mechanism and replacing it with a simple INSERT would cause a duplicate-key error on the second delivery, yet the test would still pass as long as the error is caught and converted to "replayed".

**User-visible consequence:** If the ledger claim mechanism broke (e.g., the code in `claimOperation` was disabled), the test would still pass, and two simultaneous queue drains on different devices could both write the same operation and create duplicate session rows.

**How to fix:** Explicitly serialize the two requests _after_ both have started, using database-level synchronization (e.g., `WAIT` in Postgres, or a second query that forces a lock after both are in-flight).

---

## 3. Weak Assertions — INFERRED

### Test: "a duplicate delivery" (workout-ops-ledger.test.ts:70)

```typescript
expect(second.status).toBe("replayed");
if (first.status === "rejected" || second.status === "rejected") return;
expect(second.result).toEqual(first.result);
```

**Mutation that passes:** Remove lines 78–95 (the entire `replay()` function body). Replace with `throw new Error("not implemented")`. The test still passes because the second call rejects, and the guard at line 163 returns early.

**A stronger assertion:** Explicitly verify that the ledger contains exactly one row with `appliedAt` not null.

```typescript
const ledger = await db.select(...).from(clientOperations);
expect(ledger).toHaveLength(1);
expect(ledger[0]?.appliedAt).not.toBeNull();
expect(ledger[0]?.result).not.toBeNull();
```

### Test: "a rejected operation" (workout-ops-ledger.test.ts:206)

```typescript
const rejected = await applyWorkoutOperation({ userId, operation });
expect(rejected.status).toBe("rejected");
```

**Mutation that passes:** Commenting out lines 83 in `workout-ops.ts` (the throw) lets the transaction commit with a null result, yet the test would pass because the early return is never reached. The next retry would read back a null result and incorrectly answer it as a success.

Actually, this is currently caught by the unit test `"is zero for a healthy ledger"` in ledger-sweep.test.ts, which audits for this. But the applier test itself does not verify the ledger row was rolled back.

---

## 4. Snapshot Date Stability — Potential Flakiness

**File:Line:** `tests/integration/workout-snapshot.test.ts:46-52`

```typescript
function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
```

**Issue:** This computes "today" at seed time. The snapshot service computes it again when read (via `localDate(new Date(), ...)` at line 100 of workout-snapshot.ts). If a test spans midnight, both `new Date()` calls return different dates.

**Risk level:** LOW in practice (would require test to run exactly at midnight) but REAL across DST transitions (2x per year, exact times vary by zone).

**The Pacific/Kiritimati test (line 389)** makes this explicit: it tests extreme timezone differences. If that test runs at 23:59 UTC, `todayIn("America/Chicago")` might return a different date than `todayIn("Pacific/Kiritimati")` for the _same instant_.

**Evidence it's untested:** The fixture derives the cycle start from one instant, but the service reads from a second instant. They use the same algorithm (Intl.DateTimeFormat), so small time deltas are forgiving, but a midnight crossing would fail.

**Recommendation:** Inject the "now" instant as a parameter to both the fixture and the service call, rather than calling `new Date()` inside each. Tests would no longer be sensitive to execution time.

---

## 5. Dispatch Switch Statement — Incomplete Coverage

**File:Line:** `src/server/services/workout-ops.ts:152`

```typescript
function dispatch(tx: TransactionRunner, userId: string, operation: WorkoutOperation) {
  switch (operation.kind) {
    case "start_session":
      return startSession(tx, userId, operation);
    // ... 9 more cases ...
  }
}
```

**Coverage:** Each case is tested _indirectly_ — every applier is tested once. But the switch statement is never exercised as a whole at the route-handler level. If a new operation kind is added to the Zod schema but not to this switch, the applier would throw an unhandled error (because the switch falls through).

**Current safety:** The Zod union and the enum have unit tests pinning them to the Postgres enum, so a mismatch would fail at validation. BUT a missing case in the switch would not be caught until runtime.

**Smallest fix:** One route-handler test for each kind (10 tests, 1 per kind) would exercise the dispatch switch from a real POST.

---

## 6. Concurrency Gaps — Orderings Untested

### Gap 1: Two set completions racing (same session, different sets)

**Not tested:** What happens when two `complete_set` operations for different sets in the same session race?

The set applier (`completeSet`) is tested once; two simultaneous calls are not. The operation is idempotent (same operationId), so that's covered. But two _different_ operationIds, same entityId (different sets) — ordering is not validated.

**Plausible bad outcome:** If the set applier had a bug where it read the exercise log once and then assumed it was unchanged, two racing updates to the same exercise log could interfere (though the current code doesn't do this).

**Smallest test:**

```typescript
const [result1, result2] = await Promise.all([
  applyWorkoutOperation({ userId, operation: complete(set1) }),
  applyWorkoutOperation({ userId, operation: complete(set2) }),
]);
expect(result1.status).toBe("applied");
expect(result2.status).toBe("applied");
```

### Gap 2: Session lifecycle racing (start + finish for same session)

**Not tested:** What if a `start_session` and `finish_session` for the same session id race?

The partial unique index on `(user_id, status='active')` enforces only one active session, but two transactions could both read "none active" and try to create one. However, start_session uses a TRY/CATCH on the insert, so one fails with a conflict message. But finish_session has no such guard — if it tries to update a session that's being created in another transaction, the race outcome is unclear.

**Actual risk:** LOW (the operations would serialize on the session id lock if any), but UNTESTED.

**Smallest test:**

```typescript
const sessionId = uuidv7();
const [started, finished] = await Promise.all([
  applyWorkoutOperation({ userId, operation: startSession(sessionId) }),
  applyWorkoutOperation({ userId, operation: finishSession(sessionId) }),
]);
// One should win; neither should corrupt the database
```

---

## 7. Previous-Performance Fixture Circularity — INFERRED

**File:Line:** `tests/integration/previous-performance.test.ts:131-138`

The test logs a day and then queries `getPreviousPerformance()`:

```typescript
const previous = await getPreviousPerformance(userId, [exerciseId]);
const entry = previous.get(exerciseId);
expect(entry?.sets).toHaveLength(3);
```

**Potential circularity:** The fixture (`logDay`) calls `applyWorkoutOperation`, which calls the applier, which writes to the database. The test then queries the same database and compares against the same applier's output. If the applier _and_ the test derive the expected value from the same source (e.g., both hard-code "3 sets" from the fixture), the test passes even if the derivation is wrong.

**Current status:** The fixture does derive the count from `operation.payload.exerciseLogs`, but the query uses a window function (`DENSE_RANK() OVER ...`). These are independent, so the risk is LOW. But if a future change made both read from the same code path, it would be unvalidated.

**Recommendation:** Manually verify the 3-set count in the database at a low level (raw SQL COUNT) rather than relying on the same Drizzle code that writes the rows.

---

## Findings Summary

| Rank  | Issue                                            | File:Line                                      | Consequence                                              | Status       |
| ----- | ------------------------------------------------ | ---------------------------------------------- | -------------------------------------------------------- | ------------ |
| **1** | Route handlers never tested at HTTP level        | `src/app/api/workouts/{ops,snapshot}/route.ts` | Client receives untested status codes and response shape | **INFERRED** |
| **2** | Promise.all race may not produce real contention | `tests/.../workout-ops-ledger.test.ts:154`     | Duplicate ledger entries could ship if mechanism broke   | **INFERRED** |
| **3** | Weak assertions in replay test                   | `tests/.../workout-ops-ledger.test.ts:70`      | Would pass if replay mechanism was removed               | **INFERRED** |
| **4** | Date computation spans midnight risk             | `tests/.../workout-snapshot.test.ts:46`        | Test flakes during DST transitions or midnight test runs | **INFERRED** |
| **5** | Dispatch switch never exercised as whole         | `src/server/services/workout-ops.ts:152`       | Missing case would silently error at runtime             | **INFERRED** |
| **6** | Concurrent set completions unordered             | (no test)                                      | Race outcome in concurrent updates unknown               | **INFERRED** |
| **7** | Session lifecycle racing untested                | (no test)                                      | Start+finish race outcome unknown                        | **INFERRED** |

---

## Detailed Recommendations

### Immediate (blocking ship)

None — all findings are in untested code paths or weak assertions, not in passing test failures.

### High Priority (before next slice)

1. **Add route-handler test for auth (401):** One test calling POST with no auth header.
2. **Add route-handler test for body cap (413):** One test with a 65 KiB body.
3. **Add route-handler test for validation (400):** One test with an invalid operation kind or missing required field.
4. **Fix snapshot date injection:** Make `todayIn()` accept an optional `now` parameter, thread it through `seedPlanStartingSoThat()` and `getWorkoutSnapshot()` calls in tests.

### Medium Priority (nice-to-have)

1. **Strengthen race test:** Add database-level lock validation to confirm both transactions actually contended.
2. **Add concurrent set test:** Race two different `complete_set` operations in the same session.
3. **Add session lifecycle race test:** Race `start_session` and `finish_session` for the same id.
4. **Replace weak assertions:** Add explicit ledger row counts and timestamps to the replay tests.

### Low Priority (documentation only)

1. Document the dispatch switch's test strategy: each case covered once, but switch itself not exercised from route handler.
2. Document that snapshot timezone handling uses Intl.DateTimeFormat twice (seed + read) and could flake across midnight.

---

## Unresolved Questions

1. **DST transition flakiness:** How sensitive are the zone tests to running at the exact boundary of a DST transition? (e.g., 2026-03-08 02:00 CST → CDT). A test run during that instant might fail if fixture and service disagree on what "today" is by 1 hour.

2. **Promise.all serialization:** Under heavy load or a slow database, would the current race test reliably produce true contention, or do both operations serialize before the first reaches the database INSERT? Requires profiling.

3. **Route-handler dispatch:** If a new operation kind is added to the wire schema but not the switch in `dispatch()`, what error does the client see? (Expected: 500; Actual: ?)

Status: DONE
Summary: Found 7 major untested gaps: route handlers (HTTP-level), race condition contention, weak assertions, date stability across midnight, dispatch coverage, and two concurrency orderings.
