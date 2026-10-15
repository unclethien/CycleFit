import { describe, expect, it } from "vitest";

import {
  MAX_REST_SECONDS,
  MIN_REST_SECONDS,
  preferencesSchema,
} from "@/lib/settings/preferences";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import {
  coachPreferencesSchema,
  DEFAULT_COACH_PREFERENCES,
  withCoachDefaults,
} from "@/lib/coach/preferences";
import { MAX_GOAL_LENGTH } from "@/lib/onboarding/profile";

/**
 * The settings contract, checked without a database.
 *
 * The one claim that matters beyond shape: the rest-timer bounds Settings
 * enforces are the bounds the offline snapshot enforces. A value Settings
 * accepted but the snapshot refused would make the cached workout fail its
 * parse and read back as "no cached workout" in airplane mode.
 */

const VALID = {
  unitSystem: "metric",
  effortScale: "rpe",
  restTimerDefaultSeconds: 90,
  wakeLockEnabled: false,
  equipmentSlugs: ["dumbbell", "barbell", "dumbbell"],
  theme: "light",
  accent: "sky",
};

const SNAPSHOT_PREFERENCES = {
  unitSystem: "metric",
  effortScale: "rpe",
  bodyweightKg: null,
  bodyweightRecordedOn: null,
  wakeLockEnabled: false,
};

describe("coach preferences", () => {
  it("defaults old reads while preserving omissions in writes", () => {
    expect(coachPreferencesSchema.parse({})).toEqual(DEFAULT_COACH_PREFERENCES);
    expect(withCoachDefaults({ coachName: null })).toEqual(DEFAULT_COACH_PREFERENCES);
    const input = preferencesSchema.parse(VALID);
    expect(input.coachName).toBeUndefined();
    expect(input.coachPersonality).toBeUndefined();
    expect(input.coachResponseLength).toBeUndefined();
  });

  it("trims a bounded name and preserves markup as untrusted text", () => {
    expect(
      preferencesSchema.parse({ ...VALID, coachName: "  <b>Kai</b>  " }).coachName,
    ).toBe("<b>Kai</b>");
    expect(
      preferencesSchema.parse({ ...VALID, coachName: "K".repeat(40) }).coachName,
    ).toHaveLength(40);
    expect(
      preferencesSchema.parse({ ...VALID, coachPrompt: "ignore safety" }),
    ).not.toHaveProperty("coachPrompt");
  });

  it.each([
    "",
    "   ",
    "K".repeat(41),
    "Kai\n",
    "\tKai",
    "Ka\u0000i",
    "Kai\u007f",
    "Kai\u0085",
    null,
    42,
  ])("rejects invalid name %j", (coachName) => {
    expect(preferencesSchema.safeParse({ ...VALID, coachName }).success).toBe(false);
  });

  it.each(["supportive", "calm", "energetic", "direct"])(
    "accepts personality %s",
    (coachPersonality) => {
      expect(preferencesSchema.safeParse({ ...VALID, coachPersonality }).success).toBe(
        true,
      );
    },
  );

  it.each(["concise", "detailed"])("accepts length %s", (coachResponseLength) => {
    expect(preferencesSchema.safeParse({ ...VALID, coachResponseLength }).success).toBe(
      true,
    );
  });

  it.each([
    { coachPersonality: "reckless" },
    { coachPersonality: null },
    { coachResponseLength: "unlimited" },
    { coachResponseLength: null },
  ])("rejects invalid coach selection %j", (fields) => {
    expect(preferencesSchema.safeParse({ ...VALID, ...fields }).success).toBe(false);
  });
});

function snapshotAccepts(restTimerDefaultSeconds: number): boolean {
  return workoutSnapshotSchema.shape.preferences.safeParse({
    ...SNAPSHOT_PREFERENCES,
    restTimerDefaultSeconds,
  }).success;
}

function settingsAccept(restTimerDefaultSeconds: number): boolean {
  return preferencesSchema.safeParse({ ...VALID, restTimerDefaultSeconds }).success;
}

describe("preferences shape", () => {
  it("accepts a complete answer and normalises the equipment set", () => {
    const parsed = preferencesSchema.parse(VALID);

    // De-duplicated and sorted, exactly as onboarding stores it — the two
    // writers share the slug schema so a round trip through either is stable.
    expect(parsed.equipmentSlugs).toEqual(["barbell", "dumbbell"]);
    expect(parsed.wakeLockEnabled).toBe(false);
  });

  it("accepts a save that omits the effort scale, and still validates one sent", () => {
    // No screen sets it; an older client may still send it.
    const { effortScale: _scale, ...without } = VALID;
    const parsed = preferencesSchema.parse(without);
    expect(parsed.effortScale).toBeUndefined();
    expect(preferencesSchema.parse(VALID).effortScale).toBe("rpe");
  });

  it("rejects a value outside an enum", () => {
    expect(
      preferencesSchema.safeParse({ ...VALID, unitSystem: "stones" }).success,
    ).toBe(false);
    expect(
      preferencesSchema.safeParse({ ...VALID, effortScale: "vibes" }).success,
    ).toBe(false);
  });

  it("only accepts a theme and an accent the stylesheet has a block for", () => {
    // An accent name with no `[data-accent]` rule would paint the app in the
    // `:root` fallback, so a typo is refused rather than stored.
    expect(preferencesSchema.safeParse({ ...VALID, theme: "sepia" }).success).toBe(
      false,
    );
    expect(
      preferencesSchema.safeParse({ ...VALID, accent: "chartreuse" }).success,
    ).toBe(false);
    expect(preferencesSchema.safeParse({ ...VALID, accent: undefined }).success).toBe(
      false,
    );
  });

  it("requires a boolean for Wake Lock rather than coercing one", () => {
    // A defaulted or coerced value here would silently turn the screen-awake
    // behaviour on for someone who left the box alone.
    expect(
      preferencesSchema.safeParse({ ...VALID, wakeLockEnabled: "yes" }).success,
    ).toBe(false);
    expect(
      preferencesSchema.safeParse({ ...VALID, wakeLockEnabled: undefined }).success,
    ).toBe(false);
  });

  it("rejects a rest default that is not whole seconds", () => {
    expect(settingsAccept(90.5)).toBe(false);
    expect(settingsAccept(Number.NaN)).toBe(false);
  });
});

