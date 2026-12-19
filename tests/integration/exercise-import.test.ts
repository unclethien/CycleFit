import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  equipment,
  exerciseAliases,
  exerciseEquipment,
  exerciseImportRecords,
  exerciseMedia,
  exerciseMovementPatterns,
  exerciseMuscles,
  exercisePlanes,
  exerciseSources,
  exercises,
  externalReferences,
  importRuns,
  movementPatterns,
  muscles,
  users,
} from "@/server/db/schema";
import { HOLD_EXERCISE_NAMES } from "@/server/imports/exercise-database/hold-exercises";
import {
  runImport,
  SOURCE_NAME,
  type ImporterDatabase,
} from "@/server/imports/exercise-database/importer";
import { slugify } from "@/server/imports/exercise-database/normalize";
import {
  AFTER_TERMINATOR_NAME,
  baseRow,
  buildBrokenHeaderWorkbook,
  buildFixtureWorkbook,
  buildLeadingOutOfRangeExtentWorkbook,
  buildOutOfRangeExtentWorkbook,
  buildRevisedFixtureWorkbook,
  buildShortExtentWorkbook,
  buildWorkbook,
  FIXTURE_DATA_ROW_COUNT,
  FIXTURE_EXPECTED,
  FIXTURE_ROW_NUMBERS,
  FIXTURE_SLUGS,
  MAJORITY_GROUP,
  MINORITY_GROUP,
  REVISED_BENCH_PRESS,
  SHARED_MUSCLE,
  writeWorkbookFile,
} from "../fixtures/exercise-workbook";
import {
  holdMigrationSlugs,
  holdMigrationStatement,
  holdMigrationUndoSlugs,
} from "../support/hold-exercises-migration";

/**
 * The import pipeline against a real Postgres.
 *
 * Everything here is a property of the database or of a whole-file run — the
 * transaction boundary, the unique constraints, dry-run parity — so mocking the
 * database would prove nothing about the behaviour that actually matters.
 */

const importerDb = db as unknown as ImporterDatabase;

async function resetKnowledgeBase(): Promise<void> {
  // Explicit order rather than relying on cascade ordering, so a future FK
  // change surfaces as a failing delete instead of silent leftovers.
  await db.delete(exerciseImportRecords);
  await db.delete(importRuns);
  await db.delete(externalReferences);
  await db.delete(exerciseMedia);
  await db.delete(exerciseAliases);
  await db.delete(exercisePlanes);
  await db.delete(exerciseMovementPatterns);
  await db.delete(exerciseEquipment);
  await db.delete(exerciseMuscles);
  await db.delete(exercises);
  await db.delete(muscles);
  await db.delete(equipment);
  await db.delete(movementPatterns);
  await db.delete(exerciseSources);
}

async function countExercises(): Promise<number> {
  return (await db.select({ id: exercises.id }).from(exercises)).length;
}

function fixtureFile(): string {
  return writeWorkbookFile(buildFixtureWorkbook());
}

async function exerciseIdFor(slug: string): Promise<string> {
  const [row] = await db
    .select({ id: exercises.id })
    .from(exercises)
    .where(eq(exercises.slug, slug));

  if (!row) throw new Error(`no exercise with slug ${slug}`);
  return row.id;
}

/** An exercise's current join rows, flattened to comparable strings. */
async function joinRowsFor(exerciseId: string) {
  const muscleRows = await db
    .select({ name: muscles.name, role: exerciseMuscles.role })
    .from(exerciseMuscles)
    .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId))
    .where(eq(exerciseMuscles.exerciseId, exerciseId));

  const equipmentRows = await db
    .select({ name: equipment.name, role: exerciseEquipment.role })
    .from(exerciseEquipment)
    .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId))
    .where(eq(exerciseEquipment.exerciseId, exerciseId));

  const patternRows = await db
    .select({ name: movementPatterns.name })
    .from(exerciseMovementPatterns)
    .innerJoin(
      movementPatterns,
      eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
    )
    .where(eq(exerciseMovementPatterns.exerciseId, exerciseId));

  const planeRows = await db
    .select({ plane: exercisePlanes.plane })
    .from(exercisePlanes)
    .where(eq(exercisePlanes.exerciseId, exerciseId));

  const mediaRows = await db
    .select({ url: exerciseMedia.externalUrl })
    .from(exerciseMedia)
    .where(eq(exerciseMedia.exerciseId, exerciseId));

  return {
    muscles: muscleRows.map((r) => `${r.name}:${r.role}`).sort(),
    equipment: equipmentRows.map((r) => `${r.name}:${r.role}`).sort(),
    patterns: patternRows.map((r) => r.name).sort(),
    planes: planeRows.map((r) => r.plane).sort(),
    mediaUrls: mediaRows.map((r) => r.url).sort(),
  };
}

