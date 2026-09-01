"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { listAllOps } from "@/lib/offline/queue";
import { workoutKeys } from "@/lib/query/keys";
import { unsyncedEndedSessionIds } from "@/lib/workouts/active-session";

/**
 * The workouts this phone has finished that the server has not been told about.
 *
 * History is a server read (PRODUCT_SPEC §14 puts the offline scope at the
 * active workout, not a replica of the database), so a workout finished in
 * airplane mode is on this device and nowhere in the list beneath this. Without
 * this line, someone who trains without signal and then opens history is shown —
 * as far as they can tell — that their workout was lost.
 *
 * OFFLINE_SYNC.md §8 forbids claiming server persistence for local-only data.
 * Not denying local data is the same obligation from the other side, and this is
 * the one screen where the two could be confused.
 *
 * It deliberately does NOT render the queued workout as a history entry. That
 * would be merging the queue into a server read for display, which §2 forbids —
 * and the merge is exactly what makes a half-delivered workout appear twice. It
 * reports a count and points at the logger instead.
 */

export function UnsyncedSessions() {
  const { engine, db } = useSyncEngine();
  const queryClient = useQueryClient();

  // Same subscription the logger uses, and for the same reason: a drain that
  // flips an operation's status leaves the pending COUNT untouched, so a query
  // keyed on that number would keep serving rows from before the change.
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

  const pending = unsyncedEndedSessionIds(ops.data ?? []);
  if (pending.length === 0) return null;

  return (
    <p
      className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3 text-sm text-[var(--color-ink-muted)]"
      data-testid="history-unsynced"
    >
      {pending.length === 1
        ? "1 workout finished on this device has not reached the server yet, so it is not listed below."
        : `${String(pending.length)} workouts finished on this device have not reached the server yet, so they are not listed below.`}
    </p>
  );
}
