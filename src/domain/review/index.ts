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
  carriedStrategy,
  reviewWindow,
  rotatePreviousCycle,
  type DeterministicDraftInput,
  type RotatedPreviousCycle,
  type RotatedPreviousDay,
} from "./next-cycle";
export { exerciseRoleOf, type ExerciseRoleInput } from "./exercise-role";
export {
  classifyRefresh,
  MIN_SKIPS_FOR_REFRESH,
  TENURE_THRESHOLDS,
  type RefreshEligibilityInput,
  type RefreshVerdict,
} from "./refresh-eligibility";
export {
  REFRESH_ACTION_KIND,
  refreshCandidateIds,
  refreshGateOffers,
  refreshOffersOf,
  type RefreshActionRow,
  type RefreshOffer,
} from "./refresh-offer";
export {
  rankRefreshCandidates,
  type RankedRefreshCandidate,
  type RefreshCatalogCandidate,
  type RefreshInspirationCandidate,
  type RefreshRankingInput,
} from "./refresh-ranking";
export {
  refreshSignalsOf,
  skippedSessionsByExercise,
  withRefreshSignals,
  type RefreshSignalSources,
} from "./refresh-signals";
export type {
  ReviewCycleDay,
  ReviewCycleGroup,
  ReviewCycleStructure,
  ReviewDayCompletion,
  ReviewPlannedExercise,
  ReviewPrescriptions,
} from "./inputs";
