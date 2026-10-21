"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { refreshWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { profileToday } from "@/lib/dates/profile-today";

/**
 * How long a refresh may take before the screen stops waiting on it. A phone
 * that thinks it is online and has no signal would otherwise leave Start
 * disabled behind a request that never answers; the request itself is left
 * running and redraws the screen if it lands later.
 */
export const PLAN_REFRESH_TIMEOUT_MS = 8_000;

/**
 * Asks the server for today's plan, for a screen showing a plan it cannot trust.
 *
 * `failed` stays set once a request could not be answered, so the screen can
 * stop waiting on a server it cannot reach and let the saved plan be used with
 * the date it will be logged against named. A later success clears it. The
 * result is read through the snapshot's own commit notification, so nothing is
 * returned: whoever draws the plan redraws when the new copy lands.
 *
 * `confirmed` is the server's word that the plan it just sent is today's. A copy
 * the server has just written cannot be a day behind, so a plan that still reads
 * as another day's to this phone's clock means the clock is the one that is
 * wrong, and the server's date is the one to trust. It holds only for the
 * device day it was given on, in `zone`: past that midnight the plan really is
 * old again.
 *
 * `auto` asks once, on its own, as soon as the server is reachable: a screen
 * that already knows its plan is out of date should not wait for a tap to find
 * the current one. It asks once per time `auto` turns on, so a server that
 * answers badly is not asked in a loop; the manual `refresh` stays for the rest.
 */
export function usePlanRefresh(
  options: { auto?: boolean; zone?: string | null } = {},
): {
  refresh: () => Promise<void>;
  refreshing: boolean;
  failed: boolean;
  confirmed: boolean;
} {
  const auto = options.auto === true;
  const zone = options.zone ?? null;
  const { db, queueOwnerId, state } = useSyncEngine();
  const reachable = state.reachable !== false;
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  // The device's day when the server last confirmed the plan it sent.
  const [confirmedOn, setConfirmedOn] = useState<string | null>(null);
  const inFlight = useRef(false);
  const asked = useRef(false);
  // A request outlives the screen that sent it (it is left running on a
  // timeout, and nothing cancels it on unmount). Its answer must not update a
  // hook that is gone: React reads the window to schedule even a discarded
  // update, and a test environment that has already torn the window down
  // reports that as an error.
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    if (inFlight.current || db === null || queueOwnerId === null) return;
    inFlight.current = true;
    setRefreshing(true);

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        refreshWorkoutSnapshot(db, queueOwnerId),
        new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), PLAN_REFRESH_TIMEOUT_MS);
        }),
      ]);
      if (!mounted.current) return;
      // A response this build cannot read is no more usable than no response.
      setFailed(result === "timeout" || result.status === "invalid");
      if (result !== "timeout" && result.status === "committed")
        setConfirmedOn(profileToday(zone));
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      clearTimeout(timer);
      inFlight.current = false;
      if (mounted.current) setRefreshing(false);
    }
  }, [db, queueOwnerId, zone]);

  useEffect(() => {
    if (!auto) {
      asked.current = false;
      return;
    }
    if (asked.current || !reachable || db === null || queueOwnerId === null) return;

    asked.current = true;
    void refresh();
  }, [auto, reachable, db, queueOwnerId, refresh]);

  const confirmed = confirmedOn !== null && confirmedOn === profileToday(zone);
  return { refresh, refreshing, failed, confirmed };
}
