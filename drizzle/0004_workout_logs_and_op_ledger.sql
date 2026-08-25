CREATE TYPE "public"."ai_run_status" AS ENUM('running', 'succeeded', 'failed_validation', 'failed_error', 'timeout');--> statement-breakpoint
CREATE TYPE "public"."ai_run_task" AS ENUM('plan_generation', 'media_analysis', 'summary', 'embedding');--> statement-breakpoint
CREATE TYPE "public"."plan_draft_status" AS ENUM('draft', 'approved', 'rejected', 'superseded', 'invalid');--> statement-breakpoint
CREATE TYPE "public"."exercise_group_kind" AS ENUM('normal', 'superset', 'circuit');--> statement-breakpoint
CREATE TYPE "public"."planned_exercise_source" AS ENUM('established', 'progression', 'inspiration');--> statement-breakpoint
CREATE TYPE "public"."progression_strategy" AS ENUM('manual', 'linear', 'double_progression', 'amrap_based', 'time_progression', 'bodyweight_progression', 'repetition_progression');--> statement-breakpoint
CREATE TYPE "public"."set_log_entry_unit" AS ENUM('lb', 'kg');--> statement-breakpoint
CREATE TYPE "public"."set_log_side" AS ENUM('both', 'left', 'right');--> statement-breakpoint
CREATE TYPE "public"."training_cycle_source" AS ENUM('manual', 'deterministic', 'ai');--> statement-breakpoint
CREATE TYPE "public"."training_cycle_status" AS ENUM('draft', 'active', 'completed', 'archived');--> statement-breakpoint
CREATE TYPE "public"."workout_session_status" AS ENUM('active', 'completed', 'abandoned');--> statement-breakpoint
CREATE TYPE "public"."client_operation_kind" AS ENUM('start_session', 'complete_set', 'edit_set', 'add_set', 'remove_set', 'substitute_exercise', 'finish_session', 'checkin', 'flag_pain', 'abandon_session');--> statement-breakpoint
CREATE TABLE "ai_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"task" "ai_run_task" NOT NULL,
	"requested_model" text NOT NULL,
	"resolved_model" text,
	"provider" text,
	"prompt_version" text,
	"schema_version" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"latency_ms" integer,
	"status" "ai_run_status" DEFAULT 'running' NOT NULL,
	"validation_error_count" integer DEFAULT 0 NOT NULL,
	"repair_attempted" boolean DEFAULT false NOT NULL,
	"input_hash" text,
	"output_hash" text,
	"user_approved" boolean,
	"cost_metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"cycle_review_id" uuid,
	"ai_run_id" uuid,
	"payload" jsonb NOT NULL,
	"status" "plan_draft_status" DEFAULT 'draft' NOT NULL,
	"validation_errors" jsonb,
	"diff" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "bodyweight_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"measured_on" date NOT NULL,
	"weight_kg" numeric(5, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bodyweight_entries_user_measured_on_key" UNIQUE("user_id","measured_on")
);
--> statement-breakpoint
CREATE TABLE "daily_checkins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"energy" integer,
	"soreness" integer,
	"sleep_quality" integer,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_checkins_user_date_key" UNIQUE("user_id","date")
);
--> statement-breakpoint
CREATE TABLE "exercise_groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workout_day_id" uuid NOT NULL,
	"kind" "exercise_group_kind" DEFAULT 'normal' NOT NULL,
	"label" text,
	"rounds" integer,
	"rest_seconds_after" integer,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exercise_logs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"planned_exercise_id" uuid,
	"exercise_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"substituted" boolean DEFAULT false NOT NULL,
	"substitution_reason" text,
	"pain_flag" boolean DEFAULT false NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "movement_restrictions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"description" text NOT NULL,
	"movement_pattern_id" uuid,
	"exercise_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "planned_exercises" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workout_day_id" uuid NOT NULL,
	"group_id" uuid,
	"exercise_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"group_position" integer,
	"sets" integer,
	"rep_min" integer,
	"rep_max" integer,
	"target_load_kg" numeric(6, 2),
	"target_rir" integer,
	"target_rpe" numeric(3, 1),
	"target_duration_seconds" integer,
	"target_distance_m" numeric(8, 2),
	"target_assisted_load_kg" numeric(6, 2),
	"rest_seconds" integer,
	"progression_strategy" "progression_strategy" DEFAULT 'manual' NOT NULL,
	"progression_config" jsonb,
	"source_type" "planned_exercise_source" DEFAULT 'established' NOT NULL,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "set_logs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"exercise_log_id" uuid NOT NULL,
	"set_number" integer NOT NULL,
	"is_warmup" boolean DEFAULT false NOT NULL,
	"completed" boolean DEFAULT false NOT NULL,
	"side" "set_log_side" DEFAULT 'both' NOT NULL,
	"load_kg" numeric(6, 2),
	"added_load_kg" numeric(6, 2),
	"assisted_load_kg" numeric(6, 2),
	"bodyweight_kg" numeric(5, 2),
	"reps" integer,
	"duration_seconds" integer,
	"distance_m" numeric(8, 2),
	"speed_kmh" numeric(5, 2),
	"incline_pct" numeric(4, 1),
	"rir" integer,
	"rpe" numeric(3, 1),
	"effort_scale" "effort_scale",
	"entry_unit" "set_log_entry_unit",
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "training_cycles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "training_cycle_status" DEFAULT 'draft' NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"goal" text,
	"previous_cycle_id" uuid,
	"source" "training_cycle_source" DEFAULT 'manual' NOT NULL,
	"plan_draft_id" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_equipment" (
	"user_id" uuid NOT NULL,
	"equipment_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_equipment_user_id_equipment_id_pk" PRIMARY KEY("user_id","equipment_id")
);
--> statement-breakpoint
CREATE TABLE "workout_days" (
	"id" uuid PRIMARY KEY NOT NULL,
	"cycle_id" uuid NOT NULL,
	"day_offset" integer NOT NULL,
	"name" text,
	"is_rest" boolean DEFAULT false NOT NULL,
	"estimated_minutes" integer,
	"notes" text,
	CONSTRAINT "workout_days_cycle_day_offset_key" UNIQUE("cycle_id","day_offset")
);
--> statement-breakpoint
CREATE TABLE "workout_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"cycle_id" uuid,
	"workout_day_id" uuid,
	"status" "workout_session_status" DEFAULT 'active' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"timezone" text,
	"energy" integer,
	"soreness" integer,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "client_operations" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "client_operation_kind" NOT NULL,
	"entity_id" uuid NOT NULL,
	"payload_hash" text NOT NULL,
	"applied_at" timestamp with time zone,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_drafts" ADD CONSTRAINT "plan_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_drafts" ADD CONSTRAINT "plan_drafts_ai_run_id_ai_runs_id_fk" FOREIGN KEY ("ai_run_id") REFERENCES "public"."ai_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bodyweight_entries" ADD CONSTRAINT "bodyweight_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_checkins" ADD CONSTRAINT "daily_checkins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_groups" ADD CONSTRAINT "exercise_groups_workout_day_id_workout_days_id_fk" FOREIGN KEY ("workout_day_id") REFERENCES "public"."workout_days"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_logs" ADD CONSTRAINT "exercise_logs_session_id_workout_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."workout_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_logs" ADD CONSTRAINT "exercise_logs_planned_exercise_id_planned_exercises_id_fk" FOREIGN KEY ("planned_exercise_id") REFERENCES "public"."planned_exercises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_logs" ADD CONSTRAINT "exercise_logs_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_restrictions" ADD CONSTRAINT "movement_restrictions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_restrictions" ADD CONSTRAINT "movement_restrictions_movement_pattern_id_movement_patterns_id_fk" FOREIGN KEY ("movement_pattern_id") REFERENCES "public"."movement_patterns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movement_restrictions" ADD CONSTRAINT "movement_restrictions_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_exercises" ADD CONSTRAINT "planned_exercises_workout_day_id_workout_days_id_fk" FOREIGN KEY ("workout_day_id") REFERENCES "public"."workout_days"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_exercises" ADD CONSTRAINT "planned_exercises_group_id_exercise_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."exercise_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planned_exercises" ADD CONSTRAINT "planned_exercises_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "set_logs" ADD CONSTRAINT "set_logs_exercise_log_id_exercise_logs_id_fk" FOREIGN KEY ("exercise_log_id") REFERENCES "public"."exercise_logs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_cycles" ADD CONSTRAINT "training_cycles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_cycles" ADD CONSTRAINT "training_cycles_previous_cycle_id_training_cycles_id_fk" FOREIGN KEY ("previous_cycle_id") REFERENCES "public"."training_cycles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_cycles" ADD CONSTRAINT "training_cycles_plan_draft_id_plan_drafts_id_fk" FOREIGN KEY ("plan_draft_id") REFERENCES "public"."plan_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_equipment" ADD CONSTRAINT "user_equipment_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_equipment" ADD CONSTRAINT "user_equipment_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_days" ADD CONSTRAINT "workout_days_cycle_id_training_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."training_cycles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_cycle_id_training_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."training_cycles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_workout_day_id_workout_days_id_fk" FOREIGN KEY ("workout_day_id") REFERENCES "public"."workout_days"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_operations" ADD CONSTRAINT "client_operations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_runs_user_id_idx" ON "ai_runs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "plan_drafts_user_id_idx" ON "plan_drafts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "plan_drafts_ai_run_id_idx" ON "plan_drafts" USING btree ("ai_run_id");--> statement-breakpoint
