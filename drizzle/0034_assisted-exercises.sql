-- Assisted exercises: a flag on the exercise, the value personal records can
-- take for them, and a repair of sets that recorded the assistance as a load.
--
-- Band- and machine-assisted moves were catalogued as plain strength, and the
-- Assist field only appeared when a plan row carried an assisted target, which
-- no planner ever writes. Lifters therefore typed the band's help into LOAD,
-- which counted as weight lifted in volume, heaviest-set and e1RM figures.
--
-- 1. exercises.assisted (NOT NULL, default false) says a set of the exercise
--    records assistance and never a load. The catalog rows named for a band or
--    a machine take it: "Superband Assisted ..." today. Hand-, wall- and
--    plate-assisted moves stay false, because their help cannot be measured.
--    Only built-in rows (created_by IS NULL) in a modality that assistance can
--    apply to (strength, bodyweight) are touched.
--
-- 2. personal_record_category gains 'least_assistance', the record an assisted
--    lift can set. Nothing in this migration uses the value: the migrator runs
--    every pending migration in ONE transaction, and PostgreSQL refuses to use
--    an enum value in the transaction that added it. It is written by the app
--    after this commits.
--
-- 3. Repair. On a flagged exercise, a set that holds a load and no assistance
--    had the assistance typed as the load: the load moves to assisted_load_kg
--    and load_kg is cleared. Added load and the bodyweight snapshot are left as
--    they are. Everything derived from the wrong column goes with it: the
--    estimated 1RM rows of those sets, and the person's highest-load,
--    highest-estimate and most-reps-at-load records for that exercise (a record
--    can only be rebuilt from the sets that remain, and none of them is a load).
--    One statement, so the sets and the user/exercise pairs they name are read
--    from the same snapshot.
--
-- Run scripts/audit-assisted-sets.sql before this migration: it lists the sets
-- step 3 will move. Migrate with the app stopped; the statements below change a
-- handful of rows.
--
-- Rollback, after a backup. The flag and the enum value are inert once nothing
-- reads them, and an enum value cannot be dropped; the repair is undone from
-- the backup, because a set that was moved is indistinguishable from one that
-- was logged as assistance:
--   ALTER TABLE exercises DROP COLUMN assisted;
--   DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
ALTER TABLE "exercises" ADD COLUMN "assisted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "exercises"
SET "assisted" = true
WHERE "created_by" IS NULL
  AND "modality" IN ('strength', 'bodyweight')
  AND "name" ~* '\m(superband|band|machine) assisted\M';--> statement-breakpoint
ALTER TYPE "public"."personal_record_category" ADD VALUE 'least_assistance';--> statement-breakpoint
WITH "repaired" AS (
  UPDATE "set_logs" AS "s"
  SET "assisted_load_kg" = "s"."load_kg",
      "load_kg" = NULL
  FROM "exercise_logs" AS "l"
  JOIN "exercises" AS "e" ON "e"."id" = "l"."exercise_id"
  JOIN "workout_sessions" AS "w" ON "w"."id" = "l"."session_id"
  WHERE "l"."id" = "s"."exercise_log_id"
    AND "e"."assisted"
    AND "s"."load_kg" IS NOT NULL
    AND "s"."assisted_load_kg" IS NULL
  RETURNING "s"."id" AS "set_log_id", "w"."user_id", "l"."exercise_id"
),
"cleared_estimates" AS (
  DELETE FROM "estimated_1rms"
  WHERE "set_log_id" IN (SELECT "set_log_id" FROM "repaired")
  RETURNING 1
)
DELETE FROM "personal_records" AS "r"
USING (SELECT DISTINCT "user_id", "exercise_id" FROM "repaired") AS "affected"
WHERE "r"."user_id" = "affected"."user_id"
  AND "r"."exercise_id" = "affected"."exercise_id"
  AND "r"."category" IN ('highest_load', 'highest_e1rm', 'most_reps_at_load');
