import { DEFAULT_REST_PREFERENCE, type RestPreference } from "./rest-preference.ts";
import type {
  EFFORT_SCALES,
  NOVELTY_PREFERENCES,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";
import type { StartingLoadRecord } from "@/domain/progression/starting-load";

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
 * Every move a cycle review may offer (PRODUCT_SPEC §16).
 *
 * Data rather than a bare union because three things have to agree on it: the
 * Postgres enum behind `allowed_actions.action`, the review contract the client
 * parses, and the planner that chooses among them. A kind added to one spelling
 * of the list and missed in another is a review the database refuses to store,
 * so there is exactly one list and the other two derive from it.
 */
export const ALLOWED_ACTION_KINDS = [
  "keep",
  "increase_repetitions",
  "increase_weight",
  "decrease_weight",
  "increase_sets",
  "decrease_sets",
  "change_rep_range",
  "substitute_exercise",
  "move_workout",
  "shorten_workout",
  "add_recovery",
  "introduce_inspiration_exercise",
  "refresh_exercise",
  "no_change",
] as const;

export type AllowedActionKind = (typeof ALLOWED_ACTION_KINDS)[number];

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
  /**
   * `exercises.slug`, unique across the catalog. Read only to tell the
   * built-in cardio rows apart (`BUILT_IN_CARDIO_SLUGS`); never shown to a
   * model. Absent reads as "not a built-in row".
   */
  slug?: string | undefined;
  /** `exercises.modality` — decides which targets are even meaningful. */
  modality: string;
  /**
   * `exercises.assisted`: a set of it records assistance, never a load, so no
   * rule that takes a share of a maximum applies. Absent reads as not assisted.
   */
  assisted?: boolean | undefined;
  laterality: string | null;
  difficulty: string | null;
  /** The rank-1 `movement_patterns.slug`. */
  patternSlug: string;
  /** The `role = 'primary'` `equipment.slug`. */
  equipmentSlug: string;
  /**
   * The slugs of the muscles the exercise works: its `target` muscles, or its
   * `primary` ones when it has no `target` (a custom exercise is written with
   * `primary` only). Absent or empty reads as "not known", and the movement
   * pattern is all a coverage check has to go on.
   */
  targetMuscles?: string[] | undefined;
};

/** A restriction as the planner sees it: prose, plus a pattern when one maps. */
export type PlannerRestriction = {
  description: string;
  movementPatternSlug: string | null;
};

/**
 * One weigh-in as the planner is shown it: the local day it was taken and the
 * reading in kilograms, whatever unit the user reads elsewhere.
 *
 * Kilograms because that is how the weight is stored, and converting it for
 * the prompt would only invite the model to quote a number back as a load. The
 * prompt says which unit it is, exactly as the coach prompt does.
 */
export type BodyweightLog = {
  /** An ISO local date, the way `bodyweight_entries.measured_on` stores it. */
  measuredOn: string;
  weightKg: number;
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
  workoutsPerWeek?: number | null | undefined;
  maxWorkoutMinutes: number;
  effortScale: (typeof EFFORT_SCALES)[number];
  noveltyPreference: (typeof NOVELTY_PREFERENCES)[number];
  unitSystem: (typeof UNIT_SYSTEMS)[number];
  restrictions: PlannerRestriction[];
  /**
   * Centimetres, or null for a profile that predates the question.
   *
   * Optional on the type and never optional in practice: `toPlannerProfile`
   * always sets it, and the many fixtures that build a profile literal would
   * otherwise all have to answer a question their case does not care about.
   */
  heightCm?: number | null | undefined;
  /**
   * The user's recent weigh-ins, newest first, at most seven, empty for
   * someone who has never logged one. Optional for the same reason `heightCm`
   * is.
   */
  bodyweightHistory?: BodyweightLog[] | undefined;
  /**
   * Thirty minutes of cardio after the lifting on every training day, a
   * low-impact one on a dedicated leg day. Optional for the same reason
   * `heightCm` is; an absent answer is off.
   */
  includeCardio?: boolean | undefined;
  /**
   * How long the lifter rests between sets, which decides the rest the plan
   * writes. Optional for the same reason `heightCm` is; an absent answer is
   * `standard`, the rest the app has always written.
   */
  restPreference?: RestPreference | undefined;
};

