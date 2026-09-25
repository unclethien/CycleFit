"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/nx";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { usePersistenceStatus } from "@/features/pwa/service-worker-registrar";
import {
  INITIAL_SNAPSHOT_REFRESH_META,
  offlineDatabaseName,
  readRefreshMeta,
  readSnapshot,
  type SnapshotRefreshMeta,
} from "@/lib/offline/db";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import {
  probeShellReadiness,
  type ShellReadiness,
} from "@/lib/offline/shell-readiness";
import {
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
import { fetchJson } from "@/lib/query/fetch-json";
import { workoutKeys } from "@/lib/query/keys";

/**
 * Whether today's workout is actually on this device.
 *
 * Beside the sync pill and independent of it, because the two answer different
 * questions and a user reading one as the other is misled in both directions: a
 * workout the server has every set of can be missing locally, and a usable
 * local copy can have a queue full of unsent work.
 *
 * Everything here is a read. It never clears the queue, never asks for
 * persistent storage again (the registrar does that once, PWA.md §3), and never
 * disables Start or Resume — a device that cannot prove its evidence can still
 * log, and taking the button away would cost a workout to gain a status line.
 */

const STATUS_LABELS: Record<WorkoutReadinessStatus, string> = {
  checking: "Checking…",
  available: "Saved for offline",
  partial: "Partly ready",
  missing: "Not saved",
  stale: "Saved for another day",
  error: "Check failed",
  rest: "Rest day",
};

/** Only the two that need attention are coloured; the rest stay quiet. */
const STATUS_TONES: Partial<Record<WorkoutReadinessStatus, string>> = {
  partial: "warn",
  missing: "warn",
  stale: "warn",
  error: "failed",
};

/**
 * One line renders one readiness section, so a constant id is enough for the
 * toggle to name the list it expands.
 */
const DETAILS_ID = "offline-readiness-details";

const PERSISTENCE_DETAIL = {
  granted:
    "This browser marked the saved data as persistent, which makes eviction less likely. It can still be removed.",
  denied:
    "This browser did not mark the saved data as persistent, so it may clear it to reclaim space.",
  unsupported: "This browser does not offer persistent storage.",
  unknown: "This browser has not said whether the saved data is persistent.",
} as const;

export function OfflineReadiness() {
  const { engine, db, queueOwnerId } = useSyncEngine();
  const queryClient = useQueryClient();
  const persistence = usePersistenceStatus();

  const [readiness, setReadiness] = useState<WorkoutReadiness | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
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

      setReadiness(
        evaluateWorkoutReadiness({
          snapshot,
          meta: confirmed,
          ownerId: database.name === offlineDatabaseName(owner) ? owner : null,
          expectedOwnerId: owner,
          shell,
          now: new Date(),
          storageError,
        }),
      );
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
      setNotice("Your saved changes are syncing. Try again once they finish.");
      return;
    }

    setBusy(true);
    try {
      const result = await refreshSnapshot({
        db,
        owner: queueOwnerId,
        fetchSnapshot: () =>
          fetchJson<unknown>("/api/workouts/snapshot", {
            headers: { [QUEUE_OWNER_HEADER]: queueOwnerId },
          }),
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

  if (!db || queueOwnerId === null) return null;

  const status = readiness?.status ?? "checking";
  const tone = STATUS_TONES[status];

  return (
    <section
      className="nx-box"
      aria-label="Offline workout readiness"
      data-testid="offline-readiness"
    >
      <div className="nx-box-head nx-ready-head">
        <h2>This device</h2>
        {/*
          The live region holds the short status and nothing that changes on
          every poll: re-announcing "checked at 14:33" to a screen reader once a
          minute is noise, and the time is beside it for anyone reading.
        */}
        <span
          className="nx-label"
          data-tone={tone}
          aria-live="polite"
          aria-atomic="true"
          data-testid="offline-readiness-status"
        >
          <i />
          {STATUS_LABELS[status]}
        </span>
      </div>
      <div className="nx-day-body">
        <p data-testid="offline-readiness-summary">{summaryFor(readiness)}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            aria-expanded={detailsOpen}
            aria-controls={DETAILS_ID}
            onClick={() => setDetailsOpen((open) => !open)}
            data-testid="offline-readiness-details-toggle"
          >
            {detailsOpen ? "Hide details" : "Details"}
          </Button>
          <Button
            size="sm"
            icon="reset"
            onClick={() => void onRefresh()}
            disabled={busy}
            data-testid="offline-readiness-refresh"
          >
            {status === "error" ? "Retry" : "Refresh"}
          </Button>
        </div>

        {notice ? <p data-testid="offline-readiness-notice">{notice}</p> : null}

        {detailsOpen ? (
          <ul
            id={DETAILS_ID}
            className="nx-ready-details"
            data-testid="offline-readiness-details"
          >
            {(readiness?.reasons ?? []).map((reason) => (
              <li key={reason.code}>{reason.message}</li>
            ))}
            {readiness?.snapshotDate ? (
              <li>{`The saved plan is for ${readiness.snapshotDate}.`}</li>
            ) : null}
            {readiness?.profileTimeZone ? (
              <li>{`Dates are read in ${readiness.profileTimeZone}.`}</li>
            ) : null}
            {readiness?.shellBuildId ? (
              <li>{`App files: ${readiness.shellBuildId}.`}</li>
            ) : null}
            <li>{PERSISTENCE_DETAIL[persistence]}</li>
            {/*
              The honest limit on every status above: this describes what was on
              the device at the moment of the check, not what will be there later
              and not what the server holds.
            */}
            <li>
              This describes what this device held at the time of the check. A browser
              can still remove it, and it says nothing about changes made elsewhere.
            </li>
          </ul>
        ) : null}
      </div>
    </section>
  );
}

function summaryFor(readiness: WorkoutReadiness | null): string {
  if (readiness === null) return "Checking this device's saved workout…";

  const at = new Date(readiness.checkedAt).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

  if (readiness.status === "checking") return "Checking this device's saved workout…";
  if (readiness.status === "available") {
    return `Today's offline copy checked at ${at}.`;
  }

  const lead = readiness.reasons[0]?.message;
  return lead ? `${lead} Checked at ${at}.` : `Checked at ${at}.`;
}
