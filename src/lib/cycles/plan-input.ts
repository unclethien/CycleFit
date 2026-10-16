import { z } from "zod";
import { PERCENT_OF_MAX_BOUNDS } from "@/domain/progression/policies";
import {
  needsLoadedReps,
  TRAINING_MAX_STRATEGIES,
} from "@/domain/progression/strategy-map";
import {
  plannedSetsSchema,
  plannedSetsIssue,
} from "@/domain/workouts/planned-set-prescription";

/**
 * The manual cycle builder's contract — one schema for the RHF form and the
 * Route Handler (docs/FRONTEND_DATA_ARCHITECTURE.md §6).
 *
 * Deliberately free of `server-only` and of any Drizzle import: this module is
 * bundled into the browser. The enum tuples are literal rather than reads of the
 * `pgEnum` definitions for that reason, and a unit test pins them against the
 * real Postgres enums so drift fails the hermetic gate instead of a write.
 *
 * The shape is the plan tree as the user edits it — days holding groups holding
 * exercises — rather than the three flat tables it is stored in. The repository
 * does that flattening, because position and group membership are properties of
 * the tree and reconstructing them from three independent arrays on the client
 * is how a plan ends up with an exercise pointing at a group on another day.
 */

export const CYCLE_DAY_COUNT = 14;

/**
 * The lengths a new first cycle can have. It ends on the first Sunday at least
 * `FIRST_CYCLE_MIN_DAYS` days from its start (`@/lib/cycles/cycle-length`): a
 * Tuesday start is thirteen days, a Wednesday start nineteen. Every other new
 * cycle is `CYCLE_DAY_COUNT`.
 */
export const FIRST_CYCLE_MIN_DAYS = CYCLE_DAY_COUNT - 1;
export const FIRST_CYCLE_MAX_DAYS = CYCLE_DAY_COUNT + 5;

/**
 * The lengths a stored cycle may have, which every schema and reader accepts.
 * Wider than a new first cycle's range at both ends: cycles written when the
 * first cycle ended on the nearest Sunday run 11 to 17 days and still load,
 * swap, skip, rewrite and review, and the upper bound is the longest a cycle
 * may become once it is extended in whole weeks. The write path checks which
 * length a new cycle must have, so a generated plan is still
 * `FIRST_CYCLE_MIN_DAYS` to `FIRST_CYCLE_MAX_DAYS`.
 */
export const STORED_CYCLE_MIN_DAYS = CYCLE_DAY_COUNT - 3;
export const STORED_CYCLE_MAX_DAYS = CYCLE_DAY_COUNT * 2;

/**
 * The planned week the cycle is two of.
 *
 * A cycle is a week written once and repeated: the template builds one week and
 * appends it again, the planner is asked for one week and the server mirrors it,
 * and the gates count sessions a week at a time. Derived rather than written as
 * 7 so the two numbers cannot drift apart.
 */
export const WEEK_DAY_COUNT = CYCLE_DAY_COUNT / 2;

export const EXERCISE_GROUP_KINDS = ["normal", "superset", "circuit"] as const;

export const PROGRESSION_STRATEGIES = [
  "manual",
  "linear",
  "double_progression",
  "amrap_based",
  "time_progression",
  "bodyweight_progression",
  "repetition_progression",
  "percentage_based",
  "training_max",
  "volume_progression",
  "wave_531",
] as const;

export const PLANNED_EXERCISE_SOURCES = [
  "established",
  "progression",
  "inspiration",
  "refresh",
] as const;

/**
 * Whose number a planned load is, when it is not the engine's own prescription
 * (`planned_exercises.target_load_source`): a start taken from the user's recent
 * same-named days or from any day, or a load the user or Kai set. Pinned against
 * the column's check by unit test.
 */
export const PLANNED_LOAD_SOURCES = [
  "seeded_same_day",
  "seeded_any_day",
  "user",
  "coach",
] as const;

export const TRAINING_CYCLE_STATUSES = [
  "draft",
  "active",
  "completed",
  "archived",
] as const;

export const TRAINING_CYCLE_SOURCES = ["manual", "deterministic", "ai"] as const;

