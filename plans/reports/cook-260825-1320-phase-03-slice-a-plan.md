---
kind: cook-plan
created: 2026-08-25T18:20:00Z
phase: 3
slice: A
title: "Phase 3 Slice A — schema, op ledger and appliers"
status: completed
completed: 2026-08-25T19:20:00Z
workspace: /Users/thiennguyen/Documents/GitHub/CycleFit
branch: main
base: b7e9cc9
---

# Phase 3 Slice A — schema, idempotent op ledger, appliers

Backend half of Phase 3, provable on its own against real Postgres. Mirrors the
slicing that worked for Phase 2 (backend first, UI second). Steps 1-2 of the
phase file, plus the previous-performance service and the snapshot read that
Slice B's Dexie cache needs to exist against something real rather than a mock.

## Outcome

A signed-in client can replay any workout mutation any number of times against
`POST /api/workouts/ops` and get the same answer with exactly one write, and
can read the whole offline snapshot in one request. No UI.

## Constraints

- Authority order: `docs/PRODUCT_SPEC.md` -> `docs/ARCHITECTURE.md` +
  `docs/DATA_MODEL.md` -> the phase file. Contract implemented here is
  `docs/OFFLINE_SYNC.md` §2, §7, §10.
- Additive schema only. `drizzle-kit generate` + `pnpm db:migrate`, never `push`.
- Strict TS, no `any`. `unknown` + Zod at the Route Handler boundary. DB code
  server-only. Domain logic out of React (no React here at all).
- No plan IDs, phase numbers or finding codes in code, tests, migrations or
  commit messages.
- No new env variables, so the four-file env rule does not trigger.
- Back up the dev database before running the migration against it.

## Non-goals

- Dexie, the queue, the sync engine (Slice B).
- Onboarding, cycle builder, AI first cycle (Slice C).
- Today, logger, history, offline cold start (Slice D).
- Any UI, any client-side code, any service-worker change.

## Acceptance criteria

1. `pnpm db:generate` produces one migration creating all Phase 3 tables; it
   applies cleanly to a fresh database and to the dev database.
2. Partial unique indexes actually enforce one active cycle and one active
   session per user (proven by an insert that must fail).
3. The same `operationId` posted twice returns an identical body and leaves
   exactly one row written by the applier.
4. A replay carrying a different payload returns the first stored result and
   does not apply the second payload.
5. Every one of the ten op kinds applies correctly and rejects an entity owned
   by another user with 404.
6. Starting a session while one is already active answers 409.
7. Previous performance returns the most recent completed session's sets for a
   given exercise, and nothing from active or abandoned sessions.
8. `GET /api/workouts/snapshot` returns exactly the three keys OFFLINE_SYNC §2
   names, with previous performance embedded per planned exercise.
9. The ledger sweep removes rows older than 90 days and leaves newer ones.
10. `pnpm verify` exit 0; `pnpm test:integration` green with the new tests.

## Design decisions

### Ledger insert and apply share one transaction

OFFLINE_SYNC §7 sketches insert -> on-conflict-read-prior-result. Taken
literally, a replay arriving while the first request is still applying reads a
row whose `result` is still null and returns null as though that were the
answer. Doing the ledger insert, the apply and the result write in one
transaction closes the window: a concurrent replay's
`INSERT ... ON CONFLICT DO NOTHING` blocks on the unique index until the first
transaction commits, then reads the committed result. If the first transaction
aborts instead, the row is gone and the replay applies normally. This is a
strictly stronger implementation of the same contract, not a deviation from it.

### The client mints every id in the session tree

`DATA_MODEL.md` marks `workout_sessions.id`, `exercise_logs.id` and
`set_logs.id` as client UUIDv7. So `start_session` carries the whole
materialized tree — session, exercise logs, set logs — generated on-device from
the `todayPlan` snapshot, and the server inserts it as given. The server cannot
expand a plan into rows and hand ids back, because a session started in
airplane mode has to reference ids the client is already using. Every later op
targets ids the client already holds.

### No rate limit on the ops endpoint

A queue drain legitimately bursts an entire offline session's operations at
once, and OFFLINE_SYNC §6 maps any 4xx to permanent failure — a 429 would park
real workout data as `failed`. The endpoint is auth-gated, single-user, and
each request is bounded by the existing 64 KiB body cap. Recorded rather than
silently omitted. If a limit is ever added here, Slice B's drain must classify
429 as retryable first.

### Ownership is a WHERE clause, not a pre-read

Every applier scopes its write to the caller by joining to `user_id` inside the
statement and treating zero affected rows as 404. A pre-read then write is the
same TOCTOU shape that had to be fixed in the custom-exercise create last
session.

