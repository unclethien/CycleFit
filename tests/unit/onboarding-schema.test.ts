import { describe, expect, it } from "vitest";

import {
  EFFORT_SCALES,
  NOVELTY_PREFERENCES,
  onboardingSchema,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
} from "@/lib/onboarding/profile";
import {
  effortScale,
  noveltyPreference,
  trainingExperience,
  unitSystem,
} from "@/server/db/schema/profile";

/**
 * The onboarding contract, checked without a database.
 *
 * The tuples in the browser-bundled schema module cannot import the Postgres
 * enums — that would drag Drizzle into the client bundle — so nothing but this
 * test stops the two lists drifting apart, and a value the schema accepts but
 * the enum rejects is a 500 on a real save.
 */

const VALID = {
  unitSystem: "imperial",
  effortScale: "rir",
  primaryGoal: "Get stronger",
  trainingExperience: "intermediate",
  availableDays: [1, 3, 5],
  maxWorkoutMinutes: 60,
  equipmentSlugs: [],
};

describe("enum tuples pinned against the Postgres enums", () => {
  it("carries exactly the values each column accepts", () => {
    expect([...UNIT_SYSTEMS]).toEqual([...unitSystem.enumValues]);
    expect([...TRAINING_EXPERIENCES]).toEqual([...trainingExperience.enumValues]);
    expect([...NOVELTY_PREFERENCES]).toEqual([...noveltyPreference.enumValues]);
    expect([...EFFORT_SCALES]).toEqual([...effortScale.enumValues]);
  });
});

describe("onboarding shape", () => {
  it("accepts a complete answer and defaults what was not asked", () => {
    const parsed = onboardingSchema.parse(VALID);

    expect(parsed.noveltyPreference).toBe("balanced");
    expect(parsed.restrictions).toEqual([]);
  });

  it("rejects a value outside an enum", () => {
    expect(onboardingSchema.safeParse({ ...VALID, unitSystem: "stones" }).success).toBe(
      false,
    );
    expect(
      onboardingSchema.safeParse({ ...VALID, trainingExperience: "elite" }).success,
    ).toBe(false);
  });

  it("rejects a day-of-week outside the week", () => {
    expect(
      onboardingSchema.safeParse({ ...VALID, availableDays: [1, 7] }).success,
    ).toBe(false);
    expect(
      onboardingSchema.safeParse({ ...VALID, availableDays: [-1, 3] }).success,
    ).toBe(false);
  });

  it("rejects a restriction with a slug that is not one", () => {
    // The select sends either a real slug or nothing; anything else is a caller
    // that built the payload by hand.
    expect(
      onboardingSchema.safeParse({
        ...VALID,
        restrictions: [
          { description: "No overhead", movementPatternSlug: "Not A Slug" },
        ],
      }).success,
    ).toBe(false);
  });

  it("caps how many restrictions one submission can insert", () => {
    expect(
      onboardingSchema.safeParse({
        ...VALID,
        restrictions: Array.from({ length: 21 }, () => ({ description: "x" })),
      }).success,
    ).toBe(false);
  });
});
