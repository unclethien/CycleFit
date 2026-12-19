import { describe, expect, it } from "vitest";

import {
  holdMigrationSlugs as migratedSlugs,
  holdMigrationStatement as statement,
  holdMigrationUndoSlugs as headerSlugs,
} from "../support/hold-exercises-migration";

/**
 * Migration 0037, which moved 46 catalog holds to isometric.
 *
 * A migration that has run must never change, so these checks hold the file to
 * what it said when it shipped: the slugs it moves, the undo lists in its
 * header, and the rows its statement may touch. The openGym import reads holds
 * from the bundle's own flag, so nothing else reads this list any more.
 */

describe("migration 0037", () => {
  it("moves 46 distinct slugs", () => {
    expect(migratedSlugs).toHaveLength(46);
    expect(new Set(migratedSlugs).size).toBe(migratedSlugs.length);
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
