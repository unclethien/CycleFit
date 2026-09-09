import {
  nextPrescription,
  type ExerciseConfig,
  type LoggedEntry,
  type Prescription,
  type SessionTarget,
} from "@/domain/progression/next-prescription";
import type { Unit } from "@/domain/progression/policies";

/**
 * Fixtures for the four policies that read a maximum or a set count rather
 * than the last session's load.
 *
 * Shared by the four table-driven suites because all four ask the same three
 * questions of the same shaped history — what did the plan say, what was
 * logged, what comes next — and four copies of the same builder would drift
 * the moment one policy needed a fourth column.
 */

/**
 * A history given as [weight, ...repsPerSet] rows, oldest first. A rep count
 * of null means the set was never checked off, which the engine reads as a
 * miss rather than as an absence.
 */
export function hist(
  rows: (number | null)[][],
  target: SessionTarget = { sets: 3, reps: 5 },
): LoggedEntry[] {
  return rows.map((row, index) => ({
    date: `2026-03-0${String(index + 1)}`,
    target,
    sets: row
      .slice(1)
      .map((reps) =>
        reps === null
          ? { weight: row[0], reps: 0, done: false }
          : { weight: row[0], reps, done: true },
      ),
  }));
}

/** One clean session and one that fell short, at the same weight. */
export const clean = (weight: number, reps = 5): (number | null)[] => [
  weight,
  reps,
  reps,
  reps,
];
export const missed = (weight: number, reps = 5): (number | null)[] => [
  weight,
  reps,
  reps,
  reps - 1,
];

export function ask(
  entries: LoggedEntry[],
  config: ExerciseConfig,
  unit: Unit = "kg",
): Prescription {
  return nextPrescription({ entries, config, unit });
}
