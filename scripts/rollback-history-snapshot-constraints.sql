-- Rollback-window compatibility only: preserve every captured value while an
-- older application writer is restored. Run the matching re-contract script
-- before returning to the current application release.
ALTER TABLE "exercise_logs"
  ALTER COLUMN "exercise_name_snapshot" DROP NOT NULL,
  ALTER COLUMN "exercise_slug_snapshot" DROP NOT NULL,
  ALTER COLUMN "exercise_modality_snapshot" DROP NOT NULL,
  ALTER COLUMN "exercise_laterality_snapshot" DROP NOT NULL;
