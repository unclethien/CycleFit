/**
 * The workout under way, from server truth plus what has not been sent yet.
 *
 * OFFLINE_SYNC.md §2 is explicit that the snapshot is never the source of truth
 * and is never merged with pending operations for display — the UI reads the
 * queue and the snapshot together at render time. This is that read.
 *
 * Writing the optimistic session into the snapshot instead would be the merge
 * §2 forbids, and it loses data rather than merely bending a rule: a refresh
 * that lands before the queue drains gets `activeSession: null` from a server
 * that has not seen `start_session` yet, and overwrites the workout the user is
 * in the middle of. The queue is the durable record until the drain removes it,
 * so the queue is what fills the gap.
 */
import { sessionSnapshotFrom } from "@/lib/workouts/materialize-session";
import type { PendingOp } from "@/lib/offline/db";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

type ActiveSession = NonNullable<WorkoutSnapshotPayload["activeSession"]>;

export function resolveActiveSession(
  snapshot: WorkoutSnapshotPayload | null,
  pendingOps: PendingOp[],
): ActiveSession | null {
  /**
   * A session the server already knows about wins.
   *
   * Once `start_session` has drained, the server's copy carries everything the
   * projection below can only guess at — anything applied by an operation that
   * has since been removed from the queue.
   */
  if (snapshot?.activeSession) return snapshot.activeSession;

  const started = latestStartSession(pendingOps);
  if (!started) return null;

  /**
   * A session that was finished or abandoned before either operation reached
   * the server is not active, even though its `start_session` is still queued.
   * Reading the queue means reading all of it.
   */
  if (pendingOps.some((op) => isSessionEnd(op) && op.entityId === started.entityId)) {
    return null;
  }

  return sessionSnapshotFrom({
    sessionId: started.entityId,
    payload: started.payload as Parameters<typeof sessionSnapshotFrom>[0]["payload"],
  });
}

/**
 * The newest queued start, by `seq`.
 *
 * More than one can be queued — a workout started, abandoned and started again
 * with no network in between — and `seq` is Dexie's own insertion order, which
 * is the order the drain will send them in.
 */
function latestStartSession(pendingOps: PendingOp[]): PendingOp | null {
  let latest: PendingOp | null = null;

  for (const op of pendingOps) {
    if (op.kind !== "start_session") continue;
    if (latest === null || op.seq > latest.seq) latest = op;
  }

  return latest;
}

function isSessionEnd(op: PendingOp): boolean {
  return op.kind === "finish_session" || op.kind === "abandon_session";
}