/**
 * Exactly the profile fields a planner may be shown (docs/AI_SAFETY.md
 * "Privacy": the planner input is built from named fields, never by serializing
 * a user row).
 *
 * Listed as data rather than left implicit in a type so a test can hold the
 * assembled object against it. A type alone would not catch the assembler
 * spreading a whole row in — the extra keys would type-check as excess and
 * still be sent.
 *
 * A ceiling, not a promise that every field reaches the model: `effortScale`
 * stays on the profile for history, but the prompts no longer send it.
 */
export const PLANNER_PROFILE_FIELDS = [
  "goal",
  "experience",
  "availableDays",
  "workoutsPerWeek",
  "maxWorkoutMinutes",
  "includeCardio",
  "restPreference",
  "effortScale",
  "noveltyPreference",
  "unitSystem",
  "restrictions",
  "heightCm",
  "bodyweightHistory",
] as const satisfies readonly (keyof PlannerProfile)[];

/**
 * The profile as it is stored, where the four answers onboarding collects are
 * still nullable — a user who has not finished onboarding has a profile row
 * with defaults in it and nothing to plan from.
 */
export type PlannerProfileColumns = {
  goal: string | null;
  experience: PlannerProfile["experience"] | null;
  availableDays: number[] | null;
  workoutsPerWeek?: number | null | undefined;
  maxWorkoutMinutes: number | null;
  effortScale: PlannerProfile["effortScale"];
  noveltyPreference: PlannerProfile["noveltyPreference"];
  unitSystem: PlannerProfile["unitSystem"];
  /** Nullable in the column and nullable here: an older profile never answered. */
  heightCm: number | null;
  includeCardio?: boolean | undefined;
  restPreference?: RestPreference | undefined;
};

/**
 * Build the planner's view of a user, field by named field.
 *
 * Null when onboarding left any of its four answers unset: the caller's job is
 * then to ask the user to finish onboarding, not to plan around a guess.
 *
 * Written out longhand on purpose. A spread of the row would be shorter and
 * would send whatever the row happens to carry — an email, the timezone — to a
 * third-party model the next time a column is added.
 *
 * The weigh-ins arrive as their own argument rather than off the row, because
 * they are rows of another table and the one thing this function must never do
 * is read a weight the caller did not deliberately fetch. Default empty: a
 * caller with no history to offer says so by saying nothing.
 */
export function toPlannerProfile(
  columns: PlannerProfileColumns,
  restrictions: PlannerRestriction[],
  bodyweightHistory: BodyweightLog[] = [],
): PlannerProfile | null {
  const { goal, experience, availableDays, maxWorkoutMinutes } = columns;

  if (
    goal === null ||
    experience === null ||
    availableDays === null ||
    maxWorkoutMinutes === null
  ) {
    return null;
  }

  return {
    goal,
    experience,
    availableDays,
    workoutsPerWeek: columns.workoutsPerWeek ?? null,
    maxWorkoutMinutes,
    effortScale: columns.effortScale,
    noveltyPreference: columns.noveltyPreference,
    unitSystem: columns.unitSystem,
    restrictions,
    heightCm: columns.heightCm,
    bodyweightHistory,
    includeCardio: columns.includeCardio ?? false,
    restPreference: columns.restPreference ?? DEFAULT_REST_PREFERENCE,
  };
}

/**
 * One move the review offers for one exercise, as the planner is shown it.
 *
 * `proposed` is the target bundle the action would apply, with null on every
 * target it leaves alone, and null altogether for a move that changes no
 * target (`keep`, `no_change`, `substitute_exercise`). Never a load: the app
 * copies the weight from the action itself after the plan comes back, so a
 * number here would only give a model something to round.
 */
export type OfferedActionPrompt = {
  id: string;
  kind: string;
  proposed: {
    sets: number | null;
    repMin: number | null;
    repMax: number | null;
    targetDurationSeconds: number | null;
  } | null;
};

/** One row of the reviewed cycle, with the moves the engine allows on it. */
export type PreviousCycleExercisePrompt = {
  exerciseId: string;
  name: string;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  targetRir: number | null;
  targetRpe: number | null;
  restSeconds: number | null;
  progressionStrategy: string;
  groupId: string | null;
  /** The review's verdict on this exercise: first, up, hold, deload, off, pain. */
  status: string;
  /** Unblocked actions only, the engine's progression move first. */
  offeredActions: OfferedActionPrompt[];
};

