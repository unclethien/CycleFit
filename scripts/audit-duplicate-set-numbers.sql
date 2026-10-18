-- Read-only audit: set rows that share a number and side within one exercise.
--
-- The unique index on set_logs (exercise_log_id, set_number, side) cannot be
-- built while two rows of one exercise log share a number and side. The
-- migration that adds it keeps every such row and moves all but one of each
-- group to a number above the highest the exercise log uses: the row completed
-- earliest, then the lowest id, stays where it is. This counts what that will
-- touch, so a surprising number is understood before the deploy proceeds.
--
-- Run it against the production database BEFORE migrating, with the app still
-- running (it changes nothing, so a stop costs no downtime). DATABASE_URL names
-- the compose service host, so run psql inside the postgres container:
--
--   docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
--     -v ON_ERROR_STOP=1 < scripts/audit-duplicate-set-numbers.sql
--
-- Expected result on a database that only ever saw planned sets: every count in
-- the first query is zero and the second query returns no rows. Anything else
-- is a double-tapped "Add set" or two devices on one workout. Nothing is lost
-- either way: rows are renumbered, never removed.
--
-- The second query lists the affected exercise logs, newest first, with how many
-- rows move and how many of those carry a completed set, so a person can look at
-- the workouts before the numbers change.

BEGIN READ ONLY;

WITH "ranked" AS (
  SELECT
    "id",
    "exercise_log_id",
    "set_number",
    "side",
    "completed",
    row_number() OVER (
      PARTITION BY "exercise_log_id", "set_number", "side"
      ORDER BY "completed_at" ASC NULLS LAST, "id" ASC
    ) AS "duplicate_rank"
  FROM "set_logs"
)
SELECT
  count(DISTINCT ("exercise_log_id", "set_number", "side"))
    FILTER (WHERE "duplicate_rank" > 1) AS "duplicate_groups",
  count(*) FILTER (WHERE "duplicate_rank" > 1) AS "rows_to_renumber",
  count(*) FILTER (WHERE "duplicate_rank" > 1 AND "completed") AS "completed_rows_to_renumber",
  count(DISTINCT "exercise_log_id") FILTER (WHERE "duplicate_rank" > 1)
    AS "exercise_logs_affected"
FROM "ranked";

WITH "ranked" AS (
  SELECT
    "id",
    "exercise_log_id",
    "completed",
    row_number() OVER (
      PARTITION BY "exercise_log_id", "set_number", "side"
      ORDER BY "completed_at" ASC NULLS LAST, "id" ASC
    ) AS "duplicate_rank"
  FROM "set_logs"
)
SELECT
  "session"."id" AS "session_id",
  "session"."user_id",
  "session"."started_at",
  "log"."id" AS "exercise_log_id",
  "log"."exercise_name_snapshot" AS "exercise",
  count(*) AS "rows_to_renumber",
  count(*) FILTER (WHERE "ranked"."completed") AS "completed_rows"
FROM "ranked"
JOIN "exercise_logs" AS "log" ON "log"."id" = "ranked"."exercise_log_id"
JOIN "workout_sessions" AS "session" ON "session"."id" = "log"."session_id"
WHERE "ranked"."duplicate_rank" > 1
GROUP BY "session"."id", "session"."user_id", "session"."started_at", "log"."id",
  "log"."exercise_name_snapshot"
ORDER BY "session"."started_at" DESC, "log"."id";

ROLLBACK;
