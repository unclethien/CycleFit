import { describe, expect, it } from "vitest";

import { exerciseRoleOf } from "@/domain/review/exercise-role";
import {
  classifyRefresh,
  MIN_SKIPS_FOR_REFRESH,
  TENURE_THRESHOLDS,
  type RefreshEligibilityInput,
} from "@/domain/review/refresh-eligibility";
import { NOVELTY_PREFERENCES } from "@/lib/onboarding/profile";

/**
 * Who may be rotated out of a plan, and who may not.
 *
 * The classifier is the only place that decides it, so this file is where the
 * promises the product makes about novelty are actually kept. Four of them
 * matter more than the rest and are checked against every novelty level rather
 * than one: pain stops a swap however fresh the user asked to be, a compound is
 * never rotated, `consistent` never rotates anything, and a favourite is immune
 * to time alone.
 *
 * The role half is checked against real pattern slugs from the template's own
 * map rather than invented ones, because a role read from a slug the catalog
 * does not have would pass here and classify nothing in production.
 */

/** A stale-looking accessory: every signal below is overridden per test. */
function input(
  overrides: Partial<RefreshEligibilityInput> = {},
): RefreshEligibilityInput {
  return {
    role: "accessory",
    noveltyPreference: "balanced",
    pain: false,
    disliked: false,
    favorite: false,
    tenureCycles: 0,
    skippedSessions: 0,
    plannedSessions: 4,
    ...overrides,
  };
}

/** The levels that rotate anything at all; `consistent` answers before them. */
const ROTATING_LEVELS = NOVELTY_PREFERENCES.filter((level) => level !== "consistent");

describe("the exercise role", () => {
  it("calls a loaded bilateral pattern the plan's spine", () => {
    expect(exerciseRoleOf({ patternSlug: "knee-dominant", modality: "strength" })).toBe(
      "compound",
    );
    expect(exerciseRoleOf({ patternSlug: "hip-hinge", modality: "strength" })).toBe(
      "compound",
    );
    expect(exerciseRoleOf({ patternSlug: "vertical-pull", modality: "strength" })).toBe(
      "compound",
    );
    expect(
      exerciseRoleOf({ patternSlug: "horizontal-push", modality: "strength" }),
    ).toBe("compound");
  });

  it("calls the same pattern an accessory when nothing can be loaded onto it", () => {
    // A push-up is patterned as a horizontal push and is not somebody's bench
    // press: there is no bar to build a cycle around, so it may be rotated.
    expect(
      exerciseRoleOf({ patternSlug: "horizontal-push", modality: "bodyweight" }),
    ).toBe("accessory");
    expect(exerciseRoleOf({ patternSlug: "hip-hinge", modality: "timed" })).toBe(
      "accessory",
    );
  });

  it("calls core, carry, arm and unknown patterns accessories", () => {
    for (const patternSlug of [
      "anti-extension",
      "loaded-carry",
      "elbow-flexion",
      // A pattern the template does not plan around: it never built a day on it.
      "neck-flexion",
    ]) {
      expect(exerciseRoleOf({ patternSlug, modality: "strength" })).toBe("accessory");
    }
  });

  it("calls a row with no pattern on file an accessory", () => {
    expect(exerciseRoleOf({ patternSlug: null, modality: "strength" })).toBe(
      "accessory",
    );
  });
});

describe("the refresh classifier", () => {
  it("blocks on pain at every novelty level, whatever else is true", () => {
    for (const noveltyPreference of NOVELTY_PREFERENCES) {
      expect(
        classifyRefresh(
          input({
            noveltyPreference,
            pain: true,
            disliked: true,
            tenureCycles: 9,
            skippedSessions: 4,
          }),
        ),
      ).toEqual({ verdict: "blocked", reasonCode: "pain_reported" });
    }
  });

  it("keeps every compound at every novelty level", () => {
    for (const noveltyPreference of NOVELTY_PREFERENCES) {
      expect(
        classifyRefresh(
          input({
            role: "compound",
            noveltyPreference,
            disliked: true,
            tenureCycles: 9,
            skippedSessions: 4,
          }),
        ),
      ).toEqual({ verdict: "keep", reasonCode: "compound_preserved" });
    }
  });

  it("keeps everything for a user who asked for the same lifts", () => {
    expect(
      classifyRefresh(
        input({
          noveltyPreference: "consistent",
          disliked: true,
          tenureCycles: 9,
          skippedSessions: 4,
        }),
      ),
    ).toEqual({ verdict: "keep", reasonCode: "novelty_consistent" });
  });

  it("rotates a disliked accessory at every level that rotates anything", () => {
    for (const noveltyPreference of ROTATING_LEVELS) {
      expect(classifyRefresh(input({ noveltyPreference, disliked: true }))).toEqual({
        verdict: "refresh",
        reasonCode: "refresh_due_disliked",
      });
    }
  });

  it("rotates an accessory skipped in half its sessions", () => {
    expect(classifyRefresh(input({ skippedSessions: 2, plannedSessions: 4 }))).toEqual({
      verdict: "refresh",
      reasonCode: "refresh_due_skipped",
    });
  });

  it("reads a couple of skips across a busy fortnight as rushed workouts", () => {
    expect(
      classifyRefresh(
        input({ skippedSessions: MIN_SKIPS_FOR_REFRESH, plannedSessions: 12 }),
      ),
    ).toEqual({ verdict: "keep", reasonCode: "refresh_not_due" });
  });

  it("reads a single skip as a missed session rather than avoidance", () => {
    expect(classifyRefresh(input({ skippedSessions: 1, plannedSessions: 1 }))).toEqual({
      verdict: "keep",
      reasonCode: "refresh_not_due",
    });
  });

  it("rotates on tenure at each level's own threshold and not before", () => {
    for (const noveltyPreference of ROTATING_LEVELS) {
      const dueAt = TENURE_THRESHOLDS[noveltyPreference];

      expect(
        classifyRefresh(input({ noveltyPreference, tenureCycles: dueAt })),
      ).toEqual({ verdict: "refresh", reasonCode: "refresh_due_tenure" });
      expect(
        classifyRefresh(input({ noveltyPreference, tenureCycles: dueAt - 1 })),
      ).toEqual({ verdict: "keep", reasonCode: "refresh_not_due" });
    }
  });

  it("never takes a favourite away for time alone", () => {
    for (const noveltyPreference of ROTATING_LEVELS) {
      expect(
        classifyRefresh(input({ noveltyPreference, favorite: true, tenureCycles: 9 })),
      ).toEqual({ verdict: "keep", reasonCode: "refresh_not_due" });
    }
  });

  it("still rotates a favourite the user has stopped training or dislikes", () => {
    // The star was given once; the skipping is happening now, and the review
    // reports what the user does rather than what they said.
    expect(
      classifyRefresh(
        input({ favorite: true, skippedSessions: 2, plannedSessions: 4 }),
      ),
    ).toEqual({ verdict: "refresh", reasonCode: "refresh_due_skipped" });
    expect(classifyRefresh(input({ favorite: true, disliked: true }))).toEqual({
      verdict: "refresh",
      reasonCode: "refresh_due_disliked",
    });
  });

  it("has a threshold for every level that rotates anything", () => {
    // A novelty level added to onboarding without a threshold here would fall
    // to `undefined` and silently never rotate anything.
    expect(Object.keys(TENURE_THRESHOLDS).sort()).toEqual([...ROTATING_LEVELS].sort());
  });
});
