# Foundations: migration 0019, contracts, flags

Phase 1 of `plans/260909-0947-workout-refresh-and-enhancements`. Wave A, done.

## Migration

`drizzle/0019_refresh-imports-push-progression.sql` — generated as
`0019_supreme_speedball.sql`, renamed, and `drizzle/meta/_journal.json` idx 19
`tag` renamed to match (the journal keys migrations by tag, the snapshot by
idx, so the rename is complete). Read in full; each enum addition is its own
`ALTER TYPE … ADD VALUE` statement separated by `--> statement-breakpoint`:

- `planned_exercise_source` + `refresh`
- `progression_strategy` + `percentage_based`, `training_max`,
  `volume_progression`, `wave_531`
- `allowed_action_kind` + `refresh_exercise` `BEFORE 'no_change'` (the contract
  tuple keeps `no_change` last and a unit test pins tuple order against
  `enumValues`, so drizzle emits the positional form)

No statement uses a newly added value, so the migrator's single transaction is
safe. New types `workout_import_record_status`, `push_delivery_status`. New
tables `workout_import_records`, `exercise_name_mappings`,
`push_subscriptions`, `notification_preferences`, `push_deliveries`. New
columns `import_runs.user_id`, `planned_exercises.training_max_kg`,
`workout_sessions.import_run_id`, each with its FK and index.

Applied to `cyclefit`, `cyclefit_test`, `cyclefit_e2e` (dev backup
`backups/cyclefit-dev-pre-0019-20260909-100033.dump` was verified by the
controller). Verified per database: the five tables exist, `import_run_id`
exists, and the three enums read back in tuple order.

## Schema

- `src/server/db/schema/workouts.ts` — two pgEnum tuples extended,
  `trainingMaxKg numeric(6,2)`, `importRunId` FK → `import_runs` set null with
  `workout_sessions_import_run_id_idx`, `importRun` relation.
- `src/server/db/schema/imports.ts` — `importRuns.userId` (nullable, cascade,
  indexed), `workoutImportRecordStatus`, `workoutImportRecords`,
  `exerciseNameMappings` (PK user + normalized source name), relations.
- `src/server/db/schema/notifications.ts` (new, exported from `index.ts`) —
  `pushDeliveryStatus`, `pushSubscriptions`, `notificationPreferences`,
  `pushDeliveries`.

`workouts.ts` and `imports.ts` now import each other. Every cross-module
reference is inside a lazy thunk (`references: () => …`) or inside a
`relations()` config callback, so nothing dereferences a partly-initialised
module at evaluation time. Proven by `db:generate`, the dom/unit suites and the
whole integration project running against the real barrel.

## Closed lists and the maps they broke

- `ALLOWED_ACTION_KINDS` + `refresh_exercise` (`src/domain/planning/contract.ts`).
- `PLANNED_EXERCISE_SOURCES` + `refresh`, `PROGRESSION_STRATEGIES` + the four
  strategies (`src/lib/cycles/plan-input.ts`).

Exhaustive maps that then failed to compile, and what they got:

| Map                           | File                                     | Entry                                                                    |
| ----------------------------- | ---------------------------------------- | ------------------------------------------------------------------------ |
| `ALLOWED_ACTION_LABELS`       | `src/features/reviews/action-copy.ts`    | `refresh_exercise: "Refresh this exercise"`                              |
| `PROGRESSION_STRATEGY_LABELS` | `src/lib/cycles/labels.ts`               | "Percentage of max", "Training max", "Volume progression", "5/3/1 waves" |
| `PROGRESSION_STRATEGY_HINTS`  | `src/lib/cycles/labels.ts`               | one line each                                                            |
| `STRATEGY_POLICIES`           | `src/domain/progression/strategy-map.ts` | all four → `plain("off")`                                                |

`STRATEGY_POLICIES` is the only placeholder with behaviour attached: the four
new strategies are selectable in the editor now and map to `off`, so the plan
leaves the targets a person set rather than moving numbers under a rule the
engine cannot yet apply. A comment says so. The phase that adds the policies
replaces those four entries.

No other switch or copy table keys on the three lists —
`plan-diff-panel.tsx` and `diff-plan.ts` test `sourceType` by equality, and the
rest are `z.enum(...)` uses.

## Tests extended

- `tests/unit/reviews/contract.test.ts` — thirteen → fourteen action kinds.
- `tests/unit/review/allowed-actions.test.ts` — `assembleAllowedActions` is
  compared against the kinds it decides; `refresh_exercise` is named and
  excluded, because the candidate pool it needs is not an input to that pure
  assembler.
- `tests/unit/progression/strategy-map.test.ts` — the "strategy this build does
  not know" case used `percentage_based`, which is now a known strategy; it
  names an invented strategy instead.
- `tests/unit/env.test.ts` — four cases: push off by default, an empty VAPID
  trio read as unset the way compose passes it, the flag on without keys
  rejected, the flag on with keys accepted.

`tests/unit/cycle-plan-schema.test.ts` and `compose-env-contract.test.ts`
needed no edit: both derive their expectations from the tuples and the files.

## Flags, dependency, reset, docs

- `src/server/env.ts` — `ENABLE_PUSH: booleanish.default(false)`, three
  optional VAPID variables, required by `superRefine` when the flag is on.
- `.env.example` — a "Web Push" section; `docker-compose.yml` — four
  passthroughs with `:-false` / `:-` defaults. `docker-compose.dev.yml`
  enumerates only Postgres variables, so it is unchanged.
- `web-push@3.6.7` and `@types/web-push@3.6.4`, pinned exactly like every other
  dependency (pnpm wrote carets; corrected, lockfile specifiers are exact).
- `e2e/support/reset-database.ts` — notification tables and workout-import
  tables cleared before identity, then
  `delete from import_runs where user_id is not null` (a run with no user is
  the catalog import and owns the seeded library's provenance).
- `docs/DATA_MODEL.md` — shapes only: the three additive columns, the two
  import tables, the three notification tables, the extended enum lists, and
  the "thirteen kinds" claim about `allowed_action_kind` corrected.

## Gates

| Gate                                           | Result                      |
| ---------------------------------------------- | --------------------------- |
| `pnpm typecheck`                               | pass                        |
| `pnpm lint`                                    | pass                        |
| `pnpm format:check`                            | pass                        |
| `pnpm vitest run --project unit --project dom` | 170 files, 2363 tests, pass |
| `pnpm vitest run --project integration`        | 49 files, 827 tests, pass   |

`git status` shows no change to `.env`, `.env.local` or `backups/`. Nothing
staged, nothing committed.

## Deviations

- The migration file was renamed rather than generated under the required name;
  the journal tag was updated to match, which is the condition the phase set.
- `src/server/db/schema/reviews.ts` and
  `tests/unit/review/allowed-actions.test.ts` are wave-B-adjacent files, edited
  only because the closed list grew: a stale count in a comment and a test
  assertion over that list.
