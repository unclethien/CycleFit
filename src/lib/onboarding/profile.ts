import { z } from "zod";

import { REST_PREFERENCES } from "@/domain/planning/rest-preference";
import { isHumanBodyweight } from "@/lib/workouts/checkin-form";
import { MAX_HEIGHT_CM, MIN_HEIGHT_CM } from "@/lib/workouts/height-units";
import { EFFORT_SCALES } from "@/lib/workouts/operations";
import { timezoneSchema } from "@/lib/profile/timezone";
import {
  availableDaysSchema,
  workoutsPerWeekSchema,
  scheduleIssue,
} from "./training-schedule";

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

/**
 * The two answers that describe the trainee rather than the session.
 *
 * Exported because Settings edits them too (`preferencesSchema`), and a second
 * copy of the rule would let one screen accept what the other refuses.
 */
export const primaryGoalSchema = z
  .string()
  .trim()
  .min(1, "What are you training for?")
  .max(MAX_GOAL_LENGTH);

export const trainingExperienceSchema = z.enum(TRAINING_EXPERIENCES, {
  error: "Pick your experience level.",
});

/**
 * The two body measurements, in the canonical units the wire carries.
 *
 * The client crosses from feet, inches and pounds once before submitting, the
 * way every other measurement in the app does (`load-units.ts`), so the server
 * bounds the stored value rather than re-implementing the conversion.
 *
 * Settings imports the height rule for the same reason it imports the goal's:
 * a second copy would let one screen accept what the other refuses.
 */
export const heightCmSchema = z
  .int("Enter your height.")
  .min(MIN_HEIGHT_CM, "That height is outside the range we can record.")
  .max(MAX_HEIGHT_CM, "That height is outside the range we can record.");

export const bodyweightKgSchema = z
  .number("Enter your weight.")
  // The human range the weigh-in sheet's slider runs over, not the column
  // ceiling `isBodyweightInRange` answers for — that one takes 3 kg and 900 kg.
  .refine((kg) => isHumanBodyweight(kg, "kg"), "That weight is out of range.");

export const onboardingSchema = z
  .object({
    unitSystem: z.enum(UNIT_SYSTEMS, { error: "Pick a unit system." }),

    /**
     * No screen asks any more: every lifter rates a set Hard, Right or Easy. An
     * older client may still send the scale, and an omission keeps what is
     * stored rather than resetting it.
     */
    effortScale: z
      .enum(EFFORT_SCALES, { error: "Pick how you rate effort." })
      .optional(),

    primaryGoal: primaryGoalSchema,

    trainingExperience: trainingExperienceSchema,

    heightCm: heightCmSchema,
    bodyweightKg: bodyweightKgSchema,

    /**
     * The device's own zone, sent by the form; nothing is asked on screen.
     *
     * Optional so a client that sends none keeps the `DEFAULT_TIMEZONE`
     * registration wrote, rather than being refused for a field the user was
     * never shown.
     */
    timezone: timezoneSchema.optional(),

    noveltyPreference: z.enum(NOVELTY_PREFERENCES).default("balanced"),

    /**
     * Sorted and de-duplicated on the way through. The array reaches Postgres as
     * an `integer[]` and is read back as a set by every consumer, so two orderings
     * of the same days would compare unequal for no reason a user could see.
     */
    availableDays: availableDaysSchema,
    workoutsPerWeek: workoutsPerWeekSchema,

    maxWorkoutMinutes: z
      .int()
      .min(MIN_WORKOUT_MINUTES, "That is too short to fit a workout.")
      .max(MAX_WORKOUT_MINUTES, "That is longer than a session should run."),

    /**
     * Thirty minutes of cardio after the lifting on every training day, a
     * low-impact one on a leg day. Kept even when the session is too short to plan it into: the
     * planner reads it alongside the minutes, and says when it was left off.
     * Absent means preserve, as with the height: a client that predates the
     * toggle must not turn it off.
     */
    includeCardio: z.boolean().optional(),

    /**
     * How long to rest between sets, as the rest new plans write. Absent means
     * preserve, as with the cardio toggle: a client that predates the choice
     * must not reset it.
     */
    restPreference: z.enum(REST_PREFERENCES).optional(),

    equipmentSlugs: equipmentSlugsSchema,

    restrictions: z.array(restriction).max(MAX_RESTRICTIONS).default([]),
  })
  .superRefine((value, ctx) => {
    const message = scheduleIssue(value);
    if (message) ctx.addIssue({ code: "custom", path: ["workoutsPerWeek"], message });
  });

export type OnboardingInput = z.input<typeof onboardingSchema>;
export type Onboarding = z.infer<typeof onboardingSchema>;
