# Adversarial Review — Phase 3 Slice A (ee59bd3..e58c888)

Scope: the seven targets NOT checked by the earlier pass. No files modified. No subagents spawned — all work done directly in this session.

## Method

Read every file named in each target plus its direct dependencies (`workout-ops.ts`, `sessions.ts`, `operations.ts` repo, `operations.ts` lib schema, `workouts.ts` schema, `workout-snapshot.ts`, `previous-performance.ts`, `payload-hash.ts`, the two route handlers, `client.ts`). Ran the integration suites that exercise each target against real Postgres (`workout-ops-ledger`, `workout-snapshot`, `previous-performance`), read every assertion rather than trusting pass/fail alone, and used `node -e` / `psql` for isolated reproductions of specific mechanisms (Intl timezone throw, Postgres numeric string parsing) without touching the repo.

---

## Findings

### 1. `getWorkoutSnapshot` crashes on an invalid stored timezone — Medium (latent, not yet exploitable in this slice)

**File:** `src/server/services/workout-snapshot.ts:108-109, 234-241`; propagates through `src/app/api/workouts/snapshot/route.ts:21-26`.

`localDate(now, timezone)` calls `new Intl.DateTimeFormat("en-CA", { timeZone, ... })` with the value read straight from `user_profiles.timezone` (`src/server/db/schema/profile.ts:35` — a plain `text` column, `notNull().default("America/Chicago")`, no `CHECK` constraint, no server-side IANA validation anywhere in this slice; `findProfileTimezone` in `src/server/repositories/profile.ts` returns it unmodified). If that column ever holds a non-IANA string, the `Intl.DateTimeFormat` constructor throws a `RangeError` synchronously.

Neither `getWorkoutSnapshot` nor the `GET` handler has a `try/catch`. The throw propagates out of the Route Handler as an unhandled exception, which Next.js turns into an unstyled 500. Since `GET /api/workouts/snapshot` is the _only_ way the offline cache gets populated or refreshed (per `docs/OFFLINE_SYNC.md` §2), a user whose profile ever ends up with a bad timezone string is locked out of the app's offline cache entirely — every future load 500s — until someone fixes the row directly in the database. There is no client-side recovery path for this described anywhere in `OFFLINE_SYNC.md`.

- **REPRODUCED:** ran the exact construct used in `localDate()` via `node -e`:
  ```
  new Intl.DateTimeFormat("en-CA", { timeZone: "Not/AZone", year:"numeric", month:"2-digit", day:"2-digit" })
  → THROWS: RangeError Invalid time zone specified: Not/AZone
  ```
- **INFERRED** (high confidence, by reading all three files in the call chain — no live route was hit, per the "do not modify any file" constraint, which precluded adding an instrumented test): this reaches the client as an uncaught 500.

