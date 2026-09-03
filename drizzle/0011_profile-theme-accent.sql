ALTER TABLE "user_profiles" ADD COLUMN "theme" text DEFAULT 'dark' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "accent" text DEFAULT 'lime' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_theme_check" CHECK ("user_profiles"."theme" in ('dark', 'light'));--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_accent_check" CHECK ("user_profiles"."accent" in ('lime', 'sky', 'orange', 'violet', 'pink', 'red', 'teal', 'gold'));