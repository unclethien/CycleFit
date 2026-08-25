CREATE TYPE "public"."exercise_difficulty" AS ENUM('beginner', 'intermediate', 'advanced', 'expert');--> statement-breakpoint
CREATE TYPE "public"."exercise_equipment_role" AS ENUM('primary', 'secondary');--> statement-breakpoint
CREATE TYPE "public"."exercise_laterality" AS ENUM('bilateral', 'unilateral', 'contralateral', 'ipsilateral', 'none');--> statement-breakpoint
CREATE TYPE "public"."exercise_mechanics" AS ENUM('compound', 'isolation');--> statement-breakpoint
CREATE TYPE "public"."exercise_media_kind" AS ENUM('thumbnail', 'image', 'gif', 'video', 'external_demo_url');--> statement-breakpoint
CREATE TYPE "public"."exercise_modality" AS ENUM('strength', 'bodyweight', 'timed', 'distance', 'cardio', 'isometric');--> statement-breakpoint
CREATE TYPE "public"."exercise_muscle_role" AS ENUM('target', 'primary', 'secondary', 'tertiary');--> statement-breakpoint
CREATE TYPE "public"."exercise_plane" AS ENUM('sagittal', 'frontal', 'transverse');--> statement-breakpoint
CREATE TYPE "public"."exercise_source_kind" AS ENUM('dataset', 'inspiration', 'user', 'importer');--> statement-breakpoint
CREATE TYPE "public"."exercise_variant_relationship" AS ENUM('variation', 'progression', 'regression', 'equipment_swap');--> statement-breakpoint
CREATE TYPE "public"."exercise_import_record_status" AS ENUM('created', 'updated', 'skipped_duplicate', 'failed');--> statement-breakpoint
CREATE TYPE "public"."import_run_kind" AS ENUM('exercise_excel', 'workout_history', 'wger');--> statement-breakpoint
CREATE TYPE "public"."import_run_status" AS ENUM('running', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "equipment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"category" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "equipment_name_unique" UNIQUE("name"),
	CONSTRAINT "equipment_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "exercise_aliases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"exercise_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"normalized_alias" text NOT NULL,
	"source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exercise_aliases_exercise_id_normalized_alias_key" UNIQUE("exercise_id","normalized_alias")
);
--> statement-breakpoint
CREATE TABLE "exercise_equipment" (
	"exercise_id" uuid NOT NULL,
	"equipment_id" uuid NOT NULL,
	"role" "exercise_equipment_role" NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "exercise_equipment_exercise_id_equipment_id_role_pk" PRIMARY KEY("exercise_id","equipment_id","role")
);
--> statement-breakpoint
CREATE TABLE "exercise_media" (
	"id" uuid PRIMARY KEY NOT NULL,
	"exercise_id" uuid NOT NULL,
	"kind" "exercise_media_kind" NOT NULL,
	"storage_path" text,
	"external_url" text,
	"mime" text,
	"license" text,
	"attribution" text,
	"source_id" uuid,
	"position" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exercise_movement_patterns" (
	"exercise_id" uuid NOT NULL,
	"movement_pattern_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	CONSTRAINT "exercise_movement_patterns_exercise_id_movement_pattern_id_pk" PRIMARY KEY("exercise_id","movement_pattern_id")
);
--> statement-breakpoint
CREATE TABLE "exercise_muscles" (
	"exercise_id" uuid NOT NULL,
	"muscle_id" uuid NOT NULL,
	"role" "exercise_muscle_role" NOT NULL,
	CONSTRAINT "exercise_muscles_exercise_id_muscle_id_role_pk" PRIMARY KEY("exercise_id","muscle_id","role")
);
--> statement-breakpoint
CREATE TABLE "exercise_planes" (
	"exercise_id" uuid NOT NULL,
	"plane" "exercise_plane" NOT NULL,
	"rank" integer NOT NULL,
	CONSTRAINT "exercise_planes_exercise_id_plane_pk" PRIMARY KEY("exercise_id","plane")
);
--> statement-breakpoint
CREATE TABLE "exercise_sources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"url" text,
	"version" text,
	"license" text,
	"attribution" text,
	"kind" "exercise_source_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exercise_variants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"base_exercise_id" uuid NOT NULL,
	"variant_exercise_id" uuid NOT NULL,
	"relationship" "exercise_variant_relationship" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exercise_variants_base_variant_key" UNIQUE("base_exercise_id","variant_exercise_id")
);
--> statement-breakpoint
CREATE TABLE "exercises" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"modality" "exercise_modality" NOT NULL,
	"laterality" "exercise_laterality",
	"category" text,
	"difficulty" "exercise_difficulty",
	"body_region" text,
	"posture" text,
	"load_type" text,
	"force_type" text,
	"mechanics" "exercise_mechanics",
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"source_id" uuid,
	"external_source_id" text,
	"source_version" text,
	"attribution" text,
	"license" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exercises_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "movement_patterns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "movement_patterns_name_unique" UNIQUE("name"),
	CONSTRAINT "movement_patterns_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "muscles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"region" text,
	"parent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "muscles_name_unique" UNIQUE("name"),
	CONSTRAINT "muscles_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "user_exercise_preferences" (
	"user_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"favorite" boolean DEFAULT false NOT NULL,
	"disliked" boolean DEFAULT false NOT NULL,
	"interest_score" real,
	"novelty_score" real,
	"times_performed" integer DEFAULT 0 NOT NULL,
	"last_performed_at" timestamp with time zone,
	"last_suggested_at" timestamp with time zone,
	"notes" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_exercise_preferences_user_id_exercise_id_pk" PRIMARY KEY("user_id","exercise_id")
);
--> statement-breakpoint
CREATE TABLE "exercise_import_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"import_run_id" uuid NOT NULL,
	"exercise_id" uuid,
	"source_row_number" integer NOT NULL,
	"raw_data" jsonb NOT NULL,
	"status" "exercise_import_record_status" NOT NULL,
	"warnings" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "external_references" (
	"id" uuid PRIMARY KEY NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_references_source_entity_external_key" UNIQUE("source_id","entity_type","external_id")
);
--> statement-breakpoint
CREATE TABLE "import_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source_name" text NOT NULL,
	"source_version" text,
	"file_hash" text,
	"kind" "import_run_kind" NOT NULL,
	"dry_run" boolean DEFAULT false NOT NULL,
	"status" "import_run_status" NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"rows_seen" integer DEFAULT 0 NOT NULL,
	"rows_created" integer DEFAULT 0 NOT NULL,
	"rows_updated" integer DEFAULT 0 NOT NULL,
	"rows_skipped" integer DEFAULT 0 NOT NULL,
	"rows_failed" integer DEFAULT 0 NOT NULL,
	"report" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exercise_aliases" ADD CONSTRAINT "exercise_aliases_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_equipment" ADD CONSTRAINT "exercise_equipment_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_equipment" ADD CONSTRAINT "exercise_equipment_equipment_id_equipment_id_fk" FOREIGN KEY ("equipment_id") REFERENCES "public"."equipment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_media" ADD CONSTRAINT "exercise_media_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_media" ADD CONSTRAINT "exercise_media_source_id_exercise_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."exercise_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_movement_patterns" ADD CONSTRAINT "exercise_movement_patterns_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_movement_patterns" ADD CONSTRAINT "exercise_movement_patterns_movement_pattern_id_movement_patterns_id_fk" FOREIGN KEY ("movement_pattern_id") REFERENCES "public"."movement_patterns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_muscles" ADD CONSTRAINT "exercise_muscles_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_muscles" ADD CONSTRAINT "exercise_muscles_muscle_id_muscles_id_fk" FOREIGN KEY ("muscle_id") REFERENCES "public"."muscles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_planes" ADD CONSTRAINT "exercise_planes_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_variants" ADD CONSTRAINT "exercise_variants_base_exercise_id_exercises_id_fk" FOREIGN KEY ("base_exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_variants" ADD CONSTRAINT "exercise_variants_variant_exercise_id_exercises_id_fk" FOREIGN KEY ("variant_exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercises" ADD CONSTRAINT "exercises_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercises" ADD CONSTRAINT "exercises_source_id_exercise_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."exercise_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "muscles" ADD CONSTRAINT "muscles_parent_id_muscles_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."muscles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_exercise_preferences" ADD CONSTRAINT "user_exercise_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_exercise_preferences" ADD CONSTRAINT "user_exercise_preferences_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_import_records" ADD CONSTRAINT "exercise_import_records_import_run_id_import_runs_id_fk" FOREIGN KEY ("import_run_id") REFERENCES "public"."import_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exercise_import_records" ADD CONSTRAINT "exercise_import_records_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_references" ADD CONSTRAINT "external_references_source_id_exercise_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."exercise_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exercise_aliases_normalized_alias_idx" ON "exercise_aliases" USING btree ("normalized_alias");--> statement-breakpoint
CREATE INDEX "exercise_equipment_equipment_id_idx" ON "exercise_equipment" USING btree ("equipment_id");--> statement-breakpoint
CREATE INDEX "exercise_media_exercise_id_idx" ON "exercise_media" USING btree ("exercise_id");--> statement-breakpoint
CREATE INDEX "exercise_media_source_id_idx" ON "exercise_media" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "exercise_movement_patterns_pattern_id_idx" ON "exercise_movement_patterns" USING btree ("movement_pattern_id");--> statement-breakpoint
CREATE INDEX "exercise_muscles_muscle_id_idx" ON "exercise_muscles" USING btree ("muscle_id");--> statement-breakpoint
CREATE INDEX "exercise_variants_variant_exercise_id_idx" ON "exercise_variants" USING btree ("variant_exercise_id");--> statement-breakpoint
CREATE INDEX "exercises_modality_idx" ON "exercises" USING btree ("modality");--> statement-breakpoint
CREATE INDEX "exercises_active_idx" ON "exercises" USING btree ("active");--> statement-breakpoint
CREATE INDEX "exercises_source_id_idx" ON "exercises" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "exercises_created_by_idx" ON "exercises" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "exercises_external_source_id_idx" ON "exercises" USING btree ("external_source_id");--> statement-breakpoint
CREATE INDEX "muscles_parent_id_idx" ON "muscles" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "user_exercise_preferences_exercise_id_idx" ON "user_exercise_preferences" USING btree ("exercise_id");--> statement-breakpoint
CREATE INDEX "exercise_import_records_import_run_id_idx" ON "exercise_import_records" USING btree ("import_run_id");--> statement-breakpoint
CREATE INDEX "exercise_import_records_exercise_id_idx" ON "exercise_import_records" USING btree ("exercise_id");--> statement-breakpoint
CREATE INDEX "external_references_entity_idx" ON "external_references" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "import_runs_source_name_file_hash_idx" ON "import_runs" USING btree ("source_name","file_hash");