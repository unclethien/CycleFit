CREATE TYPE "public"."workout_import_record_status" AS ENUM('imported', 'pending_mapping', 'skipped_duplicate', 'failed');--> statement-breakpoint
CREATE TYPE "public"."push_delivery_status" AS ENUM('sent', 'failed', 'expired');--> statement-breakpoint
ALTER TYPE "public"."planned_exercise_source" ADD VALUE 'refresh';--> statement-breakpoint
ALTER TYPE "public"."progression_strategy" ADD VALUE 'percentage_based';--> statement-breakpoint
ALTER TYPE "public"."progression_strategy" ADD VALUE 'training_max';--> statement-breakpoint
ALTER TYPE "public"."progression_strategy" ADD VALUE 'volume_progression';--> statement-breakpoint
ALTER TYPE "public"."progression_strategy" ADD VALUE 'wave_531';--> statement-breakpoint
ALTER TYPE "public"."allowed_action_kind" ADD VALUE 'refresh_exercise' BEFORE 'no_change';--> statement-breakpoint
CREATE TABLE "exercise_name_mappings" (
	"user_id" uuid NOT NULL,
	"source_name" text NOT NULL,
	"exercise_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exercise_name_mappings_user_id_source_name_pk" PRIMARY KEY("user_id","source_name")
);
--> statement-breakpoint
CREATE TABLE "workout_import_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"import_run_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"raw_data" jsonb NOT NULL,
	"status" "workout_import_record_status" NOT NULL,
	"exercise_name_raw" text,
	"exercise_id" uuid,
	"session_id" uuid,
	"set_log_id" uuid,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"rest_complete" boolean DEFAULT false NOT NULL,
	"workout_reminder" boolean DEFAULT false NOT NULL,
	"cycle_ending" boolean DEFAULT false NOT NULL,
	"ai_plan_ready" boolean DEFAULT false NOT NULL,
	"inspiration_analyzed" boolean DEFAULT false NOT NULL,
	"reminder_local_time" time,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" "push_delivery_status" NOT NULL,
	"error" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_deliveries_dedupe_key_key" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"keys" jsonb NOT NULL,
	"user_agent" text,
	"expiration_time" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "push_subscriptions_endpoint_key" UNIQUE("endpoint")
);
--> statement-breakpoint
ALTER TABLE "import_runs" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "planned_exercises" ADD COLUMN "training_max_kg" numeric(6, 2);--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD COLUMN "import_run_id" uuid;--> statement-breakpoint
ALTER TABLE "exercise_name_mappings" ADD CONSTRAINT "exercise_name_mappings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_name_mappings" ADD CONSTRAINT "exercise_name_mappings_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_import_records" ADD CONSTRAINT "workout_import_records_import_run_id_import_runs_id_fk" FOREIGN KEY ("import_run_id") REFERENCES "public"."import_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_import_records" ADD CONSTRAINT "workout_import_records_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_import_records" ADD CONSTRAINT "workout_import_records_session_id_workout_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."workout_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_import_records" ADD CONSTRAINT "workout_import_records_set_log_id_set_logs_id_fk" FOREIGN KEY ("set_log_id") REFERENCES "public"."set_logs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exercise_name_mappings_exercise_id_idx" ON "exercise_name_mappings" USING btree ("exercise_id");--> statement-breakpoint
CREATE INDEX "workout_import_records_import_run_id_idx" ON "workout_import_records" USING btree ("import_run_id");--> statement-breakpoint
CREATE INDEX "workout_import_records_run_status_idx" ON "workout_import_records" USING btree ("import_run_id","status");--> statement-breakpoint
CREATE INDEX "workout_import_records_session_id_idx" ON "workout_import_records" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "push_deliveries_user_id_idx" ON "push_deliveries" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_id_idx" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_import_run_id_import_runs_id_fk" FOREIGN KEY ("import_run_id") REFERENCES "public"."import_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_runs_user_id_idx" ON "import_runs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "workout_sessions_import_run_id_idx" ON "workout_sessions" USING btree ("import_run_id");