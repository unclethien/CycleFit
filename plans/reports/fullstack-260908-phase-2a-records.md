# Records and e1RM rows, written when a workout finishes

Date: 2026-09-08 · Scope: section A of phase 2 (records domain, service, finish
hook, backfill, tests)

## Files

Created:

- `src/domain/records/e1rm.ts` — `RecordSet` (a `set_logs` row as the record
  writers read it), `externalLoadKg`, `isWorkingSet`, `estimateSetE1rm`,
  `STORED_FORMULAS` / `RECORD_FORMULA`. Reuses `estimate1RM`; no formula here.
- `src/domain/records/prs.ts` — `RECORD_CATEGORIES`, `recordModeFor`,
  `recordCandidates(modality, sets)`, `beats(current, candidate)`.
- `src/server/services/records.ts` — `refreshSessionRecords(tx, userId,
sessionId) → { e1rmsInserted, recordsUpserted }`.
- `scripts/backfill-records.ts` + `db:backfill-records` in `package.json`.
- `tests/unit/records/e1rm.test.ts`, `tests/unit/records/prs.test.ts`,
  `tests/integration/records.test.ts`.

Modified: `src/server/repositories/sessions.ts` — one `await
refreshSessionRecords(...)` after the status update in `finishSession`, plus its
import. Nothing else in that file. `package.json` — one script line.

## Decisions

- **Node-loadable chain.** The backfill runs under Node's type stripping
  (DECISIONS/0004), so the service and both domain files use relative
  extension-carrying imports and no `server-only` — the `ledger-sweep.ts`
  pattern. Consequence: `sessionModeFor` and `loggedWeightKg` cannot be
  value-imported (their module reaches for `@/lib/...`), so `recordModeFor` and
  `externalLoadKg` restate them and unit tests pin both against the originals,
  plus `RECORD_CATEGORIES` against `personal_record_category` and
  `STORED_FORMULAS` against `estimated_1rm_formula`. `TransactionRunner` and
  `ExerciseModality` come in as standalone `import type`, which Node erases.
- **`FormulaName` is wider than the column.** The engine knows Lombardi; the
  enum does not. `RECORD_FORMULA` is a narrowed literal, pinned by test to
  `DEFAULT_FORMULA`, so changing the engine default to an unstorable formula
  fails the suite instead of the insert.
- **One comparison authority.** `beats` picks both the session's own winner
  (fold) and whether the stored row is beaten. Ties never replace, which is what
  makes replay and re-runs no-ops.
- **Concurrency.** Stored bests are read `FOR UPDATE` before the comparison, and
  the write is `ON CONFLICT (user, exercise, category) DO UPDATE`. e1RM rows are
  `ON CONFLICT (set_log_id) DO NOTHING`, one per qualifying set (superseded
  estimates are kept as history).
- **Which exercise.** `exercise_logs.exercise_id` (the performed one, which a
  substitution rewrites) and the log's modality snapshot, so a later edit to the
  exercise cannot reinterpret old sets. `achieved_at` is the set's own
  `completed_at`, falling back to the session's instants.
- **Pace** is seconds per kilometre from `distance_m` and `duration_seconds`,
  lower wins; `longest_duration` stays time-mode only per the spec.

## Commands

| Command                                                                     | Result                                                                                               |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                                            | pass                                                                                                 |
| `pnpm lint`                                                                 | pass (repo-wide)                                                                                     |
| `pnpm exec prettier --check src tests scripts`                              | 4 warnings, all in `src/domain/review/` + `tests/unit/review/` (another agent's files); none of mine |
| `pnpm test`                                                                 | 153 files / 2016 tests pass                                                                          |
| `pnpm exec vitest run --project integration records + workout-ops-appliers` | 2 files / 88 tests pass                                                                              |
| `DATABASE_URL=…cyclefit_test pnpm db:backfill-records`                      | ran under plain Node; 1 completed session, 0/0 written (already current)                             |

Integration coverage: first finish writes 3 estimates + 3 loaded records +
`longest_duration` with the expected values and instants; a heavier second
session replaces load/e1RM/most-reps and keeps all six estimates; replay and a
second service call write nothing; deleting the rows and re-running the service
(what the backfill does per session) restores them identically; another user's
id reads nothing.

## Notes

- The backfill script was exercised against the test database for load, query,
  ordering and idempotence. Its write path is `refreshSessionRecords`, covered
  by the integration file; emptying the two derived tables from the shell to
  watch the script re-fill them was blocked by the sandbox, so that one
  combination is verified by composition rather than by a live script write.
- Phase file todo A left unticked — plan status is not edited directly.

Status: DONE
Summary: Personal records and estimated 1RM rows are written inside the finish
transaction from pure domain functions, with a rerunnable backfill for sessions
already logged; typecheck, lint, unit and the two integration files are green.
Concerns/Blockers: none blocking. `recordModeFor` / `externalLoadKg` duplicate
two small engine helpers because the backfill's Node runtime cannot resolve the
`@/` alias in `from-cyclefit.ts`; both are test-pinned to the originals.
