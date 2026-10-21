"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useSyncHandles } from "@/features/offline/sync-engine-provider";
import { useStructuralSharing } from "@/features/workouts/use-structural-sharing";
import {
  useWorkoutSnapshot,
  type WorkoutSnapshotOptions,
} from "@/features/workouts/use-workout-snapshot";
import { workoutKeys } from "@/lib/query/keys";
import { listAllOps } from "@/lib/offline/queue";
import {
  resolveActiveSession,
  resolveCompletionToday,
  unsyncedEndedSessionIds,
  type TodayCompletion,
} from "@/lib/workouts/active-session";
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
  /**
   * Whether today's plan day has already been trained: a finish still on this
   * phone or the server's `completedToday`, whichever is newer. Held across the
   * gap between the drain and the refresh, so a workout that was just finished
   * does not flash its Start button back for the length of one request.
   */
  completion: TodayCompletion | null;
  isPending: boolean;
  /** The live read failed and no snapshot is held; see `useWorkoutSnapshot`. */
  liveFailed: boolean;
};

/**
 * `live: false` is for a screen that needs to know whether a workout is open
 * before it has any reason to ask the server for the plan, and
 * `waitForLive: false` for one that draws a saved copy without waiting for the
 * live read; see `useWorkoutSnapshot`. The projection is the same either way.
 */
export function useActiveSession(
  options: WorkoutSnapshotOptions = {},
): ActiveSessionResult {
  const { engine, db, queueOwnerId } = useSyncHandles();
  const { snapshot, isPending, isRefreshing, liveFailed } = useWorkoutSnapshot(options);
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
   *
   * The engine hands over the rows it has just read, and they are written into
   * the cache as they are rather than invalidating the query and reading the
   * same table again. The cache keeps the identity of every row that did not
   * change, so the screen below re-renders only what the operation touched.
   * A read already in flight would land after this write with older rows, so
   * that case falls back to invalidating, which supersedes it.
   */
  useEffect(() => {
    if (engine === null || queueOwnerId === null) return;

    const queryKey = workoutKeys.pendingOps(queueOwnerId);

    return engine.subscribe((_state, rows) => {
      if (queryClient.isFetching({ queryKey }) > 0) {
        void queryClient.invalidateQueries({ queryKey });
        return;
      }

      queryClient.setQueryData(queryKey, rows);
    });
  }, [engine, queryClient, queueOwnerId]);

  const ops = useQuery({
    queryKey: workoutKeys.pendingOps(queueOwnerId ?? "unavailable"),
    queryFn: () => (db ? listAllOps(db) : []),
    enabled: db !== null && queueOwnerId !== null,
    /**
     * A read of this device's own IndexedDB, so connectivity must not gate it.
     *
     * react-query's default `networkMode: "online"` PAUSES a query while
     * `navigator.onLine` is false, so an invalidation raised offline leaves it
     * paused and it never refetches. For a network query that is right; for the
     * offline queue it is exactly backwards, and it is why a set completed in
     * airplane mode was written to disk and then not shown — the row stayed on
     * "Complete", no sync indicator appeared, and only a reload (a fresh query,
     * which does run) brought it back. Measured: never within 30s, against 63ms
     * with this.
     */
    networkMode: "always",
  });

  const pendingOps = ops.data ?? NO_OPS;

  /**
   * Projected once per change of its inputs, then folded onto the previous
   * projection so an unchanged exercise or set keeps the object it had. The
   * projection builds a new tree every time it runs; without the fold every row
   * on screen would see new props after any single tap.
   */
  const projected = useMemo(
    () => resolveActiveSession(snapshot, pendingOps),
    [snapshot, pendingOps],
  );
  const resolved = useStructuralSharing(projected);

  /**
   * The last session that resolved, kept so the drain-to-refresh gap does not
   * read as "no workout". See `sessionToShow` for what the gap is and costs.
   *
   * Guarded on the QUERY VALUES, not on the resolved session, and that is the
   * load-bearing detail: `projectPendingOps` builds a fresh object every render,
   * so comparing against it would store state on every pass and never converge.
   * `snapshot` and `ops.data` come from react-query and keep their identity
   * between refetches, so this updates exactly when the underlying data changed
   * and what it stores is the freshest projection there was.
   *
   * Adjusted DURING render rather than in an effect, which is React's own
   * prescription for state that follows its inputs and the pattern the set row's
   * timer seed already uses here. An effect would commit one render showing "No
   * workout in progress" before correcting itself — and that flash unmounting
   * every set row is the whole problem being fixed.
   */
  const [held, setHeld] = useState<HeldSession>(() => ({
    from: [snapshot, ops.data],
    session: resolved,
  }));

  const inputsChanged = held.from[0] !== snapshot || held.from[1] !== ops.data;

  if (inputsChanged) {
    setHeld({
      from: [snapshot, ops.data],
      /**
       * Forgotten outright once an end operation is queued for it, while that
       * operation is still IN the queue. This is the one transition where
       * holding on would be wrong rather than merely stale: the user has
       * finished, and the refresh that follows the drain must not bring the
       * workout back and invite a second end operation for it.
       */
      session:
        resolved ??
        (unsyncedEndedSessionIds(pendingOps).length > 0 ? null : held.session),
    });
  }

  const completion = useMemo(
    () => resolveCompletionToday(snapshot, pendingOps),
    [snapshot, pendingOps],
  );
  const planDayId = snapshot?.todayPlan?.workoutDayId ?? null;

  /**
   * The finish that just happened, remembered until the refresh that follows
   * its drain lands. Same shape and same reason as the held session above: once
   * the end operation has left the queue and before the snapshot has learned of
   * it, both sources say "not done", and the Start button would come back for
   * the length of a request.
   */
  const [heldCompletion, setHeldCompletion] = useState<HeldCompletion>(() => ({
    from: [snapshot, ops.data],
    completion,
    planDayId,
  }));

  if (heldCompletion.from[0] !== snapshot || heldCompletion.from[1] !== ops.data) {
    setHeldCompletion({
      from: [snapshot, ops.data],
      completion: completion ?? heldCompletion.completion,
      planDayId: completion === null ? heldCompletion.planDayId : planDayId,
    });
  }

  return {
    session: sessionToShow({
      resolved,
      pendingOps,
      isRefreshing,
      held: held.session,
    }),
    snapshot,
    ops: pendingOps,
    completion:
      completion ??
      (isRefreshing && planDayId !== null && heldCompletion.planDayId === planDayId
        ? heldCompletion.completion
        : null),
    isPending: isPending || ops.isPending,
    liveFailed,
  };
}