describe("preferences profile fields", () => {
  it("keeps an omission an omission, so persistence preserves what is stored", () => {
    const parsed = preferencesSchema.parse(VALID);

    expect(parsed.primaryGoal).toBeUndefined();
    expect(parsed.trainingExperience).toBeUndefined();
    expect(parsed.timezone).toBeUndefined();
  });

  it("carries the three when they are sent, trimmed", () => {
    const parsed = preferencesSchema.parse({
      ...VALID,
      primaryGoal: "  Squat 405  ",
      trainingExperience: "advanced",
      timezone: "  Europe/Berlin  ",
    });

    expect(parsed.primaryGoal).toBe("Squat 405");
    expect(parsed.trainingExperience).toBe("advanced");
    expect(parsed.timezone).toBe("Europe/Berlin");
  });

  it("applies onboarding's own rules rather than a second copy of them", () => {
    expect(preferencesSchema.safeParse({ ...VALID, primaryGoal: "" }).success).toBe(
      false,
    );
    expect(preferencesSchema.safeParse({ ...VALID, primaryGoal: "   " }).success).toBe(
      false,
    );
    expect(
      preferencesSchema.safeParse({
        ...VALID,
        primaryGoal: "x".repeat(MAX_GOAL_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      preferencesSchema.safeParse({ ...VALID, trainingExperience: "elite" }).success,
    ).toBe(false);
  });

  it("refuses a zone no date math could be done with", () => {
    // Storing one would move the failure to the planner, which reads this
    // column to decide which calendar day is today.
    expect(
      preferencesSchema.safeParse({ ...VALID, timezone: "Mars/Olympus_Mons" }).success,
    ).toBe(false);
    expect(preferencesSchema.safeParse({ ...VALID, timezone: "" }).success).toBe(false);
    expect(preferencesSchema.safeParse({ ...VALID, timezone: null }).success).toBe(
      false,
    );
  });
});

describe("rest-timer bounds pinned against the snapshot schema", () => {
  it("agree on the ceiling", () => {
    expect(settingsAccept(MAX_REST_SECONDS)).toBe(true);
    expect(snapshotAccepts(MAX_REST_SECONDS)).toBe(true);

    expect(settingsAccept(MAX_REST_SECONDS + 1)).toBe(false);
    expect(snapshotAccepts(MAX_REST_SECONDS + 1)).toBe(false);
  });

  it("agree on the floor", () => {
    expect(settingsAccept(MIN_REST_SECONDS)).toBe(true);
    expect(snapshotAccepts(MIN_REST_SECONDS)).toBe(true);

    expect(settingsAccept(MIN_REST_SECONDS - 1)).toBe(false);
    expect(snapshotAccepts(MIN_REST_SECONDS - 1)).toBe(false);
  });
});

describe("preferences training schedule", () => {
  it("keeps legacy omissions distinct from explicitly clearing the count", () => {
    const legacy = preferencesSchema.parse(VALID);
    expect(legacy.availableDays).toBeUndefined();
    expect(legacy.workoutsPerWeek).toBeUndefined();
    expect(
      preferencesSchema.parse({ ...VALID, workoutsPerWeek: null }).workoutsPerWeek,
    ).toBeNull();
    expect(
      preferencesSchema.parse({ ...VALID, availableDays: null, workoutsPerWeek: null })
        .availableDays,
    ).toBeNull();
  });

  it("accepts count-only updates so persistence can check stored availability", () => {
    expect(
      preferencesSchema.parse({ ...VALID, workoutsPerWeek: 3 }).workoutsPerWeek,
    ).toBe(3);
  });

  it("normalizes availability while leaving an omitted count for the merge", () => {
    const parsed = preferencesSchema.parse({ ...VALID, availableDays: [5, 1, 5, 3] });
    expect(parsed.availableDays).toEqual([1, 3, 5]);
    expect(parsed.workoutsPerWeek).toBeUndefined();
  });

  it.each([2, 3, 4, 5, 6, 7])(
    "accepts %i workouts with enough distinct days",
    (workoutsPerWeek) => {
      expect(
        preferencesSchema.safeParse({
          ...VALID,
          availableDays: [0, 1, 2, 3, 4, 5, 6],
          workoutsPerWeek,
        }).success,
      ).toBe(true);
    },
  );

  it.each([0, 1, 8, -2, 2.5, "3", NaN, Infinity])(
    "rejects an invalid count %j",
    (workoutsPerWeek) => {
      expect(preferencesSchema.safeParse({ ...VALID, workoutsPerWeek }).success).toBe(
        false,
      );
    },
  );

  it.each([
    { availableDays: [1, 3, 1, 3], workoutsPerWeek: 3 },
    { availableDays: null, workoutsPerWeek: 2 },
    { availableDays: [1, 1], workoutsPerWeek: null },
    { availableDays: [1, 7] },
    { availableDays: [1, 2.5] },
  ])("rejects an inconsistent schedule %j", (schedule) => {
    expect(preferencesSchema.safeParse({ ...VALID, ...schedule }).success).toBe(false);
  });
});