beforeAll(async () => {
  // Other suites may leave plans referencing the catalog. Clear their owners
  // before the first catalog reset, just as we clear our own fixture users.
  await db.delete(users);
});

beforeEach(async () => {
  await resetKnowledgeBase();
});

afterAll(async () => {
  await resetKnowledgeBase();
  await pool.end();
});

describe("import of a well-formed workbook", () => {
  it("creates one exercise per unique name, skipping duplicates and failing the nameless row", async () => {
    const outcome = await runImport({ db: importerDb, filePath: fixtureFile() });

    expect(outcome.status).toBe("completed");
    expect(outcome.rowsSeen).toBe(FIXTURE_DATA_ROW_COUNT);
    expect(outcome.report.countsByStatus).toEqual({
      created: FIXTURE_EXPECTED.created,
      updated: FIXTURE_EXPECTED.updated,
      skipped_duplicate: FIXTURE_EXPECTED.skippedDuplicate,
      failed: FIXTURE_EXPECTED.failed,
    });

    expect(await countExercises()).toBe(FIXTURE_EXPECTED.created);
  });

  it("stops at the terminator row instead of reading past it", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const rows = await db
      .select({ name: exercises.name })
      .from(exercises)
      .where(eq(exercises.name, AFTER_TERMINATOR_NAME));

    expect(rows).toHaveLength(0);
  });

  it("nulls a bad Mechanics value, warns, and still creates the exercise", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [row] = await db
      .select({ id: exercises.id, mechanics: exercises.mechanics })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.badMechanics));

    expect(row).toBeDefined();
    expect(row?.mechanics).toBeNull();

    const [record] = await db
      .select({ warnings: exerciseImportRecords.warnings })
      .from(exerciseImportRecords)
      .where(eq(exerciseImportRecords.exerciseId, row?.id ?? ""));

    expect(record?.warnings).toEqual([
      expect.objectContaining({ field: "mechanics", value: "Pull" }),
    ]);
  });

  it("turns the Unsorted* sentinel into null rather than a category", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [row] = await db
      .select({ category: exercises.category, forceType: exercises.forceType })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.sentinelRow));

    expect(row?.category).toBeNull();
    expect(row?.forceType).toBeNull();
  });

  it("derives modality from equipment and movement pattern", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const rows = await db
      .select({ slug: exercises.slug, modality: exercises.modality })
      .from(exercises);

    const bySlug = new Map(rows.map((row) => [row.slug, row.modality]));

    expect(bySlug.get(FIXTURE_SLUGS.bodyweightPlank)).toBe("bodyweight");
    expect(bySlug.get(FIXTURE_SLUGS.isometricHold)).toBe("isometric");
    expect(bySlug.get(FIXTURE_SLUGS.benchPress)).toBe("strength");
  });

  it("stores a listed hold as isometric whatever its equipment or tag says", async () => {
    const path = writeWorkbookFile(
      buildWorkbook([
        {
          cells: baseRow("Bodyweight Forearm Plank", {
            primaryEquipment: "Bodyweight",
            secondaryEquipment: "None",
            movementPattern1: "Anti-Extension",
          }),
        },
        {
          cells: baseRow("Single Arm Kettlebell Copenhagen Plank", {
            primaryEquipment: "Kettlebell",
            secondaryEquipment: "Bench (Flat)",
            movementPattern1: "Hip Adduction",
          }),
        },
        // Tagged as a hold, but it moves: it stays in reps.
        {
          cells: baseRow("Bodyweight Hollow Body Rock", {
            primaryEquipment: "Bodyweight",
            secondaryEquipment: "None",
            movementPattern1: "Isometric Hold",
          }),
        },
      ]),
      "holds.xlsx",
    );

    await runImport({ db: importerDb, filePath: path });

    const rows = await db
      .select({ slug: exercises.slug, modality: exercises.modality })
      .from(exercises);

    expect(Object.fromEntries(rows.map((row) => [row.slug, row.modality]))).toEqual({
      "bodyweight-forearm-plank": "isometric",
      "single-arm-kettlebell-copenhagen-plank": "isometric",
      "bodyweight-hollow-body-rock": "bodyweight",
    });
  });

  it("gives the 46 holds the same slugs and type as migration 0037 gives the rows it moves", async () => {
    // Each name with equipment that filed it under its type before 0037: bodyweight
    // with nothing else for the bodyweight ones, a bench beside it for the others.
    const before = new Map<string, "bodyweight" | "strength">([
      ...holdMigrationUndoSlugs("bodyweight").map(
        (slug) => [slug, "bodyweight"] as const,
      ),
      ...holdMigrationUndoSlugs("strength").map((slug) => [slug, "strength"] as const),
    ]);
    const workbook = buildWorkbook(
      HOLD_EXERCISE_NAMES.map((name) => ({
        cells: baseRow(name, {
          primaryEquipment: "Bodyweight",
          secondaryEquipment:
            before.get(slugify(name)) === "bodyweight" ? "None" : "Bench (Flat)",
          movementPattern1: "Anti-Extension",
        }),
      })),
    );

    const typeBySlug = async () =>
      Object.fromEntries(
        (
          await db
            .select({ slug: exercises.slug, modality: exercises.modality })
            .from(exercises)
            .where(inArray(exercises.slug, holdMigrationSlugs))
        ).map((row) => [row.slug, row.modality]),
      );

    await runImport({
      db: importerDb,
      filePath: writeWorkbookFile(workbook, "all-holds.xlsx"),
    });
    const imported = await typeBySlug();

    await resetKnowledgeBase();
    // The rows an earlier import wrote, under their old types.
    await db.insert(exercises).values(
      HOLD_EXERCISE_NAMES.map((name) => ({
        id: uuidv7(),
        name,
        slug: slugify(name),
        modality: before.get(slugify(name)) ?? "strength",
      })),
    );
    const moved = await db.execute(sql.raw(holdMigrationStatement));
    const migrated = await typeBySlug();

    expect(before.size).toBe(46);
    expect(moved.rowCount).toBe(46);
    expect(Object.keys(imported)).toHaveLength(46);
    expect(migrated).toEqual(imported);
    expect(new Set(Object.values(imported))).toEqual(new Set(["isometric"]));
  });

  it("stores hyperlink targets as media and skips cells with no link", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [bench] = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.benchPress));

    const benchMedia = await db
      .select({ url: exerciseMedia.externalUrl, position: exerciseMedia.position })
      .from(exerciseMedia)
      .where(eq(exerciseMedia.exerciseId, bench?.id ?? ""));

    // Position is the only thing distinguishing the short demo from the
    // in-depth explanation — DATA_MODEL has one external-video kind.
    expect(benchMedia.sort((a, b) => a.position - b.position)).toEqual([
      { url: "https://youtu.be/fixture-bench-short", position: 1 },
      { url: "https://youtu.be/fixture-bench-deep", position: 2 },
    ]);

    const [plank] = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.bodyweightPlank));

    const plankMedia = await db
      .select({ id: exerciseMedia.id })
      .from(exerciseMedia)
      .where(eq(exerciseMedia.exerciseId, plank?.id ?? ""));

    expect(plankMedia).toHaveLength(0);
  });

  it("preserves the verbatim source row, including unmapped columns", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [record] = await db
      .select({ raw: exerciseImportRecords.rawData })
      .from(exerciseImportRecords)
      .where(eq(exerciseImportRecords.sourceRowNumber, FIXTURE_ROW_NUMBERS.benchPress));

    const raw = record?.raw as Record<string, string | null>;

    // Columns with no DATA_MODEL home survive only here.
    expect(raw["Grip"]).toBe("Pronated");
    expect(raw["Single or Double Arm"]).toBe("Double Arm");
    expect(raw["Continuous or Alternating Arms"]).toBe("Continuous");
    expect(raw["Continuous or Alternating Legs"]).toBe("No Legs");
    expect(raw["Foot Elevation"]).toBe("No Elevation");
    expect(raw["Combination Exercises"]).toBe("Single Exercise");
  });

  it("writes provenance on the row and mirrors it into external_references", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [row] = await db
      .select({
        id: exercises.id,
        sourceId: exercises.sourceId,
        externalSourceId: exercises.externalSourceId,
        attribution: exercises.attribution,
        license: exercises.license,
        createdBy: exercises.createdBy,
      })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.benchPress));

    expect(row?.sourceId).not.toBeNull();
    expect(row?.externalSourceId).toBe(FIXTURE_SLUGS.benchPress);
    expect(row?.attribution).toContain("Strength to Overcome");
    expect(row?.license).toContain("personal use only");
    // Null means imported/canonical rather than user-created.
    expect(row?.createdBy).toBeNull();

    const references = await db
      .select({ entityId: externalReferences.entityId })
      .from(externalReferences)
      .where(
        and(
          eq(externalReferences.entityType, "exercise"),
          eq(externalReferences.externalId, FIXTURE_SLUGS.benchPress),
        ),
      );

    expect(references).toEqual([{ entityId: row?.id }]);
  });
});

