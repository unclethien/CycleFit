"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { FailedOperations } from "@/features/workouts/failed-operations";
import { listAllOps } from "@/lib/offline/queue";
import { workoutKeys } from "@/lib/query/keys";
import { SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";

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
      <section aria-label="Workout sync status">
        <p
          aria-live="polite"
          aria-atomic="true"
          className="self-start rounded-full border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-1 text-sm text-[var(--color-ink-muted)]"
          data-testid="today-sync-badge"
        >
          Checking sync…
        </p>
      </section>
    );
  }

  const pendingLabel = `${state.pendingCount} pending`;
  const label = `${SYNC_STATUS_LABELS[state.status]} · ${pendingLabel}`;
  const failed = state.status === "failed";

  return (
    <section className="flex flex-col gap-3" aria-label="Workout sync status">
      {failed ? (
        <FailedSyncBadge
          label={label}
          pendingCount={state.pendingCount}
          ops={ops.data ?? []}
        />
      ) : (
        <p
          aria-live="polite"
          aria-atomic="true"
          className="self-start rounded-full border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-1 text-sm text-[var(--color-ink-muted)]"
          data-testid="today-sync-badge"
        >
          {label}
        </p>
      )}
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
    <>
      <button
        type="button"
        aria-expanded={recoveryOpen}
        aria-controls="today-sync-recovery"
        aria-label={`Sync failed. ${pendingCount} pending ${
          pendingCount === 1 ? "change" : "changes"
        }. Review sync problems.`}
        onClick={() => setRecoveryOpen((open) => !open)}
        className="min-h-11 self-start rounded-full border border-[var(--color-danger)] px-3 py-1 text-sm font-medium text-[var(--color-danger)]"
        data-testid="today-sync-badge"
      >
        {label}
      </button>

      {recoveryOpen ? (
        <div id="today-sync-recovery">
          <FailedOperations ops={ops} />
        </div>
      ) : null}
    </>
  );
}
