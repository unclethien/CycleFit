/**
 * The fields a duration is computed from.
 *
 * Structural rather than one of the plan types because two shapes have to be
 * measured with the same ruler: a draft exercise, whose sets and rest are
 * always set, and a stored one, where the manual editor allows either to be
 * blank. A blank counts as nothing rather than as a guess — the estimate is
 * already a lower bound, and inventing sets for a row that has none would make
 * the budget gate refuse a day over a number nobody wrote.
 */
import type {
  PlannedSets,
  PlannedSet,
} from "@/domain/workouts/planned-set-prescription";

import type { TemplateBucket } from "./pattern-slugs";

export type TimedExercise = {
  plannedSets?: PlannedSets | null | undefined;
  groupId?: string | null | undefined;
  laterality?: string | null | undefined;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  restSeconds: number | null;
  /**
   * The movement-pattern role of the exercise. The current estimator ignores
   * it; estimator version 2 read it to decide which lift earns implicit warm-up
   * sets, and a start proved with that version is still judged by it. Required
   * so a builder cannot forget it; null means the catalog never classified the
   * exercise.
   */
  patternBucket: TemplateBucket | null;
};

/**
 * How long a planned day will actually take.
 *
 * This is the number behind AI_SAFETY.md gate 9 and behind the template's slot
 * trimming, and both need the same answer or a plan the template accepted would
 * be rejected by its own validator. Hence one function rather than two similar
 * ones.
 *
 * It models a gym session rather than the sets alone: a setup allowance for
 * every exercise (walking over, loading the bar, adjusting the seat), a general
 * warm-up for the day, and a default rest where none was written. Warm-up SETS
 * are priced only where the plan writes them: the workout shows a warm-up row
 * for a planned set whose role is warm-up and for nothing else, so a pattern
 * alone buys no extra minutes. It is still approximate — a user who said "45
 * minutes" and got a plan estimated at 44 may finish a little either side — but
 * it no longer counts only the lifting.
 *
 * Earlier versions are kept, frozen: a workout queued offline carries the
 * estimator it was proved with, and re-scoring it with newer constants would
 * turn a session the user already performed into a conflict. Version 1 counted
 * work and stated rest alone (`estimateDayMinutesV1`); version 2 also charged
 * two implicit warm-up sets on the first lift of each main pattern
 * (`estimateDayMinutesV2`).
 */

/** A general warm-up, charged once per training day. */
export const WARM_UP_MINUTES = 3;

/** Transition time per exercise: getting to the station, loading, adjusting. */
export const SETUP_SECONDS = 90;

/** Warm-up sets version 2 charged on the first lift of each warm-up-worthy pattern. */
export const WARM_UP_SET_COUNT = 2;

/** Rest after each warm-up set. */
export const WARM_UP_SET_REST_SECONDS = 60;

/** Rest between sets when the plan does not say. */
export const DEFAULT_REST_SECONDS = 90;

/** The patterns whose first lift of the day is warmed up for. */
const WARM_UP_BUCKETS: readonly TemplateBucket[] = ["push", "pull", "hinge", "knee"];

/**
 * Seconds per rep. Three is the honest middle of a controlled tempo across the
 * catalog's range — a heavy single is slower and a light set of fifteen faster,
 * and the estimate is not trying to model either.
 */
export const SECONDS_PER_REP = 3;

export function prescribedSetWorkSeconds(set: PlannedSet): number {
  if (set.durationSeconds !== null) return set.durationSeconds;
  const secondsPerRep =
    set.tempo === null
      ? SECONDS_PER_REP
      : [...set.tempo].reduce(
          (sum, phase) => sum + (phase === "X" ? SECONDS_PER_REP : Number(phase)),
          0,
        );
  return (set.reps ?? 0) * secondsPerRep;
}

/** Work time for one set, in seconds. */
export function setWorkSeconds(exercise: TimedExercise): number {
  if (exercise.targetDurationSeconds !== null) return exercise.targetDurationSeconds;

  // `repMax` is the ceiling of the prescribed range, so this is the long end of
  // the set. `repMin` is the fallback for a fixed-rep prescription.
  const reps = exercise.repMax ?? exercise.repMin ?? 0;
  return reps * SECONDS_PER_REP;
}

/**
 * Minutes for one exercise: every set costs its work plus its rest, and the
 * exercise costs its setup once.
 *
 * Charging rest after the final set overstates the exercise by one rest
 * interval, which is where the walk to the next station goes; the setup
 * allowance covers the rest of the transition. A row with no sets at all is
 * charged nothing, so a blank row in the manual editor does not invent time.
 *
 * `warmUp` adds the implicit warm-up sets of estimator version 2. Whether an
 * exercise earns them depends on the rest of the day, so
 * `estimateDayMinutesV2` decides and passes it in; the current estimator never
 * does.
 */
export function estimateExerciseMinutes(
  exercise: TimedExercise,
  { warmUp = false }: { warmUp?: boolean } = {},
): number {
  const sets = exercise.sets ?? 0;
  const hasWork = sets > 0 || (exercise.plannedSets?.items.length ?? 0) > 0;
  if (!hasWork) return 0;

  const restSeconds = exercise.restSeconds ?? DEFAULT_REST_SECONDS;
  const work =
    exercise.plannedSets?.items.reduce(
      (sum, set) => sum + prescribedSetWorkSeconds(set),
      0,
    ) ?? sets * setWorkSeconds(exercise);
  const sides = exercise.laterality === "unilateral" ? 2 : 1;
  const warmUpSeconds = warmUp
    ? WARM_UP_SET_COUNT * (warmUpSetWorkSeconds(exercise) + WARM_UP_SET_REST_SECONDS)
    : 0;

  return (sides * (work + sets * restSeconds + warmUpSeconds) + SETUP_SECONDS) / 60;
}