describe("rows that cannot become an exercise", () => {
  it("fails the nameless row, keeps its raw data, and creates nothing for it", async () => {
    // A blank name with populated equipment is not the terminator (that needs
    // both empty), so the row is genuinely seen. The contract is: fail the row,
    // never the run.
    const outcome = await runImport({ db: importerDb, filePath: fixtureFile() });

    expect(outcome.status).toBe("completed");

    const [record] = await db
      .select({
        status: exerciseImportRecords.status,
        exerciseId: exerciseImportRecords.exerciseId,
        rawData: exerciseImportRecords.rawData,
        warnings: exerciseImportRecords.warnings,
      })
      .from(exerciseImportRecords)
      .where(eq(exerciseImportRecords.sourceRowNumber, FIXTURE_ROW_NUMBERS.blankName));

    expect(record?.status).toBe("failed");
    expect(record?.exerciseId).toBeNull();
    expect(record?.warnings).toEqual([expect.objectContaining({ field: "name" })]);

    // Raw data survives so the row can be reprocessed by hand.
    const raw = record?.rawData as Record<string, string | null>;
    expect(raw["Primary Equipment"]).toBe("Barbell");
    expect(raw["Exercise"]).toBeNull();
  });
});

describe("taxonomy", () => {
  it("parents a specific muscle to its broad group", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [child] = await db
      .select({ parentId: muscles.parentId, region: muscles.region })
      .from(muscles)
      .where(eq(muscles.name, "Pectoralis Major"));

    const [group] = await db
      .select({ id: muscles.id, parentId: muscles.parentId })
      .from(muscles)
      .where(eq(muscles.name, "Chest"));

    expect(child?.region).toBe("Chest");
    expect(child?.parentId).toBe(group?.id);
    // The broad group is a root of the tree, not a child of itself.
    expect(group?.parentId).toBeNull();
  });

  it("groups a muscle by majority across the file, not by first mention", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [shared] = await db
      .select({ region: muscles.region, parentId: muscles.parentId })
      .from(muscles)
      .where(eq(muscles.name, SHARED_MUSCLE));

    const [majority] = await db
      .select({ id: muscles.id })
      .from(muscles)
      .where(eq(muscles.name, MAJORITY_GROUP));

    const [minority] = await db
      .select({ id: muscles.id })
      .from(muscles)
      .where(eq(muscles.name, MINORITY_GROUP));

    // The minority group is mentioned first, so a first-occurrence rule would
    // pick it. Column F describes the exercise's focus, not the anatomy of
    // every muscle the row lists, and the sheet is inconsistent about it.
    expect(shared?.region).toBe(MAJORITY_GROUP);
    expect(shared?.parentId).toBe(majority?.id);
    expect(shared?.parentId).not.toBe(minority?.id);
  });
});

