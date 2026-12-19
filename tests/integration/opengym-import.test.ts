import { readFileSync } from "node:fs";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  equipment,
  exerciseAliases,
  exerciseEquipment,
  exerciseImportRecords,
  exerciseLogs,
  exerciseMedia,
  exerciseMovementPatterns,
  exerciseMuscles,
  exerciseNameMappings,
  exercisePlanes,
  exerciseSources,
  exercises,
  externalReferences,
  importRuns,
  movementPatterns,
  movementRestrictions,
  muscles,
  personalRecords,
  plannedExercises,
  setLogs,
  trainingCycles,
  userExercisePreferences,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { normalizeAlias } from "@/lib/exercises/normalize";
import { BUILT_IN_CARDIO_SLUGS } from "@/domain/planning/cardio-block";
import {
  LEGACY_ALIAS_SOURCE,
  type AdoptionMap,
} from "@/server/imports/opengym/adoption-map";
import type { Bundle, BundleEntry } from "@/server/imports/opengym/bundle-schema";
import { readCatalog } from "@/server/imports/exercise-media/fetch";
import {
  BUILTIN_DUPLICATES,
  loadBundle,
  OpenGymImportError,
  runOpenGymImport,
  WORKBOOK_SOURCE_NAME,
  type ImportCounts,
  type ImporterDatabase,
} from "@/server/imports/opengym/importer";
import { OPENGYM_SOURCE, toCatalogRow } from "@/server/imports/opengym/taxonomy";
import { findMatchingCatalog } from "@/server/repositories/exercises";
import { resetCatalog } from "../fixtures/exercise-catalog";

/**
 * The openGym import against a real Postgres.
 *
 * What matters here is a property of the database: one transaction, the unique
 * slug, which rows a run may touch, and what survives an adoption. One import
 * of the whole bundle proves the counts and idempotency; every other case runs
 * on a bundle of a few real entries, so each starts from a known catalog.
 */

const importerDb = db as unknown as ImporterDatabase;
const BUNDLE = loadBundle();

const ZERO: ImportCounts = {
  inserted: 0,
  updated: 0,
  adopted: 0,
  legacy: 0,
  unchanged: 0,
  retired: 0,
  skippedBuiltinDuplicates: 0,
};

