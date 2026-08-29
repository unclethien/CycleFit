"use client";

import { formatRest } from "@/lib/workouts/rest-timer";
import type { WorkState } from "@/lib/workouts/work-timer";

/**
 * The set being performed, as the bar shows it.
 *
 * Presentational only. The clock is `TimerBar`'s and the arithmetic is
 * `work-timer.ts`'s, for the reason PWA.md §3 gives — a redraw asks what the
 * time is, it never counts.
 *
 * The big number borrows the rest timer's idiom on purpose: a countdown while
 * there is something to count down to, and `+m:ss` once it is exceeded. Two
 * timers in the same bar reading their numbers differently would be a thing to
 * learn rather than a thing to glance at. A set the plan gave no target counts
 * up instead, because there is nothing for it to be over.
 */

export function WorkTimerContent({
  state,
  exerciseName,
  hasTarget,
  onStop,
}: {
  state: WorkState;
  exerciseName: string;
  hasTarget: boolean;
  onStop: () => void;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid="work-timer">
      <div className="flex items-baseline justify-between">
        {/*
          Announced, while the number beside it is not — the same trade the rest
          timer makes. The label changes once, when the target is reached, and
          that is the moment worth interrupting someone for. `aria-live` on the
          section would have VoiceOver read a new number every second over the
          top of a set the user is in the middle of.
        */}
        <span className="text-sm text-[var(--color-ink-muted)]" aria-live="polite">
          {hasTarget && state.isOver ? "Target reached" : `Working — ${exerciseName}`}
        </span>
        <span
          className="text-2xl font-semibold tabular-nums"
          data-testid="work-elapsed"
        >
          {!hasTarget
            ? formatRest(state.elapsedSeconds)
            : state.isOver
              ? `+${formatRest(state.overrunSeconds)}`
              : formatRest(state.remainingSeconds)}
        </span>
      </div>

      {/*
        Stop is here as well as on the row because the bar is what stays in view.
        A minute-long hold is long enough to scroll, and a timer whose only stop
        is on a row that has gone off screen is a timer the user has to go
        looking for while performing.
      */}
      <button
        type="button"
        data-testid="work-stop"
        className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 font-medium text-[var(--color-accent-ink)]"
        onClick={onStop}
      >
        Stop
      </button>
    </div>
  );
}
