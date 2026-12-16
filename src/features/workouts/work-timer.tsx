"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/nx";
import { formatRest } from "@/lib/workouts/rest-timer";
import { workStateAt } from "@/lib/workouts/work-timer";

const SIDE_NAMES = { both: null, left: "Left", right: "Right" } as const;
type SetSide = keyof typeof SIDE_NAMES;

/**
 * What the sheet is named: the exercise, and the side for a one-sided lift,
 * which is timed a side at a time and looks the same on both.
 */
export function workTitle(exerciseName: string, side: SetSide): string {
  const named = SIDE_NAMES[side];
  return named === null
    ? `Working on ${exerciseName}`
    : `Working on ${exerciseName}, ${named.toLowerCase()} side`;
}

/**
 * A held set being performed: one large clock in a centre sheet, and three ways
 * out. Stop hands the duration back to the set that was being timed and leaves
 * the tick to the lifter; Stop and complete set records the set with it too;
 * Cancel drops the timer and fills in nothing. The screen opens and closes the
 * sheet (`workout-screen.tsx`); this draws the time.
 *
 * The number reads the way the rest dock's does — a countdown while there is
 * a target, `+m:ss` past it — so the two clocks are glanced at, not learned. A
 * set with no target counts up, since there is nothing for it to be over.
 *
 * The tick is this component's own, and every redraw asks `work-timer.ts`
 * what the time is rather than counting (PWA.md §3).
 */
export function WorkTimerSheet({
  startedAtMs,
  exerciseName,
  side = "both",
  targetSeconds,
  onStop,
  onStopAndComplete,
  onCancel,
}: {
  startedAtMs: number;
  exerciseName: string;
  /** The side of a one-sided set being timed; `both` for the rest. */
  side?: SetSide;
  /** The plan's `targetDurationSeconds`, when it set one. */
  targetSeconds: number | null;
  /** Fills the duration into the set; the lifter ticks it. */
  onStop: () => void;
  /** Fills the duration in and records the set. */
  onStopAndComplete: () => void;
  /** Drops the timer; the set is left as it was. */
  onCancel: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // iOS suspends a backgrounded page's interval; redraw as soon as it is seen again.
  useEffect(() => {
    const resync = (): void => setNow(Date.now());

    document.addEventListener("visibilitychange", resync);
    window.addEventListener("pageshow", resync);
    window.addEventListener("focus", resync);

    return () => {
      document.removeEventListener("visibilitychange", resync);
      window.removeEventListener("pageshow", resync);
      window.removeEventListener("focus", resync);
    };
  }, []);

  const state = workStateAt({ startedAtMs, now, targetSeconds });
  const hasTarget = targetSeconds !== null && targetSeconds > 0;
  const sideName = SIDE_NAMES[side];
  const filled =
    !hasTarget || state.isOver
      ? 100
      : Math.max(
          0,
          Math.min(
            100,
            (state.elapsedSeconds / (state.elapsedSeconds + state.remainingSeconds)) *
              100,
          ),
        );

  return (
    <div className="nx-worktimer" data-testid="work-timer">
      {/*
        Announced, while the clock is not: the label changes once, when the
        target is reached, and that is the moment worth interrupting a set for.
        Read whole, so the side being held is said with it.
      */}
      <p className="nx-worktimer-label" aria-live="polite" aria-atomic="true">
        <span className="block">
          {hasTarget && state.isOver ? "Target reached" : `Working on ${exerciseName}`}
        </span>
        {sideName === null ? null : (
          <>
            {/* Two lines on screen, two phrases when read: the break is CSS,
                which text read aloud does not see. */}
            <span className="sr-only">. </span>
            <span className="nx-worktimer-side" data-testid="work-side">
              {`${sideName} side${hasTarget ? ` · ${formatRest(targetSeconds)}` : ""}`}
            </span>
          </>
        )}
      </p>
      <p className="nx-worktimer-clock tabular-nums" data-testid="work-elapsed">
        {!hasTarget
          ? formatRest(state.elapsedSeconds)
          : state.isOver
            ? `+${formatRest(state.overrunSeconds)}`
            : formatRest(state.remainingSeconds)}
      </p>
      <div className="nx-worktimer-track" aria-hidden="true">
        <i style={{ transform: `scaleX(${filled / 100})` }} />
      </div>

      <div className="grid gap-2">
        <Button
          variant="primary"
          icon="check"
          className="w-full"
          data-testid="work-stop-complete"
          onClick={onStopAndComplete}
        >
          Stop and complete set
        </Button>
        <Button
          className="w-full"
          data-testid="work-stop"
          aria-describedby="work-stop-note"
          onClick={onStop}
        >
          Stop
        </Button>
        <p
          id="work-stop-note"
          className="text-center text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted"
        >
          Stop fills in the time; tick the set to record it.
        </p>
        <Button
          variant="ghost"
          className="w-full"
          data-testid="work-cancel"
          onClick={onCancel}
        >
          Cancel timer
        </Button>
      </div>
    </div>
  );
}