/**
 * A warm-up set repeats the reps of the first working set it prepares for, at
 * the ordinary pace: the tempo a working set is prescribed at does not slow a
 * warm-up down.
 */
function warmUpSetWorkSeconds(exercise: TimedExercise): number {
  const first = exercise.plannedSets?.items.find((set) => set.role === "working");
  const reps = first?.reps ?? exercise.repMax ?? exercise.repMin ?? 0;
  return reps * SECONDS_PER_REP;
}

/**
 * Whether a row is the one its day warms up for.
 *
 * Held and timed rows are skipped, and so is a row whose prescribed sets
 * already include a warm-up: charging for it twice would price the same
 * minutes two ways.
 */
function earnsWarmUp(exercise: TimedExercise): boolean {
  if (
    exercise.patternBucket === null ||
    !WARM_UP_BUCKETS.includes(exercise.patternBucket)
  )
    return false;
  if (exercise.targetDurationSeconds !== null) return false;
  const items = exercise.plannedSets?.items;
  if (items?.some((set) => set.role === "warmup" || set.durationSeconds !== null))
    return false;
  return true;
}

type DayInput = {
  exercises: readonly TimedExercise[];
  groups?:
    | readonly { id: string; kind: string; restSecondsAfter: number | null }[]
    | undefined;
};

/**
 * The rest after an exercise's sets, which a group changes: members of a
 * superset or circuit rest only after the last one, for the group's own time.
 */
function restAfterSets(
  day: DayInput,
  exercise: TimedExercise,
  index: number,
): number | null {
  const group = day.groups?.find(
    (candidate) => candidate.id === exercise.groupId && candidate.kind !== "normal",
  );
  if (!group) return exercise.restSeconds;
  const last = !day.exercises
    .slice(index + 1)
    .some((member) => member.groupId === group.id);
  return last ? (group.restSecondsAfter ?? exercise.restSeconds) : 0;
}

/** Whole minutes for a day. A rest day is zero, warm-up included. */
export function estimateDayMinutes(day: DayInput): number {
  if (day.exercises.length === 0) return 0;

  const working = day.exercises.reduce(
    (total, exercise, index) =>
      total +
      estimateExerciseMinutes({
        ...exercise,
        restSeconds: restAfterSets(day, exercise, index),
      }),
    0,
  );

  return Math.round(WARM_UP_MINUTES + working);
}

/**
 * Estimator version 2, frozen: version 3's arithmetic plus two implicit
 * warm-up sets on the first lift of each push, pull, hinge and knee pattern.
 * Reached only by version, from a start that was proved with it.
 */
export function estimateDayMinutesV2(day: DayInput): number {
  if (day.exercises.length === 0) return 0;

  // The first row of each pattern is the one that gets its warm-up sets,
  // whether or not it earns them: a held or pre-warmed first row means the
  // pattern is already covered, not that the next row is owed one.
  const seen = new Set<TemplateBucket>();
  const working = day.exercises.reduce((total, exercise, index) => {
    const first = exercise.patternBucket !== null && !seen.has(exercise.patternBucket);
    if (exercise.patternBucket !== null) seen.add(exercise.patternBucket);

    return (
      total +
      estimateExerciseMinutes(
        { ...exercise, restSeconds: restAfterSets(day, exercise, index) },
        { warmUp: first && earnsWarmUp(exercise) },
      )
    );
  }, 0);

  return Math.round(WARM_UP_MINUTES + working);
}

/**
 * Estimator version 1, frozen: work and stated rest only, a blank rest is
 * zero, no setup and no warm-up sets. Reached only by version, from a start
 * that was proved with it.
 */
function estimateExerciseMinutesV1(exercise: TimedExercise): number {
  const sets = exercise.sets ?? 0;
  const restSeconds = exercise.restSeconds ?? 0;

  const work =
    exercise.plannedSets?.items.reduce(
      (sum, set) => sum + prescribedSetWorkSeconds(set),
      0,
    ) ?? sets * setWorkSeconds(exercise);
  const sides = exercise.laterality === "unilateral" ? 2 : 1;
  return (sides * (work + sets * restSeconds)) / 60;
}

export function estimateDayMinutesV1(day: DayInput): number {
  if (day.exercises.length === 0) return 0;

  const working = day.exercises.reduce((total, exercise, index) => {
    const group = day.groups?.find(
      (group) => group.id === exercise.groupId && group.kind !== "normal",
    );
    if (!group) return total + estimateExerciseMinutesV1(exercise);
    const last = !day.exercises
      .slice(index + 1)
      .some((member) => member.groupId === group.id);
    const restSeconds = last ? (group.restSecondsAfter ?? exercise.restSeconds) : 0;
    return total + estimateExerciseMinutesV1({ ...exercise, restSeconds });
  }, 0);

  return Math.round(WARM_UP_MINUTES + working);
}
