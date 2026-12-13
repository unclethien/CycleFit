import { describe, expect, it } from "vitest";

import {
  aboutYouSummary,
  equipmentSummary,
  yourWeekSummary,
} from "@/features/onboarding/setup-summary";

describe("setup summary", () => {
  it("reads measurements back in the units the step was answered in", () => {
    expect(
      aboutYouSummary({
        unitSystem: "metric",
        heightCm: 178,
        bodyweightKg: 80,
        trainingExperience: "beginner",
        primaryGoal: "  Run a 5k  ",
      }),
    ).toBe("178 cm · 80 kg · New to lifting · Run a 5k");
    expect(
      aboutYouSummary({ unitSystem: "imperial", heightCm: 178, bodyweightKg: 80 }),
    ).toBe("5 ft 10 in · 176.35 lb");
  });

  it("leaves unanswered parts out and reports bodyweight only when no equipment is chosen", () => {
    expect(aboutYouSummary({ unitSystem: "metric", primaryGoal: "" })).toBe("");
    expect(equipmentSummary({})).toBe("Bodyweight only · no restrictions");
  });

  it("names the days in week order, whatever order they were picked in", () => {
    expect(
      yourWeekSummary({
        // An answer an older session stored: it is never read back to the lifter.
        effortScale: "rpe",
        availableDays: [5, 1, 3, 1],
        workoutsPerWeek: 2,
        maxWorkoutMinutes: 45,
      }),
    ).toBe("Mon Wed Fri · 2 a week · 45 min");
    expect(yourWeekSummary({ workoutsPerWeek: null })).toBe("every available day");
  });

  it("reads the rest back after the cardio, in the words of the choice", () => {
    expect(
      yourWeekSummary({
        availableDays: [1],
        workoutsPerWeek: 1,
        maxWorkoutMinutes: 90,
        includeCardio: true,
        restPreference: "short",
      }),
    ).toBe("Mon · 1 a week · 90 min · 30 min cardio · short rests");
    expect(yourWeekSummary({ workoutsPerWeek: null, restPreference: "long" })).toBe(
      "every available day · long rests",
    );
  });

  it("shows movement patterns under Kept out of your plans and free text under Notes", () => {
    expect(
      equipmentSummary({
        equipmentSlugs: ["barbell"],
        restrictions: [{ description: "no overhead" }, { description: " " }],
      }),
    ).toBe("1 item · Notes: no overhead");

    expect(
      equipmentSummary({
        equipmentSlugs: ["barbell", "dumbbell"],
        restrictions: [
          {
            description: "No overhead pressing",
            movementPatternSlug: "vertical-push",
          },
          { description: "Left wrist feels tight" },
        ],
      }),
    ).toBe(
      "2 items · Kept out of your plans: Overhead pressing · Notes: Left wrist feels tight",
    );
  });

  it("uses singular forms for counts of one", () => {
    expect(
      equipmentSummary({
        equipmentSlugs: ["barbell"],
        restrictions: [
          {
            description: "No overhead pressing",
            movementPatternSlug: "vertical-push",
          },
        ],
      }),
    ).toBe("1 item · Kept out of your plans: Overhead pressing");

    expect(
      yourWeekSummary({
        availableDays: [2],
        workoutsPerWeek: 1,
        maxWorkoutMinutes: 60,
      }),
    ).toBe("Tue · 1 a week · 60 min");
  });

  it("deduplicates days even with duplicates in input", () => {
    expect(
      yourWeekSummary({
        availableDays: [5, 1, 3, 1, 5],
        workoutsPerWeek: 2,
        maxWorkoutMinutes: 45,
      }),
    ).toBe("Mon Wed Fri · 2 a week · 45 min");
  });

  it("reports Bodyweight only when zero items or only bodyweight is selected", () => {
    expect(
      equipmentSummary({
        equipmentSlugs: [],
        restrictions: [],
      }),
    ).toBe("Bodyweight only · no restrictions");
    expect(
      equipmentSummary({
        equipmentSlugs: ["bodyweight"],
        restrictions: [],
      }),
    ).toBe("Bodyweight only · no restrictions");
  });

  it("adds the cardio block only when it was asked for and the session has room", () => {
    const week: Parameters<typeof yourWeekSummary>[0] = {
      availableDays: [1, 4],
      workoutsPerWeek: null,
    };

    expect(
      yourWeekSummary({ ...week, maxWorkoutMinutes: 75, includeCardio: true }),
    ).toBe("Mon Thu · every available day · 75 min · 30 min cardio");
    expect(
      yourWeekSummary({ ...week, maxWorkoutMinutes: 90, includeCardio: false }),
    ).toBe("Mon Thu · every available day · 90 min");
    expect(yourWeekSummary({ ...week, maxWorkoutMinutes: 90 })).toBe(
      "Mon Thu · every available day · 90 min",
    );
    // A kept answer under a session too short for it is not read back.
    expect(
      yourWeekSummary({ ...week, maxWorkoutMinutes: 70, includeCardio: true }),
    ).toBe("Mon Thu · every available day · 70 min");
    expect(yourWeekSummary({ ...week, includeCardio: true })).toBe(
      "Mon Thu · every available day",
    );
  });
});