CREATE INDEX "plan_drafts_cycle_review_id_idx" ON "plan_drafts" USING btree ("cycle_review_id");--> statement-breakpoint
CREATE INDEX "exercise_groups_workout_day_id_idx" ON "exercise_groups" USING btree ("workout_day_id");--> statement-breakpoint
CREATE INDEX "exercise_logs_session_id_idx" ON "exercise_logs" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "exercise_logs_exercise_id_session_id_idx" ON "exercise_logs" USING btree ("exercise_id","session_id");--> statement-breakpoint
CREATE INDEX "exercise_logs_planned_exercise_id_idx" ON "exercise_logs" USING btree ("planned_exercise_id");--> statement-breakpoint
CREATE INDEX "movement_restrictions_user_id_idx" ON "movement_restrictions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "movement_restrictions_pattern_id_idx" ON "movement_restrictions" USING btree ("movement_pattern_id");--> statement-breakpoint
CREATE INDEX "movement_restrictions_exercise_id_idx" ON "movement_restrictions" USING btree ("exercise_id");--> statement-breakpoint
CREATE INDEX "planned_exercises_workout_day_id_idx" ON "planned_exercises" USING btree ("workout_day_id");--> statement-breakpoint
CREATE INDEX "planned_exercises_group_id_idx" ON "planned_exercises" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "planned_exercises_exercise_id_idx" ON "planned_exercises" USING btree ("exercise_id");--> statement-breakpoint
CREATE INDEX "set_logs_exercise_log_id_set_number_idx" ON "set_logs" USING btree ("exercise_log_id","set_number");--> statement-breakpoint
CREATE INDEX "training_cycles_user_id_idx" ON "training_cycles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "training_cycles_previous_cycle_id_idx" ON "training_cycles" USING btree ("previous_cycle_id");--> statement-breakpoint
CREATE INDEX "training_cycles_plan_draft_id_idx" ON "training_cycles" USING btree ("plan_draft_id");--> statement-breakpoint
CREATE UNIQUE INDEX "training_cycles_one_active_per_user_idx" ON "training_cycles" USING btree ("user_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "user_equipment_equipment_id_idx" ON "user_equipment" USING btree ("equipment_id");--> statement-breakpoint
CREATE INDEX "workout_sessions_user_started_at_idx" ON "workout_sessions" USING btree ("user_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workout_sessions_cycle_id_idx" ON "workout_sessions" USING btree ("cycle_id");--> statement-breakpoint
CREATE INDEX "workout_sessions_workout_day_id_idx" ON "workout_sessions" USING btree ("workout_day_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workout_sessions_one_active_per_user_idx" ON "workout_sessions" USING btree ("user_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "client_operations_user_id_idx" ON "client_operations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "client_operations_created_at_idx" ON "client_operations" USING btree ("created_at");