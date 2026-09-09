CREATE TYPE "public"."exercise_candidate_status" AS ENUM('pending_review', 'linked', 'created_new', 'created_variant', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."inspiration_media_kind" AS ENUM('video', 'image');--> statement-breakpoint
CREATE TYPE "public"."inspiration_media_source" AS ENUM('url_resolved', 'upload');--> statement-breakpoint
CREATE TYPE "public"."inspiration_status" AS ENUM('pending', 'processing', 'needs_review', 'approved', 'rejected', 'failed');--> statement-breakpoint
CREATE TABLE "exercise_candidates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"inspiration_id" uuid NOT NULL,
	"segment_id" uuid,
	"ai_run_id" uuid,
	"proposed_name" text NOT NULL,
	"movement_pattern_raw" text,
	"primary_muscles_raw" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"secondary_muscles_raw" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"equipment_raw" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"benefits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"suggested_rep_min" integer,
	"suggested_rep_max" integer,
	"confidence" numeric(3, 2) NOT NULL,
	"normalized" jsonb,
	"match_results" jsonb,
	"status" "exercise_candidate_status" DEFAULT 'pending_review' NOT NULL,
	"resolved_exercise_id" uuid,
	"position" integer NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inspiration_media" (
	"id" uuid PRIMARY KEY NOT NULL,
	"inspiration_id" uuid NOT NULL,
	"kind" "inspiration_media_kind" NOT NULL,
	"storage_path" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"duration_seconds" integer,
	"width" integer,
	"height" integer,
	"source" "inspiration_media_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inspiration_media_inspiration_id_key" UNIQUE("inspiration_id")
);
--> statement-breakpoint
CREATE TABLE "inspiration_segments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"inspiration_media_id" uuid NOT NULL,
	"start_seconds" numeric(7, 2) NOT NULL,
	"end_seconds" numeric(7, 2) NOT NULL,
	"ai_run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "inspirations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "inspiration_status" DEFAULT 'pending' NOT NULL,
	"source_url" text,
	"title" text,
	"notes" text,
	"failure_reason" text,
	"resolver" text,
	"needs_upload" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exercise_candidates" ADD CONSTRAINT "exercise_candidates_inspiration_id_inspirations_id_fk" FOREIGN KEY ("inspiration_id") REFERENCES "public"."inspirations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_candidates" ADD CONSTRAINT "exercise_candidates_segment_id_inspiration_segments_id_fk" FOREIGN KEY ("segment_id") REFERENCES "public"."inspiration_segments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_candidates" ADD CONSTRAINT "exercise_candidates_ai_run_id_ai_runs_id_fk" FOREIGN KEY ("ai_run_id") REFERENCES "public"."ai_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_candidates" ADD CONSTRAINT "exercise_candidates_resolved_exercise_id_exercises_id_fk" FOREIGN KEY ("resolved_exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspiration_media" ADD CONSTRAINT "inspiration_media_inspiration_id_inspirations_id_fk" FOREIGN KEY ("inspiration_id") REFERENCES "public"."inspirations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspiration_segments" ADD CONSTRAINT "inspiration_segments_inspiration_media_id_inspiration_media_id_fk" FOREIGN KEY ("inspiration_media_id") REFERENCES "public"."inspiration_media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspiration_segments" ADD CONSTRAINT "inspiration_segments_ai_run_id_ai_runs_id_fk" FOREIGN KEY ("ai_run_id") REFERENCES "public"."ai_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inspirations" ADD CONSTRAINT "inspirations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exercise_candidates_inspiration_id_idx" ON "exercise_candidates" USING btree ("inspiration_id","position");--> statement-breakpoint
CREATE INDEX "exercise_candidates_resolved_exercise_id_idx" ON "exercise_candidates" USING btree ("resolved_exercise_id");--> statement-breakpoint
CREATE INDEX "exercise_candidates_ai_run_id_idx" ON "exercise_candidates" USING btree ("ai_run_id");--> statement-breakpoint
CREATE INDEX "inspiration_segments_media_id_idx" ON "inspiration_segments" USING btree ("inspiration_media_id");--> statement-breakpoint
CREATE INDEX "inspirations_user_created_at_idx" ON "inspirations" USING btree ("user_id","created_at" DESC NULLS LAST);