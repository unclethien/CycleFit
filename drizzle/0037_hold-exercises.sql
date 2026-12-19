-- Hold exercises: the catalog's true holds become isometric, so they are
-- planned and logged in seconds like a dead hang.
--
-- The catalog filed Forearm Plank, Side Plank and 44 other holds as bodyweight
-- or strength, which log reps. Its "Isometric Hold" tag cannot be used to find
-- them: bodyweight equipment wins over it, secondary equipment such as a bench
-- or rings sends an apparatus plank to strength, and it also tags moving
-- exercises. The import now checks a reviewed list first
-- (src/server/imports/exercise-database/hold-exercises.ts); this migration
-- moves the rows an earlier import already wrote.
--
-- Rows are matched by slug, which is unique, never by name, which is not.
-- Only catalog rows (created_by IS NULL) that are not assisted and are still
-- bodyweight or strength change. A custom exercise with a listed name has its
-- own slug and is left alone, and so is a row that lost its owner before
-- migration 0030 and keeps a custom slug. `load_type` is display-only and is
-- not touched.
--
-- Catalogued as bodyweight before this migration (20):
--   bodyweight-forearm-plank, bodyweight-kneeling-forearm-plank,
--   bodyweight-side-plank, bodyweight-kneeling-side-plank,
--   bodyweight-reverse-plank, bodyweight-hollow-body-hold, bodyweight-wall-sit,
--   bodyweight-alternating-single-leg-wall-sit,
--   bodyweight-isometric-split-squat-hold, bodyweight-l-sit,
--   bodyweight-tuck-l-sit, bodyweight-straddle-l-sit,
--   bodyweight-single-arm-l-sit, bodyweight-manna,
--   bodyweight-wall-facing-handstand, bodyweight-freestanding-handstand,
--   bodyweight-tuck-planche, bodyweight-straddle-planche,
--   bodyweight-full-planche, bodyweight-pseudo-planche-lean
--
-- Catalogued as strength before this migration (26):
--   bodyweight-copenhagen-plank, bodyweight-bent-knee-copenhagen-plank,
--   stability-ball-copenhagen-plank, suspension-copenhagen-plank,
--   single-arm-kettlebell-copenhagen-plank,
--   single-arm-kettlebell-bent-knee-copenhagen-plank,
--   single-arm-kettlebell-bottoms-up-copenhagen-plank,
--   single-arm-kettlebell-bottoms-up-bent-knee-copenhagen-plank,
--   single-arm-dumbbell-copenhagen-plank,
--   single-arm-dumbbell-bent-knee-copenhagen-plank,
--   single-arm-dumbbell-side-plank, parallette-plank,
--   single-arm-parallette-plank, parallette-side-plank, ring-plank,
--   single-arm-ring-plank, ring-side-plank, stability-ball-forearm-plank,
--   stability-ball-single-arm-forearm-plank,
--   stability-ball-feet-elevated-single-arm-forearm-plank,
--   stability-ball-feet-elevated-plank, stability-ball-side-plank,
--   single-arm-suspension-plank, suspension-feet-elevated-plank,
--   suspension-feet-elevated-forearm-plank, suspension-feet-elevated-side-plank
--
-- Rollback. The default rollback keeps this migration: the previous app logs
-- an isometric exercise in seconds already. As a last resort, after a backup,
-- stop if a later migration exists or any of the 46 exercises has logged
-- sets or queued work. Resolve those cases before any reversal. Otherwise,
-- in one transaction, first change any planned row in a cycle that is not
-- archived back to reps (the previous app refuses a time target on a
-- bodyweight or strength row when a plan activates or a workout starts), then
-- run the two statements below with the 20 and 26 slugs above, and delete this
-- migration's ledger row so a later deploy applies it again:
--   UPDATE exercises SET modality = 'bodyweight'
--     WHERE created_by IS NULL AND modality = 'isometric' AND slug IN (<the 20>);
--   UPDATE exercises SET modality = 'strength'
--     WHERE created_by IS NULL AND modality = 'isometric' AND slug IN (<the 26>);
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797639934344
--     AND created_at = (SELECT max(created_at) FROM drizzle.__drizzle_migrations);
-- Roll back the transaction unless exactly one ledger row was deleted.
UPDATE "exercises"
SET "modality" = 'isometric'
WHERE "created_by" IS NULL
  AND "assisted" = false
  AND "modality" IN ('bodyweight', 'strength')
  AND "slug" IN (
    'bodyweight-forearm-plank',
    'bodyweight-kneeling-forearm-plank',
    'bodyweight-side-plank',
    'bodyweight-kneeling-side-plank',
    'bodyweight-reverse-plank',
    'bodyweight-hollow-body-hold',
    'bodyweight-wall-sit',
    'bodyweight-alternating-single-leg-wall-sit',
    'bodyweight-isometric-split-squat-hold',
    'bodyweight-l-sit',
    'bodyweight-tuck-l-sit',
    'bodyweight-straddle-l-sit',
    'bodyweight-single-arm-l-sit',
    'bodyweight-manna',
    'bodyweight-wall-facing-handstand',
    'bodyweight-freestanding-handstand',
    'bodyweight-tuck-planche',
    'bodyweight-straddle-planche',
    'bodyweight-full-planche',
    'bodyweight-pseudo-planche-lean',
    'bodyweight-copenhagen-plank',
    'bodyweight-bent-knee-copenhagen-plank',
    'stability-ball-copenhagen-plank',
    'suspension-copenhagen-plank',
    'single-arm-kettlebell-copenhagen-plank',
    'single-arm-kettlebell-bent-knee-copenhagen-plank',
    'single-arm-kettlebell-bottoms-up-copenhagen-plank',
    'single-arm-kettlebell-bottoms-up-bent-knee-copenhagen-plank',
    'single-arm-dumbbell-copenhagen-plank',
    'single-arm-dumbbell-bent-knee-copenhagen-plank',
    'single-arm-dumbbell-side-plank',
    'parallette-plank',
    'single-arm-parallette-plank',
    'parallette-side-plank',
    'ring-plank',
    'single-arm-ring-plank',
    'ring-side-plank',
    'stability-ball-forearm-plank',
    'stability-ball-single-arm-forearm-plank',
    'stability-ball-feet-elevated-single-arm-forearm-plank',
    'stability-ball-feet-elevated-plank',
    'stability-ball-side-plank',
    'single-arm-suspension-plank',
    'suspension-feet-elevated-plank',
    'suspension-feet-elevated-forearm-plank',
    'suspension-feet-elevated-side-plank'
  );
