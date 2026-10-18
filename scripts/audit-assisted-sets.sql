-- Read-only audit: what the assisted-exercises migration will flag and repair.
--
-- The migration marks every built-in strength or bodyweight exercise named for a
-- band or a machine as assisted (exercises.assisted), then moves the load of
-- each set of those exercises that has a load and no assistance into
-- assisted_load_kg. Estimated 1RMs of the moved sets and the person's
-- highest-load, highest-estimate and most-reps-at-load records for those
-- exercises are deleted with it. This lists all four, using the same name
-- pattern the migration uses, so a surprising row is understood before the
-- deploy proceeds. The column does not exist yet, which is why the pattern is
-- spelled out here.
--
-- Run it against the production database BEFORE the backup and the migration,
-- with the app still running (it changes nothing, so a stop costs no downtime).
-- DATABASE_URL names the compose service host, so run psql inside the postgres
-- container:
--
--   docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
--     -v ON_ERROR_STOP=1 < scripts/audit-assisted-sets.sql
--
-- Expected result on the production database at the time of writing: eight
-- exercises ("Superband Assisted ..."), none of the "Hand", "Wall" or "Plate
-- Assisted" moves, and four sets on "Superband Assisted Bar Chin Up" with a
-- load of 45.36 kg. Anything else deserves a look at the third query before
-- migrating: a set listed there stops counting as weight lifted.

BEGIN READ ONLY;

-- 1. The exercises the migration will flag.
SELECT
  "id",
  "name",
  "modality"
FROM "exercises"
WHERE "created_by" IS NULL
  AND "modality" IN ('strength', 'bodyweight')
  AND "name" ~* '\m(superband|band|machine) assisted\M'
ORDER BY "name";

-- 2. The assisted-sounding exercises it will NOT flag, so a miss is visible.
SELECT
  "id",
  "name",
  "modality"
FROM "exercises"
WHERE "name" ~* 'assisted'
  AND NOT (
    "created_by" IS NULL
    AND "modality" IN ('strength', 'bodyweight')
    AND "name" ~* '\m(superband|band|machine) assisted\M'
  )
ORDER BY "name";

-- 3. The sets it will repair, newest first: what was typed as the load.
SELECT
  "w"."user_id",
  "w"."started_at"::date AS "session_date",
  "e"."name" AS "exercise",
  "s"."set_number",
  "s"."completed",
  "s"."load_kg",
  "s"."reps"
FROM "set_logs" AS "s"
JOIN "exercise_logs" AS "l" ON "l"."id" = "s"."exercise_log_id"
JOIN "workout_sessions" AS "w" ON "w"."id" = "l"."session_id"
JOIN "exercises" AS "e" ON "e"."id" = "l"."exercise_id"
WHERE "e"."created_by" IS NULL
  AND "e"."modality" IN ('strength', 'bodyweight')
  AND "e"."name" ~* '\m(superband|band|machine) assisted\M'
  AND "s"."load_kg" IS NOT NULL
  AND "s"."assisted_load_kg" IS NULL
ORDER BY "w"."started_at" DESC, "l"."id", "s"."set_number";

-- 4. The records and estimates the repair deletes with them.
SELECT
  "r"."user_id",
  "e"."name" AS "exercise",
  "r"."category",
  "r"."value",
  "r"."secondary_value",
  "r"."achieved_at"
FROM "personal_records" AS "r"
JOIN "exercises" AS "e" ON "e"."id" = "r"."exercise_id"
WHERE "r"."category" IN ('highest_load', 'highest_e1rm', 'most_reps_at_load')
  AND ("r"."user_id", "r"."exercise_id") IN (
    SELECT "w"."user_id", "l"."exercise_id"
    FROM "set_logs" AS "s"
    JOIN "exercise_logs" AS "l" ON "l"."id" = "s"."exercise_log_id"
    JOIN "workout_sessions" AS "w" ON "w"."id" = "l"."session_id"
    JOIN "exercises" AS "x" ON "x"."id" = "l"."exercise_id"
    WHERE "x"."created_by" IS NULL
      AND "x"."modality" IN ('strength', 'bodyweight')
      AND "x"."name" ~* '\m(superband|band|machine) assisted\M'
      AND "s"."load_kg" IS NOT NULL
      AND "s"."assisted_load_kg" IS NULL
  )
ORDER BY "r"."user_id", "e"."name", "r"."category";

SELECT count(*) AS "estimated_1rms_to_delete"
FROM "estimated_1rms" AS "m"
WHERE "m"."set_log_id" IN (
  SELECT "s"."id"
  FROM "set_logs" AS "s"
  JOIN "exercise_logs" AS "l" ON "l"."id" = "s"."exercise_log_id"
  JOIN "exercises" AS "x" ON "x"."id" = "l"."exercise_id"
  WHERE "x"."created_by" IS NULL
    AND "x"."modality" IN ('strength', 'bodyweight')
    AND "x"."name" ~* '\m(superband|band|machine) assisted\M'
    AND "s"."load_kg" IS NOT NULL
    AND "s"."assisted_load_kg" IS NULL
);

ROLLBACK;