**Why only Medium, not High:** nothing in this slice currently writes an arbitrary string into `user_profiles.timezone` — the only write path is onboarding, which is explicitly out of scope and not yet built. Today every profile row gets the column's default. This is a defect in the snapshot service's defensiveness, not a live incident. It will become exploitable the moment onboarding (or any future admin/import path) writes a user-supplied string without validating it against `Intl.supportedValuesOf("timeZone")` or an equivalent allowlist — worth fixing now (wrap `localDate`'s Intl call, or default a bad zone to `env.DEFAULT_TIMEZONE`) rather than relying on onboarding to get it right later.

**Not a bug:** DST transitions and non-hour offsets. `daysBetween()` (workout-snapshot.ts:244-248) diffs two `YYYY-MM-DD` strings parsed as UTC midnight — pure calendar-date arithmetic, immune to DST by construction. `localDate()` delegates zone resolution entirely to `Intl`, which is DST- and half-hour-offset-aware. Confirmed by running `tests/integration/workout-snapshot.test.ts` (22/22 pass), which includes a dedicated "Chicago leaves DST on 2026-11-01" case (line ~438) and a `Pacific/Kiritimati` case (line ~400). — **REPRODUCED**.

---

### 2. Checkin replace-on-conflict: sound today, latent data-loss risk for a not-yet-built client — Low/informational

**File:** `src/server/repositories/sessions.ts:465-500`; pinned by `tests/integration/workout-ops-appliers.test.ts:798-820`.

The `onConflictDoUpdate` sets every omitted field to `null` (`energy: payload.energy ?? null`, etc.), so a second check-in on the same day replaces rather than merges. The test's own comment states the reasoning: "A check-in is a whole form... Merging would make clearing a value impossible." This is consistent with `docs/OFFLINE_SYNC.md` §4's write-local-first model, where each operation carries the client's whole computed local state at the moment it fires, not a delta.

**The reasoning holds only as long as the (not-yet-built) client UI always submits the complete day's check-in in one operation.** The wire schema (`checkinPayload` in `src/lib/workouts/operations.ts:190-197`) has no way to distinguish "the user didn't touch this field this time" from "the user explicitly cleared it" — both become `undefined` → `null`. If a future UI ever splits check-in capture across separate moments (e.g., an energy tap in the morning, sleep quality added later), a second submission will silently null out the first submission's fields with no way for the user to know their morning entry was erased. This is not a defect in the code as delivered — it is a contract the eventual client UI must honor, and it is worth a one-line note in `docs/OFFLINE_SYNC.md` or `PRODUCT_SPEC` so the UI slice doesn't violate it by accident. **INFERRED** (design read, not an executable bug today).

For contrast: every other partial-update applier (`completeSet`, `editSet`, `flagPain`, `finishSession`) uses `field === undefined ? {} : {field: value}` — true partial-PATCH semantics, only `checkin` does whole-row replace. This asymmetry is intentional and consistent with each operation's own payload semantics (`editSet`'s docstring: "changes measurements only"), not an inconsistency bug.

---

### 3. Untested (but code-correct) case: `startSession`'s `workoutDayId` ownership check — Low, test-coverage gap

**File:** `src/server/repositories/sessions.ts:150-168`; test file `tests/integration/workout-ops-appliers.test.ts`.

`workout-ops-appliers.test.ts` has dedicated tests for "refuses a cycle belonging to someone else" (line 167) and "refuses a planned exercise belonging to someone else" (line 189), but no dedicated test for a `workoutDayId` that belongs to another user's cycle (with `cycleId` omitted from the payload, so the `payload.cycleId ? eq(...) : sql\`true\``branch doesn't add extra restriction). By inspection the join is correct —`workoutDays`→`trainingCycles`→`eq(trainingCycles.userId, userId)`— so a foreign`workoutDayId`is rejected the same way a foreign`cycleId`is. **INFERRED sound** by code reading; **NOT independently reproduced** by a test with that exact shape. Recommend adding one case:`workoutDayId`from another user's cycle,`cycleId`omitted, expect`not_found`.

---

### 4. Numeric bounds under-specified for very small magnitudes — informational, not a defect

**File:** `src/lib/workouts/operations.ts:73` (`nonNegative`), applied to `loadKg`/`addedLoadKg`/`assistedLoadKg`/`distanceM`/`speedKmh`/`bodyweightKg`.

`nonNegative(max) = z.number().min(0).max(max)` has no floor above zero, so e.g. `loadKg: 0.0000001` validates. `String(0.0000001)` (the `numeric()` helper in `sessions.ts:61-63`) produces `"1e-7"` (JS emits scientific notation below 1e-6) — **REPRODUCED** via `node -e`. Confirmed via `psql` that Postgres's `numeric` type parses scientific-notation input without error and rounds it (`'1e-7'::numeric(6,2)` → `0.00`) — **REPRODUCED**. This is not the overflow-causing-infinite-retry bug the target asked about; it silently (and correctly, semantically) rounds a near-zero measurement to zero. Not worth fixing unless product wants to reject nonsensical near-zero loads outright.

Separately, decimal precision beyond a column's `scale` (e.g. `loadKg: 45.567` against `numeric(6,2)`) is accepted by Zod (bounds-only check, no scale check) and silently rounded by Postgres to `45.57` with no error and no signal to the caller. Low-severity data-fidelity nit, plausible if a client does unit conversion (lb→kg) client-side before sending. Not a crash, not a retry-loop.

---

## Verdict per target

