"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import {
  startWorkout,
  TimeBudgetPreflightError,
} from "@/features/workouts/start-workout";
import { usePlanRefresh } from "@/features/today/use-plan-refresh";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import { stalePlanDate } from "@/lib/dates/profile-today";
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

/**
 * Said when this browser has no database to put a workout in. The cause is the
 * browser's storage, not the connection: a started workout is saved here first
 * and sent later, so being offline never stops one.
 */
export const NO_DEVICE_STORAGE_MESSAGE =
  "This browser cannot save workouts on this device. Try another browser.";

/**
 * What happens once a start is on disk, for every way of starting a workout.
 *
 * The engine reads its state first, so nothing sees the queue before it is
 * counted; the drain carries the start without anyone waiting for it; and the
 * logger opens last. One function so the order cannot drift between the planned
 * start and a workout logged outside the plan.
 */
export async function openStartedWorkout(
  engine: SyncEngine | null,
  router: { push: (href: string) => void },
): Promise<void> {
  await engine?.refreshState();
  void engine?.triggerDrain();
  router.push("/workout");
}

/** What a start offers beyond the plan itself. */
export type StartTodayOptions = {
  /** The day was already finished and this is a deliberate second go at it. */
  repeat?: boolean;
  /** The profile's zone from the snapshot; without it a stale plan cannot be told. */
  zone?: string | null;
};

/** An accepted shorter version of the plan, as `startWorkout` takes it. */
export type StartTodayTimeBudget = NonNullable<
  NonNullable<Parameters<typeof startWorkout>[2]>["timeBudget"]
>;

export type StartToday = {
  /**
   * Begins the day, or the accepted shorter version of it. Resolves to the
   * reason nothing started, or null once it has. A plain start also puts that
   * reason in `error`; a shorter version hands it back only, because the panel
   * that asked for it says it where the person is looking.
   */
  start: (variant?: { timeBudget: StartTodayTimeBudget }) => Promise<string | null>;
  starting: boolean;
  error: string | null;
  /**
   * The day the cached plan is for, when that is not today. Null when it is
   * today, or when the copy cannot say which zone it was cut in.
   */
  stalePlan: string | null;
  /** The stale plan is being replaced from the server right now. */
  refreshing: boolean;
  /** Asks the server for today's plan; a failure leaves the stale one startable. */
  refresh: () => Promise<void>;
  /**
   * Start waits for a refresh: the plan is for another day, or a copy cached
   * before the server said whether the day was done, and the server is
   * reachable. Logging against another date would be a choice nobody made, and
   * starting a day that turns out to be finished would be refused. Offline, or
   * once a refresh has failed, the saved plan stays startable and the screen
   * names the date it will be logged against.
   */
  gated: boolean;
  /** What a start is waiting for while `gated`, in words; null otherwise. */
  gateMessage: string | null;
  /**
   * Gated only to learn whether the day is already done: the plan is today's,
   * but the copy cannot say. Not a stale plan, so there is no date to name.
   */
  checking: boolean;
  /**
   * The server confirmed the plan is today's although this phone's date says
   * otherwise. Start logs it on the plan's own date, and the notice says why.
   */
  clockDisagrees: boolean;
};

/**
 * The one way a planned day is started, for every screen that offers it.
 *
 * Today's card and the logger's Start tab draw the day differently but begin it
 * through this, so the guards (one start at a time, no start without the
 * device's database, no start from yesterday's plan while today's is a request
 * away) and the order after it (durable first, then the engine, then the
 * logger) cannot drift apart between them.
 */
export function useStartToday(
  plan: SnapshotTodayPlanPayload,
  exerciseNames: WorkoutSnapshotPayload["exerciseNames"],
  options: StartTodayOptions = {},
): StartToday {
  const router = useRouter();
  const { engine, db, state } = useSyncEngine();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stalePlan = stalePlanDate(plan.date, options.zone ?? null);
  // A copy cached before the server reported whether today's day was finished
  // has not said "not done", only nothing. So has one that predates a delivered
  // workout whose refresh has not landed: it still says "not done" for a day
  // the server now holds as finished. A deliberate repeat already knows.
  const doneUnknown =
    (plan.completedToday === undefined || state.snapshotStale) &&
    options.repeat !== true;
  const needsRefresh = stalePlan !== null || doneUnknown;
  const {
    refresh,
    refreshing,
    failed: refreshFailed,
    confirmed,
  } = usePlanRefresh({ auto: needsRefresh, zone: options.zone ?? null });
  // The server just sent this plan and it still reads as another day's: the
  // phone's date is the one that is off, so there is nothing left to wait for.
  const clockDisagrees = stalePlan !== null && confirmed;

  // Reachable unless the engine says otherwise: a state that has not been read
  // yet must not turn a start into a wait.
  const reachable = state.reachable !== false;
  const gated =
    needsRefresh && reachable && !refreshFailed && !(clockDisagrees && !doneUnknown);
  const checking = gated && stalePlan === null;

  const gateMessage = !gated
    ? null
    : checking
      ? "Checking today's plan. Try again in a moment."
      : "This plan is for another day. Refresh to get today's.";

  async function start(variant?: {
    timeBudget: StartTodayTimeBudget;
  }): Promise<string | null> {
    if (starting) return null;
    const fail = (message: string): string => {
      if (variant === undefined) setError(message);
      return message;
    };
    setError(null);
    if (db === null) return fail(NO_DEVICE_STORAGE_MESSAGE);
    if (gateMessage !== null) return fail(gateMessage);

    setStarting(true);
    try {
      await startWorkout(db, plan, {
        exerciseNames,
        ...(options.repeat ? { repeat: true } : {}),
        ...(variant ? { timeBudget: variant.timeBudget } : {}),
      });
    } catch (caught) {
      setStarting(false);
      // The pre-flight rerun refused before anything was queued, so the honest
      // answer is the full workout rather than a retry of the shorter one.
      return fail(
        caught instanceof TimeBudgetPreflightError
          ? caught.message
          : "This device could not start the workout. Nothing was recorded.",
      );
    }

    // The session is on disk; let the engine see it before anything reads its
    // state, and let the drain carry it without waiting for it here.
    await openStartedWorkout(engine, router);
    return null;
  }

  return {
    start,
    starting,
    error,
    stalePlan,
    refreshing,
    refresh,
    gated,
    gateMessage,
    checking,
    clockDisagrees,
  };
}
