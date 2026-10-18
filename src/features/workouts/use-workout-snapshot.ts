"use client";

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useSyncEngine, useSyncHandles } from "@/features/offline/sync-engine-provider";
import { fetchJson } from "@/lib/query/fetch-json";
import { workoutKeys } from "@/lib/query/keys";
import { readSnapshot, type OfflineDb } from "@/lib/offline/db";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import {
  refreshSnapshot,
  subscribeToSnapshotCommits,
  type SnapshotRefreshResult,
} from "@/lib/offline/snapshot-refresh";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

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

/**
 * One live read, owner-fenced, for whoever has a reason to ask for one.
 *
 * The response is validated and written by `snapshot-refresh.ts` rather than
 * here, so that a drain's refresh and this one cannot overwrite each other: the
 * slower of two overlapping requests is discarded instead of replacing newer
 * rows with older ones. `owner` is the account the refresh was started for, and
 * it is checked again at commit time — a user switching accounts mid-request
 * must not have the previous account's plan written into the new one's database.
 *
 * Exported because a plan change applied from a screen that is not Today has
 * the same need and no query of its own to ride on: the snapshot hook is
 * mounted on Today and Workout, so invalidating its query from the Plan screen
 * reaches nothing, and the device keeps its pre-change copy until something
 * else happens to refresh it. The whole result is returned rather than the
 * snapshot alone, because those callers have to tell "persisted" from "could
 * not persist" — see `SwapDaysControl`.
 */
export function refreshWorkoutSnapshot(
  db: OfflineDb,
  queueOwnerId: string,
): Promise<SnapshotRefreshResult> {
  return refreshSnapshot({
    db,
    owner: queueOwnerId,
    fetchSnapshot: () =>
      fetchJson<unknown>("/api/workouts/snapshot", {
        headers: { [QUEUE_OWNER_HEADER]: queueOwnerId },
      }),
  });
}

/**
 * The live query's use of it: a refusal the cached query can fall back to.
 *
 * When the fence discards this response the query resolves to the committed
 * copy on disk — what the device actually holds — and never to the response
 * that lost the race.
 */
async function fetchLiveSnapshot(
  db: OfflineDb,
  queueOwnerId: string,
): Promise<WorkoutSnapshotPayload | null> {
  const result = await refreshWorkoutSnapshot(db, queueOwnerId);

  if (result.status === "invalid") {
    // An error rather than a null result, so the cached query below is what the
    // screen renders — the same outcome a failed request has, because a
    // response this build cannot read is no more usable than no response.
    throw new Error("The workout snapshot response did not match the expected shape.");
  }

  return result.snapshot;
}

/**
 * The copy on this device's disk, and nothing else: no request is made.
 *
 * For a screen that only needs a fact the snapshot carries (the profile's zone,
 * whether a session was open) and is mounted before it has any reason to ask the
 * server. `useWorkoutSnapshot` also fetches, and a fetch made too early is not
 * harmless: Today mounts before a new user has a plan, and the answer it would
 * cache is "no plan" for as long as that query stays fresh, which is exactly
 * when the user comes back from activating one. Shares its query with
 * `useWorkoutSnapshot`, so a commit it hears about updates this too.
 */
export function useCachedSnapshot(): WorkoutSnapshotPayload | null {
  return useCachedSnapshotQuery().data ?? null;
}

/** The disk read behind both hooks: one query, whoever mounts it first. */
function useCachedSnapshotQuery() {
  const { db, queueOwnerId } = useSyncHandles();

  return useQuery({
    queryKey: workoutKeys.cachedSnapshot(queueOwnerId ?? "unavailable"),
    queryFn: () => (db ? readSnapshot(db) : null),
    enabled: db !== null,
    // Every writer of the disk copy announces its commit, and the subscription
    // in `useWorkoutSnapshot` re-reads on one, so there is nothing a refetch on
    // focus would find that this query has not already been told about.
    staleTime: Infinity,
    // A Dexie read, so being offline must not pause it — see the same note on
    // the queue read in `useActiveSession`. This is the query an offline cold
    // start renders the whole workout from.
    networkMode: "always",
  });
}

/**
 * `live: false` reads the disk copy and listens, and asks the server for
 * nothing; see `useCachedSnapshot` for why a screen would want that. It is a
 * switch rather than a second hook so a screen can flip it on once it has a
 * reason to ask, without changing what it calls.
 */
export function useWorkoutSnapshot(
  options: { live?: boolean } = {},
): WorkoutSnapshotResult {
  const live = options.live ?? true;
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

  /**
   * Whoever replaced the copy on disk, this screen renders it.
   *
   * The disk copy has several writers — this query, the drain's refresh, the
   * Today control, and any other tab signed in as the same user — and one of
   * them committing is invisible to the queries here. It is not a corner case:
   * a response that lost the fence resolves to the copy committed at that
   * instant, which is the PREVIOUS one while the overtaking request is still
   * in flight, so without this the screen would keep rendering a plan the
   * device has already replaced until the next focus.
   *
   * The commit is the trigger and the disk is the answer, so a commit made in
   * this tab and one broadcast from another converge on the same rows. Only
   * the disk read is invalidated; the live query is seeded, because a commit
   * is not a reason to ask the server again.
   */
  useEffect(() => {
    if (db === null || queueOwnerId === null) return;

    const database = db;
    const owner = queueOwnerId;

    return subscribeToSnapshotCommits(database.name, () => {
      void (async () => {
        try {
          const committed = await readSnapshot(database);
          queryClient.setQueryData(workoutKeys.liveSnapshot(owner), committed);
          await queryClient.invalidateQueries({
            queryKey: workoutKeys.cachedSnapshot(owner),
          });
        } catch {
          // The notification is coordination. A database that cannot be read
          // right now is the cached query's problem to report, not a reason to
          // throw out of a broadcast handler.
        }
      })();
    });
  }, [db, queueOwnerId, queryClient]);

  const cached = useCachedSnapshotQuery();

  const fetched = useQuery({
    queryKey: workoutKeys.liveSnapshot(queueOwnerId ?? "unavailable"),
    queryFn: () => (db && queueOwnerId ? fetchLiveSnapshot(db, queueOwnerId) : null),
    enabled: live && db !== null && queueOwnerId !== null,
    // Offline this rejects, and that is the expected state rather than an error
    // worth retrying into — the cached copy below is what the screen shows.
    retry: false,
  });

  if (fetched.data) {
    return {
      snapshot: fetched.data,
      isPending: false,
      isRefreshing: fetched.isFetching,
    };
  }
  if (cached.data) {
    return {
      snapshot: cached.data,
      isPending: live && fetched.isPending,
      isRefreshing: fetched.isFetching,
    };
  }

  return {
    snapshot: null,
    isPending: cached.isPending || (live && fetched.isPending),
    isRefreshing: fetched.isFetching,
  };
}