/** The built-in cardio rows and their vocabulary, as the migrations write them. */
const BUILT_IN_STATEMENTS = [
  "0025_cardio-catalog-and-profile-toggle.sql",
  "0026_low-impact-cardio-catalog.sql",
  "0038_opengym-equipment-and-instructions.sql",
].flatMap((file) =>
  readFileSync(new URL(`../../drizzle/${file}`, import.meta.url), "utf8")
    .split("--> statement-breakpoint")
    .map((statement) =>
      statement
        .split("\n")
        .filter((line) => !line.startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((statement) => statement.startsWith("INSERT INTO")),
);

async function resetKnowledgeBase(): Promise<void> {
  // People first: their plans, logs, records and preferences point at rows
  // the catalog reset deletes.
  await db.delete(users);
  await db.delete(exerciseImportRecords);
  await db.delete(importRuns);
  await db.delete(externalReferences);
  await resetCatalog();
}

async function seedBuiltIns(): Promise<void> {
  for (const statement of BUILT_IN_STATEMENTS) await db.execute(sql.raw(statement));
}

function entry(id: string, rename?: string): BundleEntry {
  const found = BUNDLE.entries.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no bundle entry ${id}`);
  return rename === undefined ? found : { ...found, name: rename };
}

function bundleOf(entries: BundleEntry[]): Bundle {
  return { ...BUNDLE, count: entries.length, entries };
}

/** Barbell bench press: strength, both sides, unassisted, takes a load. */
const BENCH = "0025";
const SQUAT = "0043";
const PUSH_UP = "0662";
/** Standing pedalling on a stationary bike, renamed to clash with the built-in. */
const BIKE = "0798";

const SMALL_BUNDLE = bundleOf([
  entry(BENCH),
  entry(SQUAT),
  entry(PUSH_UP),
  entry(BIKE, "stationary bike"),
]);

function spec(id: string) {
  const found = SMALL_BUNDLE.entries.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no small-bundle entry ${id}`);
  return toCatalogRow(found, SMALL_BUNDLE.commit);
}

function run(options: {
  adoption?: AdoptionMap;
  bundle?: Bundle;
  retireWorkbook?: boolean;
  dryRun?: boolean;
}) {
  return runOpenGymImport({
    db: importerDb,
    adoption: options.adoption ?? {},
    bundle: options.bundle ?? SMALL_BUNDLE,
    retireWorkbook: options.retireWorkbook ?? false,
    dryRun: options.dryRun ?? false,
  });
}

async function rowBySlug(slug: string) {
  const [row] = await db.select().from(exercises).where(eq(exercises.slug, slug));
  if (!row) throw new Error(`no exercise ${slug}`);
  return row;
}

/** Everything a row has, flattened so two reads can be compared whole. */
async function snapshotOf(exerciseId: string) {
  const [row] = await db.select().from(exercises).where(eq(exercises.id, exerciseId));
  if (!row) throw new Error(`no exercise ${exerciseId}`);
  const muscleRows = await db
    .select({ slug: muscles.slug, role: exerciseMuscles.role })
    .from(exerciseMuscles)
    .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId))
    .where(eq(exerciseMuscles.exerciseId, exerciseId));
  const equipmentRows = await db
    .select({ slug: equipment.slug, role: exerciseEquipment.role })
    .from(exerciseEquipment)
    .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId))
    .where(eq(exerciseEquipment.exerciseId, exerciseId));
  const patternRows = await db
    .select({ slug: movementPatterns.slug, rank: exerciseMovementPatterns.rank })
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
  const aliasRows = await db
    .select({ alias: exerciseAliases.alias, source: exerciseAliases.source })
    .from(exerciseAliases)
    .where(eq(exerciseAliases.exerciseId, exerciseId));
  const mediaRows = await db
    .select({ kind: exerciseMedia.kind, sourceName: exerciseSources.name })
    .from(exerciseMedia)
    .leftJoin(exerciseSources, eq(exerciseSources.id, exerciseMedia.sourceId))
    .where(eq(exerciseMedia.exerciseId, exerciseId));
  const referenceRows = await db
    .select({
      sourceName: exerciseSources.name,
      externalId: externalReferences.externalId,
    })
    .from(externalReferences)
    .innerJoin(exerciseSources, eq(exerciseSources.id, externalReferences.sourceId))
    .where(eq(externalReferences.entityId, exerciseId));

  // `updatedAt` moves on every write; the rest is what a reader sees.
  const { updatedAt: _updatedAt, ...columns } = row;
  return {
    columns,
    muscles: muscleRows.map((r) => `${r.slug}:${r.role}`).sort(),
    equipment: equipmentRows.map((r) => `${r.slug}:${r.role}`).sort(),
    patterns: patternRows.map((r) => `${r.slug}:${String(r.rank)}`).sort(),
    planes: planeRows.map((r) => r.plane).sort(),
    aliases: aliasRows.map((r) => `${r.alias}|${String(r.source)}`).sort(),
    media: mediaRows.map((r) => `${r.kind}|${String(r.sourceName)}`).sort(),
    references: referenceRows.map((r) => `${r.sourceName}|${r.externalId}`).sort(),
  };
}

/** Row counts of every table an import writes. */
async function tableCounts() {
  const tables = {
    exercises,
    exerciseAliases,
    exerciseEquipment,
    exerciseMuscles,
    exerciseMovementPatterns,
    exercisePlanes,
    exerciseMedia,
    exerciseSources,
    externalReferences,
    importRuns,
    equipment,
    muscles,
    movementPatterns,
  };
  const counts: Record<string, number> = {};
  for (const [name, table] of Object.entries(tables)) {
    const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(table);
    counts[name] = row?.count ?? 0;
  }
  const [active] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(exercises)
    .where(eq(exercises.active, true));
  counts.activeExercises = active?.count ?? 0;
  return counts;
}

// ---------------------------------------------------------------------------
// Workbook fixtures
// ---------------------------------------------------------------------------

type WorkbookSources = { workbook: string; media: string; personal: string };

