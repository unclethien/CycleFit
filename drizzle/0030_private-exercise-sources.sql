-- Makes inspiration-derived provenance private to its creator and lets a user's
-- custom exercises go with the user.
--
-- 1. exercise_sources.owner_id: whose an inspiration source is. Null stays
--    correct for a dataset, the importer and the shared 'user' row.
-- 2. exercises.created_by now cascades, so deleting a user removes the
--    exercises, sources and aliases that only they could see.
-- 3. The history tables' foreign keys to exercises change from RESTRICT to
--    NO ACTION DEFERRABLE INITIALLY DEFERRED (written by hand: the schema
--    builder cannot express it). Both still refuse to delete an exercise
--    somebody's history uses, but the check now runs at commit, so deleting a
--    user can remove their exercises together with their own plans and logs
--    instead of failing on whichever the database happens to cascade first.
--    Another user's history that still points at the exercise fails the commit.
--
-- Dropping and re-adding those foreign keys takes an ACCESS EXCLUSIVE lock on
-- exercises, planned_exercises, exercise_logs, estimated_1rms and
-- personal_records. Migrate with the app stopped.
--
-- Run scripts/audit-cross-user-exercises.sql before this migration: it counts
-- plans, logs and links that already point from one user at another user's
-- private exercise. Those rows keep working in the database but the app stops
-- resolving them once private exercises are scoped to their creator.
--
-- Rollback, after a backup:
--   ALTER TABLE exercises DROP CONSTRAINT exercises_created_by_users_id_fk;
--   ALTER TABLE exercises ADD CONSTRAINT exercises_created_by_users_id_fk
--     FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE set null;
--   (and, for each of exercise_logs, planned_exercises, estimated_1rms and
--   personal_records, drop <table>_exercise_id_exercises_id_fk and add it back
--   with ON DELETE restrict, not deferrable)
--   DROP INDEX exercise_sources_owner_id_idx;
--   ALTER TABLE exercise_sources DROP COLUMN owner_id;
--   (Source rows cloned below stay as separate, identical rows; they are
--   harmless to the older code.)

ALTER TABLE "exercises" DROP CONSTRAINT "exercises_created_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "exercise_logs" DROP CONSTRAINT "exercise_logs_exercise_id_exercises_id_fk";
--> statement-breakpoint
ALTER TABLE "planned_exercises" DROP CONSTRAINT "planned_exercises_exercise_id_exercises_id_fk";
--> statement-breakpoint
ALTER TABLE "estimated_1rms" DROP CONSTRAINT "estimated_1rms_exercise_id_exercises_id_fk";
--> statement-breakpoint
ALTER TABLE "personal_records" DROP CONSTRAINT "personal_records_exercise_id_exercises_id_fk";
--> statement-breakpoint
ALTER TABLE "exercise_sources" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "exercise_sources" ADD CONSTRAINT "exercise_sources_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercises" ADD CONSTRAINT "exercises_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_logs" ADD CONSTRAINT "exercise_logs_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "planned_exercises" ADD CONSTRAINT "planned_exercises_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "estimated_1rms" ADD CONSTRAINT "estimated_1rms_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "personal_records" ADD CONSTRAINT "personal_records_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
CREATE INDEX "exercise_sources_owner_id_idx" ON "exercise_sources" USING btree ("owner_id");--> statement-breakpoint

-- Backfill. Before this migration one inspiration source row could be shared by
-- every user who approved a clip from the same link. Each user now needs their
-- own row: the lowest user id keeps the original, every other creator of that
-- source gets a copy and their exercises are repointed to it.
CREATE TEMPORARY TABLE "_inspiration_source_clones" ON COMMIT DROP AS
SELECT
  "creators"."source_id" AS "source_id",
  "creators"."user_id" AS "user_id",
  gen_random_uuid() AS "new_id"
FROM (
  SELECT
    "e"."source_id" AS "source_id",
    "e"."created_by" AS "user_id",
    row_number() OVER (PARTITION BY "e"."source_id" ORDER BY "e"."created_by") AS "position"
  FROM (
    SELECT DISTINCT "exercises"."source_id", "exercises"."created_by"
    FROM "exercises"
    JOIN "exercise_sources" ON "exercise_sources"."id" = "exercises"."source_id"
    WHERE "exercise_sources"."kind" = 'inspiration'
      AND "exercises"."created_by" IS NOT NULL
  ) AS "e"
) AS "creators"
WHERE "creators"."position" > 1;--> statement-breakpoint
INSERT INTO "exercise_sources" ("id", "name", "url", "version", "license", "attribution", "kind", "owner_id", "created_at")
SELECT
  "clone"."new_id",
  "source"."name",
  "source"."url",
  "source"."version",
  "source"."license",
  "source"."attribution",
  "source"."kind",
  "clone"."user_id",
  "source"."created_at"
FROM "_inspiration_source_clones" AS "clone"
JOIN "exercise_sources" AS "source" ON "source"."id" = "clone"."source_id";--> statement-breakpoint
UPDATE "exercises"
SET "source_id" = "clone"."new_id"
FROM "_inspiration_source_clones" AS "clone"
WHERE "exercises"."source_id" = "clone"."source_id"
  AND "exercises"."created_by" = "clone"."user_id";--> statement-breakpoint
UPDATE "exercise_sources"
SET "owner_id" = (
  SELECT "exercises"."created_by"
  FROM "exercises"
  WHERE "exercises"."source_id" = "exercise_sources"."id"
    AND "exercises"."created_by" IS NOT NULL
  ORDER BY "exercises"."created_by"
  LIMIT 1
)
WHERE "exercise_sources"."kind" = 'inspiration'
  AND "exercise_sources"."owner_id" IS NULL;