### The AI tables ship in this migration

`ai_runs` and `plan_drafts` are created here even though nothing writes them
until Slice C, so `training_cycles.plan_draft_id` is a real FK from the start
instead of a plain uuid plus a later ALTER on a table holding real data. The
phase file's step 1 says all Phase 3 tables at once and its revision pass puts
`plan_drafts` in this phase with the FK created directly.
`plan_drafts.cycle_review_id` stays a plain nullable uuid — `cycle_reviews` is
Phase 4.

### One snapshot endpoint rather than scattered reads

`GET /api/workouts/snapshot` returns exactly the three keys OFFLINE_SYNC §2
names. The snapshot is overwritten wholesale on refresh, so three separate
endpoints could persist a torn snapshot assembled from different instants.
History list and detail are Server Components per
FRONTEND_DATA_ARCHITECTURE §1 and read the database directly, which is why the
phase file's `/api/sessions/*` read handlers turn out not to be needed.

## Files

**Create**

- `src/server/db/schema/workouts.ts` — cycles, days, groups, planned exercises,
  sessions, exercise logs, set logs, check-ins, bodyweight, user equipment,
  movement restrictions
- `src/server/db/schema/operations.ts` — `client_operations`
- `src/server/db/schema/ai.ts` — `ai_runs`, `plan_drafts`
- `drizzle/0004_*.sql` — generated
- `src/lib/workouts/operations.ts` — shared Zod discriminated union over the ten
  op kinds (client will reuse it in Slice B)
- `src/server/services/workout-ops.ts` — ledger + dispatch
- `src/server/services/previous-performance.ts`
- `src/server/services/workout-snapshot.ts`
- `src/server/repositories/{sessions,cycles,operations}.ts`
- `src/app/api/workouts/ops/route.ts`
- `src/app/api/workouts/snapshot/route.ts`
- `scripts/sweep-ledger.ts`
- `tests/fixtures/workout-plan.ts` — cycle/day/planned-exercise fixture
- `tests/unit/workout-operations-schema.test.ts`
- `tests/integration/{workout-schema-constraints,workout-ops-ledger,`
  `workout-ops-appliers,previous-performance,workout-snapshot,`
  `ledger-sweep}.test.ts`

**Modify (additive)**

- `src/server/db/schema/index.ts` — export the three new schema files
- `package.json` — `sweep:ledger` script
- `README.md` command table, `docs/ARCHITECTURE.md` if a contract shifts

## Steps

1. Back up the dev database.
2. Schema modules + barrel export; `pnpm db:generate`; review the SQL by hand
   for the partial unique indexes and the enum set; migrate `cyclefit_test`,
   `cyclefit_e2e` and `cyclefit`.
3. Constraint tests first — the partial uniques and the FK wiring, proven by
   inserts that must fail.
4. Shared op schema (unit-tested) + payload hashing.
5. Ledger service with the single-transaction contract + its integration tests
   (replay, conflicting replay, concurrent replay).
6. The ten appliers + ownership tests.
7. Previous-performance service + tests.
8. Snapshot endpoint + tests.
9. Sweep script + test.
10. `pnpm verify`, `pnpm test:integration`; mutation-prove each new guard and
    confirm by grep count that each mutation actually applied before believing
    a red or green result.

## Risks

- **Eleven-plus tables in one migration.** Mitigated by reviewing generated SQL
  by hand before applying, and by applying to `cyclefit_test` first.
- **A mocked collaborator proves nothing about the collaborator.** Every applier
  and the ledger are exercised against real Postgres; nothing in this slice is
  tested only through a mock.
- **Enum drift against DATA_MODEL.** Each enum is transcribed from the doc and
  the constraint test asserts the op-kind enum matches the shared Zod union, so
  the two cannot drift apart silently.

## Rollback

Every change is additive and nothing writes these tables yet. Rolling back is
dropping the migration file, the new modules and their tests; no data migration
is required because no data exists.

---

## Outcome — 2026-08-25

**Delivered in full.** All ten acceptance criteria met. No scope cut, nothing
deferred that the plan claimed.