export type ExerciseGroupKind = (typeof EXERCISE_GROUP_KINDS)[number];
export type TrainingCycleStatus = (typeof TRAINING_CYCLE_STATUSES)[number];

/**
 * The body cap of the routes that save a whole plan, above the 64 KiB default.
 *
 * A plan is sent whole, and the longest plan a save route takes is a draft of
 * nineteen days, the longest first cycle. Written the way a trainer writes one
 * — every day trained, seven exercises of four individually written sets, a
 * superset and notes of a sentence or two — that body measures about 130 kB,
 * twice the default. 256 KiB leaves it room to grow by half again before a save
 * is refused. An active cycle may grow to 28 days through an extension, but that
 * is applied on the server and never sent whole.
 */
export const MAX_CYCLE_PLAN_BODY_BYTES = 256 * 1024;

export const MAX_DAY_NAME_LENGTH = 80;
export const MAX_NOTE_LENGTH = 500;

/**
 * Caps. A day with sixty exercises is a data-entry accident, not a workout, and
 * without a ceiling one save can insert unbounded rows.
 */
export const MAX_EXERCISES_PER_DAY = 30;
export const MAX_GROUPS_PER_DAY = 15;

/**
 * Bounds matching the column precisions in DATA_MODEL.md. Without them a load of
 * 100000 reaches `numeric(6,2)`, Postgres raises a numeric overflow, and a
 * typo surfaces as a 500 instead of the 400 it is.
 */
const MAX_NUMERIC_6_2 = 9999.99;
const MAX_NUMERIC_8_2 = 999999.99;

/**
 * Bounds on the targets a planning row can carry.
 *
 * Exported because the AI plan-draft schema validates the same numbers before
 * a draft ever becomes a plan tree. Two schemas with two copies of "reps are at
 * most ten thousand" is a pair that drifts; one constant is a pair that cannot.
 */
export const PLANNED_TARGET_BOUNDS = {
  sets: { min: 1, max: 50 },
  reps: { min: 0, max: 10_000 },
  durationSeconds: { min: 0, max: 86_400 },
  rir: { min: 0, max: 30 },
  rpe: { min: 0, max: 10 },
  restSeconds: { min: 0, max: 3_600 },
} as const;

const uuid = z.uuid();

/** `date` columns, not timestamps — a cycle starts on a day, not at an instant. */
const localDate = z.iso.date();

const optionalNote = z.string().trim().max(MAX_NOTE_LENGTH).optional();

const nonNegative = (max: number) => z.number().min(0).max(max);

/** Applies one of `PLANNED_TARGET_BOUNDS` to a number schema. */
const bounded = <T extends z.ZodNumber>(
  schema: T,
  range: { min: number; max: number },
) => schema.min(range.min).max(range.max);

/**
 * What a row must look like to carry a percentage, volume or wave strategy,
 * and which of the two reference fields it may state.
 *
 * The modality itself is checked where a modality is known — the planning
 * gates read the exercise's own row (`strategyAllowsModality`) and refuse a
 * plank or a treadmill interval there. This schema sees only the plan tree, so
 * it asks the question the tree can answer: those strategies progress reps at
 * a load, so a row measured in seconds cannot have one, and a rep target is
 * the thing the percentage is taken for.
 */
export function progressionReferenceIssue(exercise: {
  progressionStrategy?: string | null | undefined;
  repMin?: number | null | undefined;
  repMax?: number | null | undefined;
  targetDurationSeconds?: number | null | undefined;
  trainingMaxKg?: number | null | undefined;
  percentOfMax?: number | null | undefined;
}): string | null {
  const strategy = exercise.progressionStrategy ?? "manual";

  if (needsLoadedReps(strategy)) {
    if (exercise.targetDurationSeconds != null) {
      return "A percentage or wave rule needs a rep target, not a duration.";
    }
    if (exercise.repMin == null && exercise.repMax == null) {
      return "A percentage or wave rule needs a rep target to work at.";
    }
  }

  const usesTrainingMax = TRAINING_MAX_STRATEGIES.some((value) => value === strategy);
  if (exercise.trainingMaxKg != null && !usesTrainingMax) {
    return "Only a training-max or wave rule uses a training max.";
  }
  if (exercise.percentOfMax != null && !needsLoadedReps(strategy)) {
    return "Only a percentage rule uses a share of a maximum.";
  }

  return null;
}

