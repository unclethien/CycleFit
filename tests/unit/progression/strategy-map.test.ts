import { describe, expect, it } from "vitest";

import { PROGRESSION_STRATEGIES } from "@/lib/cycles/plan-input";
import { POLICIES } from "@/domain/progression/policies";
import { STRATEGY_POLICIES, mapStrategy } from "@/domain/progression/strategy-map";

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

  it("reads a strategy this build does not know as no progression", () => {
    expect(mapStrategy("moon_phase_progression")).toEqual(STRATEGY_POLICIES.manual);
    // Inherited object members are strings too, and not policies.
    expect(mapStrategy("constructor")).toEqual(STRATEGY_POLICIES.manual);
    expect(mapStrategy("__proto__")).toEqual(STRATEGY_POLICIES.manual);
    expect(mapStrategy(null)).toEqual(STRATEGY_POLICIES.manual);
    expect(mapStrategy(undefined)).toEqual(STRATEGY_POLICIES.manual);
  });
});
