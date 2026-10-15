import { z } from "zod";
import {
  coachNameSchema,
  COACH_PERSONALITIES,
  COACH_RESPONSE_LENGTHS,
} from "@/lib/coach/preferences";

import {
  EFFORT_SCALES,
  equipmentSlugsSchema,
  heightCmSchema,
  primaryGoalSchema,
  trainingExperienceSchema,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";
import { timezoneSchema } from "@/lib/profile/timezone";
import { ACCENTS, THEMES } from "@/lib/settings/appearance";
import {
  availableDaysSchema,
  workoutsPerWeekSchema,
  scheduleIssue,
} from "@/lib/onboarding/training-schedule";

/**
 * Settings input — one schema for the RHF form and the Route Handler
 * (docs/FRONTEND_DATA_ARCHITECTURE.md §6), browser-safe like the onboarding
 * schema it borrows its enums from.
 *
 * These are the logger's preferences: what the offline snapshot's `preferences`
 * key carries (OFFLINE_SYNC.md §2), the equipment set, and the two appearance
 * choices (theme, accent) the whole app is painted with. Settings is online
 * and DB-authoritative; a saved change reaches the logger on its next snapshot
 * read, never by writing the snapshot directly.
 */

/**
 * Rest timer bounds. They mirror the snapshot schema's `z.int().positive()
 * .max(3600)` in `src/lib/workouts/snapshot.ts` — a value Settings accepted but
 * the snapshot refused would make the cached workout unreadable offline — and a
 * unit test pins the two together.
 */
export const MIN_REST_SECONDS = 1;
export const MAX_REST_SECONDS = 3600;

export const preferencesSchema = z
  .object({
    availableDays: availableDaysSchema.nullish(),
    workoutsPerWeek: workoutsPerWeekSchema,
    unitSystem: z.enum(UNIT_SYSTEMS, { error: "Pick a unit system." }),

    // No screen sets this any more. An older client may still send it; omission
    // preserves what is stored.
    effortScale: z
      .enum(EFFORT_SCALES, { error: "Pick how you rate effort." })
      .optional(),

    restTimerDefaultSeconds: z
      .int({ error: "Rest is a whole number of seconds." })
      .min(MIN_REST_SECONDS, "Rest needs at least a second.")
      .max(MAX_REST_SECONDS, "Rest can be at most an hour."),

    wakeLockEnabled: z.boolean(),

    equipmentSlugs: equipmentSlugsSchema,

    theme: z.enum(THEMES, { error: "Pick a theme." }),

    accent: z.enum(ACCENTS, { error: "Pick an accent colour." }),
    // Omission means preserve, not reset to defaults, for older clients.
    coachName: coachNameSchema.optional(),
    coachPersonality: z
      .enum(COACH_PERSONALITIES, { error: "Pick a coach personality." })
      .optional(),
    coachResponseLength: z
      .enum(COACH_RESPONSE_LENGTHS, { error: "Pick a response length." })
      .optional(),

    /**
     * The profile fields onboarding asked for, editable here afterwards. Same
     * rules as onboarding's, optional for the same reason as the coach fields
     * above: an older client that omits them must preserve what is stored, not
     * blank a goal it never knew about.
     *
     * The zone decides which calendar day the whole app calls "today", so it is
     * validated by construction rather than against a fixed list — see
     * `src/lib/profile/timezone.ts`.
     */
    primaryGoal: primaryGoalSchema.optional(),
    trainingExperience: trainingExperienceSchema.optional(),
    timezone: timezoneSchema.optional(),
    heightCm: heightCmSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const message = scheduleIssue(value);
    if (message) ctx.addIssue({ code: "custom", path: ["workoutsPerWeek"], message });
  });

export type PreferencesInput = z.input<typeof preferencesSchema>;
export type Preferences = z.infer<typeof preferencesSchema>;