const plannedExercise = z
  .object({
    /** Client-minted so the tree can be edited before it is ever saved. */
    id: uuid,
    exerciseId: uuid,
    /** Null for an ungrouped exercise; otherwise a group on the SAME day. */
    groupId: uuid.nullable().default(null),
    sets: bounded(z.int(), PLANNED_TARGET_BOUNDS.sets).nullable().default(null),
    plannedSets: plannedSetsSchema.nullable().optional(),
    repMin: bounded(z.int(), PLANNED_TARGET_BOUNDS.reps).nullable().default(null),
    repMax: bounded(z.int(), PLANNED_TARGET_BOUNDS.reps).nullable().default(null),
    targetLoadKg: nonNegative(MAX_NUMERIC_6_2).nullable().default(null),
    /**
     * Absent unless the row's load has an owner. Optional rather than defaulted
     * so a plan that never names one parses to exactly what it did before.
     */
    targetLoadSource: z.enum(PLANNED_LOAD_SOURCES).nullable().optional(),
    targetAssistedLoadKg: nonNegative(MAX_NUMERIC_6_2).nullable().default(null),
    targetRir: bounded(z.int(), PLANNED_TARGET_BOUNDS.rir).nullable().default(null),
    targetRpe: bounded(z.number(), PLANNED_TARGET_BOUNDS.rpe).nullable().default(null),
    targetDurationSeconds: bounded(z.int(), PLANNED_TARGET_BOUNDS.durationSeconds)
      .nullable()
      .default(null),
    targetDistanceM: nonNegative(MAX_NUMERIC_8_2).nullable().default(null),
    restSeconds: bounded(z.int(), PLANNED_TARGET_BOUNDS.restSeconds)
      .nullable()
      .default(null),
    /**
     * Stored now, read by the progression engine later. Recorded at planning
     * time because that is when the person deciding is looking at the exercise.
     */
    progressionStrategy: z.enum(PROGRESSION_STRATEGIES).default("manual"),
    /**
     * The reference a training-max scheme works from, in kilograms
     * (`planned_exercises.training_max_kg`). Deliberately not a load: it is
     * never lifted as written, it is the number the percentages are taken of.
     */
    trainingMaxKg: nonNegative(MAX_NUMERIC_6_2).nullable().default(null),
    /**
     * The share of that reference the working sets are taken at, 0.3 to 1.
     * Stored in `planned_exercises.progression_config` rather than in a column
     * of its own, alongside the per-exercise increments the engine reads.
     */
    percentOfMax: z
      .number()
      .min(PERCENT_OF_MAX_BOUNDS.min)
      .max(PERCENT_OF_MAX_BOUNDS.max)
      .nullable()
      .default(null),
    sourceType: z.enum(PLANNED_EXERCISE_SOURCES).default("established"),
    note: optionalNote,
  })
  .superRefine((exercise, ctx) => {
    const message = plannedSetsIssue(exercise);
    if (message) ctx.addIssue({ code: "custom", path: ["plannedSets"], message });

    const issue = progressionReferenceIssue(exercise);
    if (issue)
      ctx.addIssue({
        code: "custom",
        path: ["progressionStrategy"],
        message: issue,
      });
  })
  .refine(
    (exercise) =>
      exercise.repMin === null ||
      exercise.repMax === null ||
      exercise.repMin <= exercise.repMax,
    {
      // A range that runs backwards prefills the logger with a floor above its
      // own ceiling, and every later comparison against it is meaningless.
      error: "The rep range runs backwards.",
      path: ["repMax"],
    },
  );

const exerciseGroup = z.object({
  id: uuid,
  kind: z.enum(EXERCISE_GROUP_KINDS).default("normal"),
  /** The letter the user sees — the A of an A1/A2 superset. */
  label: z.string().trim().max(8).nullable().default(null),
  rounds: z.int().min(1).max(50).nullable().default(null),
  restSecondsAfter: z.int().min(0).max(3_600).nullable().default(null),
});

