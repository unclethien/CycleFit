ALTER TABLE "exercise_logs" ADD COLUMN "exercise_name_snapshot" text;--> statement-breakpoint
ALTER TABLE "exercise_logs" ADD COLUMN "exercise_slug_snapshot" text;--> statement-breakpoint
ALTER TABLE "exercise_logs" ADD COLUMN "exercise_modality_snapshot" "exercise_modality";--> statement-breakpoint
ALTER TABLE "exercise_logs" ADD COLUMN "exercise_laterality_snapshot" "exercise_laterality";--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD COLUMN "day_name_snapshot" text;--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD COLUMN "day_name_snapshot_captured" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "workout_sessions" ws
SET "day_name_snapshot" = wd."name"
FROM "workout_days" wd
WHERE wd."id" = ws."workout_day_id";--> statement-breakpoint
UPDATE "exercise_logs" el
SET
	"exercise_name_snapshot" = e."name",
	"exercise_slug_snapshot" = e."slug",
	"exercise_modality_snapshot" = e."modality",
	"exercise_laterality_snapshot" = coalesce(
		e."laterality",
		'none'::"exercise_laterality"
	)
FROM "exercises" e
WHERE e."id" = el."exercise_id";
--> statement-breakpoint
UPDATE "workout_sessions"
SET "day_name_snapshot_captured" = true;--> statement-breakpoint
CREATE OR REPLACE FUNCTION capture_workout_day_name_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW.workout_day_id IS NULL THEN
			NEW.day_name_snapshot := NULL;
		ELSE
			SELECT wd.name INTO NEW.day_name_snapshot
			FROM workout_days wd WHERE wd.id = NEW.workout_day_id;
		END IF;
		NEW.day_name_snapshot_captured := true;
	ELSIF NEW.workout_day_id IS NOT NULL
		AND NEW.workout_day_id IS DISTINCT FROM OLD.workout_day_id THEN
		SELECT wd.name INTO NEW.day_name_snapshot
		FROM workout_days wd WHERE wd.id = NEW.workout_day_id;
		NEW.day_name_snapshot_captured := true;
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER workout_sessions_capture_day_name
BEFORE INSERT OR UPDATE OF workout_day_id ON "workout_sessions"
FOR EACH ROW
EXECUTE FUNCTION capture_workout_day_name_snapshot();--> statement-breakpoint
CREATE OR REPLACE FUNCTION capture_exercise_log_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	SELECT
		e.name,
		e.slug,
		e.modality,
		coalesce(e.laterality, 'none'::exercise_laterality)
	INTO
		NEW.exercise_name_snapshot,
		NEW.exercise_slug_snapshot,
		NEW.exercise_modality_snapshot,
		NEW.exercise_laterality_snapshot
	FROM exercises e
	WHERE e.id = NEW.exercise_id;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER exercise_logs_capture_performed_metadata
BEFORE INSERT OR UPDATE OF exercise_id ON "exercise_logs"
FOR EACH ROW
EXECUTE FUNCTION capture_exercise_log_snapshot();
