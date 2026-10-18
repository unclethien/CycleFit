import { z } from "zod";

import {
  ALLOWED_ACTION_KINDS,
  type AllowedActionKind,
} from "@/domain/planning/contract";
import { PRESCRIPTION_KINDS } from "@/domain/progression/policies";

/**
 * The cycle review as both sides of the wire see it.
 *
 * Shared by the server that computes a review and the client that renders it,
 * so this module stays free of `src/server/` and of anything that reaches for a
 * database — importing it from a component must not drag the pool into the
 * browser bundle.
 *
 * `metrics` is a versioned envelope. Core scalars (adherence, set completion)
 * are columns on `cycle_reviews`; everything else lives in one jsonb document
 * whose shape is pinned here, which is what lets later milestones add a metric
 * without a migration. A stored envelope from an older version does not parse
 * against a newer schema, and that is deliberate: a review is cheap to
 * recompute from the logs and a half-understood one is not worth showing.
 */

/** Bumped whenever `ReviewMetrics` changes shape. */
export const REVIEW_METRICS_SCHEMA_VERSION = 4;

export { ALLOWED_ACTION_KINDS };
export type { AllowedActionKind };

/** What an action applies to: one exercise, one day, or the whole cycle. */
export const ALLOWED_ACTION_SCOPES = ["exercise", "workout_day", "cycle"] as const;
export type AllowedActionScope = (typeof ALLOWED_ACTION_SCOPES)[number];

/**
 * Why an action was proposed or blocked.
 *
 * Fixed as a closed list rather than free text so the copy that turns a code
 * into a sentence can be checked for exhaustiveness — a reason with no
 * explanation would reach the user as a blank row.
 */
export const REASON_CODES = [
  "every_set_hit",
  "amrap_beat_target",
  "top_of_range",
  "held_full_time",
  "rep_climb",
  "missed_target",
  "stalled",
  "deload_due",
  "pain_reported",
  /** Every rep was hit, but the last set was tapped Hard. */
  "felt_hard",
  "insufficient_history",
  "progression_off",
  "bodyweight_max_sets",
  "workout_never_done",
  "workouts_ran_long",
  "soreness_high",
  "rep_range_unchanged",
  "no_change_needed",
  /** Kept for reviews stored before the inbox fed this action; never issued now. */
  "inspiration_pipeline_absent",
  "no_inspiration_approved",
  "inspiration_available",
  "keep_structure",
  /** An accessory that has been planned for long enough to be worth rotating. */
  "refresh_due_tenure",
  "refresh_due_disliked",
  "refresh_due_skipped",
  "refresh_not_due",
  /** The user asked for the same lifts cycle after cycle. */
  "novelty_consistent",
  /** A compound is the plan's spine; variety is spent on accessories. */
  "compound_preserved",
  "no_refresh_candidates",
] as const;

export const reasonCodeSchema = z.enum(REASON_CODES);
export type ReasonCode = z.infer<typeof reasonCodeSchema>;

/**
 * Per-exercise progression status. The engine's own prescription kinds plus
 * `pain`, which is not a prescription: a pain flag stops the engine being
 * consulted at all (PRODUCT_SPEC §17), so the review reports it in the same
 * slot rather than dressing it up as a hold.
 */
export const REVIEW_EXERCISE_STATUSES = [...PRESCRIPTION_KINDS, "pain"] as const;
export type ReviewExerciseStatus = (typeof REVIEW_EXERCISE_STATUSES)[number];

/** Which numbers a trend is drawn from; null when the history cannot support one. */
export const REVIEW_TREND_METRICS = ["e1rm", "load", "duration", "reps"] as const;
export const REVIEW_TREND_UNITS = ["kg", "s", "reps"] as const;

/** Inputs the user never recorded, so the review can say so instead of guessing. */
export const REVIEW_MISSING_DATA = ["effort", "load", "checkins"] as const;

/**
 * The engine's `why`: a template and its arguments, never a finished sentence,
 * so the wording lives with the copy and the stored review does not need
 * rewriting when it changes (`@/lib/progression/why-copy`).
 */
const reviewWhySchema = z
  .tuple([z.string()])
  .rest(z.union([z.string(), z.number()]))
  .nullable();

/**
 * What a planned exercise is to the plan: its spine, or its variety.
 *
 * Two values because only one question is being asked — may the review offer to
 * swap this exercise for something else. A compound is what the fortnight is
 * built around and is never rotated for novelty's sake; everything else is an
 * accessory.
 */
