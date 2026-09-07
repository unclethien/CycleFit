ALTER TYPE "public"."ai_run_task" ADD VALUE 'coach_conversation';--> statement-breakpoint
CREATE TABLE "coach_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"payload_hash" text NOT NULL,
	"role" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"deadline_at" timestamp with time zone,
	"ai_run_id" uuid,
	"proposal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "coach_messages_owner_request_role_key" UNIQUE("user_id","request_id","role"),
	CONSTRAINT "coach_messages_text_check" CHECK (char_length("coach_messages"."text") <= case when "coach_messages"."role" = 'user' then 4000 else 16000 end),
	CONSTRAINT "coach_messages_role_check" CHECK ("coach_messages"."role" in ('user','assistant')),
	CONSTRAINT "coach_messages_status_check" CHECK ("coach_messages"."status" in ('pending','completed','failed','cancelled','timeout')),
	CONSTRAINT "coach_messages_pending_check" CHECK ("coach_messages"."status" <> 'pending' or ("coach_messages"."role" = 'assistant' and "coach_messages"."deadline_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "coach_threads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"cycle_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_change_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"payload_hash" text NOT NULL,
	"kind" text NOT NULL,
	"base_revision" integer NOT NULL,
	"context_hash" text NOT NULL,
	"draft_id" uuid,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "plan_change_requests_owner_request_key" UNIQUE("user_id","request_id"),
	CONSTRAINT "plan_change_requests_revision_check" CHECK ("plan_change_requests"."base_revision" >= 0),
	CONSTRAINT "plan_change_requests_kind_check" CHECK ("plan_change_requests"."kind" in ('reset','skip','edit')),
	CONSTRAINT "plan_change_requests_status_check" CHECK ("plan_change_requests"."status" in ('pending','applied','rejected','cancelled','stale'))
);
--> statement-breakpoint
CREATE TABLE "cycle_revisions" (
	"cycle_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cycle_revisions_cycle_id_revision_pk" PRIMARY KEY("cycle_id","revision"),
	CONSTRAINT "cycle_revisions_revision_nonnegative" CHECK ("cycle_revisions"."revision" >= 0)
);
--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "coach_name" text DEFAULT 'Kai' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "coach_personality" text DEFAULT 'supportive' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD COLUMN "coach_response_length" text DEFAULT 'concise' NOT NULL;--> statement-breakpoint
ALTER TABLE "training_cycles" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD COLUMN "original_plan_revision" integer;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD COLUMN "original_planned_for" date;--> statement-breakpoint
ALTER TABLE "coach_messages" ADD CONSTRAINT "coach_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coach_messages" ADD CONSTRAINT "coach_messages_thread_id_coach_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."coach_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coach_messages" ADD CONSTRAINT "coach_messages_ai_run_id_ai_runs_id_fk" FOREIGN KEY ("ai_run_id") REFERENCES "public"."ai_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coach_messages" ADD CONSTRAINT "coach_messages_proposal_id_plan_change_requests_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."plan_change_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coach_threads" ADD CONSTRAINT "coach_threads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coach_threads" ADD CONSTRAINT "coach_threads_cycle_id_training_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."training_cycles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_cycle_id_training_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."training_cycles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_draft_id_plan_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."plan_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cycle_revisions" ADD CONSTRAINT "cycle_revisions_cycle_id_training_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."training_cycles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "coach_messages_thread_idx" ON "coach_messages" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "coach_messages_ai_run_idx" ON "coach_messages" USING btree ("ai_run_id");--> statement-breakpoint
CREATE INDEX "coach_messages_proposal_idx" ON "coach_messages" USING btree ("proposal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "coach_messages_one_pending_thread_idx" ON "coach_messages" USING btree ("thread_id") WHERE "coach_messages"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "coach_threads_user_idx" ON "coach_threads" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "coach_threads_cycle_idx" ON "coach_threads" USING btree ("cycle_id");--> statement-breakpoint
CREATE INDEX "plan_change_requests_cycle_idx" ON "plan_change_requests" USING btree ("cycle_id");--> statement-breakpoint
CREATE INDEX "plan_change_requests_draft_idx" ON "plan_change_requests" USING btree ("draft_id");--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_coach_name_check" CHECK (char_length("user_profiles"."coach_name") between 1 and 40 and "user_profiles"."coach_name" = btrim("user_profiles"."coach_name") and "user_profiles"."coach_name" !~ '[[:cntrl:]]');--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_coach_personality_check" CHECK ("user_profiles"."coach_personality" in ('supportive', 'calm', 'energetic', 'direct'));--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_coach_response_length_check" CHECK ("user_profiles"."coach_response_length" in ('concise', 'detailed'));--> statement-breakpoint
ALTER TABLE "training_cycles" ADD CONSTRAINT "training_cycles_revision_nonnegative" CHECK ("training_cycles"."revision" >= 0);--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_original_plan_revision_nonnegative" CHECK ("workout_sessions"."original_plan_revision" >= 0);