describe("duplicate handling", () => {
  it("collapses a name differing only in casing onto the existing exercise", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [record] = await db
      .select({ status: exerciseImportRecords.status })
      .from(exerciseImportRecords)
      .where(
        eq(exerciseImportRecords.sourceRowNumber, FIXTURE_ROW_NUMBERS.casingDuplicate),
      );

    expect(record?.status).toBe("skipped_duplicate");

    const rows = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.benchPress));

    expect(rows).toHaveLength(1);
  });

  it("skips a byte-identical repeat and says so plainly", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [record] = await db
      .select({
        status: exerciseImportRecords.status,
        warnings: exerciseImportRecords.warnings,
      })
      .from(exerciseImportRecords)
      .where(
        eq(
          exerciseImportRecords.sourceRowNumber,
          FIXTURE_ROW_NUMBERS.identicalDuplicate,
        ),
      );

    expect(record?.status).toBe("skipped_duplicate");
    expect(JSON.stringify(record?.warnings)).toContain("Identical duplicate");
  });

  it("keeps the first occurrence and names the fields a divergent repeat differs on", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [kept] = await db
      .select({ category: exercises.category })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.sentinelRow));

    // The first occurrence has Unsorted* → null; the repeat says Calisthenics.
    expect(kept?.category).toBeNull();

    const [record] = await db
      .select({
        status: exerciseImportRecords.status,
        warnings: exerciseImportRecords.warnings,
      })
      .from(exerciseImportRecords)
      .where(
        eq(
          exerciseImportRecords.sourceRowNumber,
          FIXTURE_ROW_NUMBERS.divergentDuplicate,
        ),
      );

    expect(record?.status).toBe("skipped_duplicate");
    expect(JSON.stringify(record?.warnings)).toContain(
      "Primary Exercise Classification",
    );
  });
});

