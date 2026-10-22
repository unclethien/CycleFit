import { restSecondsFor, type RestPreference } from "@/domain/planning/rest-preference";
import type {
  NOVELTY_PREFERENCES,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";

/**
 * What a person reads for each stored preference value.
 *
 * The enums are wire values (`imperial`, `beginner`); nothing a user sees
 * should be one. Onboarding and Settings render the same choices, so the words
 * live here once rather than drifting between two forms. Where the choice
 * shapes the programme, a one-line description says how.
 */

export type ChoiceLabel = { label: string; description: string };

export const UNIT_SYSTEM_LABELS: Record<(typeof UNIT_SYSTEMS)[number], string> = {
  imperial: "Pounds (lb)",
  metric: "Kilograms (kg)",
};

export const TRAINING_EXPERIENCE_LABELS: Record<
  (typeof TRAINING_EXPERIENCES)[number],
  ChoiceLabel
> = {
  beginner: {
    label: "New to lifting",
    description: "Under a year of consistent training.",
  },
  intermediate: {
    label: "A few years in",
    description: "Comfortable with the main lifts; progress has slowed.",
  },
  advanced: {
    label: "Experienced",
    description: "Many years; small, hard-won gains.",
  },
};

export const NOVELTY_PREFERENCE_LABELS: Record<
  (typeof NOVELTY_PREFERENCES)[number],
  ChoiceLabel
> = {
  consistent: {
    label: "Same lifts, keep going",
    description: "Repeat the core movements cycle after cycle.",
  },
  balanced: {
    label: "Mostly the same, a little new",
    description: "Core lifts stay; accessories rotate.",
  },
  fresh: {
    label: "Change things up",
    description: "New variations most cycles.",
  },
  experimental: {
    label: "Surprise me",
    description: "Try unfamiliar movements when they fit.",
  },
};

/**
 * The three rest choices, each with its seconds so they can be compared without
 * opening anything. The seconds after a main lift depend on experience, so the
 * words are written for the level the lifter has just chosen.
 */
export function restPreferenceLabel(
  preference: RestPreference,
  experience: (typeof TRAINING_EXPERIENCES)[number],
): ChoiceLabel {
  const main = restSecondsFor(preference, experience, "main");
  const accessory = restSecondsFor(preference, experience, "accessory");

  return {
    short: {
      label: "Short rests",
      description: `${String(main)} seconds between sets. Quick sessions.`,
    },
    standard: {
      label: "Standard rests",
      description: `${String(main)} seconds after your main lifts, ${String(accessory)} on the rest.`,
    },
    long: {
      label: "Long rests",
      description: `${String(main)} seconds after your main lifts, ${String(accessory)} on the rest. For heavy sets.`,
    },
  }[preference];
}
