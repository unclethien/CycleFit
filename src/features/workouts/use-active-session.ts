"use client";

import { useQuery } from "@tanstack/react-query";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { workoutKeys } from "@/lib/query/keys";
import { listAllOps } from "@/lib/offline/queue";
import { resolveActiveSession } from "@/lib/workouts/active-session";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

/**
 * The workout under way — queue and snapshot read together (OFFLINE_SYNC.md §2).
 *
 * The queue read is keyed on the engine's pending count so it re-runs whenever
 * the queue changes: an operation enqueued or drained is exactly when this
 * answer can differ, and the engine already publishes that number.
 */
export type ActiveSessionResult = {
  session: NonNullable<WorkoutSnapshotPayload["activeSession"]> | null;
  snapshot: WorkoutSnapshotPayload | null;
  isPending: boolean;
};

export function useActiveSession(): ActiveSessionResult {
  const { db, state } = useSyncEngine();
  const { snapshot, isPending } = useWorkoutSnapshot();

  const ops = useQuery({
    queryKey: [...workoutKeys.all, "pending-ops", state.pendingCount],
    queryFn: () => (db ? listAllOps(db) : []),
    enabled: db !== null,
  });

  return {
    session: resolveActiveSession(snapshot, ops.data ?? []),
    snapshot,
    isPending: isPending || ops.isPending,
  };
}
