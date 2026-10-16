-- Widens plan_change_requests.kind with 'end', 'delete' and 'extend', and adds
-- planned_exercises.target_load_source. No data changes.
--
-- Rollback, after a backup:
--   1. Code: before reverting past this migration, cancel pending requests of
--      the new kinds so no older build meets a kind it cannot apply:
--        UPDATE plan_change_requests SET status = 'cancelled', decided_at = now()
--        WHERE kind IN ('end','delete','extend') AND status = 'pending';
--      Detach any coach message that points at a request about to be deleted
--      (the delete in step 2 would otherwise null it implicitly; do it first so
--      the thread keeps its reply and loses only the dangling proposal):
--        UPDATE coach_messages SET proposal_id = NULL WHERE proposal_id IN
--          (SELECT id FROM plan_change_requests WHERE kind IN ('end','delete','extend'));
--   2. Schema: delete or cancel every row of the new kinds (applied and
--      cancelled rows must go too, or the old check cannot be restored), then
--      restore the earlier check and drop the column:
--        DELETE FROM plan_change_requests WHERE kind IN ('end','delete','extend');
--        ALTER TABLE plan_change_requests DROP CONSTRAINT plan_change_requests_kind_check;
--        ALTER TABLE plan_change_requests ADD CONSTRAINT plan_change_requests_kind_check
--          CHECK (kind IN ('reset','skip','edit','swap','reschedule','rewrite'));
--        ALTER TABLE planned_exercises DROP CONSTRAINT planned_exercises_target_load_source_check;
--        ALTER TABLE planned_exercises DROP COLUMN target_load_source;
--        DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
ALTER TABLE "plan_change_requests" DROP CONSTRAINT "plan_change_requests_kind_check";--> statement-breakpoint
ALTER TABLE "planned_exercises" ADD COLUMN "target_load_source" text;--> statement-breakpoint
ALTER TABLE "plan_change_requests" ADD CONSTRAINT "plan_change_requests_kind_check" CHECK ("plan_change_requests"."kind" in ('reset','skip','edit','swap','reschedule','rewrite','end','delete','extend'));--> statement-breakpoint
ALTER TABLE "planned_exercises" ADD CONSTRAINT "planned_exercises_target_load_source_check" CHECK ("planned_exercises"."target_load_source" is null or "planned_exercises"."target_load_source" in ('seeded_same_day','seeded_any_day','user','coach'));