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
import { requestedWorkouts } from "@/lib/onboarding/training-schedule";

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
  heightCm: 178,
  bodyweightKg: 82.5,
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
    expect(parsed.workoutsPerWeek).toBeUndefined();
  });

  it("accepts an answer that omits the effort scale and still validates one sent", () => {
    // No screen asks for it; an older client may still send it.
    const { effortScale: _scale, ...without } = VALID;

    expect(onboardingSchema.parse(without).effortScale).toBeUndefined();
    expect(onboardingSchema.parse(VALID).effortScale).toBe("rir");
    expect(onboardingSchema.safeParse({ ...VALID, effortScale: "vibes" }).success).toBe(
      false,
    );
  });

  it("requires both measurements, so an answer without them cannot be saved", () => {
    const { heightCm: _height, bodyweightKg: _weight, ...without } = VALID;

    expect(onboardingSchema.safeParse(without).success).toBe(false);
    expect(onboardingSchema.safeParse({ ...without, heightCm: 178 }).success).toBe(
      false,
    );
    expect(onboardingSchema.safeParse({ ...without, bodyweightKg: 82.5 }).success).toBe(
      false,
    );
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

describe("onboarding timezone", () => {
  it("keeps the field optional, so a client that sends none keeps the default", () => {
    // Registration wrote `DEFAULT_TIMEZONE`; a form that cannot read the device
    // zone must still be able to onboard.
    expect(onboardingSchema.parse(VALID).timezone).toBeUndefined();
  });

  it("carries the device's zone when the form sends one", () => {
    expect(
      onboardingSchema.parse({ ...VALID, timezone: "  Asia/Tokyo  " }).timezone,
    ).toBe("Asia/Tokyo");
  });

  it("refuses a zone the planner could not do date math with", () => {
    expect(
      onboardingSchema.safeParse({ ...VALID, timezone: "Mars/Olympus_Mons" }).success,
    ).toBe(false);
    expect(onboardingSchema.safeParse({ ...VALID, timezone: "" }).success).toBe(false);
    expect(onboardingSchema.safeParse({ ...VALID, timezone: null }).success).toBe(
      false,
    );
  });
});

describe("onboarding training schedule", () => {
  it("normalizes availability before comparing the requested count", () => {
    const parsed = onboardingSchema.parse({
      ...VALID,
      availableDays: [5, 1, 3, 1, 5],
      workoutsPerWeek: 2,
    });
    expect(parsed.availableDays).toEqual([1, 3, 5]);
    expect(parsed.workoutsPerWeek).toBe(2);
    const invalid = onboardingSchema.safeParse({
      ...VALID,
      availableDays: [1, 3, 1, 3],
      workoutsPerWeek: 3,
    });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["workoutsPerWeek"] }),
        ]),
      );
    }
  });

  it.each([[], [1], [1, 1], [1, 2.5], [1, 7], [-1, 3]])(
    "rejects invalid or fewer than two distinct weekdays: %j",
    (...availableDays) => {
      expect(onboardingSchema.safeParse({ ...VALID, availableDays }).success).toBe(
        false,
      );
    },
  );

  it.each([2, 3, 4, 5, 6, 7])(
    "accepts %i workouts within availability",
    (workoutsPerWeek) => {
      expect(
        onboardingSchema.parse({
          ...VALID,
          availableDays: [0, 1, 2, 3, 4, 5, 6],
          workoutsPerWeek,
        }).workoutsPerWeek,
      ).toBe(workoutsPerWeek);
    },
  );

  it.each([0, 1, 8, -2, 2.5, "3", NaN, Infinity])(
    "rejects an invalid workout count %j",
    (workoutsPerWeek) => {
      expect(onboardingSchema.safeParse({ ...VALID, workoutsPerWeek }).success).toBe(
        false,
      );
    },
  );

  it.each([null, undefined])(
    "retains legacy resolution for count %j",
    (workoutsPerWeek) => {
      const parsed = onboardingSchema.parse({
        ...VALID,
        availableDays: [5, 1, 5, 3],
        workoutsPerWeek,
      });
      expect(parsed.workoutsPerWeek).toBe(workoutsPerWeek);
      expect(requestedWorkouts(parsed)).toBe(3);
    },
  );
});
