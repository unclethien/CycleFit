import type { EFFORT_SCALES, UNIT_SYSTEMS } from "@/lib/onboarding/profile";

/**
 * What a person reads for each stored preference value.
 *
 * The enums are wire values (`imperial`, `rir`); nothing a user sees should be
 * one. Onboarding and Settings render the same choices, so the words live here
 * once rather than drifting between two forms.
 */

export const UNIT_SYSTEM_LABELS: Record<(typeof UNIT_SYSTEMS)[number], string> = {
  imperial: "Pounds (lb)",
  metric: "Kilograms (kg)",
};

export const EFFORT_SCALE_LABELS: Record<(typeof EFFORT_SCALES)[number], string> = {
  rir: "RIR — reps left in the tank",
  rpe: "RPE — rating of perceived exertion",
};