describe("header pre-flight", () => {
  it("hard-fails before any write and records the diff", async () => {
    const outcome = await runImport({
      db: importerDb,
      filePath: writeWorkbookFile(buildBrokenHeaderWorkbook()),
    });

    expect(outcome.status).toBe("failed");
    expect(await countExercises()).toBe(0);

    // Nothing about the data may be written — not even the source row.
    const sources = await db.select({ id: exerciseSources.id }).from(exerciseSources);
    expect(sources).toHaveLength(0);

    const records = await db
      .select({ id: exerciseImportRecords.id })
      .from(exerciseImportRecords);
    expect(records).toHaveLength(0);

    const [run] = await db
      .select({ status: importRuns.status, report: importRuns.report })
      .from(importRuns);

    expect(run?.status).toBe("failed");

    const report = run?.report as { headerDiff: unknown[] | null };
    expect(report.headerDiff).toEqual([
      expect.objectContaining({ column: "Q", expected: "Grip", actual: "Grip Style" }),
    ]);
  });

  it("rejects a used range that ends before AF", async () => {
    const outcome = await runImport({
      db: importerDb,
      filePath: writeWorkbookFile(buildShortExtentWorkbook()),
    });

    expect(outcome.status).toBe("failed");
    expect(await countExercises()).toBe(0);
    expect(await db.select({ id: exerciseSources.id }).from(exerciseSources)).toEqual(
      [],
    );
    expect(
      await db.select({ id: exerciseImportRecords.id }).from(exerciseImportRecords),
    ).toEqual([]);
  });

  it.each([
    ["AG", "the immediately adjacent column"],
    ["AH", "a later column while AG is blank"],
  ] as const)(
    "rejects data in %s (%s) before knowledge-base writes",
    async (column, _description) => {
      const outcome = await runImport({
        db: importerDb,
        filePath: writeWorkbookFile(buildOutOfRangeExtentWorkbook(column)),
      });

      expect(outcome.status).toBe("failed");
      expect(await countExercises()).toBe(0);
      expect(await db.select({ id: exerciseSources.id }).from(exerciseSources)).toEqual(
        [],
      );
      expect(
        await db.select({ id: exerciseImportRecords.id }).from(exerciseImportRecords),
      ).toEqual([]);
    },
  );

  it("rejects data in column A before knowledge-base writes", async () => {
    const outcome = await runImport({
      db: importerDb,
      filePath: writeWorkbookFile(buildLeadingOutOfRangeExtentWorkbook()),
    });

    expect(outcome.status).toBe("failed");
    expect(await countExercises()).toBe(0);
    expect(await db.select({ id: exerciseSources.id }).from(exerciseSources)).toEqual(
      [],
    );
    expect(
      await db.select({ id: exerciseImportRecords.id }).from(exerciseImportRecords),
    ).toEqual([]);
  });
});

