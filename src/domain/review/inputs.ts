import type { Prescription } from "@/domain/progression/next-prescription";
import type { Unit } from "@/domain/progression/policies";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";

/**
 * What the review's pure functions are given.
 *
 * Plain records the service assembles from the rows it already reads, so the
 * action assembler and the next-cycle builder stay pure functions of numbers
 * and strings: no Drizzle, no `server-only`, no clock. Everything a rule needs
 * is here, and nothing here is derived — a value this module could compute from
 * another value in it would be two sources for one number.
 *
 * The engine's decisions arrive as `Prescription` objects rather than as the
 * history they were derived from. The review echoes the engine; it never runs a
 * second copy of it (PRODUCT_SPEC §16: the same decision cannot be computed in
 * two places and be trusted in either).
 */

/** A group as the previous cycle carried it; the next cycle keeps it. */
export type ReviewCycleGroup = {
  id: string;
  /** `exercise_groups.kind` — `normal` is an ungrouped row's group. */
  kind: string;
  label: string | null;
  rounds: number | null;
  restSecondsAfter: number | null;
};

/** One planned exercise of the reviewed cycle, with the targets it carried. */
export type ReviewPlannedExercise = {
  plannedExerciseId: string;
  exerciseId: string;
  name: string;
  /**
   * `exercises.modality`, when the caller has it.
   *
   * Read for one question only: whether a plan row for this exercise may state
   * a weight at all. The engine prescribes a number for every loaded movement
   * and for every bodyweight one — for the latter it means what goes on the
   * belt — and only the first of those has a column to hold it. Optional
   * because nothing else here needs it and a caller that omits it is treated as
   * loaded, which is the modality of every exercise that has a load to move.
   */
  modality?: string | undefined;
  /**
   * `exercises.assisted`. An assisted exercise records assistance and never a
   * load, so a plan row for it carries no weight forward, whatever an earlier
   * plan stored. Absent reads as not assisted.
   */
  assisted?: boolean | undefined;
  groupId: string | null;
  plannedSets: PlannedSets | null;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  /** In `unit`, already converted; the payload's loads are kilograms. */
  targetLoad: number | null;
  targetDurationSeconds: number | null;
  targetRir: number | null;
  targetRpe: number | null;
  restSeconds: number | null;
  /** One of `PROGRESSION_STRATEGIES`, as the column stores it. */
  progressionStrategy: string;
  /**
   * `planned_exercises.progression_config`, accepted so the service can pass a
   * planned row through whole. Unread here: the increment it configures is
   * already spent in the `Prescription` the engine handed back.
   */
  progressionConfig?: unknown;
};

/**
 * One day of the reviewed cycle, in the shape the next cycle repeats.
 *
 * `dayIndex` is `workout_days.day_offset` — 0 to the cycle's length less one,
 * 0-13 for every cycle but a first one — under the name the review
 * uses for it, because a review talks about the cycle's days and a draft talks
 * about offsets from a start date, and they are the same integer.
 */
export type ReviewCycleDay = {
  workoutDayId: string;
  dayIndex: number;
  name: string | null;
  isRest: boolean;
  estimatedMinutes: number | null;
  groups: readonly ReviewCycleGroup[];
  /** In position order, as the day is trained. */
  exercises: readonly ReviewPlannedExercise[];
};

export type ReviewCycleStructure = {
  cycleId: string;
  title: string | null;
  /**
   * ISO local date of day 0. The next cycle's draft reads the weekday phase
   * from it, so a later start keeps every day on the weekday it was trained.
   */
  startsOn: string;
  /** The unit every load in this structure and in every bundle is expressed in. */
  unit: Unit;
  /**
   * Every day of the cycle, in `dayIndex` order: fourteen, or 11-19 for a first
   * cycle. The next cycle reads fourteen of them through `reviewWindow`.
   */
  days: readonly ReviewCycleDay[];
};

/** What actually happened on one workout day of the cycle. */
export type ReviewDayCompletion = {
  workoutDayId: string;
  /** Completed sessions of this day; a day trained twice counts twice here. */
  completedSessions: number;
  /**
   * Mean wall-clock minutes over the sessions that performed the whole day;
   * null when there were none.
   *
   * A session the user shortened on purpose is excluded, because the only
   * question this number is asked — does this day run longer than it was
   * estimated to — cannot be answered by a workout that was never allowed to
   * take its full length. Including it would let two busy Tuesdays argue that
   * the day is too long and should lose an exercise for good.
   */
  averageActualMinutes: number | null;
  /** Completed sessions of this day that accepted a shorter version. */
  timeBudgetSessions: number;
};

export type ReviewPrescriptions = ReadonlyMap<string, Prescription>;
