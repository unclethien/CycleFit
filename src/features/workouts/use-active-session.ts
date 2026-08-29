"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { workoutKeys } from "@/lib/query/keys";
import { listAllOps } from "@/lib/offline/queue";
import { resolveActiveSession } from "@/lib/workouts/active-session";
import type { PendingOp } from "@/lib/offline/db";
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
  /**
   * The queue rows themselves, not only what they add up to.
   *
   * §8 has the per-set indicator, the logger header and the Today badge all
   * read `deriveSyncStatus` over different slices of the same queue, so a row
   * needs the operations that name it — not a status someone else derived from
   * a slice that was not its own.
   */
  ops: PendingOp[];
  isPending: boolean;
};

export function useActiveSession(): ActiveSessionResult {
  const { engine, db } = useSyncEngine();
  const { snapshot, isPending } = useWorkoutSnapshot();
  const queryClient = useQueryClient();

  /**
   * Re-read the queue whenever the engine says anything about it.
   *
   * Subscribing rather than keying the query on the engine's published state:
   * that state carries a row COUNT, and the transitions this screen has to
   * notice do not change it. A drain flipping an operation to `failed` leaves
   * the count identical, so a count-keyed query serves its cached rows and the
   * failure never reaches the screen — which is the whole of what the
   * failed-operation surface exists to show.
   */
  useEffect(() => {
    if (engine === null) return;

    return engine.subscribe(() => {
      void queryClient.invalidateQueries({ queryKey: workoutKeys.pendingOps() });
    });
  }, [engine, queryClient]);

  const ops = useQuery({
    queryKey: workoutKeys.pendingOps(),
    queryFn: () => (db ? listAllOps(db) : []),
    enabled: db !== null,
  });

  const pendingOps = ops.data ?? [];

  return {
    session: resolveActiveSession(snapshot, pendingOps),
    snapshot,
    ops: pendingOps,
    isPending: isPending || ops.isPending,
  };
}
