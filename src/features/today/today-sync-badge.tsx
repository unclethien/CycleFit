"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { openFailedOperations } from "@/features/workouts/failed-operations";
import type { PendingOp } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { workoutKeys } from "@/lib/query/keys";
import { SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";

/**
 * The queue's own word on where today's writes are, as a small pill under the
 * title. A failed queue turns the pill into a button that opens the recovery
 * list, since the pill is the only thing on this screen that knows about it.
 */
export function TodaySyncBadge() {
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

  if (!state.initialized) {
    return (
      <section className="nx-todaylabels" aria-label="Workout sync status">
        <span
          className="nx-label"
          aria-live="polite"
          aria-atomic="true"
          data-testid="today-sync-badge"
        >
          <i />
          Checking sync…
        </span>
      </section>
    );
  }

  const pendingLabel = `${state.pendingCount} pending`;
  const label = `${SYNC_STATUS_LABELS[state.status]} · ${pendingLabel}`;
  const failed = state.status === "failed";

  if (failed) {
    return (
      <FailedSyncBadge
        label={label}
        pendingCount={state.pendingCount}
        ops={ops.data ?? []}
      />
    );
  }

  return (
    <section className="nx-todaylabels" aria-label="Workout sync status">
      <span
        className="nx-label"
        data-tone={state.status === "saving" ? "sending" : undefined}
        aria-live="polite"
        aria-atomic="true"
        data-testid="today-sync-badge"
      >
        <i />
        {label}
      </span>
    </section>
  );
}

function FailedSyncBadge({
  label,
  pendingCount,
  ops,
}: {
  label: string;
  pendingCount: number;
  ops: PendingOp[];
}) {
  const { engine, db, queueOwnerId } = useSyncEngine();
  const failed = ops.filter((op) => op.status === "failed");

  return (
    <section className="nx-todaylabels" aria-label="Workout sync status">
      {/*
          Opens the same recovery sheet the workout screen uses, over every
          queue group: a parked check-in belongs to no workout, and a refused
          end operation has already resolved the session away.
        */}
      <button
        type="button"
        className="nx-labelbtn"
        aria-label={`Sync failed. ${pendingCount} pending ${
          pendingCount === 1 ? "change" : "changes"
        }. Review sync problems.`}
        onClick={() =>
          openFailedOperations({ failed, group: null, engine, db, queueOwnerId })
        }
        data-testid="today-sync-badge"
      >
        <span className="nx-label" data-tone="failed">
          <i />
          {label}
        </span>
      </button>
    </section>
  );
}