async function seedSources(): Promise<WorkbookSources> {
  const workbook = uuidv7();
  const media = uuidv7();
  const personal = uuidv7();
  await db.insert(exerciseSources).values([
    { id: workbook, name: WORKBOOK_SOURCE_NAME, version: "2.9", kind: "dataset" },
    { id: media, name: "hasaneyldrm/exercises-dataset", kind: "dataset" },
    { id: personal, name: "User", kind: "user" },
  ]);
  return { workbook, media, personal };
}

async function vocabularyId(
  table: typeof equipment | typeof muscles | typeof movementPatterns,
  slug: string,
  name: string,
): Promise<string> {
  const [found] = await db
    .select({ id: table.id })
    .from(table)
    .where(eq(table.slug, slug));
  if (found) return found.id;
  const id = uuidv7();
  await db.insert(table).values({ id, slug, name });
  return id;
}

type WorkbookRow = {
  slug: string;
  modality?: "strength" | "bodyweight" | "isometric";
  laterality?: "bilateral" | "unilateral";
  assisted?: boolean;
  equipmentSlug?: string;
  active?: boolean;
};

/**
 * A workbook row as its importer left it: joins, a plane, its name as an
 * alias, a workbook reference and a demo link, plus a fetched still and a
 * picture a person added.
 */
async function seedWorkbookRow(sources: WorkbookSources, row: WorkbookRow) {
  const id = uuidv7();
  const name = row.slug
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

  await db.insert(exercises).values({
    id,
    name,
    slug: row.slug,
    modality: row.modality ?? "strength",
    laterality: row.laterality ?? "bilateral",
    assisted: row.assisted ?? false,
    active: row.active ?? true,
    posture: "Supine",
    loadType: "Barbell",
    forceType: "Push",
    sourceId: sources.workbook,
    externalSourceId: normalizeAlias(name),
    sourceVersion: "2.9",
  });

  const kit = row.equipmentSlug ?? "barbell";
  await db.insert(exerciseEquipment).values({
    exerciseId: id,
    equipmentId: await vocabularyId(equipment, kit, `Kit ${kit}`),
    role: "primary",
  });
  await db.insert(exerciseMuscles).values({
    exerciseId: id,
    muscleId: await vocabularyId(muscles, "old-muscle", "Old Muscle"),
    role: "target",
  });
  await db.insert(exerciseMovementPatterns).values({
    exerciseId: id,
    movementPatternId: await vocabularyId(
      movementPatterns,
      "old-pattern",
      "Old Pattern",
    ),
    rank: 1,
  });
  await db
    .insert(exercisePlanes)
    .values({ exerciseId: id, plane: "sagittal", rank: 1 });
  await db.insert(exerciseAliases).values({
    exerciseId: id,
    alias: name,
    normalizedAlias: normalizeAlias(name),
    source: WORKBOOK_SOURCE_NAME,
  });
  await db.insert(externalReferences).values({
    entityType: "exercise",
    entityId: id,
    sourceId: sources.workbook,
    externalId: normalizeAlias(name),
  });
  await db.insert(exerciseMedia).values([
    {
      exerciseId: id,
      kind: "external_demo_url",
      externalUrl: "https://www.youtube.com/watch?v=fixture",
      sourceId: sources.workbook,
    },
    {
      exerciseId: id,
      kind: "image",
      storagePath: "exercises/x.jpg",
      sourceId: sources.media,
    },
    {
      exerciseId: id,
      kind: "thumbnail",
      storagePath: "exercises/y.jpg",
      sourceId: sources.personal,
    },
  ]);

  return { id, name, slug: row.slug };
}

async function seedUser(username: string): Promise<string> {
  const id = uuidv7();
  await db.insert(users).values({ id, username, displayName: "Lifter" });
  return id;
}

/** One planned row in a cycle of the given status. */
async function seedPlannedRow(
  userId: string,
  exerciseId: string,
  status: "draft" | "active" | "completed" | "archived",
) {
  const cycleId = uuidv7();
  const dayId = uuidv7();
  const plannedId = uuidv7();
  await db.insert(trainingCycles).values({
    id: cycleId,
    userId,
    status,
    startsOn: "2026-12-14",
    endsOn: "2026-12-27",
  });
  await db
    .insert(workoutDays)
    .values({ id: dayId, cycleId, dayOffset: 0, name: "Push" });
  await db.insert(plannedExercises).values({
    id: plannedId,
    workoutDayId: dayId,
    exerciseId,
    position: 0,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetLoadKg: "60.00",
  });
  return { cycleId, dayId, plannedId };
}