describe("idempotency", () => {
  it("refuses a second run of the same file without --force", async () => {
    const path = fixtureFile();

    await runImport({ db: importerDb, filePath: path });
    const second = await runImport({ db: importerDb, filePath: path });

    expect(second.status).toBe("refused");
    expect(second.message).toContain("--force");
    expect(await countExercises()).toBe(FIXTURE_EXPECTED.created);
  });

  it("creates nothing on a forced re-run of the same file", async () => {
    const path = fixtureFile();

    await runImport({ db: importerDb, filePath: path });
    const forced = await runImport({ db: importerDb, filePath: path, force: true });

    expect(forced.status).toBe("completed");
    expect(forced.report.countsByStatus.created).toBe(0);
    expect(forced.report.countsByStatus.updated).toBe(0);
    // Every row that produced an exercise now matches; the nameless row still
    // fails, because a re-run cannot give it an identity it never had.
    expect(forced.report.countsByStatus.skipped_duplicate).toBe(
      FIXTURE_DATA_ROW_COUNT - FIXTURE_EXPECTED.failed,
    );
    expect(forced.report.countsByStatus.failed).toBe(FIXTURE_EXPECTED.failed);

    expect(await countExercises()).toBe(FIXTURE_EXPECTED.created);

    // Join rows must not accumulate on re-import either.
    const aliases = await db.select({ id: exerciseAliases.id }).from(exerciseAliases);
    expect(aliases).toHaveLength(FIXTURE_EXPECTED.created);
  });

  it("matches through external_references when slug and alias no longer do", async () => {
    const path = fixtureFile();
    await runImport({ db: importerDb, filePath: path });

    const [row] = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.benchPress));

    // Simulate the exercise having been renamed after import: neither the slug
    // nor the alias can match any more, so only this source's own reference
    // can — which is exactly why it is the first lookup in the documented
    // matching order rather than a redundant mirror of the slug.
    await db
      .update(exercises)
      .set({ slug: "renamed-by-a-user", name: "Renamed By A User" })
      .where(eq(exercises.id, row?.id ?? ""));

    await db
      .delete(exerciseAliases)
      .where(eq(exerciseAliases.exerciseId, row?.id ?? ""));

    const forced = await runImport({ db: importerDb, filePath: path, force: true });

    expect(forced.report.countsByStatus.created).toBe(0);
    expect(await countExercises()).toBe(FIXTURE_EXPECTED.created);
  });

  it("updates only the rows a revised workbook actually changed", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const revised = await runImport({
      db: importerDb,
      filePath: writeWorkbookFile(buildRevisedFixtureWorkbook()),
    });

    expect(revised.status).toBe("completed");
    expect(revised.report.countsByStatus.created).toBe(0);
    // The bench-press row changed; its identical duplicate changed with it.
    expect(revised.report.countsByStatus.updated).toBe(1);

    const [row] = await db
      .select({ difficulty: exercises.difficulty, posture: exercises.posture })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.benchPress));

    expect(row?.difficulty).toBe("advanced");
    expect(row?.posture).toBe("Prone");

    expect(await countExercises()).toBe(FIXTURE_EXPECTED.created);
  });

  it("leaves an exercise's assisted flag alone when a revised workbook updates it", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    // Nothing in the fixture is named for a band or a machine, so none starts flagged.
    expect(
      await db
        .select({ id: exercises.id })
        .from(exercises)
        .where(eq(exercises.assisted, true)),
    ).toEqual([]);

    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.slug, FIXTURE_SLUGS.benchPress));

    const revised = await runImport({
      db: importerDb,
      filePath: writeWorkbookFile(buildRevisedFixtureWorkbook()),
    });
    expect(revised.report.countsByStatus.updated).toBe(1);

    const [row] = await db
      .select({ assisted: exercises.assisted, difficulty: exercises.difficulty })
      .from(exercises)
      .where(eq(exercises.slug, FIXTURE_SLUGS.benchPress));
    expect(row).toEqual({ assisted: true, difficulty: "advanced" });
  });

  it("replaces join rows on update instead of adding to them", async () => {
    await runImport({ db: importerDb, filePath: fixtureFile() });

    const benchPressId = await exerciseIdFor(FIXTURE_SLUGS.benchPress);
    const before = await joinRowsFor(benchPressId);

    expect(before.muscles).toContain("Pectoralis Major:primary");
    expect(before.equipment).toContain("Barbell:primary");
    expect(before.patterns).toContain("Horizontal Push");
    expect(before.planes).toEqual(["sagittal"]);
    expect(before.mediaUrls).toHaveLength(2);

    await runImport({
      db: importerDb,
      filePath: writeWorkbookFile(buildRevisedFixtureWorkbook()),
    });

    const after = await joinRowsFor(benchPressId);

    // Superseded links must be gone, not merely joined by the new ones.
    expect(after.muscles).toContain(`${REVISED_BENCH_PRESS.primeMover}:primary`);
    expect(after.muscles).not.toContain("Pectoralis Major:primary");

    expect(after.equipment).toContain(
      `${REVISED_BENCH_PRESS.primaryEquipment}:primary`,
    );
    expect(after.equipment).not.toContain("Barbell:primary");

    expect(after.patterns).toContain(REVISED_BENCH_PRESS.movementPattern);
    expect(after.patterns).not.toContain("Horizontal Push");

    expect(after.planes).toEqual([REVISED_BENCH_PRESS.plane]);

    // exercise_media has no uniqueness constraint, so a missing delete would
    // silently double these rows rather than conflict.
    expect(after.mediaUrls).toHaveLength(2);
    expect(after.mediaUrls).toContain(REVISED_BENCH_PRESS.shortDemoUrl);
    expect(after.mediaUrls).not.toContain("https://youtu.be/fixture-bench-short");
  });
});

