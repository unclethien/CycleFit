---
title: "Phase 1: Foundations: schema, contracts and flags"
status: completed
---

# Phase 1: Foundations: schema, contracts and flags

## Overview

Every schema change the five feature phases need, in one migration, plus the
environment flags, the dependency, the compose passthrough and the e2e reset.
One agent, alone in wave A, so wave B never touches the migration sequence.

## Requirements

- Schema (Drizzle, `src/server/db/schema/`), then `pnpm db:generate` once for
  a single `drizzle/0019_refresh-imports-push-progression.sql`; read the SQL
  and confirm each enum addition is its own `ALTER TYPE … ADD VALUE` statement:
  - `reviews.ts`: `allowed_action_kind` gains `refresh_exercise` by appending
    to `ALLOWED_ACTION_KINDS` in `src/domain/planning/contract.ts` (the enum
    is built from it). Nothing else in the review contract changes here.
  - `workouts.ts`: `planned_exercise_source` gains `refresh`
    (`PLANNED_EXERCISE_SOURCES` in the lib contract too); `progression_strategy`
    gains `percentage_based`, `training_max`, `volume_progression`, `wave_531`
    (and `PROGRESSION_STRATEGIES` in `src/lib/cycles/plan-input.ts`, with
    labels in `labels.ts` so the exhaustive maps compile; phase 6 writes the
    behaviour); `planned_exercises.training_max_kg numeric nullable`;
    `workout_sessions.import_run_id uuid nullable` FK → `import_runs` on
    delete set null, indexed.
  - `imports.ts`: `import_runs.user_id uuid nullable` FK → users cascade;
    `workout_import_record_status` enum `imported|pending_mapping|skipped_duplicate|failed`;
    `workout_import_records` (id, import_run_id FK cascade, row_number int,
    raw_data jsonb, status, exercise_name_raw text, exercise_id FK nullable,
    session_id FK nullable set null, set_log_id FK nullable set null, error
    text, created_at; index on import_run_id and on (import_run_id, status));
    `exercise_name_mappings` (user_id FK cascade, source_name text (normalized
    with `normalizeAlias`), exercise_id FK cascade, created_at; PK user_id +
    source_name).
  - new `notifications.ts` (exported from `schema/index.ts`):
    `push_subscriptions` (id, user_id FK cascade, endpoint text unique, keys
    jsonb, user_agent text, expiration_time timestamptz nullable, created_at,
    last_used_at); `notification_preferences` (user_id PK FK cascade,
    rest_complete, workout_reminder, cycle_ending, ai_plan_ready,
    inspiration_analyzed booleans default false, reminder_local_time time
    nullable, updated_at); `push_delivery_status` enum `sent|failed|expired`;
    `push_deliveries` (id, user_id FK cascade, topic text, dedupe_key text
    unique, status, error text, sent_at; index user_id).
- Migrate: back up first
  (`docker exec cyclefit-dev-postgres pg_dump -U cyclefit -d cyclefit -Fc > backups/cyclefit-dev-pre-0019-<ts>.dump`,
  verify with `docker exec -i cyclefit-dev-postgres pg_restore --list < that file`),
  then `pnpm db:migrate` for dev, and for `cyclefit_test` and `cyclefit_e2e`
  with `DATABASE_URL=postgres://cyclefit:cyclefit@localhost:5433/<db> pnpm db:migrate`.
- Env: `ENABLE_PUSH: booleanish.default(false)`; `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` optional, required when the flag is on
  (same `superRefine` shape as `ENABLE_AI`), test in `tests/unit/env.test.ts`;
  `.env.example` section; `docker-compose.yml` passthrough with `:-false` /
  `:-` defaults; `tests/unit/compose-env-contract.test.ts` updated if it
  enumerates keys.
- Dependency: `pnpm add web-push` and `pnpm add -D @types/web-push`; nothing
  else.
- `e2e/support/reset-database.ts`: delete `push_deliveries`,
  `notification_preferences`, `push_subscriptions`, `workout_import_records`,
  `exercise_name_mappings`, and `import_runs where user_id is not null`
  before the identity tables.
- `docs/DATA_MODEL.md`: the additive columns and the three new domains'
  tables, as shape only; behaviour is documented by the owning phases.

## Implementation Steps

1. Read `docs/DATA_MODEL.md` "Migration policy", `drizzle/0018_inspiration-inbox.sql`,
   the three schema files, `src/server/env.ts`, `tests/unit/env.test.ts`,
   `tests/unit/compose-env-contract.test.ts`, `e2e/support/reset-database.ts`.
2. Schema edits, generate, read the SQL, back up, migrate the three databases.
3. Env, compose, example, dependency, reset, docs.
4. `pnpm typecheck`, `pnpm lint`, prettier on touched files,
   `pnpm vitest run --project unit --project dom`. No build, no Playwright.
   The integration project once, only if a schema test exists that reads
   enum values.

## Todo

- [x] Migration 0019 generated, read, applied to dev, test and e2e databases after a verified backup.
- [x] Contract lists extended so the enums compile; exhaustive maps satisfied.
- [x] Env flag and VAPID variables, compose and example, dependency, e2e reset, DATA_MODEL shapes.

## Evidence (2026-09-09)

- Report: `plans/reports/fullstack-260909-foundations-migration-0019.md`.
- `drizzle/0019_refresh-imports-push-progression.sql`: five tables, two
  columns, six `ALTER TYPE … ADD VALUE` statements (`refresh_exercise` is
  positioned before `no_change` so the pgEnum keeps the contract tuple's
  order); applied to `cyclefit`, `cyclefit_test` and `cyclefit_e2e` after the
  verified dump `backups/cyclefit-dev-pre-0019-20260909-100033.dump`.
- Placeholders wave B replaces: `STRATEGY_POLICIES` maps the four new
  strategies to `off` and the editor already lists them (phase 6);
  `ALLOWED_ACTION_LABELS` names `refresh_exercise` (phase 2 writes the copy).
- Controller gates: typecheck, lint, `format:check` clean; unit + dom 170
  files / 2363 tests; the agent ran the integration project once (49 files /
  827 tests).

## Success Criteria

- One migration file; typecheck, lint, unit and dom green; `git status` shows no `.env*` change.
