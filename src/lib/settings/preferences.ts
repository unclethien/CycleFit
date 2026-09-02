import { z } from "zod";

import {
  EFFORT_SCALES,
  equipmentSlugsSchema,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";

/**
 * Settings input — one schema for the RHF form and the Route Handler
 * (docs/FRONTEND_DATA_ARCHITECTURE.md §6), browser-safe like the onboarding
 * schema it borrows its enums from.
 *
 * These are the logger's preferences: what the offline snapshot's `preferences`
 * key carries (OFFLINE_SYNC.md §2) plus the equipment set. Settings is online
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

export const preferencesSchema = z.object({
  unitSystem: z.enum(UNIT_SYSTEMS, { error: "Pick a unit system." }),

  effortScale: z.enum(EFFORT_SCALES, { error: "Pick how you rate effort." }),

  restTimerDefaultSeconds: z
    .int({ error: "Rest is a whole number of seconds." })
    .min(MIN_REST_SECONDS, "Rest needs at least a second.")
    .max(MAX_REST_SECONDS, "Rest can be at most an hour."),

  wakeLockEnabled: z.boolean(),

  equipmentSlugs: equipmentSlugsSchema,
});

export type PreferencesInput = z.input<typeof preferencesSchema>;
export type Preferences = z.infer<typeof preferencesSchema>;
