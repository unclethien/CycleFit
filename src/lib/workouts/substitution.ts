import type {
  SnapshotActiveSessionPayload,
  SnapshotExerciseNamePayload,
} from "./snapshot";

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
  log: Pick<SnapshotActiveSessionPayload["exerciseLogs"][number], "exerciseId">,
): SnapshotExerciseNamePayload[] {
  return exerciseNames.filter(
    (row) =>
      // Excluded explicitly rather than trusted to the server. The exercise
      // being performed is a row the snapshot carries for its name, and offering
      // it as its own replacement is the one candidate that can never be right.
      row.id !== log.exerciseId && row.substitutionFor.includes(log.exerciseId),
  );
}