1. **Ledger concurrency** (`workout-ops.ts`) — **CLEAN**, evidence: ran `tests/integration/workout-ops-ledger.test.ts`, 9/9 pass, including the "delivery that arrives mid-apply" test that holds an uncommitted claim open on a real second `pg` connection and asserts the concurrent `applyWorkoutOperation` call is still unsettled 300ms later, then resolves correctly once the holder commits (or applies normally once the holder rolls back). This is not tautological — it directly demonstrates Postgres's `INSERT ... ON CONFLICT` blocking-on-uncommitted-conflict behavior, which is exactly the mechanism the code's docstring claims. No deadlock path found: every applier issues at most one INSERT/UPDATE/DELETE per touched table per operation, ids are client-minted UUIDs unique per operation, so no two concurrent transactions can lock the same pair of rows in opposite order. **REPRODUCED.**

2. **Ownership scoping** (`sessions.ts`) — **CLEAN**, with one coverage gap (finding 3 above). `addSet`'s "scoped read, not join" is sound because both invariants it depends on hold: `workoutSessions.userId` is never updated after insert (grepped every `.update(workoutSessions)` call — only `finishSession`/`abandonSession`, neither touches `userId`), and `exerciseLogs.sessionId` is never updated after insert (no applier reassigns an exercise log to a different session). `upsertCheckin` does not actually use the "scoped read" pattern the brief described — its ownership is structural (the unique index target is `[userId, date]`, so `onConflictDoUpdate` can only ever match a row that already belongs to the same `userId`); flagging this as a mismatch between the review brief's framing and the actual code, not a bug. `startSession`'s three ownership checks (cycle, workout day, every `plannedExerciseId`) all correctly join through `trainingCycles.userId = userId`. **REPRODUCED** via the "already proven" 8-red mutation (userId scoping removed from appliers) plus my own read of both `ownedSetLog`/`ownedExerciseLog` confirming the `eq(workoutSessions.userId, userId)` clause is present in the join.

3. **Checkin upsert semantics** — **CLEAN** for the code as delivered; see finding 2 above for the latent risk against a future client.

4. **Numeric handling** — **CLEAN** for the specific overflow/infinite-retry-loop concern the target asked about. Every one of the 7 numeric measurement columns (`loadKg`, `addedLoadKg`, `assistedLoadKg` → precision(6,2); `bodyweightKg`, `speedKmh` → precision(5,2); `distanceM` → precision(8,2); `inclinePct` → precision(4,1), signed) has a `MAX_NUMERIC_*` bound in `operations.ts` that equals the exact maximum value representable at that precision/scale — confirmed column-by-column against `workouts.ts`. Because each bound is set to the true ceiling, no value that passes Zod validation can round _up_ past the column's precision (that would require exceeding the bound in the first place). `-0` stringifies to `"0"` (verified), not `"-0"`. `NaN`/`Infinity` are rejected by the `.min()/.max()` comparisons (verified: `NaN <= 10` and `Infinity <= 9999.99` are both `false` in JS, so Zod's bound check fails them). **REPRODUCED**: ran `tests/integration/workout-ops-appliers.test.ts` (the "the numeric bounds" describe block, lines 711-796) which asserts every column's exact maximum (and negative `inclinePct`) round-trips unchanged through a real insert — passing. See finding 4 above for the (non-crashing) exponential-notation and scale-rounding nits.

5. **Snapshot's "today"** — **DEFECT FOUND** (finding 1 above): an invalid stored timezone crashes the snapshot endpoint with an uncaught 500. DST/offset/leap-boundary arithmetic itself is CLEAN (finding 1's "not a bug" section) — **REPRODUCED** via the passing DST and half/whole-day-offset tests in `workout-snapshot.test.ts` (22/22).

