import { describe, expect, it } from "vitest";

import {
  HOLD_EXERCISE_NAMES,
  isHoldExercise,
} from "@/server/imports/exercise-database/hold-exercises";
import { slugify } from "@/server/imports/exercise-database/normalize";
import {
  holdMigrationSlugs as migratedSlugs,
  holdMigrationStatement as statement,
  holdMigrationUndoSlugs as headerSlugs,
} from "../support/hold-exercises-migration";

/**
 * The reviewed list of catalog holds, and its tie to migration 0037.
 *
 * The import reads the list; the migration carries its own copy of the slugs,
 * because a migration that has run must never change. The tie is a subset
 * check, so the list can grow later (with a new data migration) without
 * editing 0037.
 */

describe("HOLD_EXERCISE_NAMES", () => {
  it("holds the 46 reviewed names once each and cannot be changed at run time", () => {
    expect(HOLD_EXERCISE_NAMES).toHaveLength(46);
    expect(new Set(HOLD_EXERCISE_NAMES).size).toBe(46);
    expect(new Set(HOLD_EXERCISE_NAMES.map(slugify)).size).toBe(46);
    expect(Object.isFrozen(HOLD_EXERCISE_NAMES)).toBe(true);
  });

  it("includes the loaded planks, whose bell is logged as added weight", () => {
    expect(HOLD_EXERCISE_NAMES).toEqual(
      expect.arrayContaining([
        "Single Arm Kettlebell Copenhagen Plank",
        "Single Arm Kettlebell Bent Knee Copenhagen Plank",
        "Single Arm Kettlebell Bottoms Up Copenhagen Plank",
        "Single Arm Kettlebell Bottoms Up Bent Knee Copenhagen Plank",
        "Single Arm Dumbbell Copenhagen Plank",
        "Single Arm Dumbbell Bent Knee Copenhagen Plank",
        "Single Arm Dumbbell Side Plank",
      ]),
    );
  });

  it("leaves out the moving exercises that are tagged or named like holds", () => {
    // Real v2.9 names, several of them tagged "Isometric Hold" by the workbook.
    for (const name of [
      "Bodyweight Hollow Body Rock",
      "Bodyweight Dragon Flag",
      "Bodyweight Straddle Planche Push Up",
      "Bodyweight Knee Hover Quadruped Fire Hydrant",
      "Bodyweight Glute Bridge Isometric with Alternating Single Leg Extension",
      "Bodyweight Standing Walkout Plank",
      "Bodyweight Forearm Plank Alternating Knee to Elbow",
      "Bodyweight Side Plank Reach Through",
      "Bodyweight Pike Press Handstand",
      "Stability Ball Prone Cobra",
    ]) {
      expect(isHoldExercise(name)).toBe(false);
    }
  });
});

describe("isHoldExercise", () => {
  it("matches a listed name exactly", () => {
    expect(isHoldExercise("Bodyweight Forearm Plank")).toBe(true);
    expect(isHoldExercise("Ring Side Plank")).toBe(true);
  });

  it("trims the cell the way the importer does", () => {
    expect(isHoldExercise("  Bodyweight Forearm Plank ")).toBe(true);
  });

  it("refuses a near miss, another casing, a blank and a missing cell", () => {
    expect(isHoldExercise("Bodyweight Forearm Planks")).toBe(false);
    expect(isHoldExercise("Bodyweight Forearm Plank Hold")).toBe(false);
    expect(isHoldExercise("bodyweight forearm plank")).toBe(false);
    expect(isHoldExercise("   ")).toBe(false);
    expect(isHoldExercise(null)).toBe(false);
  });
});

describe("migration 0037", () => {
  it("moves only slugs of listed names", () => {
    const listed = new Set(HOLD_EXERCISE_NAMES.map(slugify));

    expect(migratedSlugs).toHaveLength(46);
    expect(new Set(migratedSlugs).size).toBe(migratedSlugs.length);
    for (const slug of migratedSlugs) expect(listed).toContain(slug);
  });

  it("names every moved slug once in the undo lists, 20 bodyweight and 26 strength", () => {
    const bodyweight = headerSlugs("bodyweight");
    const strength = headerSlugs("strength");

    expect(bodyweight).toHaveLength(20);
    expect(strength).toHaveLength(26);
    expect([...bodyweight, ...strength].sort()).toEqual([...migratedSlugs].sort());
  });

  it("touches only built-in, unassisted rows still logged in reps", () => {
    expect(statement).toMatch(/SET "modality" = 'isometric'/);
    expect(statement).toMatch(/"created_by" IS NULL/);
    expect(statement).toMatch(/"assisted" = false/);
    expect(statement).toMatch(/"modality" IN \('bodyweight', 'strength'\)/);
    expect(statement).not.toMatch(/"name"/);
  });
});
