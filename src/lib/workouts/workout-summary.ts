import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * What a workout amounted to, read off the projected session.
 *
 * Everything here is derived from the same session the logger renders, so the
 * finish sheet and the toast cannot report numbers the rows do not show. Nothing
 * is written: the summary is arithmetic over recorded sets.
 *
 * Personal records compare LOAD only. A heavier top set than the previous
 * session of the same exercise is what a lifter means by a PR; reps, time and
 * distance have no single comparable number across modalities yet, and a
 * "record" claimed on a fuzzier basis would be one to argue with mid-workout.
 * Only the plan's `previousPerformance` is consulted, which is the one earlier
 * session the snapshot carries offline (OFFLINE_SYNC.md §2).
 *
 * Browser-bundled: no `server-only`, no Drizzle.
 */

type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];
type SetLog = ExerciseLog["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type PreviousSet = NonNullable<PlannedExercise["previousPerformance"]>["sets"][number];

export type PersonalRecord = {
  exerciseLogId: string;
  exerciseName: string;
  loadKg: number;
  previousLoadKg: number;
};

/** Sets that were performed, counted over the whole session. */
export function completedSetCount(session: SnapshotActiveSessionPayload): number {
  return session.exerciseLogs.reduce(
    (total, log) => total + log.setLogs.filter((set) => set.completed).length,
    0,
  );
}

/**
 * Load moved, in kilograms: the sum of load × reps over completed working sets.
 *
 * A bodyweight set counts the body it moved plus what was added and minus what
 * assisted, when the row recorded a bodyweight; a set with no load or no reps
 * contributes nothing rather than guessing. Timed and distance work has no
 * volume in this sense and is left out.
 */
export function volumeKg(session: SnapshotActiveSessionPayload): number {
  let total = 0;

  for (const log of session.exerciseLogs) {
    for (const set of log.setLogs) {
      if (!set.completed || set.isWarmup || set.reps === null) continue;

      const load = effectiveLoadKg(set);
      if (load === null) continue;

      total += load * set.reps;
    }
  }

  return Math.round(total * 100) / 100;
}

function effectiveLoadKg(set: SetLog): number | null {
  if (set.loadKg !== null) return Number(set.loadKg);
  if (set.bodyweightKg === null) return null;

  return (
    Number(set.bodyweightKg) +
    Number(set.addedLoadKg ?? 0) -
    Number(set.assistedLoadKg ?? 0)
  );
}

/** Whole seconds since the workout started, never negative. */
export function elapsedSeconds(startedAt: string, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - Date.parse(startedAt)) / 1000));
}

/** The heaviest working-set load among these sets, or null when none carried one. */
export function bestLoadKg(sets: readonly (SetLog | PreviousSet)[]): number | null {
  let best: number | null = null;

  for (const set of sets) {
    if (set.isWarmup || set.loadKg === null) continue;
    if ("completed" in set && !set.completed) continue;

    const load = Number(set.loadKg);
    if (best === null || load > best) best = load;
  }

  return best;
}

/**
 * The load a set has to beat to be a record for this exercise, right now.
 *
 * Both the previous session's best and the best already recorded in THIS
 * session count, so three sets at a new weight produce one toast rather than
 * three. Null when there is nothing to compare against: a first session of an
 * exercise has no record to break.
 */
export function recordThresholdKg(
  log: ExerciseLog,
  planned: PlannedExercise | null,
): number | null {
  const previous = planned?.previousPerformance ?? null;
  if (previous === null && !planned?.previousPerformanceSummary) return null;

  const before = planned?.previousPerformanceSummary
    ? planned.previousPerformanceSummary.bestWorkingLoadKg
    : bestLoadKg(previous?.sets ?? []);
  if (before === null) return null;

  const today = bestLoadKg(log.setLogs);
  return today === null ? before : Math.max(before, today);
}

/**
 * Every exercise whose best load today beat its previous session.
 *
 * Read for the finish sheet, over the whole session as it stands at the end.
 */
export function personalRecords(input: {
  session: SnapshotActiveSessionPayload;
  plannedFor: (log: ExerciseLog) => PlannedExercise | null;
  nameFor: (log: ExerciseLog) => string;
}): PersonalRecord[] {
  const records: PersonalRecord[] = [];

  for (const log of input.session.exerciseLogs) {
    const previous = input.plannedFor(log)?.previousPerformance ?? null;
    if (previous === null && !input.plannedFor(log)?.previousPerformanceSummary)
      continue;

    const summary = input.plannedFor(log)?.previousPerformanceSummary;
    const before = summary
      ? summary.bestWorkingLoadKg
      : bestLoadKg(previous?.sets ?? []);
    const today = bestLoadKg(log.setLogs);
    if (before === null || today === null || today <= before) continue;

    records.push({
      exerciseLogId: log.id,
      exerciseName: input.nameFor(log),
      loadKg: today,
      previousLoadKg: before,
    });
  }

  return records;
}
