"use client";

import { useEffect, useRef } from "react";

import { Segmented } from "@/components/controls";
import { Icon } from "@/components/icon";

/**
 * The bar over the workout: where you are, and how much of it you can see.
 *
 * Chrome, not content. It sits between the session-wide surfaces (progress,
 * failed operations, the rest timer) and the list, and it never moves between
 * views — switching to the overview must not be able to hide a way out or
 * restart a clock.
 *
 * Prev/Next are disabled rather than hidden at the ends, and in the overview,
 * so the bar keeps its shape and nothing under it jumps.
 *
 * The bar is also where keyboard focus comes back to. Choosing a unit in the
 * overview destroys the control that was chosen — it belongs to the overview —
 * and focus would otherwise fall to the document body, losing a keyboard user's
 * place entirely. The bar is labelled and reads out the unit that was just
 * chosen, so landing here says what happened.
 */

export type WorkoutView = "focus" | "overview";

const VIEWS = [
  { value: "focus" as const, label: "Focus" },
  { value: "overview" as const, label: "Overview" },
];

export function WorkoutFocusControls({
  view,
  onView,
  position,
  progress,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  returnFocus,
}: {
  view: WorkoutView;
  onView: (view: WorkoutView) => void;
  /** `Exercise 3 of 7`, `Superset A · 2 exercises`, or the whole workout. */
  position: string;
  /** Sets done over sets planned, for whatever `position` names. */
  progress: string;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  /** Bumped when a control that had focus is about to stop existing. */
  returnFocus: number;
}) {
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (returnFocus === 0) return;
    bar.current?.focus();
  }, [returnFocus]);

  return (
    <div
      ref={bar}
      className="wfocus-bar"
      role="group"
      aria-label="Workout position"
      tabIndex={-1}
      data-testid="workout-focus-bar"
    >
      <button
        type="button"
        className="iconbtn"
        aria-label="Previous exercise"
        disabled={!hasPrevious}
        onClick={onPrevious}
        data-testid="focus-previous"
      >
        <Icon name="chevronLeft" />
      </button>

      <div className="wfocus-mid">
        <div className="wfocus-t" data-testid="focus-position">
          {position}
        </div>
        <div className="small dim" data-testid="focus-progress">
          {progress}
        </div>
      </div>

      <Segmented
        className="seg-inline"
        aria-label="Workout view"
        testId="workout-view"
        value={view}
        onChange={onView}
        options={VIEWS}
      />

      <button
        type="button"
        className="iconbtn"
        aria-label="Next exercise"
        disabled={!hasNext}
        onClick={onNext}
        data-testid="focus-next"
      >
        <Icon name="chevronRight" />
      </button>
    </div>
  );
}