const NO_OPS: PendingOp[] = [];

/** The remembered completion, beside the inputs that produced it. */
type HeldCompletion = {
  from: readonly [WorkoutSnapshotPayload | null, PendingOp[] | undefined];
  completion: TodayCompletion | null;
  planDayId: string | null;
};

/** The remembered session, beside the inputs that produced it. */
type HeldSession = {
  from: readonly [WorkoutSnapshotPayload | null, PendingOp[] | undefined];
  session: ActiveSession | null;
};

type ActiveSession = NonNullable<WorkoutSnapshotPayload["activeSession"]>;

/**
 * Keeps the workout on screen across the gap between the drain and the refresh.
 *
 * The gap is real and lands on the primary path. `start_session` is written to
 * the queue and the logger renders from it; the drain then delivers it and
 * REMOVES it from the queue; and only afterwards does the snapshot refetch bring
 * the server's copy of the session back. In between, the queue holds no start and
 * the snapshot still predates the workout, so `resolveActiveSession` correctly
 * answers "no session" about a workout the user is standing in the middle of.
 *
 * What that cost, before this existed: the logger replaced its whole tree with
 * "No workout in progress", every set row unmounted, and each row remounted
 * re-seeding its draft from the plan — so a load and reps already typed were
 * discarded and the next Complete enqueued the plan's prefill instead. Both
 * symptoms were invisible to the DOM suite, which never simulates the drain, and
 * to the resolver's unit tests, which are right about every state they are given.
 *
 * The discriminator is `isRefreshing`: while the live snapshot is in flight the
 * current answer is known to be stale, so a null is "not known yet" rather than
 * "over". Once it lands, the server's session is present and this stops
 * mattering.
 *
 * **A workout that genuinely ended is not resurrected.** Ending it enqueues a
 * `finish_session` or `abandon_session`, and the resolver goes null while that
 * operation is still IN the queue — one render at least, since the writer awaits
 * the Dexie write and the engine's state refresh before the drain can take it.
 * This sees the end operation there, forgets the session, and never holds it
 * again. The residual risk is a drain fast enough to beat that render, which
 * would leave a finished workout on screen for the length of one refetch and
 * then resolve on its own when the server's answer arrives — display staleness
 * that corrects itself, against data loss that does not.
 */
function sessionToShow(input: {
  resolved: ActiveSession | null;
  pendingOps: PendingOp[];
  isRefreshing: boolean;
  held: ActiveSession | null;
}): ActiveSession | null {
  const { resolved, pendingOps, isRefreshing, held } = input;

  // The resolver has an answer; it is always the better one.
  if (resolved !== null) return resolved;

  if (held === null) return null;

  // Ended on this device. Asserted here as well as in the effect above, because
  // this render has to be right before any effect has run.
  if (unsyncedEndedSessionIds(pendingOps).includes(held.id)) return null;

  // Stale rather than empty: hold what was there until the answer lands.
  if (isRefreshing) return held;

  // The snapshot is settled and says there is no workout. Believe it.
  return null;
}
