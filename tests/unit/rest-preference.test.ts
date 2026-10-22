import { describe, expect, it } from "vitest";

import {
  REST_PREFERENCES,
  profileRestSeconds,
  restPreferenceOf,
  restSecondsFor,
} from "@/domain/planning/rest-preference";
import { restPreferenceLabel } from "@/lib/onboarding/labels";
import { onboardingSchema } from "@/lib/onboarding/profile";

describe("rest presets", () => {
  it("reproduces the rest every plan wrote before there was a choice, as standard", () => {
    expect(restSecondsFor("standard", "beginner", "main")).toBe(90);
    expect(restSecondsFor("standard", "intermediate", "main")).toBe(90);
    expect(restSecondsFor("standard", "advanced", "main")).toBe(120);
    expect(restSecondsFor("standard", "advanced", "accessory")).toBe(60);
    expect(restSecondsFor("standard", "beginner", "group")).toBe(60);
  });

  it("gives the short preset thirty seconds everywhere", () => {
    for (const experience of ["beginner", "intermediate", "advanced"] as const) {
      for (const kind of ["main", "accessory", "group"] as const) {
        expect(restSecondsFor("short", experience, kind)).toBe(30);
      }
    }
  });

  it("gives the long preset the longer opening-lift rest to an advanced lifter", () => {
    expect(restSecondsFor("long", "beginner", "main")).toBe(150);
    expect(restSecondsFor("long", "advanced", "main")).toBe(180);
    expect(restSecondsFor("long", "advanced", "accessory")).toBe(90);
    expect(restSecondsFor("long", "advanced", "group")).toBe(90);
  });

  it("reads an absent preference as standard", () => {
    expect(restPreferenceOf({})).toBe("standard");
    expect(restPreferenceOf({ restPreference: "long" })).toBe("long");
    expect(profileRestSeconds({ experience: "advanced" }, "main")).toBe(120);
    expect(
      profileRestSeconds({ experience: "advanced", restPreference: "short" }, "main"),
    ).toBe(30);
  });

  it("orders the presets from least rest to most for every kind", () => {
    for (const kind of ["main", "accessory", "group"] as const) {
      const seconds = REST_PREFERENCES.map((preference) =>
        restSecondsFor(preference, "intermediate", kind),
      );
      expect(seconds).toEqual([...seconds].sort((a, b) => a - b));
    }
  });
});

describe("rest choice words", () => {
  it("shows each option's seconds for the level the lifter chose", () => {
    expect(restPreferenceLabel("short", "advanced").description).toContain(
      "30 seconds",
    );
    expect(restPreferenceLabel("standard", "advanced").description).toContain(
      "120 seconds after your main lifts, 60 on the rest",
    );
    expect(restPreferenceLabel("long", "beginner").description).toContain(
      "150 seconds after your main lifts, 90 on the rest",
    );
  });

  it("uses no em dash, which the app's copy never does", () => {
    for (const preference of REST_PREFERENCES) {
      for (const experience of ["beginner", "intermediate", "advanced"] as const) {
        const { label, description } = restPreferenceLabel(preference, experience);
        expect(`${label} ${description}`).not.toContain("—");
      }
    }
  });
});

describe("onboarding input", () => {
  const BASE = {
    unitSystem: "metric",
    primaryGoal: "Squat 405",
    trainingExperience: "beginner",
    heightCm: 178,
    bodyweightKg: 80,
    availableDays: [1, 3, 5],
    workoutsPerWeek: null,
    maxWorkoutMinutes: 90,
    equipmentSlugs: [],
  } as const;

  it("accepts each preset and leaves an absent one absent", () => {
    for (const restPreference of REST_PREFERENCES) {
      expect(onboardingSchema.parse({ ...BASE, restPreference }).restPreference).toBe(
        restPreference,
      );
    }
    expect(onboardingSchema.parse(BASE).restPreference).toBeUndefined();
  });

  it("refuses a rest the planner does not know", () => {
    expect(
      onboardingSchema.safeParse({ ...BASE, restPreference: "never" }).success,
    ).toBe(false);
  });
});
