"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import {
  INITIAL_SNAPSHOT_REFRESH_META,
  offlineDatabaseName,
  readRefreshMeta,
  readSnapshot,
  type SnapshotRefreshMeta,
} from "@/lib/offline/db";
import {
  probeShellReadiness,
  type ShellReadiness,
} from "@/lib/offline/shell-readiness";
import {
  fetchWorkoutSnapshotWithDeadline,
  refreshSnapshot,
  subscribeToSnapshotCommits,
} from "@/lib/offline/snapshot-refresh";
import {
  evaluateWorkoutReadiness,
  msUntilNextLocalMidnight,
  type WorkoutReadiness,
  type WorkoutReadinessStatus,
} from "@/lib/offline/workout-readiness";
import { deviceTimeZone } from "@/lib/profile/timezone";
import { workoutKeys } from "@/lib/query/keys";

/**
 * Whether today's workout is actually on this device.
 *
 * Independent of the sync queue, because the two answer different questions and
 * a user reading one as the other is misled in both directions: a workout the
 * server has every set of can be missing locally, and a usable local copy can
 * have a queue full of unsent work. Today's status row words the answer
 * (`today-status-row.tsx`); this hook owns the evidence behind it.
 *
 * Everything here is a read. It never clears the queue, never asks for
 * persistent storage again (the registrar does that once, PWA.md §3), and never
 * disables Start or Resume — a device that cannot prove its evidence can still
 * log, and taking the button away would cost a workout to gain a status line.
 */

export type OfflineReadinessState = {
  /** The latest verdict, "checking" until one publishes; null with no queue to check. */
  status: WorkoutReadinessStatus | null;
  /** What the last refresh said when it could not do its job, until the verdict moves. */
  notice: string | null;
  /** A refresh is on its way. */
  busy: boolean;
  /** Fetches a fresh copy through the shared refresh, then checks again. */
  refresh: () => void;
};

