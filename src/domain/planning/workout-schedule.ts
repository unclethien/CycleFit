import { requestedWorkouts, scheduleIssue } from "@/lib/onboarding/training-schedule";

import type { PlannerProfile } from "./contract";
import { weekdayForOffset } from "./validate-first-cycle";

/** A requested schedule the current template cannot fill without adjustment. */
export class UnsupportedScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedScheduleError";
  }
}

/**
 * Choose dates before selecting the training split. With at most seven dates,
 * checking every subset is small and makes the spread deterministic. Minimize
 * squared gaps around the repeating week; ties keep the earliest offsets.
 * This is a calendar preference, not a new recovery or training rule.
 */
export function firstWeekWorkoutOffsets(
  profile: PlannerProfile,
  startsOn: string,
): number[] {
  const issue = scheduleIssue(profile);
  if (issue)
    throw new UnsupportedScheduleError(
      `${issue} Update your training schedule in Settings.`,
    );

  const available = new Set(profile.availableDays);
  const eligible = Array.from({ length: 7 }, (_, offset) => offset).filter((offset) =>
    available.has(weekdayForOffset(startsOn, offset)),
  );
  const count = requestedWorkouts(profile);
  if (count >= eligible.length) return eligible;

  let best: number[] = [];
  let bestScore = Infinity;
  const visit = (start: number, selected: number[]) => {
    if (selected.length === count) {
      const score = selected.reduce((sum, offset, index) => {
        const next = selected[index + 1] ?? selected[0]! + 7;
        return sum + (next - offset) ** 2;
      }, 0);
      if (score < bestScore) {
        best = [...selected];
        bestScore = score;
      }
      return;
    }
    for (
      let index = start;
      index <= eligible.length - (count - selected.length);
      index += 1
    ) {
      visit(index + 1, [...selected, eligible[index]!]);
    }
  };
  visit(0, []);
  return best;
}
