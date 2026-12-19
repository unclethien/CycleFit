-- openGym equipment and exercise instructions.
--
-- 1. exercises.instructions (nullable text): how to do the movement, as the
--    source's numbered steps in plain text, one step per line. The openGym
--    import fills it; the exercise page, the Today preview and the offline
--    details sheet show it as plain text. Existing rows keep NULL.
--
-- 2. Five equipment rows the openGym catalog needs and the workbook never had,
--    filed under the commercial-gym bucket like the cardio machines of 0025 and
--    0026: one Machine row for every pin- or plate-loaded station (leverage and
--    sled machines alike), the Smith machine, the stepmill and the SkiErg.
--    A fifth row, the jump rope, goes under home-basic with the bands.
--    Inserted idempotently. A row an earlier import already wrote without a
--    category gets the bucket, so it is not shown under "Other"; a category
--    someone curated is left alone.
--
-- 3. Saved equipment. The planner offers only what a user saved, so a user
--    whose kit already includes a cable stack or a barbell is in a gym that has
--    machines and a Smith machine: they get both. Idempotent through the
--    user_equipment primary key; the stepmill and the SkiErg are not added,
--    because a gym with a barbell need not have either.
--
-- Rollback, after a backup. The column and the equipment rows are inert once
-- nothing reads them; dropping an equipment row cascades to user_equipment and
-- exercise_equipment, so only do so before the openGym import has used it:
--   DELETE FROM user_equipment WHERE equipment_id IN (SELECT id FROM equipment WHERE slug IN ('machine', 'smith-machine'));
--   DELETE FROM equipment WHERE slug IN ('machine', 'smith-machine', 'stepmill', 'ski-erg', 'jump-rope');
--   ALTER TABLE exercises DROP COLUMN instructions;
--   DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
ALTER TABLE "exercises" ADD COLUMN "instructions" text;--> statement-breakpoint
INSERT INTO "equipment" ("id", "name", "slug", "category") VALUES (gen_random_uuid(), 'Machine', 'machine', 'commercial-gym'), (gen_random_uuid(), 'Smith Machine', 'smith-machine', 'commercial-gym'), (gen_random_uuid(), 'Stepmill', 'stepmill', 'commercial-gym'), (gen_random_uuid(), 'SkiErg', 'ski-erg', 'commercial-gym'), (gen_random_uuid(), 'Jump Rope', 'jump-rope', 'home-basic') ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "equipment" SET "category" = CASE WHEN "slug" = 'jump-rope' THEN 'home-basic' ELSE 'commercial-gym' END WHERE "slug" IN ('machine', 'smith-machine', 'stepmill', 'ski-erg', 'jump-rope') AND "category" IS NULL;--> statement-breakpoint
INSERT INTO "user_equipment" ("user_id", "equipment_id")
SELECT DISTINCT "owned"."user_id", "added"."id"
FROM "user_equipment" AS "owned"
JOIN "equipment" AS "had" ON "had"."id" = "owned"."equipment_id"
CROSS JOIN "equipment" AS "added"
WHERE "had"."slug" IN ('cable', 'barbell')
  AND "added"."slug" IN ('machine', 'smith-machine')
ON CONFLICT DO NOTHING;
