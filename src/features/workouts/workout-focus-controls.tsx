"use client";

import { Icon } from "@/components/icon";

/**
 * The bar over the workout: where you are, and the way to the rest of it.
 *
 * Chrome, not content. It sits between the session-wide surfaces (failed
 * operations, the rest timer) and the exercise on screen, and what it counts is
 * a position in the day. How many sets are done is the header's alone.
 *
 * Prev/Next are disabled rather than hidden at the ends, so the bar keeps its
 * shape and nothing under it jumps. The list opens the sheet where the day can
 * be jumped around, reordered and skipped.
 */

export function WorkoutFocusControls({
  position,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  onList,
}: {
  /** `Exercise 3 of 7`, or `Superset A · 2 exercises`. */
  position: string;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onList: () => void;
}) {
  return (
    <div
      className="nx-focusbar"
      role="group"
      aria-label="Workout position"
      data-testid="workout-focus-bar"
    >
      <button
        type="button"
        className="nx-iconbtn"
        aria-label="Previous exercise"
        disabled={!hasPrevious}
        onClick={onPrevious}
        data-focus-step="previous"
        data-testid="focus-previous"
      >
        <Icon name="chevronLeft" />
      </button>

      <div className="nx-focusbar-mid">
        <div className="nx-focusbar-title" data-testid="focus-position">
          {position}
        </div>
      </div>

      <button
        type="button"
        className="nx-iconbtn"
        aria-label="Show the whole workout"
        aria-haspopup="dialog"
        onClick={onList}
        data-testid="workout-list"
      >
        <Icon name="list" />
      </button>

      <button
        type="button"
        className="nx-iconbtn"
        aria-label="Next exercise"
        disabled={!hasNext}
        onClick={onNext}
        data-focus-step="next"
        data-testid="focus-next"
      >
        <Icon name="chevronRight" />
      </button>
    </div>
  );
}
