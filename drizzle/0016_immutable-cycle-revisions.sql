-- Captured plans are historical facts. Account/cycle deletion may cascade, but
-- no writer may rewrite the original targets used by a disconnected device.
CREATE FUNCTION reject_cycle_revision_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Cycle revision snapshots are immutable' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER cycle_revisions_reject_update
BEFORE UPDATE ON cycle_revisions
FOR EACH ROW EXECUTE FUNCTION reject_cycle_revision_update();
