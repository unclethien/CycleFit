import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "./snapshot";

/**
 * The plan row an exercise in the session came from.
 *
 * Matched on `plannedExerciseId` first and on the exercise itself only as a
 * fallback: an exercise added mid-workout has no plan row, and a substitution
 * changes which exercise is being performed without changing which row it
 * replaced.
 *
 * Shared rather than duplicated because two callers now depend on the same
 * answer for different reasons — the logger reads the targets and the previous
 * performance off it, and the rest timer reads `restSeconds`. Two copies of a
 * fallback rule are how a timer comes to rest an exercise for a length the row
 * above it is not showing.
 */
export function plannedExerciseFor(
  plan: SnapshotTodayPlanPayload | null,
  log: Pick<
    SnapshotActiveSessionPayload["exerciseLogs"][number],
    "plannedExerciseId" | "exerciseId"
  >,
): SnapshotTodayPlanPayload["plannedExercises"][number] | null {
  if (plan === null) return null;

  return (
    plan.plannedExercises.find((planned) => planned.id === log.plannedExerciseId) ??
    plan.plannedExercises.find((planned) => planned.exerciseId === log.exerciseId) ??
    null
  );
}
