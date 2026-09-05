/*
 * Tests for the policies module — helper constants and functions for progression policies.
 */

import { describe, expect, it } from "vitest";

import {
  DELOAD_AFTER,
  DELOAD_FACTOR,
  DEFAULT_SEC_INCREMENT,
  MAX_BW_SETS,
  POLICIES,
  POLICIES_FOR,
  POLICY_DESC,
  POLICY_NAME,
  defaultIncrement,
  modeOf,
  policyFor,
  repStep,
  type Policy,
} from "@/domain/progression/policies";

describe("constants", () => {
  it("lists all available policies", () => {
    expect(POLICIES).toEqual(["off", "linear", "greyskull", "double", "time"]);
  });

  it("carries display copy for every policy", () => {
    // The copy itself is free to change; every policy having some is not.
    POLICIES.forEach((policy) => {
      expect(POLICY_NAME[policy]).toBeTruthy();
      expect(POLICY_DESC[policy]).toBeTruthy();
    });
  });

  it("specifies which policies work with which modes", () => {
    expect(POLICIES_FOR.reps).toContain("linear");
    expect(POLICIES_FOR.reps).toContain("greyskull");
    expect(POLICIES_FOR.reps).toContain("double");
    expect(POLICIES_FOR.reps).not.toContain("time");
    expect(POLICIES_FOR.time).toContain("time");
    expect(POLICIES_FOR.time).not.toContain("linear");
    expect(POLICIES_FOR.cardio).toEqual(["off"]);
  });

  it("defines deload thresholds per policy", () => {
    expect(DELOAD_AFTER.linear).toBe(3);
    expect(DELOAD_AFTER.greyskull).toBe(1);
    expect(DELOAD_AFTER.double).toBe(3);
    expect(DELOAD_AFTER.time).toBe(3);
  });

  it("defines the deload intensity as 90% retention", () => {
    expect(DELOAD_FACTOR).toBe(0.9);
  });

  it("defines default time increment", () => {
    expect(DEFAULT_SEC_INCREMENT).toBe(5);
  });

  it("defines max practical bodyweight sets", () => {
    expect(MAX_BW_SETS).toBe(6);
  });
});

describe("modeOf", () => {
  it("reads the mode directly when specified", () => {
    expect(modeOf({ mode: "reps" })).toBe("reps");
    expect(modeOf({ mode: "time" })).toBe("time");
    expect(modeOf({ mode: "cardio" })).toBe("cardio");
  });

  it("defaults to reps when mode is missing", () => {
    expect(modeOf({})).toBe("reps");
    expect(modeOf(null)).toBe("reps");
    expect(modeOf(undefined)).toBe("reps");
  });

  it("defaults to reps when mode is not recognized", () => {
    // The implementation checks for specific values ('reps', 'time', 'cardio')
    // So a mode property with any other value defaults to reps
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const unrecognized: any = { mode: "unknown" };
    expect(modeOf(unrecognized)).toBe("reps");
  });

  it("defaults to reps when mode is null or undefined explicitly", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(modeOf({ mode: null } as any)).toBe("reps");
    expect(modeOf({ mode: undefined })).toBe("reps");
  });
});

describe("repStep", () => {
  it("returns 1 for bilateral work", () => {
    expect(repStep({})).toBe(1);
    expect(repStep({ perSide: false })).toBe(1);
    expect(repStep(null)).toBe(1);
  });

  it("returns 2 for unilateral work that steps by pairs", () => {
    expect(repStep({ perSide: true })).toBe(2);
  });

  it("keeps unilateral totals even so each side gets equal reps", () => {
    // If we have 16 reps total and perSide is true, the next should be 18
    // (9 on each side), not 17
    expect(repStep({ perSide: true })).toBe(2);
  });
});

describe("defaultIncrement", () => {
  describe("kilogram increments", () => {
    it("gives upper-body lifts a 2.5 kg step", () => {
      expect(defaultIncrement("kg", true)).toBe(2.5);
    });

    it("gives lower-body lifts a 5 kg step", () => {
      expect(defaultIncrement("kg", false)).toBe(5);
    });

    it("defaults to upper-body (smaller step) when isUpper is unspecified", () => {
      expect(defaultIncrement("kg")).toBe(2.5);
      expect(defaultIncrement("kg", undefined)).toBe(2.5);
    });
  });

  describe("pound increments", () => {
    it("gives upper-body lifts a 5 lb step", () => {
      expect(defaultIncrement("lb", true)).toBe(5);
    });

    it("gives lower-body lifts a 10 lb step", () => {
      expect(defaultIncrement("lb", false)).toBe(10);
    });

    it("defaults to upper-body when isUpper is unspecified", () => {
      expect(defaultIncrement("lb")).toBe(5);
    });
  });

  it("scales properly between metric and imperial", () => {
    const kgUpper = defaultIncrement("kg", true);
    const kgLower = defaultIncrement("kg", false);
    const lbUpper = defaultIncrement("lb", true);
    const lbLower = defaultIncrement("lb", false);

    // Roughly 1 lb ≈ 0.45 kg, so ratio should be close
    expect(lbUpper / kgUpper).toBeCloseTo(2, 0.1);
    expect(lbLower / kgLower).toBeCloseTo(2, 0.1);
  });
});

describe("policyFor", () => {
  it("defaults to linear for reps work", () => {
    expect(policyFor({}, null, "reps")).toBe("linear");
    expect(policyFor(null, null, "reps")).toBe("linear");
  });

  it("defaults to off for time and cardio work", () => {
    expect(policyFor({}, null, "time")).toBe("off");
    expect(policyFor({}, null, "cardio")).toBe("off");
  });

  it("lets the exercise policy override the cycle policy", () => {
    expect(policyFor({ policy: "double" }, "linear", "reps")).toBe("double");
    expect(policyFor({ policy: "greyskull" }, "linear", "reps")).toBe("greyskull");
  });

  it("lets the cycle policy override the mode default", () => {
    expect(policyFor({}, "double", "reps")).toBe("double");
    expect(policyFor({ mode: "time" }, "linear", "time")).toBe("off"); // but rejects invalid
  });

  it("rejects a policy that makes no sense for the mode", () => {
    expect(policyFor({ policy: "linear" }, null, "time")).toBe("off");
    expect(policyFor({ policy: "greyskull" }, null, "cardio")).toBe("off");
    expect(policyFor({ policy: "double" }, null, "time")).toBe("off");
  });

  it("silently rejects an invalid policy by falling back to off", () => {
    // An invalid policy is not in the allowed list, so always rejected to "off"
    expect(policyFor({ policy: "invalid" as Policy }, null, "reps")).toBe("off");
    expect(policyFor({ policy: "invalid" as Policy }, null, "time")).toBe("off");
  });

  it("infers mode from config when mode parameter is missing", () => {
    expect(policyFor({ mode: "time" }, null)).toBe("off");
    expect(policyFor({ mode: "reps" }, null)).toBe("linear");
  });
});
