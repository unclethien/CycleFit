CREATE TYPE "public"."allowed_action_kind" AS ENUM('keep', 'increase_repetitions', 'increase_weight', 'decrease_weight', 'increase_sets', 'decrease_sets', 'change_rep_range', 'substitute_exercise', 'move_workout', 'shorten_workout', 'add_recovery', 'introduce_inspiration_exercise', 'no_change');--> statement-breakpoint
CREATE TYPE "public"."allowed_action_scope" AS ENUM('exercise', 'workout_day', 'cycle');--> statement-breakpoint
CREATE TYPE "public"."estimated_1rm_formula" AS ENUM('epley', 'brzycki');--> statement-breakpoint
CREATE TYPE "public"."personal_record_category" AS ENUM('highest_load', 'highest_e1rm', 'most_reps_at_load', 'longest_duration', 'longest_distance', 'fastest_pace');--> statement-breakpoint
CREATE TABLE "allowed_actions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cycle_review_id" uuid NOT NULL,
	"action" "allowed_action_kind" NOT NULL,
	"scope" "allowed_action_scope" NOT NULL,
	"exercise_id" uuid,
	"workout_day_id" uuid,
	"current" jsonb,
	"proposed" jsonb,
	"reason_code" text NOT NULL,
	"explanation" text NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"blocking_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cycle_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cycle_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"schema_version" integer NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"adherence_pct" numeric(5, 2) NOT NULL,
	"set_completion_pct" numeric(5, 2) NOT NULL,
	"metrics" jsonb NOT NULL,
	CONSTRAINT "cycle_reviews_cycle_id_key" UNIQUE("cycle_id")
);
--> statement-breakpoint
CREATE TABLE "estimated_1rms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"set_log_id" uuid NOT NULL,
	"formula" "estimated_1rm_formula" NOT NULL,
	"value_kg" numeric(6, 2) NOT NULL,
	"calculated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estimated_1rms_set_log_id_key" UNIQUE("set_log_id")
);
--> statement-breakpoint
CREATE TABLE "personal_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"category" "personal_record_category" NOT NULL,
	"value" numeric(8, 2) NOT NULL,
	"secondary_value" numeric(8, 2),
	"set_log_id" uuid NOT NULL,
	"achieved_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_records_user_exercise_category_key" UNIQUE("user_id","exercise_id","category")
);
--> statement-breakpoint
ALTER TABLE "allowed_actions" ADD CONSTRAINT "allowed_actions_cycle_review_id_cycle_reviews_id_fk" FOREIGN KEY ("cycle_review_id") REFERENCES "public"."cycle_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allowed_actions" ADD CONSTRAINT "allowed_actions_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allowed_actions" ADD CONSTRAINT "allowed_actions_workout_day_id_workout_days_id_fk" FOREIGN KEY ("workout_day_id") REFERENCES "public"."workout_days"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_reviews" ADD CONSTRAINT "cycle_reviews_cycle_id_training_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."training_cycles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_reviews" ADD CONSTRAINT "cycle_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimated_1rms" ADD CONSTRAINT "estimated_1rms_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimated_1rms" ADD CONSTRAINT "estimated_1rms_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimated_1rms" ADD CONSTRAINT "estimated_1rms_set_log_id_set_logs_id_fk" FOREIGN KEY ("set_log_id") REFERENCES "public"."set_logs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_records" ADD CONSTRAINT "personal_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_records" ADD CONSTRAINT "personal_records_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_records" ADD CONSTRAINT "personal_records_set_log_id_set_logs_id_fk" FOREIGN KEY ("set_log_id") REFERENCES "public"."set_logs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "allowed_actions_cycle_review_id_idx" ON "allowed_actions" USING btree ("cycle_review_id");--> statement-breakpoint
CREATE INDEX "cycle_reviews_user_id_idx" ON "cycle_reviews" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "personal_records_set_log_id_idx" ON "personal_records" USING btree ("set_log_id");--> statement-breakpoint
ALTER TABLE "plan_drafts" ADD CONSTRAINT "plan_drafts_cycle_review_id_cycle_reviews_id_fk" FOREIGN KEY ("cycle_review_id") REFERENCES "public"."cycle_reviews"("id") ON DELETE set null ON UPDATE no action;