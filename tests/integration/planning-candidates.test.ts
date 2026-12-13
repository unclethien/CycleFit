import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { MAX_CANDIDATES_PER_PATTERN } from "@/domain/planning/candidate-pool";
import { db, pool as dbPool } from "@/server/db/client";
import {
  equipment,
  exerciseEquipment,
  exerciseMovementPatterns,
  exerciseMuscles,
  exercises,
  movementPatterns,
  muscles,
  movementRestrictions,
  userEquipment,
  users,
} from "@/server/db/schema";
import {
  findPlanningCandidates,
  findPlanningCandidatesByIds,
  findRestrictionImpact,
} from "@/server/repositories/planning-candidates";
import {
  CATALOG,
  EQUIPMENT_ITEMS,
  MOVEMENT_PATTERNS,
  resetCatalog,
  seedCatalog,
  type CatalogSpec,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";

/**
 * The read behind the candidate pool.
 *
 * Each case here is one of AI_SAFETY.md's structural gates seen from the
 * database side: an exercise that never enters the pool is one the model is
 * never shown and can never name. The expected sets are computed by filtering
 * `CATALOG` in JavaScript, so every assertion is a cross-check between two
 * independent implementations of the same predicate rather than a number the
 * query could be bent to match.
 */

const BARBELL = EQUIPMENT_ITEMS[0];
const DUMBBELL = EQUIPMENT_ITEMS[1];
const BODYWEIGHT = EQUIPMENT_ITEMS[2];
const PUSH = MOVEMENT_PATTERNS[0];

let catalog: SeededCatalog;
let userId: string;

/** The seeded ids of the active catalog rows a predicate selects. */
function expectedIds(predicate: (spec: CatalogSpec) => boolean): Set<string> {
  return new Set(
    CATALOG.filter((spec) => spec.active && predicate(spec)).map(
      (spec) => catalog.idByIndex[spec.index] as string,
    ),
  );
}

async function equip(...slugs: string[]): Promise<void> {
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);

  for (const slug of slugs) {
    const row = rows.find((candidate) => candidate.slug === slug);
    if (!row) throw new Error(`fixture has no equipment ${slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
}

beforeEach(async () => {
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "planning-candidates-1", displayName: "Planner" });
});

afterAll(async () => {
  await resetCatalog();
  await db.delete(users);
  await dbPool.end();
});

describe("findPlanningCandidates", () => {
  it("falls back to bodyweight exercises when a user owns no equipment", async () => {
    const { candidates, equipmentSlugs } = await findPlanningCandidates(
      userId,
      "advanced",
    );

    const eligible = expectedIds(
      (spec) => spec.equipmentSlug === BODYWEIGHT.slug && spec.difficulty !== "expert",
    );

    expect(equipmentSlugs).toEqual([BODYWEIGHT.slug]);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((row) => row.equipmentSlug === BODYWEIGHT.slug)).toBe(true);
    for (const row of candidates) expect(eligible.has(row.exerciseId)).toBe(true);
  });

  it("offers bodyweight exercises when a user selects bodyweight only", async () => {
    await equip(BODYWEIGHT.slug);

    const { candidates, equipmentSlugs } = await findPlanningCandidates(
      userId,
      "advanced",
    );

    const eligible = expectedIds(
      (spec) => spec.equipmentSlug === BODYWEIGHT.slug && spec.difficulty !== "expert",
    );

    expect(equipmentSlugs).toEqual([BODYWEIGHT.slug]);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((row) => row.equipmentSlug === BODYWEIGHT.slug)).toBe(true);
    for (const row of candidates) expect(eligible.has(row.exerciseId)).toBe(true);
  });

  it("offers only exercises whose primary equipment the user owns", async () => {
    await equip(BARBELL.slug);

    const { candidates, equipmentSlugs } = await findPlanningCandidates(
      userId,
      "advanced",
    );

    // Subset rather than equality: the per-pattern cap may also have removed
    // some of these, and that is a different rule with its own test.
    const eligible = expectedIds(
      (spec) => spec.equipmentSlug === BARBELL.slug && spec.difficulty !== "expert",
    );

    expect(equipmentSlugs).toEqual([BARBELL.slug]);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((row) => row.equipmentSlug === BARBELL.slug)).toBe(true);
    for (const row of candidates) expect(eligible.has(row.exerciseId)).toBe(true);

    // And the equipment the user does not own really is absent, rather than
    // the fixture simply having none of it.
    const unowned = expectedIds((spec) => spec.equipmentSlug === DUMBBELL.slug);
    expect(unowned.size).toBeGreaterThan(0);
    for (const row of candidates) expect(unowned.has(row.exerciseId)).toBe(false);
  });

  it("never offers an inactive exercise", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    const { candidates } = await findPlanningCandidates(userId, "advanced");
    const inactive = CATALOG.filter((spec) => !spec.active).map(
      (spec) => catalog.idByIndex[spec.index] as string,
    );

    expect(inactive.length).toBeGreaterThan(0);
    for (const id of inactive) {
      expect(candidates.map((row) => row.exerciseId)).not.toContain(id);
    }
  });

  it("drops every exercise under a restricted movement pattern", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    const [pattern] = await db
      .select({ id: movementPatterns.id })
      .from(movementPatterns)
      .where(eq(movementPatterns.slug, PUSH.slug));

    await db.insert(movementRestrictions).values({
      id: uuidv7(),
      userId,
      description: "Shoulder impingement — no pressing",
      movementPatternId: pattern?.id ?? null,
      active: true,
    });

    const { candidates, restrictions } = await findPlanningCandidates(
      userId,
      "advanced",
    );

    expect(restrictions).toEqual([
      {
        description: "Shoulder impingement — no pressing",
        movementPatternSlug: PUSH.slug,
      },
    ]);
    expect(candidates.some((row) => row.patternSlug === PUSH.slug)).toBe(false);
    expect(candidates.length).toBeGreaterThan(0);
  });

  it("drops a single restricted exercise and reports its id", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    const banned = CATALOG.find((spec) => spec.active) as CatalogSpec;
    const bannedId = catalog.idByIndex[banned.index] as string;

    await db.insert(movementRestrictions).values({
      id: uuidv7(),
      userId,
      description: "Aggravates an old wrist injury",
      exerciseId: bannedId,
      active: true,
    });

    const { candidates, restrictedExerciseIds } = await findPlanningCandidates(
      userId,
      "advanced",
    );

    expect(restrictedExerciseIds).toEqual([bannedId]);
    expect(candidates.map((row) => row.exerciseId)).not.toContain(bannedId);
  });

  it("ignores a restriction the user has already resolved", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    const healed = CATALOG.find((spec) => spec.active) as CatalogSpec;
    const healedId = catalog.idByIndex[healed.index] as string;

    await db.insert(movementRestrictions).values({
      id: uuidv7(),
      userId,
      description: "Wrist, since recovered",
      exerciseId: healedId,
      active: false,
    });

    const { candidates, restrictions } = await findPlanningCandidates(
      userId,
      "advanced",
    );

    expect(restrictions).toEqual([]);
    expect(candidates.map((row) => row.exerciseId)).toContain(healedId);
  });

  it("holds a beginner to beginner movements", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    const { candidates } = await findPlanningCandidates(userId, "beginner");

    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((row) => row.difficulty === "beginner")).toBe(true);
  });

  it("never offers an expert movement, whatever the experience", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    for (const experience of ["beginner", "intermediate", "advanced"] as const) {
      const { candidates } = await findPlanningCandidates(userId, experience);
      expect(candidates.some((row) => row.difficulty === "expert")).toBe(false);
    }
  });

  it("caps each pattern so the prompt stays readable", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    const { candidates } = await findPlanningCandidates(userId, "advanced");
    const perPattern = new Map<string, number>();

    for (const row of candidates) {
      perPattern.set(row.patternSlug, (perPattern.get(row.patternSlug) ?? 0) + 1);
    }

    expect(perPattern.size).toBeGreaterThan(1);
    for (const count of perPattern.values()) {
      expect(count).toBeLessThanOrEqual(MAX_CANDIDATES_PER_PATTERN);
    }
  });

  it("returns the same pool twice, so a prompt is reproducible", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug);

    const first = await findPlanningCandidates(userId, "advanced");
    const second = await findPlanningCandidates(userId, "advanced");

    expect(first.candidates).toEqual(second.candidates);
  });
});

/**
 * A user's own exercise: written with `primary` muscles only, because the
 * custom-exercise form collects "what this works" and has no `target` level.
 */
async function seedCustomExercise(): Promise<string> {
  const id = uuidv7();
  const [muscle] = await db
    .select({ id: muscles.id })
    .from(muscles)
    .where(eq(muscles.slug, "chest"));
  const [equipmentRow] = await db
    .select({ id: equipment.id })
    .from(equipment)
    .where(eq(equipment.slug, BARBELL.slug));
  const [pattern] = await db
    .select({ id: movementPatterns.id })
    .from(movementPatterns)
    .where(eq(movementPatterns.slug, PUSH.slug));

  await db.insert(exercises).values({
    id,
    name: "My Own Chest Press",
    slug: "my-own-chest-press",
    modality: "strength",
    difficulty: "beginner",
    createdBy: userId,
    sourceId: catalog.sourceId,
  });
  await db
    .insert(exerciseMuscles)
    .values({ exerciseId: id, muscleId: muscle?.id as string, role: "primary" });
  await db.insert(exerciseEquipment).values({
    exerciseId: id,
    equipmentId: equipmentRow?.id as string,
    role: "primary",
    quantity: 1,
  });
  await db.insert(exerciseMovementPatterns).values({
    exerciseId: id,
    movementPatternId: pattern?.id as string,
    rank: 1,
  });

  return id;
}

describe("candidate muscles", () => {
  it("reads a catalog exercise's broad muscle group from the pool read", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    const { candidates } = await findPlanningCandidates(userId, "advanced");
    const specById = new Map(
      CATALOG.map((spec) => [catalog.idByIndex[spec.index] as string, spec]),
    );

    expect(candidates.length).toBeGreaterThan(0);
    for (const row of candidates) {
      // The fixture files each exercise under a `target` group and a `primary`
      // specific muscle; the target group is the one the planner reads.
      expect(row.targetMuscles).toEqual([specById.get(row.exerciseId)?.groupSlug]);
    }
  });

  it("reads the same muscles from the read by id, one candidate per exercise", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug, EQUIPMENT_ITEMS[2].slug);

    const spec = CATALOG.find(
      (candidate) => candidate.active && candidate.equipmentSlug === BARBELL.slug,
    ) as CatalogSpec;
    const id = catalog.idByIndex[spec.index] as string;

    const rows = await findPlanningCandidatesByIds(userId, [id]);

    // Two muscle rows are seeded for the exercise, and the read still returns
    // it once: a join on muscles would have repeated it.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.targetMuscles).toEqual([spec.groupSlug]);
  });

  it("falls back to the primary muscles for a custom exercise", async () => {
    await equip(BARBELL.slug);
    const id = await seedCustomExercise();

    const byId = await findPlanningCandidatesByIds(userId, [id]);
    expect(byId).toHaveLength(1);
    expect(byId[0]?.targetMuscles).toEqual(["chest"]);

    const { candidates } = await findPlanningCandidates(userId, "advanced");
    expect(candidates.find((row) => row.exerciseId === id)?.targetMuscles).toEqual([
      "chest",
    ]);
  });

  it("returns an empty list, not a missing one, for an exercise with no muscles", async () => {
    await equip(BARBELL.slug);
    const id = await seedCustomExercise();
    await db.delete(exerciseMuscles).where(eq(exerciseMuscles.exerciseId, id));

    const [row] = await findPlanningCandidatesByIds(userId, [id]);
    expect(row?.targetMuscles).toEqual([]);
  });
});

describe("findRestrictionImpact", () => {
  it("counts exercises kept out by each restricted pattern and ignores free-text notes", async () => {
    await equip(BARBELL.slug, DUMBBELL.slug);

    const [pattern] = await db
      .select({ id: movementPatterns.id })
      .from(movementPatterns)
      .where(eq(movementPatterns.slug, PUSH.slug));

    await db.insert(movementRestrictions).values([
      {
        id: uuidv7(),
        userId,
        description: "No bench pressing",
        movementPatternId: pattern?.id ?? null,
        active: true,
      },
      {
        id: uuidv7(),
        userId,
        description: "Left wrist feels tender",
        movementPatternId: null,
        active: true,
      },
    ]);

    const expectedExcluded = expectedIds(
      (spec) =>
        (spec.equipmentSlug === BARBELL.slug || spec.equipmentSlug === DUMBBELL.slug) &&
        spec.patternSlug === PUSH.slug &&
        spec.difficulty !== "expert",
    );

    const impact = await findRestrictionImpact(userId, "advanced");

    expect(impact).toHaveLength(1);
    expect(impact[0]?.patternSlug).toBe(PUSH.slug);
    expect(impact[0]?.label).toBe("No bench pressing");
    expect(impact[0]?.excludedCount).toBe(expectedExcluded.size);
    expect(impact[0]?.exampleNames.length).toBeGreaterThan(0);
    expect(impact[0]?.exampleNames.length).toBeLessThanOrEqual(2);
  });

  it("returns nothing when the lifter has only free-text notes", async () => {
    await equip(BARBELL.slug);

    await db.insert(movementRestrictions).values({
      id: uuidv7(),
      userId,
      description: "No jumping",
      movementPatternId: null,
      active: true,
    });

    expect(await findRestrictionImpact(userId, "advanced")).toEqual([]);
  });
});
