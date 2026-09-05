import type {
  EFFORT_SCALES,
  NOVELTY_PREFERENCES,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";

/**
 * What a plan generator is given and what it must return.
 *
 * Pure shapes with no Zod and no IO, in the domain rather than beside the
 * gateway, because the three things that speak them — the candidate pool, the
 * deterministic template and the gate validator — are all pure and none may
 * reach into `src/server/`. `@/server/ai/gateway/types` re-exports every name
 * here so the gateway still presents one contract.
 *
 * The wire-level Zod schema for the payload is `@/server/ai/schemas/plan-draft`;
 * these types and that schema describe the same thing from the two sides of the
 * boundary, and the schema's own tests pin the overlap.
 */

/**
 * One action the deterministic engine has already decided is legal for this
 * exercise. The planner picks from this set and may not invent alternatives.
 *
 * Empty for the first cycle: there is no history to derive an action from, so
 * `PlanDraftExercise.allowedActionId` is null there and required from the
 * cycle-review slice onwards.
 */
export type AllowedAction = {
  id: string;
  exerciseId: string;
  kind: string;
  description: string;
};

/**
 * One exercise the model is allowed to name.
 *
 * The pool is selected server-side from the user's equipment, restrictions and
 * experience before the prompt is built, so AI_SAFETY.md's gates 3, 4 and 5
 * hold by construction rather than by the model's cooperation — a draft citing
 * anything outside this list fails validation on the id alone.
 */
export type PlanCandidate = {
  exerciseId: string;
  name: string;
  /** `exercises.modality` — decides which targets are even meaningful. */
  modality: string;
  laterality: string | null;
  difficulty: string | null;
  /** The rank-1 `movement_patterns.slug`. */
  patternSlug: string;
  /** The `role = 'primary'` `equipment.slug`. */
  equipmentSlug: string;
};

/** A restriction as the planner sees it: prose, plus a pattern when one maps. */
export type PlannerRestriction = {
  description: string;
  movementPatternSlug: string | null;
};

/**
 * The onboarding answers the planner actually plans from.
 *
 * Typed rather than the free-form record this used to be: every field here is
 * read by the template, by a gate, or by the prompt, and a misspelled key in an
 * untyped bag is a silently unplanned constraint.
 */
export type PlannerProfile = {
  goal: string;
  experience: (typeof TRAINING_EXPERIENCES)[number];
  /** Day-of-week integers, 0 = Sunday, matching `user_profiles.available_days`. */
  availableDays: number[];
  maxWorkoutMinutes: number;
  effortScale: (typeof EFFORT_SCALES)[number];
  noveltyPreference: (typeof NOVELTY_PREFERENCES)[number];
  unitSystem: (typeof UNIT_SYSTEMS)[number];
  restrictions: PlannerRestriction[];
};

export type PlanGenerationInput = {
  userId: string;
  /** Null for the first cycle, which is generated from onboarding answers. */
  cycleReviewId: string | null;
  /** The day the cycle's offset 0 falls on, as an ISO local date. */
  startsOn: string;
  profile: PlannerProfile;
  /** The only exercises a draft may cite. Never empty in practice. */
  candidates: PlanCandidate[];
  /** Empty for the first cycle; the engine's legal moves for later ones. */
  allowedActions: AllowedAction[];
};

export type PlanDraftExercise = {
  exerciseId: string;
  /**
   * Must match an `AllowedAction.id` from the input. Null for the first cycle,
   * which has no history and therefore no actions to choose among.
   */
  allowedActionId: string | null;
  sets: number;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  targetRir: number | null;
  targetRpe: number | null;
  restSeconds: number;
  /** One of `PROGRESSION_STRATEGIES` from `@/lib/cycles/plan-input`. */
  progressionStrategy: string;
  /** One of `PLANNED_EXERCISE_SOURCES`; always `established` for cycle one. */
  sourceType: string;
  /** User-facing rationale. May reword a deterministic explanation, never invent numbers. */
  explanation: string;
};

export type PlanDraftDay = {
  /** 0-13 within the cycle, matching `workout_days.day_offset`. */
  dayOffset: number;
  name: string;
  isRest: boolean;
  exercises: PlanDraftExercise[];
};

/**
 * Bumped whenever the payload shape changes; recorded on `ai_runs`.
 *
 * Here rather than beside the Zod schema because the deterministic template
 * stamps it too, and the template is pure — a version the two modules could
 * disagree about would be worse than no version at all.
 */
export const PLAN_DRAFT_SCHEMA_VERSION = 1;

export type PlanDraftPayload = {
  schemaVersion: number;
  cycleTitle: string;
  summary: string;
  /**
   * Things the plan could not honour — an empty pattern bucket, a free-text
   * restriction nothing can enforce. Shown to the user above the draft, because
   * a plan that quietly dropped a constraint is worse than one that says so.
   */
  warnings: string[];
  days: PlanDraftDay[];
};