/** A finished workout of one set on the exercise, with the record it set. */
async function seedHistory(
  userId: string,
  exercise: { id: string; name: string; slug: string },
  planned: { cycleId: string; dayId: string; plannedId: string },
) {
  const sessionId = uuidv7();
  const logId = uuidv7();
  const setId = uuidv7();
  await db.insert(workoutSessions).values({
    id: sessionId,
    userId,
    cycleId: planned.cycleId,
    workoutDayId: planned.dayId,
    status: "completed",
    completedAt: new Date("2026-12-15T18:00:00Z"),
  });
  await db.insert(exerciseLogs).values({
    id: logId,
    sessionId,
    plannedExerciseId: planned.plannedId,
    exerciseId: exercise.id,
    position: 0,
    exerciseNameSnapshot: exercise.name,
    exerciseSlugSnapshot: exercise.slug,
    exerciseModalitySnapshot: "strength",
    exerciseLateralitySnapshot: "bilateral",
  });
  await db.insert(setLogs).values({
    id: setId,
    exerciseLogId: logId,
    setNumber: 1,
    completed: true,
    reps: 8,
    loadKg: "60.00",
  });
  await db.insert(personalRecords).values({
    userId,
    exerciseId: exercise.id,
    category: "highest_load",
    value: "60.00",
    setLogId: setId,
    achievedAt: new Date("2026-12-15T17:30:00Z"),
  });
  return { sessionId, logId, setId };
}

afterAll(async () => {
  await resetKnowledgeBase();
  await pool.end();
});

// ---------------------------------------------------------------------------
// The whole bundle
// ---------------------------------------------------------------------------

