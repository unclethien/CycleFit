-- Makes the alias an inspiration link teaches private to the user who linked.
--
-- Linking a clip to an exercise records the clip's name as an alias, and the
-- alias table had no owner, so a name one user gave a clip showed on a shared
-- catalog exercise's page and matched in every user's library search.
--
-- 1. exercise_aliases.owner_id: null for the catalog's aliases, which everyone
--    reads; the linking user for an inspiration alias.
-- 2. The (exercise, alias) key gains the owner, with nulls not distinct, so
--    the catalog keeps one row per alias and two users may own the same words.
-- 3. Backfill: each existing inspiration alias goes to the user whose linked
--    candidate wrote it (the alias text is the candidate's proposed name; the
--    earliest decision wins, since the old key let only the first one in). An
--    inspiration alias no linked candidate accounts for cannot be attributed,
--    and leaving it shared is the leak, so it is deleted.
ALTER TABLE "exercise_aliases" DROP CONSTRAINT "exercise_aliases_exercise_id_normalized_alias_key";--> statement-breakpoint
ALTER TABLE "exercise_aliases" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "exercise_aliases" ADD CONSTRAINT "exercise_aliases_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
UPDATE "exercise_aliases" AS "alias"
SET "owner_id" = "linked"."user_id"
FROM (
  SELECT DISTINCT ON ("candidate"."resolved_exercise_id", "candidate"."proposed_name")
    "candidate"."resolved_exercise_id",
    "candidate"."proposed_name",
    "inspiration"."user_id"
  FROM "exercise_candidates" AS "candidate"
  JOIN "inspirations" AS "inspiration" ON "inspiration"."id" = "candidate"."inspiration_id"
  WHERE "candidate"."status" = 'linked'
    AND "candidate"."resolved_exercise_id" IS NOT NULL
  ORDER BY
    "candidate"."resolved_exercise_id",
    "candidate"."proposed_name",
    "candidate"."decided_at" ASC NULLS LAST,
    "candidate"."id" ASC
) AS "linked"
WHERE "alias"."source" = 'inspiration'
  AND "alias"."exercise_id" = "linked"."resolved_exercise_id"
  AND "alias"."alias" = "linked"."proposed_name";--> statement-breakpoint
DELETE FROM "exercise_aliases" WHERE "source" = 'inspiration' AND "owner_id" IS NULL;--> statement-breakpoint
ALTER TABLE "exercise_aliases" ADD CONSTRAINT "exercise_aliases_exercise_id_normalized_alias_owner_key" UNIQUE NULLS NOT DISTINCT("exercise_id","normalized_alias","owner_id");