export const EXERCISE_ROLES = ["compound", "accessory"] as const;
export type ExerciseRole = (typeof EXERCISE_ROLES)[number];

/** Consecutive earlier cycles are counted up to here and no further. */
export const MAX_TENURE_CYCLES = 9;

/**
 * What the review knows about this exercise's staleness, beyond its numbers.
 *
 * Split out of the row it belongs to so the one place that fills these in — the
 * service, which reads the cycles table and the user's preferences — and the
 * pure computation that cannot (`@/domain/metrics/review`) both name the same
 * group of fields rather than each listing six.
 */
export const reviewRefreshSignalsSchema = z.strictObject({
  role: z.enum(EXERCISE_ROLES),
  /** Consecutive earlier cycles of this user that planned it, capped. */
  tenureCycles: z.int().nonnegative().max(MAX_TENURE_CYCLES),
  /** Completed sessions whose day planned it and which logged no completed set. */
  skippedSessions: z.int().nonnegative(),
  disliked: z.boolean(),
  favorite: z.boolean(),
  /** From `user_exercise_preferences`; null when the user has no row for it. */
  interestScore: z.number().nullable(),
});

export type ReviewRefreshSignals = z.infer<typeof reviewRefreshSignalsSchema>;

/**
 * The signals of a row nobody has read them for.
 *
 * `compound` rather than `accessory` on purpose: a compound is never refreshed,
 * so an envelope that was computed without the reads behind these fields offers
 * to swap nothing at all. The opposite default would turn a missing read into
 * an offer to replace somebody's squat.
 */
export const UNREAD_REFRESH_SIGNALS: ReviewRefreshSignals = {
  role: "compound",
  tenureCycles: 0,
  skippedSessions: 0,
  disliked: false,
  favorite: false,
  interestScore: null,
};

/**
 * What the original plan asked for, next to what the session accepted.
 *
 * `plannedSets` is always the work the session actually asked of the user, so
 * every completion percentage stays a percentage of a workout somebody agreed
 * to do. These two say what a time budget set aside before it began:
 * `originalPlannedSets` is the untrimmed day and `deferredSets` is the
 * difference, which is intent rather than a miss and is reported as such.
 *
 * Optional, and absent means none of it happened: a cycle with no shorter
 * workout in it reads as zero deferred sets and an original ask equal to the
 * planned one, which is what it is. Both are always written by
 * `@/domain/metrics/review`.
 */
const deferrableSetsShape = {
  originalPlannedSets: z.int().nonnegative().optional(),
  deferredSets: z.int().nonnegative().optional(),
} as const;

export const reviewExerciseMetricsSchema = z.strictObject({
  ...reviewRefreshSignalsSchema.shape,
  exerciseId: z.uuid(),
  name: z.string().min(1),
  /** `exercises.modality`, as a string: the review reports it, never branches on it. */
  modality: z.string().min(1),
  /** Completed sessions that contained this exercise. */
  sessions: z.int().nonnegative(),
  plannedSets: z.int().nonnegative(),
  completedSets: z.int().nonnegative(),
  ...deferrableSetsShape,
  status: z.enum(REVIEW_EXERCISE_STATUSES),
  stallCount: z.int().nonnegative(),
  targetEvaluation: z.enum(["graded", "legacy-unknown", "non-evaluable"]).optional(),
  capturedTarget: z
    .strictObject({
      sets: z.int().nonnegative(),
      reps: z.number().nullable(),
      seconds: z.number().nullable(),
    })
    .nullable()
    .optional(),
  latestCompletion: z
    .strictObject({
      sets: z.int().nonnegative(),
      min: z.number().nullable(),
      max: z.number().nullable(),
      unit: z.enum(["s", "reps"]).nullable(),
    })
    .nullable()
    .optional(),
  trend: z.strictObject({
    metric: z.enum(REVIEW_TREND_METRICS).nullable(),
    first: z.number().nullable(),
    last: z.number().nullable(),
    unit: z.enum(REVIEW_TREND_UNITS).nullable(),
  }),
  /** Average effort as reps-in-reserve; an RPE log is converted, never mixed. */
  avgRir: z.number().nullable(),
  painSessions: z.int().nonnegative(),
  why: reviewWhySchema,
});

export type ReviewExerciseMetrics = z.infer<typeof reviewExerciseMetricsSchema>;

