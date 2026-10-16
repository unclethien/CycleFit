import { z } from "zod";

import { PLANNED_EXERCISE_SOURCES, STORED_CYCLE_MAX_DAYS } from "./plan-input";

/**
 * What changed between the cycle a user just finished and the one they are
 * being offered.
 *
 * Computed once, when the draft is created, and stored on the draft row: the
 * previous cycle keeps moving — it gets completed, its logs stay editable — and
 * a diff recomputed at render time would answer a different question every time
 * the plan screen was opened. So the diff is a fact about the draft, and this
 * schema is what both sides parse it with.
 *
 * Free of `server-only` and of Drizzle, like the rest of `src/lib/cycles`,
 * because the plan screen renders it in the browser.
 *
 * `schemaVersion` is a literal rather than a bumpable integer for the same
 * reason the review's metrics envelope is: a stored diff from another shape
 * does not parse, and the honest answer is to hide the panel rather than render
 * half a comparison. The plan itself is never derived from the diff.
 */

/**
 * The targets a change is stated in, in the order a card lays them out.
 *
 * Data rather than only a type so the builder can name the fields that differ
 * without a second list to keep in step — `fields` on a target change is a
 * subset of exactly these keys.
 */
export const DIFF_TARGET_FIELDS = [
  "sets",
  "repMin",
  "repMax",
  "targetDurationSeconds",
  "targetLoadKg",
  "targetRir",
  "targetRpe",
  "progressionStrategy",
] as const;

export type DiffTargetField = (typeof DIFF_TARGET_FIELDS)[number];

/**
 * The fields a card states and a change is counted on. The effort targets stay
 * in the stored shape so a diff written earlier still parses, but no screen sets
 * or shows them: every lifter rates a set Hard, Right or Easy, so a plan that
 * moved only its effort target has not changed in any way a person can see.
 */
export type ShownTargetField = Exclude<DiffTargetField, "targetRir" | "targetRpe">;

export function isShownTargetField(field: DiffTargetField): field is ShownTargetField {
  return field !== "targetRir" && field !== "targetRpe";
}

export const diffTargetsSchema = z.strictObject({
  sets: z.int().nullable(),
  repMin: z.int().nullable(),
  repMax: z.int().nullable(),
  targetDurationSeconds: z.int().nullable(),
  /** Kilograms, as the plan column stores it, whatever unit the screen shows. */
  targetLoadKg: z.number().nullable(),
  targetRir: z.int().nullable(),
  targetRpe: z.number().nullable(),
  progressionStrategy: z.string(),
});

export type DiffTargets = z.infer<typeof diffTargetsSchema>;

const exerciseChange = {
  exerciseId: z.string(),
  /** Resolved when the diff is built; the payload itself carries no names. */
  name: z.string(),
};

/**
 * One line of the comparison.
 *
 * `kept` carries no targets at all: it exists to be counted and collapsed, and
 * a before/after pair that is by definition identical would only invite a card
 * that renders the same numbers twice.
 *
 * The explanation is the draft's own sentence for that exercise, copied here so
 * a card has its reason beside its numbers. `removed` has none — nothing in the
 * new plan speaks for an exercise that is not in it.
 */
export const planDiffChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("added"),
    ...exerciseChange,
    after: diffTargetsSchema,
    /**
     * Where the exercise came from, so a card can say that this one was
     * approved in the inspiration inbox rather than swapped in. Optional
     * because a diff stored before the field existed carries no source and is
     * still a diff worth rendering.
     */
    sourceType: z.enum(PLANNED_EXERCISE_SOURCES).optional(),
    explanation: z.string(),
  }),
  z.strictObject({
    kind: z.literal("removed"),
    ...exerciseChange,
    before: diffTargetsSchema,
  }),
  z.strictObject({
    kind: z.literal("targets"),
    ...exerciseChange,
    before: diffTargetsSchema,
    after: diffTargetsSchema,
    /** The `DIFF_TARGET_FIELDS` keys whose values differ, in that order. */
    fields: z.array(z.enum(DIFF_TARGET_FIELDS)),
    allowedActionKind: z.string().nullable(),
    /**
     * The review's reason for that move, so a card can tell a weight cut the
     * lifter asked for ("felt_hard") from a deload. Optional because a diff
     * stored before the field existed carries none and still renders.
     */
    allowedActionReason: z.string().nullable().optional(),
    explanation: z.string(),
  }),
  z.strictObject({
    kind: z.literal("kept"),
    ...exerciseChange,
    allowedActionKind: z.string().nullable(),
    /**
     * The review's reason for that move, so a card can tell a weight cut the
     * lifter asked for ("felt_hard") from a deload. Optional because a diff
     * stored before the field existed carries none and still renders.
     */
    allowedActionReason: z.string().nullable().optional(),
    explanation: z.string(),
  }),
  z.strictObject({
    kind: z.literal("moved"),
    ...exerciseChange,
    fromDayOffset: z
      .int()
      .nonnegative()
      .max(STORED_CYCLE_MAX_DAYS - 1),
    toDayOffset: z
      .int()
      .nonnegative()
      .max(STORED_CYCLE_MAX_DAYS - 1),
    explanation: z.string(),
  }),
]);

export type PlanDiffChange = z.infer<typeof planDiffChangeSchema>;

export const planDiffDaySchema = z.strictObject({
  dayOffset: z
    .int()
    .nonnegative()
    .max(STORED_CYCLE_MAX_DAYS - 1),
  /**
   * A rest flip is its own kind rather than a `changed` day with no changes:
   * it is the one difference a list of exercise changes cannot express, and it
   * is the one a user notices first.
   */
  kind: z.enum([
    "kept",
    "changed",
    "added",
    "removed",
    "rest_to_workout",
    "workout_to_rest",
  ]),
  changes: z.array(planDiffChangeSchema),
});

export type PlanDiffDay = z.infer<typeof planDiffDaySchema>;

export const planDiffSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Exact counts over every day's changes; `changed` counts target changes. */
  summary: z.strictObject({
    added: z.int().nonnegative(),
    removed: z.int().nonnegative(),
    changed: z.int().nonnegative(),
    kept: z.int().nonnegative(),
    moved: z.int().nonnegative(),
  }),
  days: z.array(planDiffDaySchema),
});

export type PlanDiff = z.infer<typeof planDiffSchema>;

export const PLAN_DIFF_SCHEMA_VERSION = 1;
