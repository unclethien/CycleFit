import { plannedExerciseFor } from "./planned-exercise";
import type {
  SnapshotActiveSessionPayload,
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "./snapshot";

type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];

/**
 * What one exercise in the workout may be swapped for, with no network.
 *
 * The shortlist is the server's answer, carried per row as `substitutionFor`
 * (`snapshot.ts`), so this is a filter and not a search. Deriving candidacy here
 * instead — by matching modality and laterality against the exercise being
 * replaced — reads as the simpler design and is wrong: every anchor's shortlist
 * lands in the same array, so a session holding both a bench press and a squat
 * would offer squat variations as substitutes for the bench.
 *
 * Already ordered by name upstream. Sorting again here would be a second answer
 * to a question the snapshot has already settled, and the two would drift.
 */
export function substitutionCandidatesFor(
  exerciseNames: readonly SnapshotExerciseNamePayload[],
  log: Pick<ExerciseLog, "exerciseId" | "plannedExerciseId">,
  plan: SnapshotTodayPlanPayload | null,
): SnapshotExerciseNamePayload[] {
  const anchorId = anchorFor(log, plan);

  return exerciseNames.filter(
    (row) =>
      // Excluded explicitly rather than trusted to the server. The exercise
      // being performed is a row the snapshot carries for its name, and offering
      // it as its own replacement is the one candidate that can never be right.
      row.id !== log.exerciseId && row.substitutionFor.includes(anchorId),
  );
}

/**
 * The exercise the shortlist was built FOR, which is the plan's, not the log's.
 *
 * Keying on `log.exerciseId` is the obvious reading and it dead-ends after the
 * first swap. The shortlist is computed per exercise the SNAPSHOT knows about,
 * and a queued substitution changes `log.exerciseId` to something that is not an
 * anchor until a drain plus an online refresh — so offline, a second swap found
 * an empty picker, and swapping back was impossible because the original's own
 * row lists no substitutes for itself.
 *
 * Reading through the plan row fixes both, because the projection deliberately
 * keeps `plannedExerciseId` across a substitution: the slot is stable even when
 * what is being performed in it is not. A set added mid-workout has no plan row
 * and falls back to its own exercise, which is the only answer available.
 */
function anchorFor(
  log: Pick<ExerciseLog, "exerciseId" | "plannedExerciseId">,
  plan: SnapshotTodayPlanPayload | null,
): string {
  return plannedExerciseFor(plan, log)?.exerciseId ?? log.exerciseId;
}

/**
 * The exercise this slot was planned with, when something else is being done in
 * it — so the user can put it back when the rack frees up.
 *
 * Null when nothing was substituted, when the log has no plan row, or when the
 * snapshot cannot name the original. That last case is not hypothetical: the
 * name list is built from what the plan and session reference, so the original
 * is there — but a snapshot cached by an older build might not carry it, and
 * offering a revert to "Unnamed exercise" is worse than offering none.
 */
export function revertTargetFor(
  exerciseNames: readonly SnapshotExerciseNamePayload[],
  log: Pick<ExerciseLog, "exerciseId" | "plannedExerciseId" | "substituted">,
  plan: SnapshotTodayPlanPayload | null,
): SnapshotExerciseNamePayload | null {
  if (!log.substituted) return null;

  const plannedExerciseId = plannedExerciseFor(plan, log)?.exerciseId;
  if (plannedExerciseId === undefined || plannedExerciseId === log.exerciseId) {
    return null;
  }

  return exerciseNames.find((row) => row.id === plannedExerciseId) ?? null;
}