export const reviewMetricsSchema = z.strictObject({
  schemaVersion: z.literal(REVIEW_METRICS_SCHEMA_VERSION),
  /**
   * The cycle's own dates and the zone they were read in. Stored with the
   * review because a later timezone change must not silently re-frame which
   * days the numbers covered.
   */
  window: z.strictObject({
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
    timeZone: z.string().min(1),
  }),
  scheduledWorkouts: z.int().nonnegative(),
  completedWorkouts: z.int().nonnegative(),
  abandonedWorkouts: z.int().nonnegative(),
  plannedSets: z.int().nonnegative(),
  completedSets: z.int().nonnegative(),
  ...deferrableSetsShape,
  exercises: z.array(reviewExerciseMetricsSchema),
  /** Exercise ids whose `stallCount` reached the policy's deload threshold. */
  stalls: z.array(z.uuid()),
  painExercises: z.array(z.uuid()),
  /** Personal records achieved inside the window. */
  records: z.int().nonnegative(),
  missingData: z.array(z.enum(REVIEW_MISSING_DATA)),
});

export type ReviewMetrics = z.infer<typeof reviewMetricsSchema>;

export const allowedActionBlockingReasonSchema = z.strictObject({
  reasonCode: reasonCodeSchema,
  explanation: z.string().min(1),
});

export type AllowedActionBlockingReason = z.infer<
  typeof allowedActionBlockingReasonSchema
>;

/**
 * What an unblocked `introduce_inspiration_exercise` action proposes: the
 * exercises the user approved in the inspiration inbox, each with the targets
 * the review authorises for it.
 *
 * A schema rather than only a type because it is the one proposal payload that
 * has to survive a round trip through the stored review — the planner reads it
 * back out of `allowed_actions.proposed`, which is jsonb the view types as
 * unknown, and an offer that cannot be read is an offer the gates refuse.
 *
 * No load and no duration: an exercise with no history has no weight to carry
 * over, and a hold the inbox never timed is not a target the review can set.
 */
export const inspirationProposalSchema = z.strictObject({
  exercises: z.array(
    z.strictObject({
      exerciseId: z.uuid(),
      name: z.string().min(1),
      sets: z.int().positive(),
      repMin: z.int().positive(),
      repMax: z.int().positive(),
    }),
  ),
});

export type InspirationProposal = z.infer<typeof inspirationProposalSchema>;

/** Where a refresh candidate was found. */
export const REFRESH_CANDIDATE_SOURCES = ["inspiration", "catalog"] as const;
export type RefreshCandidateSource = (typeof REFRESH_CANDIDATE_SOURCES)[number];

/** Five is what a person will read; a ranked list nobody reads is a list of one. */
export const MAX_REFRESH_CANDIDATES = 5;

/**
 * What an unblocked `refresh_exercise` action proposes: the exercises that
 * could take this accessory's place, best first.
 *
 * A schema, like the inspiration offer and for the same reason: it is stored in
 * `allowed_actions.proposed` as jsonb and read back by the planner, the gates
 * and the activation re-check. An offer that cannot be read back is an offer
 * the gates refuse, so the shape is pinned here rather than cast at each
 * reader.
 *
 * Every candidate carries the reason the swap is due (`why`) so the sentence on
 * screen and the sentence in the plan come from the same code, and its source
 * so a card can say whether the app found it in the library or the user found
 * it themselves. No load and no duration: the replacement has no history to
 * carry a weight over from, and the review states an accessory's targets in
 * sets and repetitions.
 */
export const refreshProposalSchema = z.strictObject({
  candidates: z
    .array(
      z.strictObject({
        exerciseId: z.uuid(),
        name: z.string().min(1),
        sets: z.int().positive(),
        repMin: z.int().positive(),
        repMax: z.int().positive(),
        source: z.enum(REFRESH_CANDIDATE_SOURCES),
        why: reasonCodeSchema,
      }),
    )
    .max(MAX_REFRESH_CANDIDATES),
});

export type RefreshProposal = z.infer<typeof refreshProposalSchema>;
export type RefreshCandidate = RefreshProposal["candidates"][number];

/**
 * `current` and `proposed` stay unknown here: their shape depends on the action
 * (a load for `increase_weight`, a day offset for `move_workout`), and pinning
 * a union of thirteen payloads in the shared contract would make every action
 * the client renders a compile-time dependency of every other one. The producer
 * of each action owns its payload.
 */
export const allowedActionViewSchema = z.strictObject({
  id: z.uuid(),
  action: z.enum(ALLOWED_ACTION_KINDS),
  scope: z.enum(ALLOWED_ACTION_SCOPES),
  exerciseId: z.uuid().nullable(),
  workoutDayId: z.uuid().nullable(),
  current: z.unknown(),
  proposed: z.unknown(),
  reasonCode: reasonCodeSchema,
  explanation: z.string().min(1),
  /** Offered but not applicable yet; `blockingReasons` says why, and is never empty then. */
  blocked: z.boolean(),
  blockingReasons: z.array(allowedActionBlockingReasonSchema),
});