/**
 * The reviewed fortnight as the planner sees it: rotated onto the new start so
 * `dayOffset` means the same thing in the prompt, in the gates and in the
 * stored diff, then folded onto the seven weekdays the planner is asked to
 * write, so a session that fell in only one of the two weeks is in front of it.
 * Blocked actions are absent: a move the engine refuses is not a move the
 * planner may weigh.
 */
export type PreviousCyclePromptData = {
  days: {
    dayOffset: number;
    name: string;
    isRest: boolean;
    exercises: PreviousCycleExercisePrompt[];
    groups: PlanDraftGroup[];
  }[];
};

/**
 * One approved inspiration exercise the planner may add, as it is shown the
 * offer.
 *
 * The action id travels with each exercise rather than beside the list, because
 * a draft row cites the decision it enacted and this is the only decision that
 * authorises an exercise the previous cycle never carried. The targets are the
 * review's, already clamped: the model copies them, exactly as it copies a
 * progression action's proposal, and gate 13 holds it to them.
 */
export type InspirationOfferPrompt = {
  actionId: string;
  exerciseId: string;
  name: string;
  sets: number;
  repMin: number;
  repMax: number;
};

/**
 * One swap the review is offering, as the planner is shown it.
 *
 * The whole ranked list travels rather than only the top of it, because this is
 * the one decision where the planner has something to choose: the review says
 * this accessory has gone stale and these five could take its place, and which
 * of them fits the day best is a judgement the model can make. `why` is the
 * review's own sentence, so a plan that takes the swap can quote it instead of
 * inventing a reason.
 *
 * `exerciseId` is the exercise being replaced, which the plan must then drop:
 * an offer taken while the old row stays is added volume, not variety, and gate
 * 13 refuses it.
 */
export type RefreshOfferPrompt = {
  actionId: string;
  exerciseId: string;
  why: string;
  candidates: {
    exerciseId: string;
    name: string;
    sets: number;
    repMin: number;
    repMax: number;
    /** `inspiration` when the user found it themselves, `catalog` when we did. */
    source: string;
  }[];
};

/**
 * What the finished cycle's review says, for a planner adapting it.
 *
 * Deliberately the review's own numbers rather than a narrative: adherence and
 * set completion are computed from the log, and a planner that had to infer
 * them from raw sessions would be inferring the one thing the app already
 * knows. `missingData` names what the review could not measure, so the plan can
 * say so instead of planning around a gap it cannot see.
 */
export type ReviewPromptData = {
  window: { startsOn: string; endsOn: string };
  adherencePct: number;
  setCompletionPct: number;
  completedWorkouts: number;
  scheduledWorkouts: number;
  records: number;
  missingData: string[];
  previousCycle: PreviousCyclePromptData;
  /**
   * Whether the reviewed fortnight's two weeks were different from each other.
   *
   * The answer is one week the app repeats, so a previous cycle that was not a
   * repeat of itself reaches the model as a week merged out of two. It is told
   * so in one sentence rather than left to notice. Computed by the
   * caller (`isSymmetricFortnight`) and kept out of the fenced review block,
   * which carries only what the user and the engine wrote.
   */
  previousWeeksDiffer: boolean;
  /**
   * Exercises the user approved in the inspiration inbox, or empty when there
   * are none. Required rather than optional so a caller that assembles a review
   * has to say which it is, instead of leaving the model's one route to a new
   * exercise silently unmentioned.
   */
  inspiration: InspirationOfferPrompt[];
  /**
   * Accessories the review offered to rotate, or empty when it offered none.
   * Required for the same reason `inspiration` is: the planner's routes to an
   * exercise the previous fortnight did not carry are named, never implied.
   */
  refresh: RefreshOfferPrompt[];
};

