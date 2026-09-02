"use client";

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { fetchJson } from "@/lib/query/fetch-json";
import { workoutKeys } from "@/lib/query/keys";
import { readSnapshot, writeSnapshot, type OfflineDb } from "@/lib/offline/db";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import {
  workoutSnapshotSchema,
  type WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

/**
 * The offline snapshot, cached copy first (OFFLINE_SYNC.md §2).
 *
 * Two queries rather than one. The Dexie read is what an offline cold start
 * renders from, and it must not be held up by — or inherit the error state of —
 * a network request that cannot succeed in a gym with no signal. One query
 * doing both would make the screen wait for a failure before showing work it
 * already had on disk.
 *
 * The network copy overwrites the cached one wholesale when it arrives, because
 * §2 makes the snapshot atomic: merging a fresh plan into a stale session is
 * exactly the torn state the wholesale write exists to prevent.
 */
export type WorkoutSnapshotResult = {
  snapshot: WorkoutSnapshotPayload | null;
  isPending: boolean;
  /**
   * Whether the live copy is being fetched right now, with a snapshot already in
   * hand.
   *
   * Published because "the snapshot says no active session" and "the snapshot has
   * not caught up yet" are different answers that look identical, and the drain
   * makes the difference matter: the refresh below fires exactly when the queue
   * empties, so the moment `start_session` is accepted there is a window where
   * the queue no longer holds it and this snapshot still predates it. Anything
   * reading `activeSession` has to be able to tell that window from a workout
   * that is genuinely over. See `useActiveSession`.
   */
  isRefreshing: boolean;
};

async function refreshSnapshot(
  db: OfflineDb,
  queueOwnerId: string,
): Promise<WorkoutSnapshotPayload> {
  // Parsed, not cast: this is a trust boundary like any other, and a shape the
  // client does not understand must not reach Dexie where a later cold start
  // would read it back.
  const snapshot = workoutSnapshotSchema.parse(
    await fetchJson<unknown>("/api/workouts/snapshot", {
      headers: { [QUEUE_OWNER_HEADER]: queueOwnerId },
    }),
  );

  await writeSnapshot(db, snapshot);
  return snapshot;
}

export function useWorkoutSnapshot(): WorkoutSnapshotResult {
  const { db, state, queueOwnerId } = useSyncEngine();
  const queryClient = useQueryClient();

  /**
   * Refresh once the queue has emptied (§6).
   *
   * §6 asks for a wholesale refresh of the snapshot once a group has fully
   * drained, and nothing else would trigger it: the live query has no reason of
   * its own to believe the server's answer changed. Without this the screen
   * keeps rendering a session the queue no longer holds and the snapshot has
   * not yet learned about — offering to start a workout that is already under
   * way on the server.
   *
   * Keyed on the transition rather than the value, so a queue that is simply
   * empty does not refetch on every render.
   */
  const hadPending = useRef(false);

  useEffect(() => {
    if (state.pendingCount > 0) {
      hadPending.current = true;
      return;
    }

    if (!hadPending.current || queueOwnerId === null) return;
    hadPending.current = false;

    void queryClient.invalidateQueries({
      queryKey: workoutKeys.liveSnapshot(queueOwnerId),
    });
  }, [state.pendingCount, queryClient, queueOwnerId]);

  const cached = useQuery({
    queryKey: workoutKeys.cachedSnapshot(queueOwnerId ?? "unavailable"),
    queryFn: () => (db ? readSnapshot(db) : null),
    enabled: db !== null,
    // The disk copy is only ever replaced by a write this hook performs, so
    // refetching it on focus would re-read what the live query already wrote.
    staleTime: Infinity,
    // A Dexie read, so being offline must not pause it — see the same note on
    // the queue read in `useActiveSession`. This is the query an offline cold
    // start renders the whole workout from.
    networkMode: "always",
  });

  const live = useQuery({
    queryKey: workoutKeys.liveSnapshot(queueOwnerId ?? "unavailable"),
    queryFn: () => (db && queueOwnerId ? refreshSnapshot(db, queueOwnerId) : null),
    enabled: db !== null && queueOwnerId !== null,
    // Offline this rejects, and that is the expected state rather than an error
    // worth retrying into — the cached copy below is what the screen shows.
    retry: false,
  });

  if (live.data) {
    return { snapshot: live.data, isPending: false, isRefreshing: live.isFetching };
  }
  if (cached.data) {
    return {
      snapshot: cached.data,
      isPending: live.isPending,
      isRefreshing: live.isFetching,
    };
  }

  return {
    snapshot: null,
    isPending: cached.isPending || live.isPending,
    isRefreshing: live.isFetching,
  };
}
