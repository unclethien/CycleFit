-- Read-only audit: references from one user to another user's private exercise.
--
-- A private exercise is one with exercises.created_by set. Each user sees only
-- their own, so a row that points from user B at an exercise created by user A
-- (A <> B) stops resolving once the library is scoped to its creator: a plan
-- day cannot be activated or started, a logged exercise keeps its snapshot but
-- loses its live exercise, and a saved link or preference points at nothing the
-- owner of the row can see.
--
-- Run it against the production database BEFORE migrating, with the app still
-- running (it changes nothing, so a stop costs no downtime). DATABASE_URL names
-- the compose service host, so run psql inside the postgres container:
--
--   docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
--     -v ON_ERROR_STOP=1 < scripts/audit-cross-user-exercises.sql
--
-- Expected result on a healthy database: no rows from the first query, a count
-- from the second, and no rows from the third. Any row names the pair
-- (user_b referencing user_a), the place and how many references. Nothing in
-- the application could create one through the UI, so a hit means a manual
-- edit or a bug worth understanding before the deploy proceeds.
--
-- Where a table carries no user of its own, the user is derived the same way
-- the app derives it: a plan day belongs to its cycle's user, a logged exercise
-- to its session's user, an alias to the user whose inspiration candidate
-- linked it, a variant to the creator of its variant exercise.

BEGIN READ ONLY;

SELECT "where_found", "user_b", "user_a", "references"
FROM (
  -- Plan rows: a planned exercise in B's cycle whose exercise is A's.
  SELECT
    'planned_exercises' AS "where_found",
    "cycle"."user_id" AS "user_b",
    "exercise"."created_by" AS "user_a",
    count(*) AS "references"
  FROM "planned_exercises" AS "planned"
  JOIN "workout_days" AS "day" ON "day"."id" = "planned"."workout_day_id"
  JOIN "training_cycles" AS "cycle" ON "cycle"."id" = "day"."cycle_id"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "planned"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "cycle"."user_id"
  GROUP BY "cycle"."user_id", "exercise"."created_by"

  UNION ALL

  -- History: a logged exercise in B's session whose exercise is A's.
  SELECT
    'exercise_logs',
    "session"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "exercise_logs" AS "log"
  JOIN "workout_sessions" AS "session" ON "session"."id" = "log"."session_id"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "log"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "session"."user_id"
  GROUP BY "session"."user_id", "exercise"."created_by"

  UNION ALL

  -- The sets under those logged exercises.
  SELECT
    'set_logs',
    "session"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "set_logs" AS "set"
  JOIN "exercise_logs" AS "log" ON "log"."id" = "set"."exercise_log_id"
  JOIN "workout_sessions" AS "session" ON "session"."id" = "log"."session_id"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "log"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "session"."user_id"
  GROUP BY "session"."user_id", "exercise"."created_by"

  UNION ALL

  -- Aliases B added to A's exercise: the only way an alias reaches an exercise
  -- is a linked inspiration candidate, so the linking user is B.
  SELECT
    'exercise_aliases',
    "inspiration"."user_id",
    "exercise"."created_by",
    count(DISTINCT "alias"."id")
  FROM "exercise_candidates" AS "candidate"
  JOIN "inspirations" AS "inspiration" ON "inspiration"."id" = "candidate"."inspiration_id"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "candidate"."resolved_exercise_id"
  JOIN "exercise_aliases" AS "alias"
    ON "alias"."exercise_id" = "exercise"."id"
   AND "alias"."source" = 'inspiration'
  WHERE "candidate"."status" = 'linked'
    AND "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "inspiration"."user_id"
  GROUP BY "inspiration"."user_id", "exercise"."created_by"

  UNION ALL

  -- Inspiration candidates of B resolved to A's exercise (link, new variant).
  SELECT
    'exercise_candidates',
    "inspiration"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "exercise_candidates" AS "candidate"
  JOIN "inspirations" AS "inspiration" ON "inspiration"."id" = "candidate"."inspiration_id"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "candidate"."resolved_exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "inspiration"."user_id"
  GROUP BY "inspiration"."user_id", "exercise"."created_by"

  UNION ALL

  -- Variant links between two users' exercises: B's exercise as the variant of
  -- (or the base for) A's. The pair is read from the variant's creator.
  SELECT
    'exercise_variants',
    "variant"."created_by",
    "base"."created_by",
    count(*)
  FROM "exercise_variants" AS "link"
  JOIN "exercises" AS "base" ON "base"."id" = "link"."base_exercise_id"
  JOIN "exercises" AS "variant" ON "variant"."id" = "link"."variant_exercise_id"
  WHERE "base"."created_by" IS NOT NULL
    AND "variant"."created_by" IS NOT NULL
    AND "base"."created_by" <> "variant"."created_by"
  GROUP BY "variant"."created_by", "base"."created_by"

  UNION ALL

  -- B's favourites, dislikes and interest scores on A's exercise.
  SELECT
    'user_exercise_preferences',
    "preference"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "user_exercise_preferences" AS "preference"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "preference"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "preference"."user_id"
  GROUP BY "preference"."user_id", "exercise"."created_by"

  UNION ALL

  -- B's saved import mappings that resolve a workout name to A's exercise.
  SELECT
    'exercise_name_mappings',
    "mapping"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "exercise_name_mappings" AS "mapping"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "mapping"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "mapping"."user_id"
  GROUP BY "mapping"."user_id", "exercise"."created_by"

  UNION ALL

  -- B's estimated one-rep maxes and personal records on A's exercise. These
  -- normally follow from the logs above, but they are read on their own by the
  -- stats screens, so they are checked directly.
  SELECT
    'estimated_1rms',
    "e1rm"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "estimated_1rms" AS "e1rm"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "e1rm"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "e1rm"."user_id"
  GROUP BY "e1rm"."user_id", "exercise"."created_by"

  UNION ALL

  SELECT
    'personal_records',
    "record"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "personal_records" AS "record"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "record"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "record"."user_id"
  GROUP BY "record"."user_id", "exercise"."created_by"

  UNION ALL

  -- Rows of B's workout import resolved to A's exercise.
  SELECT
    'workout_import_records',
    "run"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "workout_import_records" AS "import_record"
  JOIN "import_runs" AS "run" ON "run"."id" = "import_record"."import_run_id"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "import_record"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "run"."user_id"
  GROUP BY "run"."user_id", "exercise"."created_by"

  UNION ALL

  -- B's movement restrictions naming A's exercise.
  SELECT
    'movement_restrictions',
    "restriction"."user_id",
    "exercise"."created_by",
    count(*)
  FROM "movement_restrictions" AS "restriction"
  JOIN "exercises" AS "exercise" ON "exercise"."id" = "restriction"."exercise_id"
  WHERE "exercise"."created_by" IS NOT NULL
    AND "exercise"."created_by" <> "restriction"."user_id"
  GROUP BY "restriction"."user_id", "exercise"."created_by"
) AS "found"
ORDER BY "where_found", "user_b", "user_a";

