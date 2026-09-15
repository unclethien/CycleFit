ALTER TABLE "exercise_logs" ADD COLUMN "target_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD COLUMN "start_context" jsonb;