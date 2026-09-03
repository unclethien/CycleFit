"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { FailedOperations } from "@/features/workouts/failed-operations";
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
      <section className="syncline" aria-label="Workout sync status">
        <span
          className="tag"
          aria-live="polite"
          aria-atomic="true"
          data-testid="today-sync-badge"
        >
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
    <section className="syncline" aria-label="Workout sync status">
      <span
        className="tag"
        aria-live="polite"
        aria-atomic="true"
        data-testid="today-sync-badge"
      >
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
  ops: Parameters<typeof FailedOperations>[0]["ops"];
}) {
  const [recoveryOpen, setRecoveryOpen] = useState(false);

  return (
    <section aria-label="Workout sync status">
      <div className="syncline">
        <button
          type="button"
          className="tagbtn"
          aria-expanded={recoveryOpen}
          aria-controls="today-sync-recovery"
          aria-label={`Sync failed. ${pendingCount} pending ${
            pendingCount === 1 ? "change" : "changes"
          }. Review sync problems.`}
          onClick={() => setRecoveryOpen((open) => !open)}
          data-testid="today-sync-badge"
        >
          <span className="tag danger">{label}</span>
        </button>
      </div>

      {recoveryOpen ? (
        <div id="today-sync-recovery" className="card">
          <FailedOperations ops={ops} />
        </div>
      ) : null}
    </section>
  );
}