export function useOfflineReadiness(): OfflineReadinessState {
  const { engine, db, queueOwnerId } = useSyncEngine();
  const queryClient = useQueryClient();

  const [readiness, setReadiness] = useState<WorkoutReadiness | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /**
   * Which check is allowed to publish.
   *
   * A probe and two database reads take long enough for a second trigger to
   * start — a refocus during a cross-tab commit is enough — and the slower of
   * the two would otherwise publish a verdict about inputs that have already
   * changed. Every check carries an id, and only the newest one is published.
   */
  const checkId = useRef(0);
  const probe = useRef<AbortController | null>(null);
  const lastStatus = useRef<WorkoutReadinessStatus | null>(null);

  const runCheck = useCallback(async (): Promise<void> => {
    if (!db || !queueOwnerId) return;

    /**
     * Claiming the id is also what retires every check already in flight,
     * including one started for the account that was signed in a moment ago:
     * a change of owner gives this callback a new identity, every effect below
     * runs it again, and the previous check finds an id that is no longer its
     * own.
     */
    const id = ++checkId.current;
    const database = db;
    const owner = queueOwnerId;

    probe.current?.abort();
    const controller = new AbortController();
    probe.current = controller;

    // Twice at most: when the evidence moved under the check, re-read it once
    // rather than publish a verdict about the copy that was replaced.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let snapshot = null;
      let meta: SnapshotRefreshMeta = INITIAL_SNAPSHOT_REFRESH_META;
      let storageError: string | null = null;

      try {
        /**
         * Both reads in one transaction, because they are one question.
         *
         * A commit landing between them — this tab's own refresh, or another
         * tab's — would pair the copy from before it with the generation from
         * after it, and the fence check below would then read that mismatched
         * pair as agreement and publish a verdict about a copy the device no
         * longer has.
         */
        const evidence = await database.transaction(
          "r",
          database.snapshot,
          async () => ({
            snapshot: await readSnapshot(database),
            meta: await readRefreshMeta(database),
          }),
        );
        snapshot = evidence.snapshot;
        meta = evidence.meta;
      } catch (error) {
        storageError =
          error instanceof Error ? error.message : "the saved data could not be opened";
      }

      const shell: ShellReadiness | "pending" = storageError
        ? "pending"
        : await probeShellReadiness({ signal: controller.signal });

      // The fence is re-read before anything is published: a commit in this tab
      // or in another one during the probe means this check was about a copy
      // the device no longer has.
      let confirmed = meta;
      try {
        if (!storageError) confirmed = await readRefreshMeta(database);
      } catch {
        // Unreadable now, readable a moment ago. The next trigger decides.
        return;
      }

      if (id !== checkId.current) return;

      if (confirmed.committedGeneration !== meta.committedGeneration && attempt === 0) {
        continue;
      }

      const verdict = evaluateWorkoutReadiness({
        snapshot,
        meta: confirmed,
        ownerId: database.name === offlineDatabaseName(owner) ? owner : null,
        expectedOwnerId: owner,
        shell,
        now: new Date(),
        storageError,
      });
      // A refresh's complaint is about the verdict it was pressed under; once
      // the verdict moves, it is about something that is no longer there.
      if (verdict.status !== lastStatus.current) setNotice(null);
      lastStatus.current = verdict.status;
      setReadiness(verdict);
      return;
    }
  }, [db, queueOwnerId]);

  /**
   * The first check, and every later one the account or database changes.
   *
   * Scheduled rather than started in the effect body so the status line never
   * competes with Today's first paint: the workout card is what the cold start
   * exists for, and this is a report about it.
   */
  useEffect(() => {
    const start = setTimeout(() => void runCheck(), 0);

    return () => {
      clearTimeout(start);
      probe.current?.abort();
      // The probe is not the only wait: the database reads after it can land
      // once Today has gone, and a retired id is what keeps them unpublished.
      checkId.current += 1;
    };
  }, [runCheck]);

  /** Coming back to the app is the cheapest moment to find out. */
  useEffect(() => {
    if (typeof window === "undefined") return;

    const onVisibility = () => {
      if (!document.hidden) void runCheck();
    };
    const onFocus = () => void runCheck();

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, [runCheck]);

  /**
   * A new worker takes control, so the answer about its precached files is a
   * different worker's answer now.
   */
  useEffect(() => {
    const container =
      typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
    if (!container) return;

    const onControllerChange = () => void runCheck();
    container.addEventListener("controllerchange", onControllerChange);

    return () => container.removeEventListener("controllerchange", onControllerChange);
  }, [runCheck]);

  /** Another tab of the same account replacing the copy invalidates this. */
  useEffect(() => {
    if (!db) return;
    return subscribeToSnapshotCommits(db.name, () => void runCheck());
  }, [db, runCheck]);

  /**
   * Midnight in the PROFILE's zone, which is where the copy's date was decided.
   *
   * Re-armed from each published check rather than counted down, so a DST shift
   * or a device waking up hours later simply recomputes the next boundary.
   */
  const zone = readiness?.profileTimeZone ?? null;
  const today = readiness?.today ?? null;

  /**
   * Counts the timers that have fired, so the next one is always armed.
   *
   * A timeout may run a fraction before the boundary it was aimed at, and the
   * check it starts then publishes the same date it published before. Keyed on
   * the date alone, nothing in the effect's inputs would have changed, no new
   * timer would be armed, and the rollover would be missed until the next
   * focus. The counter changes whether the date did or not.
   */
  const [rearm, setRearm] = useState(0);

  useEffect(() => {
    const rolloverZone = zone ?? deviceTimeZone();
    if (rolloverZone === null) return;

    const timer = setTimeout(
      () => {
        setRearm((count) => count + 1);
        void runCheck();
      },
      msUntilNextLocalMidnight(rolloverZone, new Date()),
    );
    return () => clearTimeout(timer);
  }, [zone, today, rearm, runCheck]);

  const onRefresh = useCallback(async () => {
    if (!db || !queueOwnerId) return;

    setNotice(null);

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setNotice("This device is offline, so there is nothing new to fetch yet.");
      return;
    }

    if (engine?.isDraining()) {
      // Deferred rather than raced: the drain refreshes the snapshot itself
      // when its work lands, and nothing queued is touched by waiting.
      setNotice("Your changes are still saving. Try again once they're saved.");
      return;
    }

    setBusy(true);
    try {
      const result = await refreshSnapshot({
        db,
        owner: queueOwnerId,
        fetchSnapshot: () => fetchWorkoutSnapshotWithDeadline(queueOwnerId),
      });

      if (result.status === "committed") {
        // Seeded, not invalidated: the live query is active on this screen, and
        // invalidating it would send it through the whole fence again — a
        // second request, a second generation and a second commit for rows
        // just written. The disk read is invalidated instead, because it is a
        // Dexie read of what this refresh has already stored.
        queryClient.setQueryData(
          workoutKeys.liveSnapshot(queueOwnerId),
          result.snapshot,
        );
        await queryClient.invalidateQueries({
          queryKey: workoutKeys.cachedSnapshot(queueOwnerId),
        });
      } else if (result.status === "invalid") {
        setNotice(
          "The server's answer could not be saved. This device kept the copy it had.",
        );
      }
    } catch {
      setNotice("That did not reach the server. This device kept the copy it had.");
    } finally {
      setBusy(false);
      void runCheck();
    }
  }, [db, engine, queryClient, queueOwnerId, runCheck]);

  return {
    status: db && queueOwnerId !== null ? (readiness?.status ?? "checking") : null,
    notice,
    busy,
    refresh: () => void onRefresh(),
  };
}