describe("an import of the whole bundle into an empty catalog", () => {
  const duplicates = BUNDLE.entries.filter(
    (candidate) => BUILTIN_DUPLICATES[candidate.id],
  );
  let builtInsBefore: Awaited<ReturnType<typeof snapshotOf>>[];
  let first: Awaited<ReturnType<typeof runOpenGymImport>>;
  let second: Awaited<ReturnType<typeof runOpenGymImport>>;

  async function builtIns() {
    const rows = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(inArray(exercises.slug, [...BUILT_IN_CARDIO_SLUGS]))
      .orderBy(exercises.slug);
    return Promise.all(rows.map((row) => snapshotOf(row.id)));
  }

  beforeAll(async () => {
    await resetKnowledgeBase();
    await seedBuiltIns();
    builtInsBefore = await builtIns();
    first = await run({ bundle: BUNDLE });
    second = await run({ bundle: BUNDLE });
  }, 120_000);

  it("skips exactly the reviewed built-in copies, every one of them in the bundle", () => {
    expect(duplicates).toHaveLength(Object.keys(BUILTIN_DUPLICATES).length);
    expect(duplicates.length).toBeGreaterThan(0);
  });

  it("inserts every other entry", async () => {
    expect(first.counts).toEqual({
      ...ZERO,
      inserted: BUNDLE.count - duplicates.length,
      skippedBuiltinDuplicates: duplicates.length,
    });

    const [openGym] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(exercises)
      .innerJoin(exerciseSources, eq(exerciseSources.id, exercises.sourceId))
      .where(eq(exerciseSources.name, OPENGYM_SOURCE.name));
    expect(openGym?.count).toBe(BUNDLE.count - duplicates.length);
  });

  it("changes nothing on a second run", () => {
    expect(second.counts).toEqual({
      ...ZERO,
      unchanged: BUNDLE.count - duplicates.length,
      skippedBuiltinDuplicates: duplicates.length,
    });
  });

  it("leaves every built-in cardio row as the migrations wrote it", async () => {
    expect(builtInsBefore).toHaveLength(BUILT_IN_CARDIO_SLUGS.length);
    expect(await builtIns()).toEqual(builtInsBefore);
  });

  it("records each run with its counts and the pinned commit", async () => {
    const runs = await db
      .select()
      .from(importRuns)
      .where(eq(importRuns.sourceName, OPENGYM_SOURCE.name))
      .orderBy(importRuns.startedAt);

    expect(runs.map((row) => [row.status, row.rowsCreated, row.rowsSkipped])).toEqual([
      ["completed", BUNDLE.count - duplicates.length, duplicates.length],
      ["completed", 0, BUNDLE.count],
    ]);
    expect(runs.every((row) => row.sourceVersion === BUNDLE.commit)).toBe(true);
    expect(first.importRunId).toBe(runs[0]?.id);

    const [source] = await db
      .select()
      .from(exerciseSources)
      .where(eq(exerciseSources.name, OPENGYM_SOURCE.name));
    expect(source).toMatchObject({
      version: BUNDLE.commit,
      license: OPENGYM_SOURCE.license,
      kind: "dataset",
    });
  });

  it("fills instructions as plain text, one step per line", async () => {
    const bench = entry(BENCH);
    const row = await rowBySlug("barbell-bench-press");

    expect(row.instructions?.split("\n")).toHaveLength(bench.instructions.length);
    expect(row.instructions?.split("\n")[0]).toBe(`1. ${bench.instructions[0] ?? ""}`);
  });

  it("files the machine equipment under the rows the migration wrote", async () => {
    const machines = await db
      .select({ slug: equipment.slug, category: equipment.category })
      .from(equipment)
      .where(inArray(equipment.slug, ["machine", "smith-machine", "ski-erg"]))
      .orderBy(equipment.slug);

    expect(machines).toEqual([
      { slug: "machine", category: "commercial-gym" },
      { slug: "ski-erg", category: "commercial-gym" },
      { slug: "smith-machine", category: "commercial-gym" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// A few entries at a time
// ---------------------------------------------------------------------------

describe("an import of a few entries", () => {
  let sources: WorkbookSources;

  beforeEach(async () => {
    await resetKnowledgeBase();
    await seedBuiltIns();
    sources = await seedSources();
  });

  it("gives an openGym stationary bike its own slug and leaves the built-in alone", async () => {
    const builtIn = await rowBySlug("stationary-bike");
    const before = await snapshotOf(builtIn.id);

    const outcome = await run({});

    expect(outcome.counts).toEqual({ ...ZERO, inserted: 4 });
    expect(await snapshotOf(builtIn.id)).toEqual(before);

    const imported = await rowBySlug("stationary-bike-2");
    expect(imported.name).toBe("Stationary Bike");
    expect(imported.id).not.toBe(builtIn.id);
  });

  it("suffixes a new slug that a retired workbook row still holds", async () => {
    const retired = await seedWorkbookRow(sources, {
      slug: spec(BENCH).slugStem,
      active: false,
    });
    const before = await snapshotOf(retired.id);

    await run({});

    const imported = await rowBySlug(`${spec(BENCH).slugStem}-2`);
    expect(imported.externalSourceId).toBe(BENCH);
    expect(await snapshotOf(retired.id)).toEqual(before);
  });

  it("adopts a workbook row in place: same id, history and plan, new catalog fields", async () => {
    const bench = await seedWorkbookRow(sources, { slug: "barbell-flat-bench-press" });
    const userId = await seedUser("adopter");
    const planned = await seedPlannedRow(userId, bench.id, "active");
    const history = await seedHistory(userId, bench, planned);
    const [plannedBefore] = await db
      .select()
      .from(plannedExercises)
      .where(eq(plannedExercises.id, planned.plannedId));

    const outcome = await run({
      adoption: { "barbell-flat-bench-press": { openGymId: BENCH } },
    });

    expect(outcome.counts).toEqual({ ...ZERO, inserted: 3, adopted: 1 });

    const after = await snapshotOf(bench.id);
    const wanted = spec(BENCH);
    expect(after.columns).toMatchObject({
      id: bench.id,
      slug: "barbell-flat-bench-press",
      active: true,
      name: wanted.name,
      description: wanted.description,
      instructions: wanted.instructions,
      externalSourceId: BENCH,
      posture: null,
      loadType: null,
      forceType: null,
    });
    // Only the entry's own joins: no old muscle, pattern or plane.
    expect(after.muscles).toEqual(
      wanted.muscles.map((m) => `${m.slug}:${m.role}`).sort(),
    );
    expect(after.equipment).toEqual(
      wanted.equipment.map((q) => `${q.slug}:${q.role}`).sort(),
    );
    expect(after.patterns).toEqual(
      wanted.patterns.map((p) => `${p.slug}:${String(p.rank)}`).sort(),
    );
    expect(after.planes).toEqual([]);
    // The workbook reference and the matched media are gone; a person's stays.
    expect(after.references).toEqual([`${OPENGYM_SOURCE.name}|${BENCH}`]);
    expect(after.media).toEqual(["thumbnail|User"]);
    // The old name stays searchable, tagged so media matching ignores it.
    expect(after.aliases).toEqual(
      [
        `${bench.name}|${LEGACY_ALIAS_SOURCE}`,
        `${wanted.name}|${OPENGYM_SOURCE.name}`,
      ].sort(),
    );
    const mediaCatalog = await readCatalog(importerDb);
    expect(mediaCatalog.find((row) => row.id === bench.id)?.aliases).toEqual([
      wanted.name,
    ]);

    // The plan, the workout and the record still point at the same row.
    const [plannedAfter] = await db
      .select()
      .from(plannedExercises)
      .where(eq(plannedExercises.id, planned.plannedId));
    expect(plannedAfter).toEqual(plannedBefore);
    const [log] = await db
      .select({ exerciseId: exerciseLogs.exerciseId })
      .from(exerciseLogs)
      .where(eq(exerciseLogs.id, history.logId));
    expect(log?.exerciseId).toBe(bench.id);
    const records = await db
      .select({ exerciseId: personalRecords.exerciseId })
      .from(personalRecords)
      .where(eq(personalRecords.userId, userId));
    expect(records).toEqual([{ exerciseId: bench.id }]);

    // Adopted once; the next run finds it already the entry's row.
    const again = await run({
      adoption: { "barbell-flat-bench-press": { openGymId: BENCH } },
    });
    expect(again.counts).toEqual({ ...ZERO, unchanged: 4 });
  });

  it("never turns an inactive row back on when it adopts it", async () => {
    const squat = await seedWorkbookRow(sources, {
      slug: "barbell-back-squat",
      active: false,
    });

    const outcome = await run({
      adoption: { "barbell-back-squat": { openGymId: SQUAT } },
    });

    expect(outcome.counts.adopted).toBe(1);
    expect((await rowBySlug("barbell-back-squat")).active).toBe(false);
    expect((await rowBySlug("barbell-back-squat")).id).toBe(squat.id);
  });

  it.each([
    ["modality", { modality: "isometric" as const }, "logged as isometric -> strength"],
    [
      "laterality",
      { laterality: "unilateral" as const },
      "sides unilateral -> bilateral",
    ],
    ["assisted flag", { assisted: true }, "assisted true -> false"],
    ["load-taking", { equipmentSlug: "bodyweight" }, "takes load false -> true"],
  ])(
    "refuses an adoption that would change the %s, and writes nothing",
    async (_field, difference, message) => {
      const row = await seedWorkbookRow(sources, {
        slug: "barbell-flat-bench-press",
        ...difference,
      });
      const before = await snapshotOf(row.id);
      const countsBefore = await tableCounts();

      const attempt = run({
        adoption: { "barbell-flat-bench-press": { openGymId: BENCH } },
      });

      await expect(attempt).rejects.toBeInstanceOf(OpenGymImportError);
      await expect(attempt).rejects.toThrow(message);
      expect(await snapshotOf(row.id)).toEqual(before);

      // Only the refusal itself is recorded.
      const countsAfter = await tableCounts();
      expect(countsAfter).toEqual({
        ...countsBefore,
        importRuns: (countsBefore.importRuns ?? 0) + 1,
      });
      const [refusal] = await db
        .select({ status: importRuns.status })
        .from(importRuns)
        .where(eq(importRuns.sourceName, OPENGYM_SOURCE.name));
      expect(refusal?.status).toBe("failed");
    },
  );

  it("refuses a map that hands a built-in row to an entry", async () => {
    await expect(
      run({ adoption: { "stationary-bike": { openGymId: BIKE } } }),
    ).rejects.toThrow("stationary-bike is not a workbook row");
  });

  it("retires only the workbook rows nothing needs, and never a protected one", async () => {
    const userId = await seedUser("protector");
    const inPlan = await seedWorkbookRow(sources, { slug: "in-live-plan" });
    const inDraft = await seedWorkbookRow(sources, { slug: "in-draft-plan" });
    const preferred = await seedWorkbookRow(sources, { slug: "preferred" });
    const restricted = await seedWorkbookRow(sources, { slug: "restricted" });
    const remembered = await seedWorkbookRow(sources, { slug: "remembered" });
    await seedWorkbookRow(sources, { slug: "kept-by-map" });
    const archivedOnly = await seedWorkbookRow(sources, { slug: "archived-only" });
    const unused = await seedWorkbookRow(sources, { slug: "unused" });
    await seedWorkbookRow(sources, { slug: "already-off", active: false });

    await seedPlannedRow(userId, inPlan.id, "active");
    await seedPlannedRow(userId, inDraft.id, "draft");
    const archived = await seedPlannedRow(userId, archivedOnly.id, "archived");
    await seedHistory(userId, archivedOnly, archived);
    await db.insert(userExercisePreferences).values({
      userId,
      exerciseId: preferred.id,
      favorite: true,
    });
    await db.insert(movementRestrictions).values({
      userId,
      description: "Sore shoulder",
      exerciseId: restricted.id,
    });
    await db.insert(exerciseNameMappings).values({
      userId,
      sourceName: "remembered",
      exerciseId: remembered.id,
    });
    const plannedRows = await db
      .select()
      .from(plannedExercises)
      .orderBy(plannedExercises.id);

    const outcome = await run({
      retireWorkbook: true,
      adoption: {
        "in-live-plan": { keep: "retire" },
        "kept-by-map": { keep: "legacy" },
        "archived-only": { keep: "retire" },
      },
    });

    expect(outcome.counts).toEqual({ ...ZERO, inserted: 4, legacy: 6, retired: 2 });
    expect(outcome.notes.join("\n")).toContain("in-live-plan");

    const active = await db
      .select({ slug: exercises.slug, active: exercises.active })
      .from(exercises)
      .where(eq(exercises.sourceId, sources.workbook))
      .orderBy(exercises.slug);
    expect(active).toEqual([
      { slug: "already-off", active: false },
      { slug: "archived-only", active: false },
      { slug: "in-draft-plan", active: true },
      { slug: "in-live-plan", active: true },
      { slug: "kept-by-map", active: true },
      { slug: "preferred", active: true },
      { slug: "remembered", active: true },
      { slug: "restricted", active: true },
      { slug: "unused", active: false },
    ]);

    // No planned row is rewritten, live or archived.
    expect(
      await db.select().from(plannedExercises).orderBy(plannedExercises.id),
    ).toEqual(plannedRows);

    // Every workbook demo link is gone; other media stays.
    const demoLinks = await db
      .select({ id: exerciseMedia.id })
      .from(exerciseMedia)
      .where(
        and(
          eq(exerciseMedia.kind, "external_demo_url"),
          eq(exerciseMedia.sourceId, sources.workbook),
        ),
      );
    expect(demoLinks).toEqual([]);

    // Name matching offers no retired row.
    const offered = new Set((await findMatchingCatalog(userId)).map((row) => row.id));
    expect(offered.has(archivedOnly.id)).toBe(false);
    expect(offered.has(unused.id)).toBe(false);
    expect(offered.has(inPlan.id)).toBe(true);
  });

  it("writes nothing on a dry run, and reports what the real run then does", async () => {
    const bench = await seedWorkbookRow(sources, { slug: "barbell-flat-bench-press" });
    await seedWorkbookRow(sources, { slug: "unused" });
    const options = {
      retireWorkbook: true,
      adoption: { "barbell-flat-bench-press": { openGymId: BENCH } },
    };
    const countsBefore = await tableCounts();
    const benchBefore = await snapshotOf(bench.id);

    const dry = await run({ ...options, dryRun: true });

    expect(dry.dryRun).toBe(true);
    expect(dry.importRunId).toBeNull();
    expect(await tableCounts()).toEqual(countsBefore);
    expect(await snapshotOf(bench.id)).toEqual(benchBefore);

    const real = await run(options);
    expect(real.counts).toEqual(dry.counts);
    expect(real.counts).toEqual({ ...ZERO, inserted: 3, adopted: 1, retired: 1 });
  });
});
