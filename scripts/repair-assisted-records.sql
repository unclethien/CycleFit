-- One-off: write the "least assistance" records for sets already logged as
-- assistance, after the assisted-exercises migration.
--
-- The migration moves mis-logged assistance out of load_kg and deletes the
-- load-based records and estimates that were built from it, but it cannot write
-- the new record: the migrator runs in one transaction and PostgreSQL refuses
-- to use an enum value in the transaction that added it. So this runs after the
-- migration has committed, with psql, because the production image does not ship
-- src/ and scripts/backfill-records.ts cannot run there.
--
-- For every (user, exercise) with an assisted set and no least_assistance
-- record, it inserts the best such set under the rule the app applies when a
-- workout finishes (src/domain/records/prs.ts):
--   * a completed, non-warm-up set of a finished workout, logged in a reps
--     modality (strength or bodyweight; holds and cardio have no such record),
--   * with assistance above zero, no external load (load + added load is zero),
--     and at least one rep,
--   * lowest assistance wins; at equal assistance, more reps; at a full tie the
--     earliest set, then the lower set number.
-- value is the assistance in kilograms, secondary_value the reps, achieved_at the
-- set's own instant (its completed_at, else the workout's), exactly as the app
-- stores them. tests/integration/assisted-records.test.ts proves the rows
-- equal what refreshing the sessions writes.
--
-- Idempotent: an existing record is never touched (ON CONFLICT DO NOTHING on the
-- (user, exercise, category) key), so a second run inserts nothing, and a record
-- the app has since written stays as the app wrote it. It takes each affected
-- person's records lock first, the same advisory lock a finishing workout takes,
-- so it is safe with the app running.
--
-- The id is a random v4 UUID (gen_random_uuid): the column has no default and
-- the app mints v7 ids, but nothing reads an id's order.
--
--   docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
--     -v ON_ERROR_STOP=1 < scripts/repair-assisted-records.sql
--
-- Prints the rows it inserted: on the production database at the time of
-- writing, one, for "Superband Assisted Bar Chin Up".

BEGIN;

-- Same key and hash as RECORDS_LOCK_KEY and lockOwnerRecords, in a fixed user
-- order so two runs could not deadlock.
SELECT pg_advisory_xact_lock(8471025, hashtext("owner"."user_id"::text))
FROM (
  SELECT DISTINCT "w"."user_id"
  FROM "set_logs" AS "s"
  JOIN "exercise_logs" AS "l" ON "l"."id" = "s"."exercise_log_id"
  JOIN "workout_sessions" AS "w" ON "w"."id" = "l"."session_id"
  WHERE "s"."assisted_load_kg" > 0
  ORDER BY "w"."user_id"
) AS "owner";

WITH "candidates" AS (
  SELECT DISTINCT ON ("w"."user_id", "l"."exercise_id")
    "w"."user_id",
    "l"."exercise_id",
    round("s"."assisted_load_kg", 2) AS "value",
    "s"."reps"::numeric AS "secondary_value",
    "s"."id" AS "set_log_id",
    coalesce("s"."completed_at", "w"."completed_at", "w"."started_at") AS "achieved_at"
  FROM "set_logs" AS "s"
  JOIN "exercise_logs" AS "l" ON "l"."id" = "s"."exercise_log_id"
  JOIN "workout_sessions" AS "w" ON "w"."id" = "l"."session_id"
  WHERE "w"."status" = 'completed'
    AND "s"."completed"
    AND NOT "s"."is_warmup"
    AND "l"."exercise_modality_snapshot" IN ('strength', 'bodyweight')
    AND "s"."assisted_load_kg" > 0
    AND coalesce("s"."load_kg", 0) + coalesce("s"."added_load_kg", 0) <= 0
    AND coalesce("s"."reps", 0) >= 1
  ORDER BY
    "w"."user_id",
    "l"."exercise_id",
    "s"."assisted_load_kg" ASC,
    "s"."reps" DESC,
    coalesce("s"."completed_at", "w"."completed_at", "w"."started_at") ASC,
    "s"."set_number" ASC,
    "s"."id" ASC
)
INSERT INTO "personal_records" (
  "id",
  "user_id",
  "exercise_id",
  "category",
  "value",
  "secondary_value",
  "set_log_id",
  "achieved_at"
)
SELECT
  gen_random_uuid(),
  "user_id",
  "exercise_id",
  'least_assistance',
  "value",
  "secondary_value",
  "set_log_id",
  "achieved_at"
FROM "candidates"
ON CONFLICT ("user_id", "exercise_id", "category") DO NOTHING
RETURNING "user_id", "exercise_id", "value", "secondary_value", "set_log_id";

COMMIT;
