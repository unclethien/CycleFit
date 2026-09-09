/**
 * The review's pure half: the sentences, the actions and the next cycle.
 *
 * One import surface for the service that assembles a review, so a caller
 * cannot reach for an internal helper and pin it as public by accident.
 */

export { EXPLANATIONS, explain, type ExplanationArgs } from "./explanations";
export {
  assembleAllowedActions,
  currentBundle,
  nearestRestDayIndex,
  prescribedBundle,
  type AssembleAllowedActionsInput,
  type CycleRest,
  type CycleShape,
  type DayExerciseCount,
  type DayLength,
  type DayPlacement,
  type InspirationApproval,
} from "./allowed-actions";
export {
  buildDeterministicDraft,
  rotatePreviousCycle,
  type DeterministicDraftInput,
  type RotatedPreviousCycle,
  type RotatedPreviousDay,
} from "./next-cycle";
export type {
  ReviewCycleDay,
  ReviewCycleGroup,
  ReviewCycleStructure,
  ReviewDayCompletion,
  ReviewPlannedExercise,
  ReviewPrescriptions,
} from "./inputs";