| #   | Criterion                                            | Evidence                                                                                                                                                                                                             |
| --- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | One migration, all tables, fresh + dev DB            | `drizzle/0004_workout_logs_and_op_ledger.sql`; applied to `cyclefit_test`, `cyclefit_e2e`, `cyclefit`, and to a scratch database from zero (37 tables, both partial uniques present with their enum-cast predicates) |
| 2   | Partial uniques enforce one active cycle/session     | proven by inserts that must fail; mutation: both indexes dropped → 2 red                                                                                                                                             |
| 3   | Same `operationId` twice → identical body, one write | mutation: replay branch disabled → 4 red                                                                                                                                                                             |
| 4   | Conflicting replay returns the first result          | stored row still describes the first payload; warning logged, not refused                                                                                                                                            |
| 5   | Ten kinds apply; another user's entity → 404         | 8-case cross-user table; mutation: ownership scoping removed → all 8 red; the 404 _status_ proven at the HTTP boundary                                                                                               |
| 6   | Second active session → 409                          | via the partial index, not a pre-read; proven at the HTTP boundary                                                                                                                                                   |
| 7   | Previous performance: last completed session only    | abandoned, active, unticked sets and other users' history all excluded; mutation: id tiebreak removed → 1 red                                                                                                        |
| 8   | Snapshot returns exactly the three §2 keys           | previous performance embedded per planned exercise; mutation: UTC-naive local date → 2 red                                                                                                                           |
| 9   | 90-day sweep                                         | functions tested against real rows, and the script itself run end to end                                                                                                                                             |
| 10  | `pnpm verify` exit 0; integration green              | verify exit 0; unit+component 174 (from 159); integration 231 (from 125); e2e 26 (from 23)                                                                                                                           |

**Files beyond the plan's list**, each with a reason:

- `src/server/workouts/payload-hash.ts` — hashing needs `node:crypto`, so it
  cannot live in the browser-bundled schema module, and a unit test of a hash
  should not have to mock a database to run.
- `src/server/workouts/ledger-sweep.ts` — the sweep has to be callable from a
  plain `node` script, which cannot resolve `@/` aliases or import
  `server-only`. Putting it here is what lets the integration test exercise the
  exact functions the script runs, instead of a reimplementation of the same
  WHERE clause.
- `src/server/repositories/profile.ts` — the snapshot needs the user's timezone
  and no profile read existed.
- `tests/integration/workout-ops-route.test.ts`, `e2e/workouts.spec.ts` — added
  after review: the plan's criteria 5 and 6 are about status codes, which only
  an HTTP-level test proves.
- `src/server/db/client.ts` now exports the shared `TransactionRunner` type and
  `src/server/repositories/exercises.ts` imports it rather than declaring its
  own copy.

**Two schema columns not in DATA_MODEL's lists**, both additive and both
recorded in the phase file's Revision Log: `planned_exercises.target_assisted_load_kg`
and `client_operations.created_at`.

**Created but unwritten in this slice**, as planned: `ai_runs`, `plan_drafts`,
`bodyweight_entries`, `user_equipment`, `movement_restrictions`. The `checkin`
operation writes `daily_checkins` only; the optional bodyweight field belongs
with the check-in UI.

**Docs updated:** `README.md` (the `sweep:ledger` command),
`docs/ARCHITECTURE.md` (the single-transaction ledger refinement, and the ops
endpoint's deliberate exemption from rate limiting), `docs/OFFLINE_SYNC.md` §7
(what the code actually does, since the doc's sketch is the racy two-statement
form).

## Unresolved questions

1. **41 files fail `prettier --check` at HEAD** — `printWidth: 88` is configured
   but the files are wrapped at 80, and `format:check` is not part of
   `pnpm verify`, so nothing catches it. Not touched here beyond the new files
   (which do conform); a broad reformat would have buried this slice's diff.
   Worth one deliberate commit, plus wiring `format:check` into the gate.
2. **Resolved.** The first `code-reviewer` pass did not complete (one of five
   verifier subagents returned, seven of eight adversarial targets unchecked).
   A second pass, instructed to work directly rather than fan out, covered all
   seven and found one real defect: `getWorkoutSnapshot` passed the raw
   `user_profiles.timezone` string to `Intl.DateTimeFormat`, which throws
   `RangeError` on an unrecognised zone rather than degrading. The column is
   plain unconstrained text and `DEFAULT_TIMEZONE` is validated only as
   non-empty, so either could hold one — and unguarded that is a 500 on the
   endpoint that IS the offline cache. Fixed with a validated fallback chain
   (profile, then the configured default, then UTC), each fallback logged, and
   mutation-proved. The other six targets came back CLEAN with evidence.
3. **`/api/workouts/ops` has no rate limit, by decision.** If one is ever added,
   the Slice B drain must classify 429 as retryable BEFORE the limit ships, or
   the first burst drain parks a real workout as permanently failed.
4. **Group labels in the snapshot are carried but unused.** Slice D's superset
   flow is the first consumer; if it needs more of the group shape, the snapshot
   contract changes mid-phase.
5. **`scripts/backup.sh` is still production-only** and fails against the dev
   stack — raised across four handoffs now, still unclaimed. The dev backup for
   this slice was taken with a direct `pg_dump`.