-- Inspiration aliases on shared catalog exercises. Linking a clip to a catalog
-- exercise records the user's own name for it as an alias, and the alias table
-- has no owner, so every user's library search and exercise page reads it.
-- Sizes that leak; it is informational and does not gate the migration.
SELECT count(*) AS "inspiration_aliases_on_catalog"
FROM "exercise_aliases" AS "alias"
JOIN "exercises" AS "exercise" ON "exercise"."id" = "alias"."exercise_id"
WHERE "alias"."source" = 'inspiration'
  AND "exercise"."created_by" IS NULL;

-- Custom or inspiration exercises left in the shared catalog. Before this
-- migration, deleting a user set created_by to null, which turned that user's
-- private exercises into catalog rows every user sees. Expected: no rows. Any
-- row is a deleted user's private exercise, title and link included, and must
-- be resolved (deleted or adopted) before the deploy proceeds.
SELECT "exercise"."id", "exercise"."name", "source"."kind" AS "source_kind"
FROM "exercises" AS "exercise"
LEFT JOIN "exercise_sources" AS "source" ON "source"."id" = "exercise"."source_id"
WHERE "exercise"."created_by" IS NULL
  AND (
    "source"."kind" IN ('inspiration', 'user')
    OR ("source"."id" IS NULL AND "exercise"."source_id" IS NOT NULL)
  )
ORDER BY "exercise"."name";

ROLLBACK;
