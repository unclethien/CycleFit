import { z } from "zod";

import { EFFORT_SCALES } from "@/lib/workouts/operations";

/**
 * Onboarding input — one schema for the RHF form and the Route Handler
 * (docs/FRONTEND_DATA_ARCHITECTURE.md §6: the client copy is a courtesy to the
 * person typing, the server's is the one that counts, and they cannot drift
 * because there is only one).
 *
 * Deliberately free of `server-only` and of any Drizzle import: this module is
 * bundled into the browser. The enum tuples below are literal rather than reads
 * of the `pgEnum` definitions for that reason, and a unit test pins them
 * against the real Postgres enums so drift fails the hermetic gate instead of a
 * production write.
 *
 * The field list is deliberately short. The phase file keeps onboarding minimal
 * — enough to describe who is training, when, and with what — because full
 * preference tuning arrives with the progression engine that needs it.
 */

export const UNIT_SYSTEMS = ["imperial", "metric"] as const;

export const TRAINING_EXPERIENCES = ["beginner", "intermediate", "advanced"] as const;

export const NOVELTY_PREFERENCES = [
  "consistent",
  "balanced",
  "fresh",
  "experimental",
] as const;

/** Re-exported so a form imports one module rather than two. */
export { EFFORT_SCALES };

export const MAX_GOAL_LENGTH = 200;
export const MAX_RESTRICTION_LENGTH = 200;

/**
 * A handful of restrictions describes a body; fifty is a data-entry accident.
 * The cap exists so one submission cannot insert unbounded rows.
 */
export const MAX_RESTRICTIONS = 20;

/**
 * Two is the floor because a fourteen-day cycle scheduled on one weekday yields
 * two workouts, which is not a training plan. Seven is the ceiling because
 * `available_days` holds day-of-week integers and there are seven of them.
 */
export const MIN_AVAILABLE_DAYS = 2;

/**
 * Bounds a session length has to sit inside. Below fifteen minutes nothing
 * fits after a warm-up; above four hours the number is a typo, and it is used
 * as a per-day budget by the plan-validation gate that checks estimated
 * duration against it.
 */
export const MIN_WORKOUT_MINUTES = 15;
export const MAX_WORKOUT_MINUTES = 240;

const slug = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9-]+$/, "must be a lowercase slug");

/**
 * The equipment set, as onboarding and Settings both submit it. May be empty:
 * someone training at home with nothing but the floor still has a valid answer,
 * and bodyweight work needs no equipment row to be plannable. De-duplicated and
 * sorted so a round trip through either screen is stable.
 */
export const equipmentSlugsSchema = z
  .array(slug)
  .max(200)
  .transform((slugs) => [...new Set(slugs)].sort());

/** Day-of-week integers, 0 = Sunday, matching `user_profiles.available_days`. */
const dayOfWeek = z.int().min(0).max(6);

const restriction = z.object({
  description: z
    .string()
    .trim()
    .min(1, "Describe what to avoid.")
    .max(MAX_RESTRICTION_LENGTH),
  /**
   * Optional because "my left shoulder on anything overhead" is a real answer
   * that maps to a pattern, and "no jumping" is a real answer that does not.
   * A restriction with no pattern still blocks nothing automatically, but it is
   * recorded, which is the point of collecting it before the safety gates land.
   */
  movementPatternSlug: slug.optional(),
});

export const onboardingSchema = z.object({
  unitSystem: z.enum(UNIT_SYSTEMS, { error: "Pick a unit system." }),

  effortScale: z.enum(EFFORT_SCALES, {
    error: "Pick how you rate effort.",
  }),

  primaryGoal: z
    .string()
    .trim()
    .min(1, "What are you training for?")
    .max(MAX_GOAL_LENGTH),

  trainingExperience: z.enum(TRAINING_EXPERIENCES, {
    error: "Pick your experience level.",
  }),

  noveltyPreference: z.enum(NOVELTY_PREFERENCES).default("balanced"),

  /**
   * Sorted and de-duplicated on the way through. The array reaches Postgres as
   * an `integer[]` and is read back as a set by every consumer, so two orderings
   * of the same days would compare unequal for no reason a user could see.
   */
  availableDays: z
    .array(dayOfWeek)
    .transform((days) => [...new Set(days)].sort((a, b) => a - b))
    .pipe(
      z
        .array(dayOfWeek)
        .min(MIN_AVAILABLE_DAYS, "Pick at least two days you can train.")
        .max(7),
    ),

  maxWorkoutMinutes: z
    .int()
    .min(MIN_WORKOUT_MINUTES, "That is too short to fit a workout.")
    .max(MAX_WORKOUT_MINUTES, "That is longer than a session should run."),

  equipmentSlugs: equipmentSlugsSchema,

  restrictions: z.array(restriction).max(MAX_RESTRICTIONS).default([]),
});

export type OnboardingInput = z.input<typeof onboardingSchema>;
export type Onboarding = z.infer<typeof onboardingSchema>;
