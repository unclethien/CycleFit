import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  exerciseMedia,
  exercisePlanes,
  exercises,
  exerciseVariants,
} from "@/server/db/schema";
import { findExerciseBySlug } from "@/server/repositories/exercises";
import {
  CATALOG,
  resetCatalog,
  seedCatalog,
  SOURCE_NAME,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";

/** A viewer with no private exercises: only the shared catalog is visible. */
const VIEWER = "019e0000-0000-7000-8000-00000000c0de";

/**
 * The exercise detail query behind `/library/[slug]`.
 *
 * The relations fan out concurrently after the base row resolves, so the
 * things worth pinning are that each one lands on the right exercise, that
 * roles come back in reading order rather than insertion order, and that
 * provenance survives the join — docs/DATA_SOURCES.md makes attribution a
 * per-row obligation, and a detail page that drops it breaks the licence
 * rather than just looking incomplete.
 */

const BASE_INDEX = 0;
const VARIANT_INDEX = 1;
const PROGRESSION_INDEX = 2;

let seeded: SeededCatalog;

beforeAll(async () => {
  await resetCatalog();
  seeded = await seedCatalog();

  const baseId = seeded.idByIndex[BASE_INDEX] as string;

  await db.insert(exercisePlanes).values([
    { exerciseId: baseId, plane: "sagittal", rank: 1 },
    { exerciseId: baseId, plane: "transverse", rank: 2 },
  ]);

  await db.insert(exerciseMedia).values([
    {
      id: uuidv7(),
      exerciseId: baseId,
      kind: "external_demo_url",
      externalUrl: "https://example.test/demo",
      attribution: "Fixture attribution",
      license: "Fixture licence",
      position: 1,
    },
  ]);

  // One link in each direction, so the detail page can show the relationship
  // from whichever side the reader arrived on.
  await db.insert(exerciseVariants).values([
    {
      id: uuidv7(),
      baseExerciseId: baseId,
      variantExerciseId: seeded.idByIndex[VARIANT_INDEX] as string,
      relationship: "variation",
    },
    {
      id: uuidv7(),
      baseExerciseId: seeded.idByIndex[PROGRESSION_INDEX] as string,
      variantExerciseId: baseId,
      relationship: "progression",
    },
  ]);
});

afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

const baseSpec = CATALOG[BASE_INDEX] as (typeof CATALOG)[number];

describe("findExerciseBySlug", () => {
  it("returns null for a slug that does not exist", async () => {
    expect(await findExerciseBySlug("no-such-exercise", VIEWER)).toBeNull();
  });

  it("returns the scalar columns for the requested exercise", async () => {
    const detail = await findExerciseBySlug(baseSpec.slug, VIEWER);

    expect(detail).not.toBeNull();
    expect(detail).toMatchObject({
      slug: baseSpec.slug,
      name: baseSpec.name,
      modality: baseSpec.modality,
      difficulty: baseSpec.difficulty,
      mechanics: baseSpec.mechanics,
      laterality: baseSpec.laterality,
      category: baseSpec.category,
      bodyRegion: baseSpec.bodyRegion,
      active: true,
      custom: false,
    });
  });

  it("returns the steps as stored, and null when the row has none", async () => {
    expect((await findExerciseBySlug(baseSpec.slug, VIEWER))?.instructions).toBeNull();

    const steps = "1. Lie back on the bench.\n2. Press the bar up.";
    await db
      .update(exercises)
      .set({ instructions: steps })
      .where(eq(exercises.slug, baseSpec.slug));
    try {
      expect((await findExerciseBySlug(baseSpec.slug, VIEWER))?.instructions).toBe(
        steps,
      );
    } finally {
      await db
        .update(exercises)
        .set({ instructions: null })
        .where(eq(exercises.slug, baseSpec.slug));
    }
  });

  /**
   * Roles are ordered target → primary → secondary → tertiary, which is how a
   * reader scans them. Insertion order would put them in whatever sequence the
   * importer happened to write.
   */
  it("orders muscles by role rather than by insertion", async () => {
    const detail = await findExerciseBySlug(baseSpec.slug, VIEWER);

    expect(detail?.muscles).toEqual([
      { name: "Chest", slug: "chest", role: "target", region: "Chest" },
      {
        name: "Pectoralis Major",
        slug: "pectoralis-major",
        role: "primary",
        region: "Chest",
      },
    ]);
  });

  it("returns equipment with its role and quantity", async () => {
    const detail = await findExerciseBySlug(baseSpec.slug, VIEWER);

    expect(detail?.equipment).toEqual([
      { name: "Barbell", slug: "barbell", role: "primary", quantity: 1 },
    ]);
  });

  it("returns movement patterns and planes in rank order", async () => {
    const detail = await findExerciseBySlug(baseSpec.slug, VIEWER);

    expect(detail?.movementPatterns).toEqual([
      { name: "Horizontal Push", slug: "horizontal-push", rank: 1 },
    ]);
    expect(detail?.planes).toEqual([
      { plane: "sagittal", rank: 1 },
      { plane: "transverse", rank: 2 },
    ]);
  });

  it("returns aliases and media", async () => {
    const detail = await findExerciseBySlug(baseSpec.slug, VIEWER);

    expect(detail?.aliases).toEqual([baseSpec.alias]);
    expect(detail?.media).toEqual([
      {
        kind: "external_demo_url",
        externalUrl: "https://example.test/demo",
        storagePath: null,
        attribution: "Fixture attribution",
        license: "Fixture licence",
        position: 1,
      },
    ]);
  });

  /**
   * `exercise_variants` stores one directed row per relationship, but a reader
   * on the variant's page needs to see the link back to its base. `inverse`
   * says which way the row is being read.
   */
  it("returns variant links in both directions", async () => {
    const detail = await findExerciseBySlug(baseSpec.slug, VIEWER);

    expect(detail?.variants).toEqual([
      {
        slug: CATALOG[VARIANT_INDEX]?.slug,
        name: CATALOG[VARIANT_INDEX]?.name,
        relationship: "variation",
        inverse: false,
      },
      {
        slug: CATALOG[PROGRESSION_INDEX]?.slug,
        name: CATALOG[PROGRESSION_INDEX]?.name,
        relationship: "progression",
        inverse: true,
      },
    ]);
  });

  it("carries provenance from the source registry", async () => {
    const detail = await findExerciseBySlug(baseSpec.slug, VIEWER);

    expect(detail?.source).toEqual({
      name: SOURCE_NAME,
      url: "https://example.test/fixture",
      version: "1.0",
      license: "Fixture licence",
      attribution: "Fixture attribution",
    });
  });

  it("scopes every relation to the requested exercise", async () => {
    const other = await findExerciseBySlug(
      (CATALOG[VARIANT_INDEX] as (typeof CATALOG)[number]).slug,
      VIEWER,
    );

    // The base row's planes and media must not leak into a sibling.
    expect(other?.planes).toEqual([]);
    expect(other?.media).toEqual([]);
    expect(other?.aliases).toEqual([CATALOG[VARIANT_INDEX]?.alias]);
  });

  it("finds an inactive exercise, so a deactivated row stays reachable", async () => {
    const inactive = CATALOG.find((spec) => !spec.active);
    const detail = await findExerciseBySlug(
      (inactive as (typeof CATALOG)[number]).slug,
      VIEWER,
    );

    expect(detail?.active).toBe(false);
  });
});
