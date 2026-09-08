---
title: "Phase 1 report: schema, migration 0017, shared review contract"
date: 2026-09-08
---

# Phase 1: schema, migration 0017 and the shared review contract

## Created

- `src/server/db/schema/reviews.ts` — 4 enums (`personal_record_category`,
  `estimated_1rm_formula`, `allowed_action_kind`, `allowed_action_scope`),
  4 tables (`personal_records`, `estimated_1rms`, `cycle_reviews`,
  `allowed_actions`) and their relations. Exported from `schema/index.ts`.
- `src/lib/reviews/contract.ts` — zod schemas + inferred types:
  `reviewExerciseMetricsSchema`, `reviewMetricsSchema`,
  `allowedActionBlockingReasonSchema`, `allowedActionViewSchema`,
  `cycleReviewViewSchema`, `reviewEligibilitySchema`, `reasonCodeSchema`;
  constants `REVIEW_METRICS_SCHEMA_VERSION = 1`, `REASON_CODES` (19, in spec
  order), `ALLOWED_ACTION_SCOPES`, `REVIEW_EXERCISE_STATUSES`,
  `REVIEW_TREND_METRICS`, `REVIEW_TREND_UNITS`, `REVIEW_MISSING_DATA`.
  Zod-only + two pure domain imports; no `src/server/` reachable from it.
- `tests/unit/reviews/contract.test.ts` — 11 cases.
- `drizzle/0017_records-and-cycle-reviews.sql` + `drizzle/meta/0017_snapshot.json`.

## Modified

- `src/domain/planning/contract.ts` — added `ALLOWED_ACTION_KINDS` (the 13
  §16 names) and `AllowedActionKind`. The tuple did not exist; the pg enum and
  the review contract both import it, so the list exists once.
  `AllowedAction.kind` is left as `string`: narrowing it breaks
  `tests/unit/fake-gateway.test.ts`, whose fixture uses `increase_load` /
  `hold`. Worth a follow-up outside this phase.
- `src/server/db/schema/ai.ts` — `plan_drafts.cycle_review_id` now references
  `cycle_reviews.id` `ON DELETE SET NULL`; added the `cycleReview` relation.
- `src/server/db/schema/index.ts` — barrel export.
- `tests/integration/workout-schema-constraints.test.ts` — one new case,
  `"the current best per exercise" › "refuses a second record in the same
category for one exercise"`. NOT RUN (integration project off-limits here).
  Cleanup needs no fixture change: `resetWorkouts()` deletes `set_logs` first
  and `personal_records.set_log_id` cascades.
- `drizzle/meta/_journal.json` — idx 17 tag renamed to
  `0017_records-and-cycle-reviews` (file renamed from the generated
  `0017_past_captain_britain.sql`). Trailing newline left off, as drizzle-kit
  writes it.

## Migration statements (0017) — additive only

4 `CREATE TYPE`, 4 `CREATE TABLE`, 3 `CREATE INDEX`
(`allowed_actions_cycle_review_id_idx`, `cycle_reviews_user_id_idx`,
`personal_records_set_log_id_idx`), 11 `ALTER TABLE … ADD CONSTRAINT` FKs on the
four new tables, plus 1 `ALTER TABLE "plan_drafts" ADD CONSTRAINT
"plan_drafts_cycle_review_id_cycle_reviews_id_fk" … ON DELETE set null`.
Inline `UNIQUE` constraints ride the `CREATE TABLE`s
(`personal_records_user_exercise_category_key`,
`estimated_1rms_set_log_id_key`, `cycle_reviews_cycle_id_key`).
No `ALTER COLUMN`, no `DROP`, no change to any existing table other than that
single added FK constraint.

**plan_drafts FK: included.** drizzle-kit emitted it as a bare `ADD CONSTRAINT`
with no column change, which is the condition the phase set.

## Decisions the spec left open

- `personal_records.exercise_id` and `estimated_1rms.exercise_id` use
  `ON DELETE restrict`, matching `exercise_logs`/`planned_exercises`: history is
  not erasable by deleting the catalog row under it.
- `allowed_actions.exercise_id` uses `ON DELETE set null` (like
  `movement_restrictions.exercise_id`), so a catalog deletion is not blocked by
  a derived review row. The spec named `set null` only for `workout_day_id`.
- `allowed_actions.blocking_reasons` is `NOT NULL DEFAULT '[]'::jsonb`, because
  the contract's `blockingReasons` is a non-nullable array.
- `cycle_reviews.metrics` is `$type<ReviewMetrics>()` and
  `blocking_reasons` is `$type<AllowedActionBlockingReason[]>()` — type-only
  imports from the shared contract, so drizzle-kit never loads zod.
- `REVIEW_EXERCISE_STATUSES` is `[...PRESCRIPTION_KINDS, "pain"]` rather than a
  restated union, so the review's status vocabulary cannot drift from the
  engine's.
- `z.unknown()` for `current`/`proposed` still infers them as **required** keys
  (verified), so `AllowedActionView` matches the spec block exactly.

## Commands run

| Command                                        | Result                                 |
| ---------------------------------------------- | -------------------------------------- |
| `pnpm db:generate`                             | 0017 written, renamed, journal updated |
| `pnpm typecheck`                               | pass                                   |
| `pnpm lint`                                    | pass                                   |
| `pnpm exec prettier --check src tests drizzle` | pass (`drizzle/` is prettier-ignored)  |
| `pnpm test` (unit + dom)                       | 148 files, 1911 tests pass             |

Not run, per instructions: integration project, build, e2e, `db:migrate`.

## For the controller

- Back up, then migrate dev, test and e2e databases with `0017`. It applies to
  an empty database and only adds objects, so no data rewrite.
- Run `tests/integration/workout-schema-constraints.test.ts` after migrating —
  its new case is written but unexecuted here.
- `docs/DATA_MODEL.md` still lists `progression_decisions` and lacks the
  `position` column on `allowed_actions`; the plan says DATA_MODEL is amended,
  but that edit is not in this phase's deliverables and I left the doc alone.

Status: DONE
Summary: Four additive tables plus the four enums, migration
`0017_records-and-cycle-reviews.sql` (creates only, plus the one `plan_drafts`
FK constraint), and the shared zod review contract with its unit test; the
integration case for the record unique key is written but unrun.
Concerns: `AllowedAction.kind` in the planning contract stays `string` because
narrowing it to `AllowedActionKind` fails the existing fake-gateway fixture;
`DATA_MODEL.md` amendments are outstanding and owned elsewhere.
