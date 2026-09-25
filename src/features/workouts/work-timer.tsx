"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/nx";
import { formatRest } from "@/lib/workouts/rest-timer";
import { workStateAt } from "@/lib/workouts/work-timer";

/**
 * A held set being performed: one large clock in a centre sheet, and Stop,
 * which hands the duration back to the set that was being timed. The screen
 * opens and closes the sheet (`workout-screen.tsx`); this draws the time.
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
  targetSeconds,
  onStop,
}: {
  startedAtMs: number;
  exerciseName: string;
  /** The plan's `targetDurationSeconds`, when it set one. */
  targetSeconds: number | null;
  onStop: () => void;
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
      */}
      <p className="nx-worktimer-label" aria-live="polite">
        {hasTarget && state.isOver ? "Target reached" : `Working — ${exerciseName}`}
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

      <Button
        variant="primary"
        icon="check"
        className="w-full"
        data-testid="work-stop"
        onClick={onStop}
      >
        Stop
      </Button>
    </div>
  );
}
