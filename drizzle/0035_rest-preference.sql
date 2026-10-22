-- Rest preference: how long the lifter rests between sets, as the rest new
-- plans write.
--
-- Additive: one NOT NULL column with a default of 'standard', which is the rest
-- the app wrote before the choice existed, so every existing profile plans
-- exactly as it did until its owner picks another. The check pins the three
-- presets the planner knows (short, standard, long). Rolling back is dropping
-- the constraint and the column.
ALTER TABLE "user_profiles" ADD COLUMN "rest_preference" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_rest_preference_check" CHECK ("user_profiles"."rest_preference" in ('short', 'standard', 'long'));
