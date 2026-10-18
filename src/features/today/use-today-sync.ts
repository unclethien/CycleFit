"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { openFailedOperations } from "@/features/workouts/failed-operations";
import { listAllOps } from "@/lib/offline/queue";
import type { SyncStatus } from "@/lib/offline/sync-status";
import { workoutKeys } from "@/lib/query/keys";

export type TodaySync = {
  /** The queue's own word, or null until the durable queue has been read. */
  sync: { status: SyncStatus; pendingCount: number } | null;
  /** The refresh that follows a sync did not land; see `SyncEngineState`. */
  planStale: boolean;
  /** Opens the recovery list over every queue group. */
  review: () => void;
};

/**
 * The queue's own word on where today's writes are, for the status row to say.
 *
 * Null until the durable queue has been read, so nothing claims "Saved" for a
 * queue nobody has looked at. A failed queue is the one state that needs a
 * person, and the status row's action opens the same recovery sheet the
 * workout screen uses, over every queue group: a parked check-in belongs to no
 * workout, and a refused end operation has already resolved the session away.
 */
export function useTodaySync(): TodaySync {
  const { engine, db, state, queueOwnerId } = useSyncEngine();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (engine === null || queueOwnerId === null) return;

    return engine.subscribe(() => {
      void queryClient.invalidateQueries({
        queryKey: workoutKeys.pendingOps(queueOwnerId),
      });
    });
  }, [engine, queryClient, queueOwnerId]);

  const ops = useQuery({
    queryKey: workoutKeys.pendingOps(queueOwnerId ?? "unavailable"),
    queryFn: () => (db ? listAllOps(db) : []),
    enabled: db !== null && queueOwnerId !== null,
  });

  return {
    planStale: state.snapshotStale,
    sync: state.initialized
      ? { status: state.status, pendingCount: state.pendingCount }
      : null,
    review: () =>
      openFailedOperations({
        failed: (ops.data ?? []).filter((op) => op.status === "failed"),
        group: null,
        engine,
        db,
        queueOwnerId,
      }),
  };
}
