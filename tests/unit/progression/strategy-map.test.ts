import { describe, expect, it } from "vitest";

import { PROGRESSION_STRATEGIES } from "@/lib/cycles/plan-input";
import { POLICIES } from "@/domain/progression/policies";
import {
  LOADED_REPS_STRATEGIES,
  STRATEGY_POLICIES,
  mapStrategy,
  modalityCarriesLoadedReps,
  needsLoadedReps,
  strategyAllowsModality,
} from "@/domain/progression/strategy-map";

describe("strategy → policy mapping", () => {
  it("maps every planned-exercise strategy to a real policy", () => {
    for (const strategy of PROGRESSION_STRATEGIES) {
      const mapping = mapStrategy(strategy);
      expect(POLICIES).toContain(mapping.policy);
      expect(mapping).toEqual(STRATEGY_POLICIES[strategy]);
    }
    // And nothing else: a mapping for a strategy the enum no longer has would
    // be dead code the test above could never reach.
    expect(Object.keys(STRATEGY_POLICIES).sort()).toEqual(
      [...PROGRESSION_STRATEGIES].sort(),
    );
  });

  it("keeps the plan's hands off manual exercises", () => {
    expect(mapStrategy("manual")).toEqual({ policy: "off", repsOnly: false });
  });

  it("moves reps but never load for repetition progression", () => {
    expect(mapStrategy("repetition_progression")).toEqual({
      policy: "double",
      repsOnly: true,
    });
  });

  it("lets bodyweight work take the engine's own bodyweight path", () => {
    // No flag: a session with no external load is read as bodyweight by the
    // engine itself, and one with a belt on progresses by load.
    expect(mapStrategy("bodyweight_progression")).toEqual({
      policy: "double",
      repsOnly: false,
    });
  });

  it("treats AMRAP-based work as Greyskull", () => {
    expect(mapStrategy("amrap_based").policy).toBe("greyskull");
  });

  it("gives each percentage and wave strategy its own policy", () => {
    expect(mapStrategy("percentage_based")).toEqual({
      policy: "percentage",
      repsOnly: false,
    });
    expect(mapStrategy("training_max")).toEqual({ policy: "tm", repsOnly: false });
    expect(mapStrategy("volume_progression")).toEqual({
      policy: "volume",
      repsOnly: false,
    });
    expect(mapStrategy("wave_531")).toEqual({ policy: "wave", repsOnly: false });
  });

  it("reads a strategy this build does not know as no progression", () => {
    expect(mapStrategy("moon_phase_progression")).toEqual(STRATEGY_POLICIES.manual);
    // Inherited object members are strings too, and not policies.
    expect(mapStrategy("constructor")).toEqual(STRATEGY_POLICIES.manual);
    expect(mapStrategy("__proto__")).toEqual(STRATEGY_POLICIES.manual);
    expect(mapStrategy(null)).toEqual(STRATEGY_POLICIES.manual);
    expect(mapStrategy(undefined)).toEqual(STRATEGY_POLICIES.manual);
  });
});

describe("which exercises may carry a percentage strategy", () => {
  it("names the four that need a loaded reps exercise", () => {
    expect([...LOADED_REPS_STRATEGIES]).toEqual([
      "percentage_based",
      "training_max",
      "volume_progression",
      "wave_531",
    ]);
    for (const strategy of LOADED_REPS_STRATEGIES) {
      expect(needsLoadedReps(strategy)).toBe(true);
    }
  });

  it("allows them only where a set carries both a load and reps", () => {
    for (const strategy of LOADED_REPS_STRATEGIES) {
      expect(strategyAllowsModality(strategy, "strength")).toBe(true);
      for (const modality of [
        "bodyweight",
        "timed",
        "isometric",
        "distance",
        "cardio",
      ]) {
        expect(strategyAllowsModality(strategy, modality)).toBe(false);
      }
    }
  });

  it("answers for a modality on its own, which is what the builder asks", () => {
    // The builder offers or withholds the four as a group, before any of them
    // is picked, so it needs the question asked of the exercise alone.
    expect(modalityCarriesLoadedReps("strength")).toBe(true);
    for (const modality of ["bodyweight", "isometric", "timed", "distance", "cardio"]) {
      expect(modalityCarriesLoadedReps(modality)).toBe(false);
    }
  });

  it("refuses the four on an assisted exercise, whatever its modality", () => {
    // A set of an assisted exercise records assistance and no load, so there is
    // no weight for a share of a maximum to be taken of.
    for (const strategy of LOADED_REPS_STRATEGIES) {
      expect(strategyAllowsModality(strategy, "strength", true)).toBe(false);
      expect(strategyAllowsModality(strategy, "bodyweight", true)).toBe(false);
      expect(strategyAllowsModality(strategy, "strength", false)).toBe(true);
    }
    expect(modalityCarriesLoadedReps("strength", true)).toBe(false);
    expect(modalityCarriesLoadedReps("strength", false)).toBe(true);
    for (const strategy of PROGRESSION_STRATEGIES) {
      if (needsLoadedReps(strategy)) continue;
      expect(strategyAllowsModality(strategy, "strength", true)).toBe(true);
    }
  });

  it("leaves every other strategy free of the restriction", () => {
    for (const strategy of PROGRESSION_STRATEGIES) {
      if (needsLoadedReps(strategy)) continue;
      expect(strategyAllowsModality(strategy, "cardio")).toBe(true);
      expect(strategyAllowsModality(strategy, "timed")).toBe(true);
    }
    // Including a value this build has never heard of, which already reads as
    // no progression at all.
    expect(strategyAllowsModality("moon_phase_progression", "cardio")).toBe(true);
  });
});
