-- Rollback-window compatibility for an older select-then-insert writer.
-- Preserve the consolidated source and every owner; relax only the arbiter.
DROP INDEX IF EXISTS "exercise_sources_one_user_idx";
