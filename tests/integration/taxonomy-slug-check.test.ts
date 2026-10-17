import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pool } from "@/server/db/client";
import { exerciseListParamsSchema } from "@/lib/exercises/list-params";
import { countKnownSlugs } from "@/server/repositories/taxonomy";
import { searchExercises } from "@/server/services/exercise-search";
import {
  EQUIPMENT_ITEMS,
  MOVEMENT_PATTERNS,
  MUSCLE_GROUPS,
  expectedActiveCount,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/** A viewer with no private exercises: only the shared catalog is visible. */
const VIEWER = "019e0000-0000-7000-8000-00000000c0de";

/**
 * `countKnownSlugs` and the service that calls it, against a real database.
 *
 * This exists because it did not, and the gap shipped a defect: the function
 * was mocked in the only test covering `searchExercises`, so nothing ever ran
 * its SQL. It rendered `= any(($1))` with a single slug bound as a bare string,
 * which Postgres rejects as a malformed array literal — meaning every muscle,
 * equipment and movement-pattern filter on `/api/exercises` answered 500. The
 * repository's own filters were fine and well tested; only the service's
 * pre-check was broken, and only an end-to-end request went through both.
 *
 * A mocked collaborator proves the caller's logic and nothing about the
 * collaborator. Where the collaborator IS the SQL, that is most of the risk.
 */

const MUSCLE = MUSCLE_GROUPS[0];
const SPECIFIC = MUSCLE_GROUPS[0].child;
const KIT = EQUIPMENT_ITEMS[0];
const PATTERN = MOVEMENT_PATTERNS[0];

beforeAll(async () => {
  await resetCatalog();
  await seedCatalog();
});

afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("countKnownSlugs", () => {
  it("counts a single slug — the shape that used to fail", () => {
    // One element is the case that produced `any(($1))`. Two or more rendered a
    // row constructor instead, which is wrong in a different way, so the count
    // below is not a smaller version of the same assertion.
    return expect(countKnownSlugs("muscles", [MUSCLE.slug])).resolves.toBe(1);
  });

  it("counts several slugs across each taxonomy", async () => {
    await expect(
      countKnownSlugs("muscles", [MUSCLE.slug, SPECIFIC.slug]),
    ).resolves.toBe(2);
    await expect(countKnownSlugs("equipment", [KIT.slug])).resolves.toBe(1);
    await expect(countKnownSlugs("movementPatterns", [PATTERN.slug])).resolves.toBe(1);
  });

  it("reports fewer than asked when one slug does not exist", async () => {
    await expect(
      countKnownSlugs("muscles", [MUSCLE.slug, "not-a-muscle"]),
    ).resolves.toBe(1);
    await expect(countKnownSlugs("muscles", ["not-a-muscle"])).resolves.toBe(0);
  });

  it("asks nothing of the database for an empty selection", () => {
    return expect(countKnownSlugs("muscles", [])).resolves.toBe(0);
  });
});

describe("searchExercises with a real taxonomy pre-check", () => {
  it("returns the filtered page for a single muscle slug", async () => {
    const params = exerciseListParamsSchema.parse({ muscle: [MUSCLE.slug] });

    const result = await searchExercises(params, VIEWER);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Computed from the fixture spec rather than hard-coded, so a broken query
    // cannot be "fixed" by editing the expected number.
    expect(result.result.totalCount).toBe(
      expectedActiveCount((spec) => spec.groupSlug === MUSCLE.slug),
    );
    expect(result.result.rows.length).toBeGreaterThan(0);
  });

  it("returns the filtered page for equipment and movement pattern too", async () => {
    const byEquipment = await searchExercises(
      exerciseListParamsSchema.parse({ equipment: [KIT.slug] }),
      VIEWER,
    );
    expect(byEquipment.ok).toBe(true);
    if (byEquipment.ok) {
      expect(byEquipment.result.totalCount).toBe(
        expectedActiveCount((spec) => spec.equipmentSlug === KIT.slug),
      );
    }

    const byPattern = await searchExercises(
      exerciseListParamsSchema.parse({ movementPattern: [PATTERN.slug] }),
      VIEWER,
    );
    expect(byPattern.ok).toBe(true);
    if (byPattern.ok) {
      expect(byPattern.result.totalCount).toBe(
        expectedActiveCount((spec) => spec.patternSlug === PATTERN.slug),
      );
    }
  });

  it("still rejects a slug that does not exist", async () => {
    const result = await searchExercises(
      exerciseListParamsSchema.parse({ muscle: ["not-a-muscle"] }),
      VIEWER,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("unknown_filter");
  });
});
