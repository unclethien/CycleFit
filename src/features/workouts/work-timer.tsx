/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Workout.jsx `RestBar` and frontend/src/index.css
 * `#timer`), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: the big
 * tabular clock over a thin accent progress bar is openGym's rest-bar idiom;
 * the centre sheet, the target arithmetic and the Stop control are CycleFit's
 * own.
 */
"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/controls";
import { formatRest } from "@/lib/workouts/rest-timer";
import { workStateAt } from "@/lib/workouts/work-timer";

/**
 * The set being performed, as a centre sheet with a big clock.
 *
 * A held set is watched, not typed: the sheet sits in front of the workout
 * while the plank is held and the one thing to do on it is Stop, which hands
 * the duration back to the row that was being timed. The screen opens and
 * closes it (`workout-screen.tsx`); this only draws the time.
 *
 * The clock is this component's own and the arithmetic is `work-timer.ts`'s,
 * for the reason PWA.md §3 gives — a redraw asks what the time is, it never
 * counts. A one-second tick held any higher would re-render every set row of
 * the workout every second, on a phone, mid-set.
 *
 * The big number borrows the rest timer's idiom on purpose: a countdown while
 * there is something to count down to, and `+m:ss` once it is exceeded. Two
 * timers reading their numbers differently would be a thing to learn rather
 * than a thing to glance at. A set the plan gave no target counts up instead,
 * because there is nothing for it to be over.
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

  /**
   * Catch up the moment the page is looked at again. A backgrounded page gets
   * its interval throttled or suspended on iOS, so without these the first
   * correct redraw after a screen lock would wait for a tick that is not
   * coming. The answer was never wrong — it simply was not drawn.
   */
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
  const progress =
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
    <div className="worksheet" data-testid="work-timer">
      {/*
        Announced, while the number below it is not — the same trade the rest
        timer makes. The label changes once, when the target is reached, and
        that is the moment worth interrupting someone for. A live region on the
        clock would have VoiceOver read a new number every second over the top
        of a set the user is in the middle of.
      */}
      <div className="lbl muted small" aria-live="polite">
        {hasTarget && state.isOver ? "Target reached" : `Working — ${exerciseName}`}
      </div>
      <div className="t" data-testid="work-elapsed">
        {!hasTarget
          ? formatRest(state.elapsedSeconds)
          : state.isOver
            ? `+${formatRest(state.overrunSeconds)}`
            : formatRest(state.remainingSeconds)}
      </div>
      <div className="bar">
        <i style={{ width: `${progress}%` }} />
      </div>

      <Button variant="primary" icon="check" data-testid="work-stop" onClick={onStop}>
        Stop
      </Button>
    </div>
  );
}
