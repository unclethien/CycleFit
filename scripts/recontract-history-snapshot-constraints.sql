-- Return to the current history writer after a rollback window. Stop every
-- application writer before running this audit and constraint contraction.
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
		RAISE EXCEPTION 'exercise history snapshot audit failed; keep the old writer stopped and repair null snapshots before contraction';
	END IF;
END $$;

ALTER TABLE "exercise_logs"
  ALTER COLUMN "exercise_name_snapshot" SET NOT NULL,
  ALTER COLUMN "exercise_slug_snapshot" SET NOT NULL,
  ALTER COLUMN "exercise_modality_snapshot" SET NOT NULL,
  ALTER COLUMN "exercise_laterality_snapshot" SET NOT NULL;