describe("dry run", () => {
  it("writes bookkeeping but nothing to the knowledge base", async () => {
    const outcome = await runImport({
      db: importerDb,
      filePath: fixtureFile(),
      dryRun: true,
    });

    expect(outcome.status).toBe("completed");
    expect(outcome.dryRun).toBe(true);
    expect(await countExercises()).toBe(0);

    const sources = await db.select({ id: exerciseSources.id }).from(exerciseSources);
    expect(sources).toHaveLength(0);

    const taxonomy = await db.select({ id: muscles.id }).from(muscles);
    expect(taxonomy).toHaveLength(0);

    const records = await db
      .select({ exerciseId: exerciseImportRecords.exerciseId })
      .from(exerciseImportRecords);

    expect(records).toHaveLength(FIXTURE_DATA_ROW_COUNT);
    // A dry run never claims to have produced an exercise.
    expect(records.every((record) => record.exerciseId === null)).toBe(true);
  });

  it("produces the same per-row status and warnings as the real run", async () => {
    const path = fixtureFile();

    const dry = await runImport({ db: importerDb, filePath: path, dryRun: true });
    const real = await runImport({ db: importerDb, filePath: path });

    const rowsFor = async (runId: string) =>
      (
        await db
          .select({
            sourceRowNumber: exerciseImportRecords.sourceRowNumber,
            status: exerciseImportRecords.status,
            warnings: exerciseImportRecords.warnings,
          })
          .from(exerciseImportRecords)
          .where(eq(exerciseImportRecords.importRunId, runId))
      ).sort((a, b) => a.sourceRowNumber - b.sourceRowNumber);

    expect(await rowsFor(real.importRunId ?? "")).toEqual(
      await rowsFor(dry.importRunId ?? ""),
    );
  });

  it("is not blocked by a prior completed run of the same file", async () => {
    const path = fixtureFile();

    await runImport({ db: importerDb, filePath: path });
    const dry = await runImport({ db: importerDb, filePath: path, dryRun: true });

    // Refusing a dry run would remove the only safe way to inspect a re-import.
    expect(dry.status).toBe("completed");
  });
});

