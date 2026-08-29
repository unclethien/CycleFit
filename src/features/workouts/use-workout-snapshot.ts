"use client";

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { fetchJson } from "@/lib/query/fetch-json";
import { workoutKeys } from "@/lib/query/keys";
import { readSnapshot, writeSnapshot, type OfflineDb } from "@/lib/offline/db";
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
};

async function refreshSnapshot(db: OfflineDb): Promise<WorkoutSnapshotPayload> {
  // Parsed, not cast: this is a trust boundary like any other, and a shape the
  // client does not understand must not reach Dexie where a later cold start
  // would read it back.
  const snapshot = workoutSnapshotSchema.parse(
    await fetchJson<unknown>("/api/workouts/snapshot"),
  );

  await writeSnapshot(db, snapshot);
  return snapshot;
}

export function useWorkoutSnapshot(): WorkoutSnapshotResult {
  const { db, state } = useSyncEngine();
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

    if (!hadPending.current) return;
    hadPending.current = false;

    void queryClient.invalidateQueries({ queryKey: workoutKeys.liveSnapshot() });
  }, [state.pendingCount, queryClient]);

  const cached = useQuery({
    queryKey: workoutKeys.cachedSnapshot(),
    queryFn: () => (db ? readSnapshot(db) : null),
    enabled: db !== null,
    // The disk copy is only ever replaced by a write this hook performs, so
    // refetching it on focus would re-read what the live query already wrote.
    staleTime: Infinity,
  });

  const live = useQuery({
    queryKey: workoutKeys.liveSnapshot(),
    queryFn: () => (db ? refreshSnapshot(db) : null),
    enabled: db !== null,
    // Offline this rejects, and that is the expected state rather than an error
    // worth retrying into — the cached copy below is what the screen shows.
    retry: false,
  });

  if (live.data) return { snapshot: live.data, isPending: false };
  if (cached.data) return { snapshot: cached.data, isPending: live.isPending };

  return { snapshot: null, isPending: cached.isPending || live.isPending };
}
