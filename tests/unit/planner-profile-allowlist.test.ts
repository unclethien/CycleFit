import { describe, expect, it } from "vitest";

import {
  PLANNER_PROFILE_FIELDS,
  toPlannerProfile,
  type BodyweightLog,
  type PlannerProfileColumns,
  type PlannerRestriction,
} from "@/domain/planning/contract";

/**
 * The planner sees the allowlist and nothing else (docs/AI_SAFETY.md
 * "Privacy").
 *
 * The row below deliberately carries fields no planner has any business
 * receiving — an email address, a bodyweight, a session token — because the
 * failure this guards against is not a wrong value but a wrong shape: someone
 * replacing the longhand construction with a spread. A test that fed a clean
 * row would pass either way and prove nothing.
 */

const COLUMNS: PlannerProfileColumns = {
  goal: "Build strength",
  experience: "beginner",
  availableDays: [1, 3, 5],
  workoutsPerWeek: 2,
  maxWorkoutMinutes: 60,
  includeCardio: true,
  restPreference: "long",
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  heightCm: 178,
};

const RESTRICTIONS: PlannerRestriction[] = [
  { description: "No overhead pressing", movementPatternSlug: "vertical-push" },
];

const HISTORY: BodyweightLog[] = [
  { measuredOn: "2026-09-17", weightKg: 80.1 },
  { measuredOn: "2026-09-16", weightKg: 80.4 },
];

/** The stored row as it really is: the allowlist plus everything else. */
const ROW_WITH_PRIVATE_FIELDS = {
  ...COLUMNS,
  email: "lifter@example.test",
  bodyweightKg: 82.4,
  sessionToken: "not-a-real-token",
  timezone: "Europe/Berlin",
  onboardedAt: new Date("2026-09-01T00:00:00Z"),
} as PlannerProfileColumns;

describe("toPlannerProfile", () => {
  it("names every field the planner may be shown, and only those", () => {
    expect([...PLANNER_PROFILE_FIELDS].sort()).toEqual(
      [
        "goal",
        "experience",
        "availableDays",
        "workoutsPerWeek",
        "maxWorkoutMinutes",
        "includeCardio",
        "restPreference",
        "effortScale",
        "noveltyPreference",
        "unitSystem",
        "restrictions",
        "heightCm",
        "bodyweightHistory",
      ].sort(),
    );
  });

  it.each([null, undefined])(
    "assembles legacy count %j as an explicit null",
    (workoutsPerWeek) => {
      expect(toPlannerProfile({ ...COLUMNS, workoutsPerWeek }, RESTRICTIONS)).toEqual({
        ...COLUMNS,
        workoutsPerWeek: null,
        restrictions: RESTRICTIONS,
        bodyweightHistory: [],
      });
    },
  );

  it("assembles an absent rest preference as the standard rest", () => {
    const withoutRest: PlannerProfileColumns = { ...COLUMNS };
    delete withoutRest.restPreference;

    expect(toPlannerProfile(withoutRest, RESTRICTIONS)?.restPreference).toBe(
      "standard",
    );
    expect(toPlannerProfile(COLUMNS, RESTRICTIONS)?.restPreference).toBe("long");
  });

  it("returns exactly the allowlisted fields", () => {
    const profile = toPlannerProfile(ROW_WITH_PRIVATE_FIELDS, RESTRICTIONS);

    expect(profile).not.toBeNull();
    expect(Object.keys(profile ?? {}).sort()).toEqual(
      [...PLANNER_PROFILE_FIELDS].sort(),
    );
  });

  it("carries no field the row happened to hold", () => {
    const profile = toPlannerProfile(ROW_WITH_PRIVATE_FIELDS, RESTRICTIONS);
    const serialized = JSON.stringify(profile);

    for (const secret of ["lifter@example.test", "82.4", "not-a-real-token"]) {
      expect(serialized).not.toContain(secret);
    }
    // The timezone decides which day the cycle starts on and is used by the
    // caller; it is not something the model is told.
    expect(serialized).not.toContain("Europe/Berlin");
  });

  it("passes the answers and the restrictions through unchanged", () => {
    const profile = toPlannerProfile(COLUMNS, RESTRICTIONS);

    expect(profile).toEqual({
      ...COLUMNS,
      restrictions: RESTRICTIONS,
      bodyweightHistory: [],
    });
  });

  it("copies the weigh-ins it is handed, in the order it is handed them", () => {
    const profile = toPlannerProfile(COLUMNS, RESTRICTIONS, HISTORY);

    expect(profile?.bodyweightHistory).toEqual(HISTORY);
    expect(profile?.heightCm).toBe(178);
  });

  it("does not shorten the history; the repository decides how many days travel", () => {
    const nine: BodyweightLog[] = Array.from({ length: 9 }, (_, index) => ({
      measuredOn: `2026-09-${String(17 - index).padStart(2, "0")}`,
      weightKg: 80 + index / 10,
    }));

    expect(toPlannerProfile(COLUMNS, RESTRICTIONS, nine)?.bodyweightHistory).toEqual(
      nine,
    );
  });

  it("reads no weight off the row, only off its own argument", () => {
    const profile = toPlannerProfile(ROW_WITH_PRIVATE_FIELDS, RESTRICTIONS);

    expect(profile?.bodyweightHistory).toEqual([]);
  });

  it("refuses a profile whose onboarding answers are missing", () => {
    for (const missing of [
      { goal: null },
      { experience: null },
      { availableDays: null },
      { maxWorkoutMinutes: null },
    ] as Partial<PlannerProfileColumns>[]) {
      expect(toPlannerProfile({ ...COLUMNS, ...missing }, [])).toBeNull();
    }
  });
});
