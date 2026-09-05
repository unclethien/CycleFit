import { describe, expect, it } from "vitest";

import {
  EXERCISE_GROUP_KINDS,
  TRAINING_CYCLE_SOURCES,
  TRAINING_CYCLE_STATUSES,
} from "@/lib/cycles/plan-input";
import {
  EXERCISE_GROUP_KIND_LABELS,
  TRAINING_CYCLE_SOURCE_LABELS,
  TRAINING_CYCLE_STATUS_LABELS,
} from "@/lib/cycles/labels";
import {
  EFFORT_SCALE_LABELS,
  NOVELTY_PREFERENCE_LABELS,
  TRAINING_EXPERIENCE_LABELS,
  UNIT_SYSTEM_LABELS,
} from "@/lib/onboarding/labels";
import {
  EFFORT_SCALES,
  NOVELTY_PREFERENCES,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";

/**
 * Every enum a user reads has a label, and nothing but a label.
 *
 * The `Record` types already refuse a missing key at compile time; this pins
 * the other direction — a label for a value the tuple no longer has — and that
 * no label is blank or merely the raw value dressed up.
 */

const MAPS: [string, readonly string[], Record<string, unknown>][] = [
  ["unit systems", UNIT_SYSTEMS, UNIT_SYSTEM_LABELS],
  ["effort scales", EFFORT_SCALES, EFFORT_SCALE_LABELS],
  ["training experience", TRAINING_EXPERIENCES, TRAINING_EXPERIENCE_LABELS],
  ["variety", NOVELTY_PREFERENCES, NOVELTY_PREFERENCE_LABELS],
  ["group kinds", EXERCISE_GROUP_KINDS, EXERCISE_GROUP_KIND_LABELS],
  ["cycle statuses", TRAINING_CYCLE_STATUSES, TRAINING_CYCLE_STATUS_LABELS],
  ["cycle sources", TRAINING_CYCLE_SOURCES, TRAINING_CYCLE_SOURCE_LABELS],
];

describe("label maps", () => {
  it.each(MAPS)("%s: keys are exactly the enum tuple", (_name, tuple, labels) => {
    expect(Object.keys(labels).sort()).toEqual([...tuple].sort());
  });

  it("never shows a cycle's source as the enum value", () => {
    for (const [value, label] of Object.entries(TRAINING_CYCLE_SOURCE_LABELS)) {
      // Manual is deliberately unlabelled: the user wrote that plan.
      if (label === null) continue;

      expect(label.trim().length, value).toBeGreaterThan(0);
      expect(label.toLowerCase()).not.toBe(value);
    }
  });

  it("gives every choice a non-empty label and description", () => {
    for (const map of [TRAINING_EXPERIENCE_LABELS, NOVELTY_PREFERENCE_LABELS]) {
      for (const [value, choice] of Object.entries(map)) {
        expect(choice.label.trim().length, value).toBeGreaterThan(0);
        expect(choice.description.trim().length, value).toBeGreaterThan(0);
        // The wire value is never the thing shown.
        expect(choice.label.toLowerCase()).not.toBe(value);
      }
    }
  });
});
