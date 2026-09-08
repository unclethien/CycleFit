"use client";

import { materializeSession } from "@/lib/workouts/materialize-session";
import { enqueueOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { OfflineDb } from "@/lib/offline/db";
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

/**
 * A workout's queue group is its session id.
 *
 * OFFLINE_SYNC.md §6 drains FIFO within a group, and every operation in a
 * workout targets rows the `start_session` tree created — so they have to leave
 * in the order they were made, and behind the operation that created what they
 * refer to.
 */
export function sessionQueueGroup(sessionId: string): string {
  return `session:${sessionId}`;
}

/**
 * Begins a workout: durable on disk first, then sent (§4).
 *
 * One write, and deliberately not two. The obvious second — caching the new
 * session into the snapshot so the logger can render it offline — is the merge
 * §2 forbids, and it loses the workout: a refresh landing before the queue
 * drains reads `activeSession: null` from a server that has not seen this
 * operation yet, and overwrites it. The queue is the durable record until the
 * drain removes it, and `resolveActiveSession` reads the two together.
 */
export async function startWorkout(
  db: OfflineDb,
  plan: SnapshotTodayPlanPayload,
  options: {
    now?: Date;
    timezone?: string;
    /** Read only for `laterality`, which decides one row per set or a left/right pair. */
    exerciseNames?: WorkoutSnapshotPayload["exerciseNames"];
  } = {},
): Promise<string> {
  if (plan.completedSessionId)
    throw new Error("This workout has already been completed.");
  const session = materializeSession(plan, {
    now: options.now ?? new Date(),
    exerciseNames: options.exerciseNames ?? [],
    // The zone the workout happened in, snapshotted rather than read back from
    // the profile later: a session logged while travelling belongs to where it
    // was performed.
    timezone: options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "start_session",
      entityId: session.sessionId,
      payload: session.payload,
    },
    queueGroup: sessionQueueGroup(session.sessionId),
  });

  return session.sessionId;
}