describe("run bookkeeping", () => {
  it("records the source, hash, and counts on the run row", async () => {
    const outcome = await runImport({ db: importerDb, filePath: fixtureFile() });

    const [run] = await db
      .select({
        sourceName: importRuns.sourceName,
        sourceVersion: importRuns.sourceVersion,
        fileHash: importRuns.fileHash,
        kind: importRuns.kind,
        status: importRuns.status,
        rowsSeen: importRuns.rowsSeen,
        rowsCreated: importRuns.rowsCreated,
        rowsSkipped: importRuns.rowsSkipped,
      })
      .from(importRuns)
      .where(eq(importRuns.id, outcome.importRunId ?? ""));

    expect(run).toEqual({
      sourceName: SOURCE_NAME,
      sourceVersion: "2.9",
      fileHash: outcome.fileHash,
      kind: "exercise_excel",
      status: "completed",
      rowsSeen: FIXTURE_DATA_ROW_COUNT,
      rowsCreated: FIXTURE_EXPECTED.created,
      rowsSkipped: FIXTURE_EXPECTED.skippedDuplicate,
    });
  });
});

/**
 * The importer must not be able to damage an exercise a person wrote.
 *
 * Until the create-custom-exercise form exists the importer is the only writer
 * to `exercises`, which is exactly why this is worth pinning now: the defect is
 * invisible until the second writer arrives, and then it is silent.
 */
describe("collision with a hand-authored exercise", () => {
  /** An exercise created in the app, occupying a slug the workbook also uses. */
  async function authorBenchPress(): Promise<{ id: string; userId: string }> {
    const [user] = await db
      .insert(users)
      .values({ username: "exercise-import-1", displayName: "Author" })
      .returning({ id: users.id });

    if (!user) throw new Error("failed to create the authoring user");

    const [exercise] = await db
      .insert(exercises)
      .values({
        name: "My Own Bench Press",
        slug: FIXTURE_SLUGS.benchPress,
        modality: "strength",
        createdBy: user.id,
      })
      .returning({ id: exercises.id });

    if (!exercise) throw new Error("failed to create the authored exercise");
    return { id: exercise.id, userId: user.id };
  }

  afterEach(async () => {
    await db.delete(users);
  });

  it("leaves the authored exercise exactly as the user wrote it", async () => {
    const authored = await authorBenchPress();

    await runImport({ db: importerDb, filePath: fixtureFile() });

    const [row] = await db
      .select({
        name: exercises.name,
        modality: exercises.modality,
        createdBy: exercises.createdBy,
        sourceId: exercises.sourceId,
      })
      .from(exercises)
      .where(eq(exercises.id, authored.id));

    // Before the fix the import matched this row by slug and rewrote it with
    // the workbook's name, taxonomy and provenance.
    expect(row?.name).toBe("My Own Bench Press");
    expect(row?.modality).toBe("strength");
    expect(row?.createdBy).toBe(authored.userId);
    expect(row?.sourceId).toBeNull();
  });

  it("reports the colliding row as failed rather than silently dropping it", async () => {
    await authorBenchPress();

    const outcome = await runImport({ db: importerDb, filePath: fixtureFile() });

    const [record] = await db
      .select({ status: exerciseImportRecords.status })
      .from(exerciseImportRecords)
      .where(eq(exerciseImportRecords.sourceRowNumber, FIXTURE_ROW_NUMBERS.benchPress));

    expect(record?.status).toBe("failed");
    expect(outcome.report.countsByStatus.failed).toBe(FIXTURE_EXPECTED.failed + 1);
  });

  it("does not attach the authored exercise to the import source", async () => {
    const authored = await authorBenchPress();

    await runImport({ db: importerDb, filePath: fixtureFile() });

    const references = await db
      .select({ id: externalReferences.id })
      .from(externalReferences)
      .where(eq(externalReferences.entityId, authored.id));

    // An external reference would make the next run treat it as ours and
    // reintroduce the overwrite through the reference path.
    expect(references).toHaveLength(0);
  });

  it("still imports every row that does not collide", async () => {
    await authorBenchPress();

    const outcome = await runImport({ db: importerDb, filePath: fixtureFile() });

    // The conflict must cost exactly the one row, not the run.
    expect(outcome.report.countsByStatus.created).toBe(FIXTURE_EXPECTED.created - 1);
    expect(await countExercises()).toBe(FIXTURE_EXPECTED.created);
  });
});