export type PlanGenerationInput = {
  userId: string;
  /** Null for the first cycle, which is generated from onboarding answers. */
  cycleReviewId: string | null;
  /** The day the cycle's offset 0 falls on, as an ISO local date. */
  startsOn: string;
  /**
   * How many days the cycle runs. The model still writes one week; the gateway
   * lays it across this many dates by weekday. Absent means fourteen, which is
   * every cycle but a first one that starts mid-week.
   */
  dayCount?: number | undefined;
  profile: PlannerProfile;
  /** The only exercises a draft may cite. Never empty in practice. */
  candidates: PlanCandidate[];
  /** Empty for the first cycle; the engine's legal moves for later ones. */
  allowedActions: AllowedAction[];
  /**
   * What the lifter asked a fresh plan to do about its order ("start with
   * Pull"), for a first-cycle plan only. Untrusted text: the prompt fences it as
   * data and honours it only where the profile and the gates allow, and it is
   * part of the input's identity because it changes what was asked.
   */
  scheduleWish?: string | undefined;
  /**
   * The plan redraws days of a plan that already exists. The prompt then drops
   * "no training history" and lets the wish name an emphasis as well as an
   * order. Part of the input's identity, since it changes what was asked.
   */
  rewrite?: true | undefined;
  /**
   * For a rewrite, the first training day offset it replaces, which is not the cycle's
   * first day once the plan is under way. The prompt states it with its date
   * and weekday so "which focus comes first" has a day to start from. Part of
   * the input's identity, since it changes what was asked.
   */
  rewriteFromOffset?: number | undefined;
  /**
   * Present exactly when `cycleReviewId` is set: the review the next fortnight
   * is adapted from, and the cycle it reviewed. Absent for a first cycle, which
   * has nothing to adapt.
   */
  review?: ReviewPromptData | undefined;
  /**
   * The id the client minted for the request that asked for this plan. It
   * identifies the request, not what was asked, so it is kept off the input's
   * hash and out of every prompt; only the run record carries it.
   */
  requestId?: string | undefined;
  /**
   * What is wrong with the finished plan that no schema can say, as sentences
   * for the model: the muscle groups a day leaves out. The gateway asks it of
   * the answer once the week is laid across the cycle, and spends its one
   * repair on the reply when it is not empty. Only a caller that may add
   * exercises sets it; a review's next cycle cannot, so it never does. Not part
   * of the input's identity: it judges the answer and changes nothing asked.
   */
  semanticIssues?: ((draft: PlanDraftPayload) => string[]) | undefined;
};

export type PlanDraftExercise = {
  groupId?: string | null | undefined;
  plannedSets?: PlannedSets | null | undefined;
  exerciseId: string;
  /**
   * Must match an `AllowedAction.id` from the input. Null for the first cycle,
   * which has no history and therefore no actions to choose among.
   */
  allowedActionId: string | null;
  sets: number;
  repMin: number | null;
  repMax: number | null;
  /**
   * The working load in kilograms, when the plan has a basis for one.
   *
   * Optional because most drafts have none and must keep their existing shape:
   * a first cycle has no history to read a weight off, and a model is never
   * offered the field at all (`@/server/ai/schemas/plan-draft` leaves it out of
   * the schema that parses model output, so an invented number cannot arrive).
   * The deterministic next cycle is the one producer — it takes the weight the
   * progression engine derived from the log.
   */
  targetLoadKg?: number | null | undefined;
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
  groups?: PlanDraftGroup[] | undefined;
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
export const PLAN_DRAFT_SCHEMA_VERSION = 2;

export type PlanDraftGroup = {
  id: string;
  kind: "superset" | "circuit";
  label: string | null;
  rounds: number;
  restSecondsAfter: number;
};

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
  /**
   * Why the engine wrote this draft instead of the model, when it stands in for
   * one: the model was unreachable, answered something that was not a plan, or
   * failed the gates. Written by the app alone; the model-output schema refuses
   * the field, so a model cannot claim to be a fallback for itself.
   */
  fallbackReason?: string | null;
  /**
   * The rows whose load the app took from the user's own recent sessions, and
   * from which. Written by the app alone, after the model's plan passed the
   * gates; the model-output schema refuses the field.
   */
  startingLoads?: StartingLoadRecord[] | undefined;
  /**
   * Set when a reset asked the plan to open on a named session and the plan
   * could not: no day carried the name, or reordering the days broke a gate.
   * The plan keeps its own order, and the review says so. Written by the app
   * alone, with the name asked for and the day the plan does open on; the
   * model-output schema refuses all three.
   */
  startWithUnmet?: true | undefined;
  startWithRequested?: string | undefined;
  startWithActual?: string | undefined;
};
