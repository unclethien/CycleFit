"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type RefObject } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";
import { StatusRow } from "@/components/ui/status-row";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { CycleStrip } from "@/features/workouts/cycle-strip";
import { openFailedOperations } from "@/features/workouts/failed-operations";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import {
  timeBudgetOf,
  deferredSlotIdsOf,
} from "@/domain/workouts/session-start-context";
import type { PendingOp } from "@/lib/offline/db";
import { deriveSyncStatus } from "@/lib/offline/sync-status";
import { PROJECTED_OPERATION_KINDS } from "@/lib/workouts/active-session";
import {
  cycleDayCountOf,
  type SnapshotActiveSessionPayload,
  type SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import { workoutSyncMessage } from "@/lib/workouts/sync-message";
import { elapsedSeconds, formatElapsed } from "@/lib/workouts/workout-summary";

/**
 * The sticky header of the logger: the day, how many sets are in against how
 * many are planned, the clock, Home on the left and one labelled Finish on the
 * right, why the workout is shorter than the plan when it is, what the queue
 * says about it, and where today sits in the cycle.
 *
 * Leaving without finishing (Discard, or Abandon once a set is logged) is in
 * the finish sheet, not here: an X four pixels from Home was a workout ended
 * by a thumb that meant to go home.
 */
export function WorkoutHeader({
  session,
  plan,
  todayPlan,
  ops,
  doneSets,
  totalSets,
  onFinish,
}: {
  session: SnapshotActiveSessionPayload;
  /** The plan this workout follows, which names it. */
  plan: SnapshotTodayPlanPayload | null;
  /** The snapshot's own plan for today, which places it in the cycle. */
  todayPlan: SnapshotTodayPlanPayload | null;
  ops: PendingOp[];
  doneSets: number;
  totalSets: number;
  onFinish: () => void;
}) {
  const { engine, db, state: syncState, queueOwnerId } = useSyncEngine();
  const header = useRef<HTMLElement>(null);
  usePublishedHeight(header);

  /**
   * The accepted shorter version, if this workout is one.
   *
   * Read from the frozen start context rather than inferred from a log count:
   * "the user asked for a 25-minute version" and "the user stopped early" are
   * different facts, and only the context can tell them apart.
   */
  const timeBudget = timeBudgetOf(session.startContext);
  const deferredCount = deferredSlotIdsOf(session.startContext).length;

  /**
   * The day's name, when the workout is the plan's. A freestyle or resumed
   * session whose day the snapshot no longer carries is simply a workout.
   */
  const title =
    plan !== null &&
    session.workoutDayId !== null &&
    plan.workoutDayId === session.workoutDayId
      ? (plan.name ?? "Workout")
      : "Workout";

  /**
   * Where today sits in the cycle, from the snapshot's own plan and only when
   * this workout is that plan's day. Not from `plan`: a session with a frozen
   * start context rebuilds its plan at offset zero, which would put every
   * resumed workout on day one.
   */
  const cycleDay =
    todayPlan !== null &&
    session.workoutDayId !== null &&
    todayPlan.workoutDayId === session.workoutDayId
      ? { offset: todayPlan.dayOffset, days: cycleDayCountOf(todayPlan) }
      : null;

  const sessionGroup = sessionQueueGroup(session.id);
  // Every change this workout has made to itself, not only the checked sets: a
  // correction, an added or removed set, a pain flag and a substitution are as
  // much on the phone as a set is. Starting and ending are not changes to it.
  const changeOps = ops.filter(
    (op) =>
      op.queueGroup === sessionGroup &&
      PROJECTED_OPERATION_KINDS.has(op.kind) &&
      op.status !== "failed",
  );
  const failedOps = ops.filter(
    (op) => op.queueGroup === sessionGroup && op.status === "failed",
  );
  const sync = workoutSyncMessage({
    reachable: syncState.reachable,
    status: deriveSyncStatus({ ops: changeOps, reachable: syncState.reachable }),
    queued: changeOps.length,
    failed: failedOps.length,
  });

  const reviewFailed = {
    label: "Review",
    testId: "failed-operations-review",
    onSelect: () => {
      openFailedOperations({
        failed: failedOps,
        group: sessionGroup,
        engine,
        db,
        queueOwnerId,
      });
    },
  };

  return (
    <header ref={header} className="nx-workhdr" data-testid="workout-header">
      <div className="nx-workhdr-bar">
        {/*
          The tab bar is hidden in the logger, so the way out is in the header
          where it stays in reach however far the page has scrolled. The workout
          stays open; Today offers to resume it.
        */}
        <Link
          href="/today"
          className="nx-iconbtn"
          aria-label="Back to Today"
          data-testid="header-leave-workout"
        >
          <Icon name="house" />
        </Link>
        <div className="nx-workhdr-title">
          <h1 data-testid="workout-title">{title}</h1>
          {/* A label on a bare span is not read; the words ride beside the figure. */}
          <span className="nx-count tabular-nums">
            <span aria-hidden="true">
              {doneSets} / {totalSets}
            </span>
            <span className="sr-only">
              {doneSets} of {totalSets} sets done
            </span>
          </span>
        </div>
        <Elapsed startedAt={session.startedAt} />
        {/*
          A word, not a check: the check is what records a set, and the same
          mark here read as one more set to tick. The sheet it opens is where
          a workout is finished, discarded or abandoned.
        */}
        <Button
          size="sm"
          variant="tinted"
          icon="flag"
          className="nx-workhdr-finish"
          aria-haspopup="dialog"
          data-testid="finish-workout"
          onClick={onFinish}
        >
          Finish
        </Button>
      </div>

      {/*
        Why this workout is shorter than the plan, said where the progress
        is: without it, a session that logs three of five blocks reads as one
        someone gave up on — including to the person who chose it, an hour and
        a force-quit later.
      */}
      {timeBudget === null ? null : (
        <p className="nx-workhdr-note" data-testid="workout-time-budget">
          {`Shortened to ${String(timeBudget.budgetMinutes)} min · ${String(deferredCount)} ${
            deferredCount === 1 ? "exercise" : "exercises"
          } deferred`}
        </p>
      )}

      {/* Always mounted: a status line that arrives with the region is not announced. */}
      <div className="nx-workhdr-labels">
        <StatusRow
          message={sync?.message}
          tone={sync?.tone ?? "warn"}
          testId="workout-sync-label"
          {...(sync?.tone === "failed" ? { action: reviewFailed } : {})}
        />
        {cycleDay === null ? null : (
          <CycleStrip dayOffset={cycleDay.offset} dayCount={cycleDay.days} />
        )}
      </div>
    </header>
  );
}

/**
 * Publishes the header's height as `--nx-workhdr-height` on `html`, where the
 * page's top scroll padding reads it (`world.css`), so a field reached with
 * Shift+Tab comes to rest below the header and not under it. The header grows
 * past its usual height with a wrapped title, the time note or a failed-sync
 * Review button, and the stylesheet's fallback only covers the usual one.
 *
 * The padding over the notch is left out: the stylesheet adds the top safe
 * area itself. Only while the header is stuck: on a short screen (a phone held
 * sideways) the stylesheet lets it scroll away and keeps no reserve for it,
 * and an inline value would bring that reserve back, so it is removed instead.
 * Removed when the logger goes, so no other page inherits it.
 */
function usePublishedHeight(header: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = header.current;
    if (element === null || typeof ResizeObserver !== "function") return;
    const root = document.documentElement;

    const publish = () => {
      const style = getComputedStyle(element);
      if (style.position !== "sticky") {
        root.style.removeProperty("--nx-workhdr-height");
        return;
      }
      // The padding above the title is the safe area plus 8px; the safe area
      // is the stylesheet's to add, the 8px is the header's own.
      const overNotch = Math.max(0, (parseFloat(style.paddingTop) || 0) - 8);
      const height = Math.max(
        0,
        Math.ceil(element.getBoundingClientRect().height - overNotch),
      );
      root.style.setProperty("--nx-workhdr-height", `${String(height)}px`);
    };

    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    // Turning the phone can change whether the header sticks without changing
    // its size, so the short-screen breakpoint asks again.
    const short =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(max-height: 480px)")
        : null;
    short?.addEventListener("change", publish);
    return () => {
      observer.disconnect();
      short?.removeEventListener("change", publish);
      root.style.removeProperty("--nx-workhdr-height");
    };
  }, [header]);
}

/**
 * The header's running clock, its own component so the one-second tick
 * redraws a few characters and not the workout.
 */
function Elapsed({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <span className="nx-workhdr-clock tabular-nums" data-testid="workout-elapsed">
      {formatElapsed(elapsedSeconds(startedAt, now))}
    </span>
  );
}
