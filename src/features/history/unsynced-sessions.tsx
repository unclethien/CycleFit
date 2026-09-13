"use client";

import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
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
  const { engine, db, queueOwnerId } = useSyncEngine();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [, startRefresh] = useTransition();

  // Same subscription the logger uses, and for the same reason: a drain that
  // flips an operation's status leaves the pending COUNT untouched, so a query
  // keyed on that number would keep serving rows from before the change.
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
    // History needs a queue observation from this mount. A fresh cached empty
    // result could otherwise spend the one-shot server refresh before Dexie
    // reveals an ended workout that is still waiting on this device.
    refetchOnMount: "always",
  });

  const pending = unsyncedEndedSessionIds(ops.data ?? []);
  const historyRefreshRequested = useRef(false);

  useEffect(() => {
    if (
      !ops.isFetchedAfterMount ||
      pending.length > 0 ||
      historyRefreshRequested.current
    ) {
      return;
    }

    historyRefreshRequested.current = true;
    startRefresh(() => router.refresh());
  }, [ops.isFetchedAfterMount, pending.length, router]);
  if (pending.length === 0) return null;

  return (
    // A card, the same surface and radius as the rows it sits above. Built out
    // of utilities it was 8px against their 14px, which read as a banner bolted
    // on rather than as the first thing in the list.
    <p
      className="card small muted"
      data-testid="history-unsynced"
      role="status"
      aria-live="polite"
    >
      {pending.length === 1
        ? "1 workout finished on this device has not reached the server yet, so it is not listed below."
        : `${String(pending.length)} workouts finished on this device have not reached the server yet, so they are not listed below.`}
    </p>
  );
}
