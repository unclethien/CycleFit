-- Three additive changes that ship together.
--
-- 1. workout_sessions_user_started_at_idx gains the id as its last column, so it
--    matches the (started_at, id) order every history read sorts by. With the id
--    in the index a "newest N sessions" read, and the history pager's keyset
--    step, walk the index and stop after N rows; without it they had to read
--    and sort all of the user's sessions first. The old index is a strict prefix
--    of the new one, so nothing that used it loses.
--
-- 2. An index on estimated_1rms (user_id, exercise_id). The best-estimate read
--    behind a percentage-of-maximum rule and the progress chart's record
--    markers both ask "this user, this exercise", and the only other index on
--    the table leads with the set (the one-estimate-per-set key), so each read
--    scanned every estimate the user had ever stored.
--
-- 3. capture_workout_day_name_snapshot() keeps a name that an INSERT supplies
--    for a session with no plan day. It used to overwrite the column with NULL
--    there, so the history importer had to insert each workout and then update
--    its name in a second statement. Every other insert path leaves the column
--    out, which still stores NULL, so nothing else changes: a session WITH a
--    plan day still takes the plan day's name, and the UPDATE branch is
--    unchanged.
--
-- Building an index locks its table against writes while it builds; both tables
-- are small (one row per workout or per qualifying set). Migrate with the app
-- stopped.
--
-- Rollback, after a backup:
--   DROP INDEX workout_sessions_user_started_at_idx;
--   CREATE INDEX workout_sessions_user_started_at_idx
--     ON workout_sessions (user_id, started_at DESC NULLS LAST);
--   DROP INDEX estimated_1rms_user_id_exercise_id_idx;
-- and re-run the function body from 0008 to restore the forced NULL.
DROP INDEX "workout_sessions_user_started_at_idx";--> statement-breakpoint
CREATE INDEX "workout_sessions_user_started_at_idx" ON "workout_sessions" USING btree ("user_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "estimated_1rms_user_id_exercise_id_idx" ON "estimated_1rms" USING btree ("user_id","exercise_id");--> statement-breakpoint
CREATE OR REPLACE FUNCTION capture_workout_day_name_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW.workout_day_id IS NOT NULL THEN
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
$$;
