"use client";

import { useState } from "react";

import {
  NO_WALK_CHOICE,
  readWalkChoice,
  writeWalkChoice,
  type WalkChoice,
} from "@/lib/workouts/walk-order-storage";

/**
 * The order and skips chosen for the workout on screen, kept in the tab.
 *
 * Read when a workout first appears, during render rather than in an effect,
 * for the reason the focus choice is: an effect would draw one frame of the
 * plan's order before the saved one. Every change is written as it is made, so
 * leaving the screen and coming back finds it; finishing or discarding the
 * workout removes it (`finish-workout.tsx`).
 */
export function useWalkOrder(sessionId: string | null): {
  choice: WalkChoice;
  change: (next: WalkChoice) => void;
} {
  const [held, setHeld] = useState<{ sessionId: string | null; choice: WalkChoice }>({
    sessionId: null,
    choice: NO_WALK_CHOICE,
  });

  if (held.sessionId !== sessionId) {
    setHeld({
      sessionId,
      choice: sessionId === null ? NO_WALK_CHOICE : readWalkChoice(sessionId),
    });
  }

  return {
    choice: held.sessionId === sessionId ? held.choice : NO_WALK_CHOICE,
    change: (next) => {
      if (sessionId === null) return;
      writeWalkChoice(sessionId, next);
      setHeld({ sessionId, choice: next });
    },
  };
}
