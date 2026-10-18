import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/** One exercise of the session being performed, as the projection carries it. */
export type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];

/** The plan row behind an exercise: its targets and the previous performance. */
export type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
