"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { refreshWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import {
  activeAccount,
  assertAccountCurrent,
  type AccountSnapshot,
} from "@/lib/auth/active-account";
import {
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
} from "@/lib/cycles/plan-change-client";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { workoutKeys } from "@/lib/query/keys";

/**
 * What every flow that moves days on a live plan shares: one request at a time,
 * a queue that must be drained first, and an offline copy that has to catch up
 * after the change.
 *
 * A swap and a catch-up differ in what they preview and record; none of this
 * does, so it lives here once and the flows keep to their own steps.
 */
export function usePlanChangeRun(onBusyChange?: (busy: boolean) => void) {
  const queryClient = useQueryClient();
  const { db, engine, state, queueOwnerId } = useSyncEngine();
  const [busy, setBusy] = useState(false);
  // Held in a ref so a caller passing a fresh function each render is told when
  // `busy` changes, not on every render: the sheet that hears it re-renders its
  // content, which would otherwise be told again.
  const busyListener = useRef(onBusyChange);
  useEffect(() => {
    busyListener.current = onBusyChange;
  });
  useEffect(() => busyListener.current?.(busy), [busy]);
  const [error, setError] = useState<string | null>(null);
  /**
   * The change is applied on the server but this device's offline copy still
   * shows the old plan. Kept apart from `error`, which means the opposite.
   */
  const [staleOfflineCopy, setStaleOfflineCopy] = useState(false);

  /**
   * One operation at a time, decided synchronously.
   *
   * `busy` dims the buttons, but only from the render after the first tap. Two
   * taps dispatched before React re-renders both read an enabled button, and on
   * these screens that is two recorded requests for one reviewed change.
   */
  const inFlight = useRef(false);

  const availability = planControlAvailability(state);
  const ready = availability === "ready" && engine !== null;

  /**
   * One step, for the account signed in when it was pressed. A step abandoned
   * because that account left says nothing: whatever it would have said was
   * about somebody else's plan.
   */
  async function guarded(
    action: (account: AccountSnapshot | null) => Promise<void>,
  ): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    const account = activeAccount();
    setBusy(true);
    setError(null);
    try {
      await action(account);
    } catch (caught) {
      if (isStaleAccountError(caught)) return;
      setError(
        caught instanceof Error
          ? caught.message
          : "The change could not be applied. Your plan is unchanged.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  /** A set logged while this was open is a reason to stop, not to move the plan. */
  async function requireDrained(account: AccountSnapshot | null): Promise<void> {
    const fresh = await engine!.refreshState();
    // A local read: the request after it must still be for the same account.
    assertAccountCurrent(account);
    const now = planControlAvailability(fresh);
    if (now !== "ready") throw new Error(PLAN_CONTROL_UNAVAILABLE[now]);
  }

  /**
   * Writes the changed plan into this device's offline copy.
   *
   * These screens are not Today, and the snapshot query lives on Today — so
   * invalidating it here reaches an unmounted query and nothing is fetched or
   * written. Without this, a plan visited directly could change two days, go
   * offline, and open Today onto the plan as it was before.
   *
   * The same fenced refresh every other origin uses, so a drain running
   * alongside it cannot be overwritten by this one or the other way round, and
   * a commit is announced to the other tabs that hold the same database.
   *
   * Deliberately NOT part of the approval: the change is committed on the server
   * before this runs, so a failure here is a stale cache and not a failed
   * change. Reporting it as a failure is what would make someone change the same
   * days a second time.
   *
   * Resolves true once this device holds the new plan, or has no plan of its own
   * to be stale about; false when that could not be confirmed, so a caller can
   * keep its screen open on the retry instead of closing past the warning.
   */
  const persistSnapshot = useCallback(async (): Promise<boolean> => {
    if (db === null || queueOwnerId === null) return true;
    try {
      const result = await refreshWorkoutSnapshot(db, queueOwnerId);
      if (result.status === "committed") {
        queryClient.setQueryData(
          workoutKeys.liveSnapshot(queueOwnerId),
          result.snapshot,
        );
        setStaleOfflineCopy(false);
        return true;
      }
      if (result.status === "superseded" && result.reason === "owner_changed") {
        // Somebody else is signed in now. The rows this would have written
        // describe an account that has left, and the account here has no plan
        // on this screen to be stale about. Warning them would be about
        // somebody else's data — and the next account's database is untouched
        // either way, which is the point of the fence.
        setStaleOfflineCopy(false);
        return true;
      }
      // Everything else leaves this device unconfirmed. `overtaken` is the
      // subtle one: a newer request for this same account holds the turn, but
      // it may still be in flight, may fail, and may have asked the server
      // BEFORE this change committed — the fence orders writes, it does not
      // promise the winner saw the change. Treating that as "downloaded" is how
      // a phone goes offline showing the days it had before.
      setStaleOfflineCopy(true);
      return false;
    } catch {
      // The network, or storage refusing the write. The plan is changed; this
      // device just has not caught up.
      setStaleOfflineCopy(true);
      return false;
    }
  }, [db, queueOwnerId, queryClient]);

  return {
    availability,
    ready,
    busy,
    error,
    setError,
    staleOfflineCopy,
    setStaleOfflineCopy,
    guarded,
    requireDrained,
    persistSnapshot,
    queryClient,
  };
}
