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

  it("leaves unanswered parts out rather than printing blanks", () => {
    expect(aboutYouSummary({ unitSystem: "metric", primaryGoal: "" })).toBe("");
    expect(equipmentSummary({})).toBe("0 items · no restrictions");
  });

  it("names the days in week order, whatever order they were picked in", () => {
    expect(
      yourWeekSummary({
        effortScale: "rpe",
        availableDays: [5, 1, 3, 1],
        workoutsPerWeek: 2,
        maxWorkoutMinutes: 45,
      }),
    ).toBe("RPE · Mon Wed Fri · 2 a week · 45 min");
    expect(yourWeekSummary({ workoutsPerWeek: null })).toBe("every available day");
  });

  it("counts only restrictions that say something", () => {
    expect(
      equipmentSummary({
        equipmentSlugs: ["barbell"],
        restrictions: [{ description: "no overhead" }, { description: " " }],
      }),
    ).toBe("1 item · 1 restriction");
  });

  it("uses singular forms for counts of one", () => {
    expect(
      equipmentSummary({
        equipmentSlugs: ["barbell"],
        restrictions: [{ description: "no overhead" }],
      }),
    ).toBe("1 item · 1 restriction");

    expect(
      yourWeekSummary({
        effortScale: "rir",
        availableDays: [2],
        workoutsPerWeek: 1,
        maxWorkoutMinutes: 60,
      }),
    ).toBe("RIR · Tue · 1 a week · 60 min");
  });

  it("deduplicates days even with duplicates in input", () => {
    expect(
      yourWeekSummary({
        effortScale: "rpe",
        availableDays: [5, 1, 3, 1, 5],
        workoutsPerWeek: 2,
        maxWorkoutMinutes: 45,
      }),
    ).toBe("RPE · Mon Wed Fri · 2 a week · 45 min");
  });

  it("leaves equipment blank for zero items", () => {
    expect(
      equipmentSummary({
        equipmentSlugs: [],
        restrictions: [],
      }),
    ).toBe("0 items · no restrictions");
  });
});
