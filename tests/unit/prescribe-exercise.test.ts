import { describe, expect, it } from "vitest";

import type { PlannerProfile } from "@/domain/planning/contract";
import { planExercise, type SlotKind } from "@/domain/planning/prescribe-exercise";
import { REST_PREFERENCES } from "@/domain/planning/rest-preference";

import { planCandidate } from "../fixtures/plan-candidate";

const PRESS = planCandidate("Barbell Bench Press", "horizontal-push");

function profile(overrides: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    goal: "Build strength",
    experience: "intermediate",
    availableDays: [1, 3, 5],
    maxWorkoutMinutes: 60,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
    ...overrides,
  };
}

const plan = (kind: SlotKind, overrides: Partial<PlannerProfile> = {}) => {
  const planned = planExercise(PRESS, profile(overrides), kind);
  if (!planned) throw new Error("the fixture exercise could not be planned");
  return planned;
};

describe("the rest a planned exercise carries", () => {
  it("is the standard rest when the profile never chose one", () => {
    expect(plan("main").restSeconds).toBe(90);
    expect(plan("main", { experience: "advanced" }).restSeconds).toBe(120);
    expect(plan("accessory").restSeconds).toBe(60);
  });

  it("follows the chosen preset for an opening lift and an accessory", () => {
    expect(plan("main", { restPreference: "short" }).restSeconds).toBe(30);
    expect(plan("accessory", { restPreference: "short" }).restSeconds).toBe(30);
    expect(plan("main", { restPreference: "long" }).restSeconds).toBe(150);
    expect(
      plan("main", { restPreference: "long", experience: "advanced" }).restSeconds,
    ).toBe(180);
    expect(plan("accessory", { restPreference: "long" }).restSeconds).toBe(90);
  });

  it("leaves a member of a superset or circuit at zero, whatever the preset", () => {
    for (const restPreference of REST_PREFERENCES) {
      expect(plan("superset", { restPreference }).restSeconds).toBe(0);
      expect(plan("circuit", { restPreference }).restSeconds).toBe(0);
    }
  });

  it("changes nothing but the rest between presets", () => {
    for (const kind of ["main", "accessory", "superset", "circuit"] as const) {
      const bare = (restPreference: PlannerProfile["restPreference"]) => ({
        ...plan(kind, { restPreference }),
        restSeconds: 0,
      });
      expect(bare("short")).toEqual(bare("standard"));
      expect(bare("long")).toEqual(bare("standard"));
    }
  });

  it("treats an absent preference exactly as standard", () => {
    for (const kind of ["main", "accessory", "superset", "circuit"] as const) {
      expect(plan(kind)).toEqual(plan(kind, { restPreference: "standard" }));
    }
  });
});