export type AllowedActionView = z.infer<typeof allowedActionViewSchema>;

export const cycleReviewViewSchema = z.strictObject({
  id: z.uuid(),
  cycleId: z.uuid(),
  computedAt: z.iso.datetime(),
  schemaVersion: z.int().positive(),
  adherencePct: z.number().min(0).max(100),
  setCompletionPct: z.number().min(0).max(100),
  metrics: reviewMetricsSchema,
  actions: z.array(allowedActionViewSchema),
  /** A log recovered after the review was computed; the numbers need recomputing. */
  stale: z.boolean(),
});

export type CycleReviewView = z.infer<typeof cycleReviewViewSchema>;

/**
 * Whether a cycle can be reviewed at all.
 *
 * A union rather than a nullable review because the four answers need different
 * words on screen, and an archived reset cycle getting no review is a rule, not
 * a missing row.
 */
export const reviewEligibilitySchema = z.discriminatedUnion("status", [
  /** The window has not closed yet. */
  z.strictObject({
    status: z.literal("open"),
    endsOn: z.iso.date(),
    today: z.iso.date(),
  }),
  /** Closed and not yet reviewed. */
  z.strictObject({ status: z.literal("ended") }),
  z.strictObject({
    status: z.literal("reviewed"),
    reviewId: z.uuid(),
    stale: z.boolean(),
  }),
  /** A cycle the user reset; it never gets a review. */
  z.strictObject({ status: z.literal("archived") }),
]);

export type ReviewEligibility = z.infer<typeof reviewEligibilitySchema>;

/**
 * Why the next cycle could not be planned.
 *
 * Named rather than left to a status code because the answers need different
 * sentences on screen, and a bare 409 tells the user only that something is in
 * the way. The body carries the reason beside the usual error envelope, so a
 * client that reads only the message still shows something useful.
 */
export const NEXT_CYCLE_REFUSALS = [
  /** Nothing to plan from: the finished cycle has no review this build reads. */
  "no_review",
  /** A session landed after the review was computed; recompute it first. */
  "stale_review",
  "already_active",
  "not_onboarded",
  /** A draft planned from something else is waiting; that one is decided first. */
  "draft_exists",
  /** This deployment has no model bound, so only the deterministic plan exists. */
  "ai_disabled",
  /** Another plan is being drafted for this user; this request planned nothing. */
  "planning_in_progress",
  /** The draft being replaced was decided or replaced while the new plan was written. */
  "draft_changed",
] as const;

/**
 * Loose rather than strict: the refusal travels next to the standard error
 * envelope, and a client parsing the reason must not choke on the message
 * beside it.
 */
export const nextCycleRefusalSchema = z.object({
  reason: z.enum(NEXT_CYCLE_REFUSALS),
});

export type NextCycleRefusal = z.infer<typeof nextCycleRefusalSchema>;

/**
 * Why the deterministic plan stood in for the model's.
 *
 * Four causes rather than one "it failed", because they call for different
 * words: the model could not be reached, it answered with something that was
 * not a plan, it answered with a plan the gates refused, or the fortnight it
 * was adapting was not one week repeated, so there was no single week to keep
 * and its refused plan is reported as that rather than as its own mistake. Null
 * when nothing fell back.
 */
export const NEXT_CYCLE_FALLBACK_REASONS = [
  "model_unavailable",
  "invalid_output",
  "failed_gates",
  "asymmetric_previous",
] as const;

export type NextCycleFallbackReason = (typeof NEXT_CYCLE_FALLBACK_REASONS)[number];

/**
 * The draft cycle a next-cycle request landed in.
 *
 * One shape whether the draft was just planned or was already waiting, so a
 * screen never has to branch to find the cycle id it is about to open:
 * `existing` says which happened and `source` says what wrote it.
 */
export const nextCycleResultSchema = z.strictObject({
  cycleId: z.uuid(),
  existing: z.boolean(),
  source: z.enum(["ai", "deterministic"]),
  summary: z.string(),
  warnings: z.array(z.string()),
  fallbackReason: z.enum(NEXT_CYCLE_FALLBACK_REASONS).nullable(),
});

export type NextCycleResult = z.infer<typeof nextCycleResultSchema>;