6. **`findPreviousPerformance`** — **CLEAN**. `dense_rank()` partitions by `exerciseLogs.exerciseId`, orders by `(startedAt desc, workoutSessions.id desc)` — the id tiebreak is what prevents two same-instant sessions from blending (already proven by the earlier pass's mutation test; I independently confirmed the tiebreak clause is present and load-bearing by reading the query). The `WHERE` clause scopes to `eq(workoutSessions.userId, userId)`, excludes non-completed sessions and unticked sets. The outer `db.select().from(ranked)` with no explicit column list is safe specifically _because_ the inner `ranked` subquery's own `.select({...})` (lines 571-597) is an explicit whitelist — it never includes `workoutSessions.userId` or any other-user-identifying column, so "select everything from the CTE" can only ever re-project fields already vetted as safe and needed. `previous-performance.ts` re-whitelists again into `PreviousPerformanceSet` before anything reaches a caller. **REPRODUCED**: ran `tests/integration/previous-performance.test.ts` (10/10 pass), including explicit "never reads another user's history" and "picks one session when two share an instant, never a blend" cases.

7. **Tests that would stay green through a real break** — **CLEAN** for the specifically flagged seam. `tests/integration/workout-ops-route.test.ts` mocks only `requireApiUser`; both `POST`/`GET` route handler modules are dynamically imported and invoked directly (not re-mocked), running real validation, real ledger claim/apply/record, and a real Postgres instance underneath, and the tests assert on actual HTTP status codes (200/401/404/409/400/413), not just outcome strings — matching the file's own stated intent ("a correct outcome mapped to the wrong status is a worse bug than a wrong outcome"). This is not the "function that never executes because its only test mocked it" failure mode from last session. Grepped every changed/new test file in this slice for `vi.mock`/`vi.spyOn`; the only hit besides this one is in `tests/unit/exercise-search-service.test.ts`, which belongs to an earlier, out-of-scope slice. See finding 3 above for the one coverage gap this target surfaced (untested `workoutDayId`-ownership case).

---

## Docs-vs-implementation divergences (per the authority-document instruction)

- `docs/OFFLINE_SYNC.md` §7's pseudocode is the naive two-statement claim/replay (insert-then-separately-read), which is exactly the version the implementation's docstring (`workout-ops.ts:27-44`) explains it deliberately replaced with a single transaction to close the null-result race window. This divergence is already recorded in commit `184ddba` and in `plans/reports/cook-260825-1320-phase-03-slice-a-plan.md`. I independently verified the single-transaction version is correct (finding under target 1) — the reasoning holds, no note needed beyond confirming it.
- No other divergence found between `docs/DATA_MODEL.md` / `docs/OFFLINE_SYNC.md` and the code touched by these seven targets.

---

## What I did not reach

- Did not fuzz `payload-hash.ts`'s canonicalization for hash-collision-shaped inputs (e.g., objects vs. arrays that canonicalize to visually similar strings) — read it, structure looks sound (recursive, depth-bounded, key-sorted, `undefined`-dropping to match `JSON.stringify` semantics), but did not adversarially test it. Low priority: it's an audit signal only (`console.warn`), never a security or correctness gate.
- Did not independently dump `.toSQL()` output for the `inArray(x, subquery)` pattern — relied on source reading plus the already-proven 8-red mutation test as corroborating empirical evidence that the generated SQL actually enforces `userId` scoping (a cosmetic-only bug in the SQL shape that still happened to pass 8 targeted cross-user tests is not a realistic residual risk).
- Did not exercise `scripts/sweep-ledger.ts` itself (only the `ledger-sweep.ts` functions it calls, via its own real-row integration test) — out of the seven targets, lower priority given time budget.
- Did not run `pnpm test:e2e` in this session (the harness note says 26 passed already); did not re-verify.

---

Status: DONE
Summary: One real defect (Medium): an invalid/garbage IANA timezone in `user_profiles.timezone` crashes `GET /api/workouts/snapshot` with an uncaught 500 (Intl.DateTimeFormat throws, nothing catches it) — latent today since no write path for that column exists yet in this slice, but worth guarding before onboarding lands. All other six targets are CLEAN with reproduced evidence; two Low-severity items noted (an untested-but-correct ownership branch, and a documented-but-worth-flagging future risk in checkin's replace semantics for a not-yet-built client).
Concerns/Blockers: None blocking. Recommend: (1) wrap `localDate()`'s Intl call or validate `user_profiles.timezone` against `Intl.supportedValuesOf("timeZone")` before onboarding starts writing to it; (2) add a `workoutDayId`-cross-user test case; (3) a one-line note in OFFLINE_SYNC.md that checkin operations must carry the whole day's state, not partial fields.
