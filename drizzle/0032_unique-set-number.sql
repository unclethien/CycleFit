-- One row per set number and side within an exercise.
--
-- Nothing stopped two rows of one exercise log sharing a set number and side
-- (the index on these columns was not unique), and a double-tapped "Add set" or
-- two devices on one workout could write such a pair. The set list then showed
-- two rows with one number and a later write to "set 3" could mean either.
--
-- 1. Existing duplicates keep every row. Within each (exercise log, number,
--    side) the row completed earliest, then the lowest id (ids are time-ordered),
--    stays on its number; every other row moves to a number above the highest
--    one the exercise log already uses. The moved rows are numbered in the order
--    of their old number and then their rank, so the left and right rows of one
--    unilateral set move to the same new number together. No row is deleted and
--    no measurement is touched.
-- 2. The non-unique index on (exercise_log_id, set_number) is replaced by a
--    unique one on (exercise_log_id, set_number, side). Unilateral work is two
--    rows sharing a number, one per side, so the side belongs to the key; side
--    is NOT NULL, so a plain unique index is enough. The new index still leads
--    with the exercise log, so the set listing reads it as before.
--
-- Run scripts/audit-duplicate-set-numbers.sql before this migration: it counts
-- the rows step 1 will renumber. Zero is the expected answer on a database that
-- only ever saw planned sets.
--
-- Creating the unique index locks set_logs against writes while it builds.
-- Migrate with the app stopped.
--
-- Rollback, after a backup (the renumbering is not undone; the numbers it chose
-- are as valid as the ones they replaced):
--   DROP INDEX set_logs_exercise_log_id_set_number_side_idx;
--   CREATE INDEX set_logs_exercise_log_id_set_number_idx
--     ON set_logs (exercise_log_id, set_number);
WITH "ranked" AS (
  SELECT
    "id",
    "exercise_log_id",
    "set_number",
    row_number() OVER (
      PARTITION BY "exercise_log_id", "set_number", "side"
      ORDER BY "completed_at" ASC NULLS LAST, "id" ASC
    ) AS "duplicate_rank"
  FROM "set_logs"
),
"highest" AS (
  SELECT "exercise_log_id", max("set_number") AS "set_number"
  FROM "set_logs"
  GROUP BY "exercise_log_id"
),
"moved" AS (
  SELECT
    "ranked"."id",
    "highest"."set_number" + dense_rank() OVER (
      PARTITION BY "ranked"."exercise_log_id"
      ORDER BY "ranked"."set_number", "ranked"."duplicate_rank"
    ) AS "new_number"
  FROM "ranked"
  JOIN "highest" ON "highest"."exercise_log_id" = "ranked"."exercise_log_id"
  WHERE "ranked"."duplicate_rank" > 1
)
UPDATE "set_logs"
SET "set_number" = "moved"."new_number"
FROM "moved"
WHERE "set_logs"."id" = "moved"."id";--> statement-breakpoint
DROP INDEX "set_logs_exercise_log_id_set_number_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "set_logs_exercise_log_id_set_number_side_idx" ON "set_logs" USING btree ("exercise_log_id","set_number","side");
