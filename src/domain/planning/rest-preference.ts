import type { PlannerProfile } from "./contract";

/**
 * How long a lifter rests between sets, as a choice they make once.
 *
 * Three presets rather than a number: the answer shapes every plan the app
 * writes (the template's prescription, the budget fill, the coach's added
 * accessory and the seconds the planner is told to write), and a few named
 * choices are something a person can compare at a glance. `standard` is what the
 * app has always written, so a profile that never chose one plans exactly as it
 * did before.
 *
 * This is the rest written into new plans. It is not the rest timer's default
 * in Settings, which is the fallback when an exercise carries no rest of its own.
 *
 * Imported by the schema file, which Drizzle loads without path aliases, so this
 * module takes only type imports.
 */

export const REST_PREFERENCES = ["short", "standard", "long"] as const;

export type RestPreference = (typeof REST_PREFERENCES)[number];

export const DEFAULT_REST_PREFERENCE: RestPreference = "standard";

/** The three kinds of rest a plan writes. */
export type RestKind = "main" | "accessory" | "group";

type Experience = PlannerProfile["experience"];

/**
 * Seconds per kind. The rest after an opening lift is the one heavier work needs
 * longer, so it is the only one that depends on experience; an accessory and a
 * superset or circuit round rest the same for everyone.
 */
const PRESETS: Readonly<
  Record<
    RestPreference,
    { main: Readonly<Record<Experience, number>>; accessory: number; group: number }
  >
> = {
  short: {
    main: { beginner: 30, intermediate: 30, advanced: 30 },
    accessory: 30,
    group: 30,
  },
  standard: {
    main: { beginner: 90, intermediate: 90, advanced: 120 },
    accessory: 60,
    group: 60,
  },
  long: {
    main: { beginner: 150, intermediate: 150, advanced: 180 },
    accessory: 90,
    group: 90,
  },
};

/** The preference a profile plans with: its own, or the standard one when it has none. */
export function restPreferenceOf(
  profile: Pick<PlannerProfile, "restPreference">,
): RestPreference {
  return profile.restPreference ?? DEFAULT_REST_PREFERENCE;
}

/** The seconds of rest of one kind for a preference and an experience level. */
export function restSecondsFor(
  preference: RestPreference,
  experience: Experience,
  kind: RestKind,
): number {
  const preset = PRESETS[preference];
  return kind === "main" ? preset.main[experience] : preset[kind];
}

/** The seconds of rest of one kind a profile plans with. */
export function profileRestSeconds(
  profile: Pick<PlannerProfile, "restPreference" | "experience">,
  kind: RestKind,
): number {
  return restSecondsFor(restPreferenceOf(profile), profile.experience, kind);
}
