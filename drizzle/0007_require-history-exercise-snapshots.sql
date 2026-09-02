DO $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "exercise_logs"
		WHERE "exercise_name_snapshot" IS NULL
			OR "exercise_slug_snapshot" IS NULL
			OR "exercise_modality_snapshot" IS NULL
			OR "exercise_laterality_snapshot" IS NULL
	) THEN
		RAISE EXCEPTION 'exercise history snapshot backfill is incomplete';
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "exercise_logs" ALTER COLUMN "exercise_name_snapshot" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "exercise_logs" ALTER COLUMN "exercise_slug_snapshot" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "exercise_logs" ALTER COLUMN "exercise_modality_snapshot" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "exercise_logs" ALTER COLUMN "exercise_laterality_snapshot" SET NOT NULL;
