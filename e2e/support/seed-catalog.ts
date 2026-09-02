import { uuidv7 } from "uuidv7";
import type { Pool } from "pg";

/**
 * A small, deterministic exercise catalog for the browse and filter journeys
 * (PRODUCT_SPEC.md §27 journeys 4 and 5).
 *
 * `cyclefit_e2e` holds no catalog of its own: the identity reset deliberately
 * leaves exercise data alone, and nothing has ever put any there. Without this
 * the library journeys would assert against an empty screen and pass for the
 * wrong reason.
 *
 * Raw SQL through the `pg` driver rather than the Drizzle fixture in
 * tests/fixtures, for the same reason `reset-database.ts` does: this runs in
 * Playwright's `globalSetup`, outside the app, where importing a server module
 * would pull in `src/server/env.ts` and fail on an environment that only exists
 * for the web server the suite is about to start.
 *
 * Deliberately larger than one page (`DEFAULT_PAGE_SIZE` is 25) so paging is a
 * real operation, and deliberately unbalanced across facets so a filter that
 * silently did nothing would still change the count.
 *
 * Every id is supplied explicitly: `primaryKeyId()` generates uuidv7 in
 * application code via Drizzle's `$defaultFn`, and the column has no database
 * default at all — an INSERT that leaves it out fails on the not-null
 * constraint rather than being filled in.
 */

const SOURCE_NAME = "E2E Fixture Catalog";

const MUSCLES = [
  { slug: "chest", name: "Chest" },
  { slug: "quadriceps", name: "Quadriceps" },
] as const;

const EQUIPMENT = [
  { slug: "barbell", name: "Barbell", category: "commercial-gym" },
  { slug: "bodyweight", name: "Bodyweight", category: "bodyweight" },
] as const;

/**
 * 30 rows: 18 chest/barbell/strength, 12 quadriceps/bodyweight/bodyweight.
 * Both counts are above and below one page, so "filtered" and "unfiltered" can
 * never be confused with "one page" and "two pages".
 */
export const E2E_CATALOG_SIZE = 30;
const CHEST_COUNT = 18;

export type E2ESeedSummary = { total: number; chest: number; quadriceps: number };

export const E2E_SEED_SUMMARY: E2ESeedSummary = {
  total: E2E_CATALOG_SIZE,
  chest: CHEST_COUNT,
  quadriceps: E2E_CATALOG_SIZE - CHEST_COUNT,
};

function spec(index: number) {
  const isChest = index < CHEST_COUNT;
  const padded = String(index).padStart(2, "0");

  return {
    // Zero-padded so the server's alphabetical sort is also the numeric one,
    // which lets a journey assert the first row by name.
    name: isChest ? `Bench Variation ${padded}` : `Air Squat Variation ${padded}`,
    slug: isChest ? `bench-variation-${padded}` : `air-squat-variation-${padded}`,
    modality: isChest ? "strength" : "bodyweight",
    difficulty: isChest ? "intermediate" : "beginner",
    bodyRegion: isChest ? "Upper Body" : "Lower Body",
    muscle: isChest ? MUSCLES[0] : MUSCLES[1],
    equipment: isChest ? EQUIPMENT[0] : EQUIPMENT[1],
  };
}

/**
 * Replaces whatever catalog is there with this one.
 *
 * DELETE rather than TRUNCATE, for the reason spelled out in
 * `reset-database.ts` and docs/BACKUP_RESTORE.md: `exercises.created_by`
 * references `users`, and TRUNCATE ... CASCADE would follow that edge in the
 * wrong direction. Child tables first so a future foreign key shows up here as
 * a failing delete instead of silently leaving rows behind.
 */
export async function seedCatalog(pool: Pool): Promise<void> {
  for (const table of [
    "exercise_embeddings",
    "exercise_variants",
    "exercise_media",
    "exercise_aliases",
    "exercise_planes",
    "exercise_movement_patterns",
    "exercise_equipment",
    "exercise_muscles",
    "exercises",
    "muscles",
    "equipment",
    "movement_patterns",
    "exercise_sources",
  ]) {
    await pool.query(`delete from ${table}`);
  }

  const sourceId = uuidv7();
  await pool.query(
    `insert into exercise_sources (id, name, kind, version, license, attribution, url)
     values ($1, $2, 'dataset', '1.0', 'Fixture licence', 'Fixture attribution', 'https://example.test/fixture')`,
    [sourceId, SOURCE_NAME],
  );

  const muscleIds = new Map<string, string>();
  for (const muscle of MUSCLES) {
    const id = uuidv7();
    await pool.query(
      `insert into muscles (id, name, slug, region) values ($1, $2, $3, $4)`,
      [id, muscle.name, muscle.slug, muscle.name],
    );
    muscleIds.set(muscle.slug, id);
  }

  const equipmentIds = new Map<string, string>();
  for (const item of EQUIPMENT) {
    const id = uuidv7();
    await pool.query(
      `insert into equipment (id, name, slug, category) values ($1, $2, $3, $4)`,
      [id, item.name, item.slug, item.category],
    );
    equipmentIds.set(item.slug, id);
  }

  for (let index = 0; index < E2E_CATALOG_SIZE; index += 1) {
    const row = spec(index);

    const exerciseId = uuidv7();

    await pool.query(
      `insert into exercises
         (id, name, slug, modality, difficulty, mechanics, laterality, category,
          body_region, active, source_id, external_source_id, source_version,
          license, attribution)
       values ($1, $2, $3, $4, $5, 'compound', 'bilateral', 'Bodybuilding', $6, true,
               $7, $3, '1.0', 'Fixture licence', 'Fixture attribution')`,
      [
        exerciseId,
        row.name,
        row.slug,
        row.modality,
        row.difficulty,
        row.bodyRegion,
        sourceId,
      ],
    );

    await pool.query(
      `insert into exercise_muscles (exercise_id, muscle_id, role) values ($1, $2, 'primary')`,
      [exerciseId, muscleIds.get(row.muscle.slug)],
    );

    await pool.query(
      `insert into exercise_equipment (exercise_id, equipment_id, role, quantity)
       values ($1, $2, 'primary', 1)`,
      [exerciseId, equipmentIds.get(row.equipment.slug)],
    );
  }
}