export const estimatedMinutesSchema = z.int().min(0).max(600).nullable().default(null);

const workoutDay = z
  .object({
    dayOffset: z
      .int()
      .min(0)
      .max(STORED_CYCLE_MAX_DAYS - 1),
    name: z.string().trim().max(MAX_DAY_NAME_LENGTH).nullable().default(null),
    isRest: z.boolean().default(false),
    estimatedMinutes: estimatedMinutesSchema,
    notes: optionalNote,
    groups: z.array(exerciseGroup).max(MAX_GROUPS_PER_DAY).default([]),
    exercises: z.array(plannedExercise).max(MAX_EXERCISES_PER_DAY).default([]),
  })
  .refine((day) => !day.isRest || day.exercises.length === 0, {
    // A rest day carrying exercises renders as rest on /today and as work in the
    // logger, and only one of those can be what the user meant.
    error: "A rest day cannot carry exercises.",
    path: ["exercises"],
  })
  .refine(
    (day) => {
      const groupIds = new Set(day.groups.map((group) => group.id));
      return day.exercises.every(
        (exercise) => exercise.groupId === null || groupIds.has(exercise.groupId),
      );
    },
    {
      // The FK is ON DELETE SET NULL, so a dangling reference would not fail the
      // insert — it would silently un-group the exercise instead.
      error: "An exercise references a group that is not on this day.",
      path: ["exercises"],
    },
  );

export const cyclePlanSchema = z
  .object({
    startsOn: localDate,
    goal: z.string().trim().max(MAX_NOTE_LENGTH).nullable().default(null),
    days: z.array(workoutDay).min(STORED_CYCLE_MIN_DAYS).max(STORED_CYCLE_MAX_DAYS),
  })
  .refine(
    (plan) =>
      new Set(plan.days.map((day) => day.dayOffset)).size === plan.days.length &&
      plan.days.every((day) => day.dayOffset < plan.days.length),
    {
      /**
       * One day per offset, 0 to the last, with no gaps. `workout_days` has a
       * unique key on (cycle, day_offset), so a duplicate would be a
       * constraint violation surfacing as a 500 rather than a message the user
       * can act on — and a gap would leave a cycle that /today cannot
       * schedule. How many days a particular cycle must have is the write
       * path's question (`cycleDayCount`), not the shape's.
       */
      error: "A cycle's days must run from its start date without gaps.",
      path: ["days"],
    },
  );

export type CyclePlanInput = z.input<typeof cyclePlanSchema>;
export type CyclePlanDayInput = CyclePlanInput["days"][number];
/**
 * `exercises` and `groups` carry `.default([])`, so on the INPUT side they are
 * optional and a bare indexed access on them does not type-check. Unwrapped
 * once here rather than at each of the editor's call sites.
 */
export type CyclePlanExerciseInput = NonNullable<
  CyclePlanDayInput["exercises"]
>[number];
export type CyclePlanGroupInput = NonNullable<CyclePlanDayInput["groups"]>[number];
export type CyclePlan = z.infer<typeof cyclePlanSchema>;
export type CyclePlanDay = CyclePlan["days"][number];
export type CyclePlanExercise = CyclePlanDay["exercises"][number];
export type CyclePlanGroup = CyclePlanDay["groups"][number];

/**
 * The last day of a cycle of `dayCount` days, inclusive of both ends, matching
 * `training_cycles.ends_on`. Fourteen unless the cycle is a first cycle
 * (`@/lib/cycles/cycle-length`).
 */
export function cycleEndDate(startsOn: string, dayCount = CYCLE_DAY_COUNT): string {
  const start = new Date(`${startsOn}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() + dayCount - 1);
  return start.toISOString().slice(0, 10);
}

/** An empty cycle — what `/plan/new` starts the editor from. */
export function emptyCyclePlan(
  startsOn: string,
  dayCount: number = CYCLE_DAY_COUNT,
): CyclePlan {
  return {
    startsOn,
    goal: null,
    days: Array.from({ length: dayCount }, (_, dayOffset) => ({
      dayOffset,
      name: null,
      isRest: false,
      estimatedMinutes: null,
      notes: undefined,
      groups: [],
      exercises: [],
    })),
  };
}
