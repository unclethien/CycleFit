import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { uuidv7 } from "uuidv7";

import * as schema from "../../db/schema/index.ts";
import {
  conflictWarning,
  duplicateWarning,
  emptyExistingIndex,
  findExisting,
  type ExistingIndex,
} from "./dedupe.ts";
import { deriveAssisted, deriveModality } from "./modality.ts";
import {
  MissingExerciseNameError,
  normalizeRow,
  slugify,
  type ImportWarning,
  type NormalizedExercise,
} from "./normalize.ts";
import { HeaderMismatchError, parseWorkbookBuffer, type ParsedRow } from "./parser.ts";
import {
  emptyReport,
  headerFailureReport,
  ReportBuilder,
  type ImportReport,
  type RecordStatus,
} from "./report.ts";

/**
 * The import pipeline's write stage (docs/EXERCISE_IMPORT.md "Transactional
 * import", "Dry-run mode", "Idempotency").
 *
 * A completed non-dry run is ONE transaction. Partial imports of a ~3,240-row
 * reference dataset are worse than an all-or-nothing retry: there is no user
 * data at stake, and a half-populated library is harder to reason about than an
 * empty one. Row-level problems null a field and record a warning; they never
 * abort. Only a header mismatch stops the run, and it does so before the
 * transaction opens.
 *
 * Writes are batched rather than per-row because 3,240 rows across seven tables
 * is ~20k statements one at a time, which would blow the 60 s budget on round
 * trips alone.
 *
 * The database handle is injected: this module runs under plain `node` from
 * scripts/import-exercises.ts, where importing the app's db client would pull
 * in `server-only` (which throws) and the full env contract (which migrations
 * deliberately avoid needing — see scripts/db-migrate.ts).
 */

export type ImporterDatabase = NodePgDatabase<typeof schema>;

/**
 * What the pipeline actually needs from a database handle.
 *
 * Narrowed to the four query builders so the transaction object can be passed
 * around without an `as unknown as` cast claiming it is a full
 * `NodePgDatabase` (it is a `PgTransaction`, which has no `.transaction()`).
 * Every write goes through this one object, which is what keeps the run inside
 * a single transaction; a future call to something outside this set becomes a
 * type error rather than a runtime surprise.
 */
type QueryRunner = Pick<ImporterDatabase, "select" | "insert" | "update" | "delete">;

/** Provenance constants for this workbook (docs/DATA_SOURCES.md). */
export const SOURCE_NAME = "Functional Fitness Exercise Database";
export const SOURCE_VERSION = "2.9";
export const SOURCE_URL = "https://strengthtoovercome.com";
export const SOURCE_LICENSE = "personal use only — see docs/DATA_SOURCES.md";
export const SOURCE_ATTRIBUTION = "Strength to Overcome (strengthtoovercome.com)";

/**
 * Media rows link out to third-party YouTube videos the workbook's author does
 * not own. Never downloaded or rehosted.
 */
export const MEDIA_LICENSE = "third-party YouTube content, reference only";

const ENTITY_TYPE_EXERCISE = "exercise";

/** Keeps every batched INSERT under Postgres' 65535 bound parameters. */
const EXERCISE_CHUNK = 500;
const JOIN_CHUNK = 2000;

export type ImportStatus = "completed" | "failed" | "refused";

export type ImportOutcome = {
  status: ImportStatus;
  /** Null when the run was refused before any bookkeeping row was written. */
  importRunId: string | null;
  fileHash: string;
  dryRun: boolean;
  rowsSeen: number;
  report: ImportReport;
  /** Set when status is `refused` or `failed`. */
  message?: string;
};

export type ImportOptions = {
  db: ImporterDatabase;
  filePath: string;
  dryRun?: boolean;
  /** Re-run a file whose hash already completed once. */
  force?: boolean;
};

type PlannedRow = {
  parsed: ParsedRow;
  normalized: NormalizedExercise | null;
  status: RecordStatus;
  /** Null for dry runs, failures, and skips. */
  exerciseId: string | null;
  warnings: ImportWarning[];
};

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
}

export function hashFile(contents: Buffer): string {
  return createHash("sha256").update(contents).digest("hex");
}

/**
 * Stable comparison key for "did this source row change since last import".
 * Compares the verbatim row, so a change anywhere in the sheet counts — even in
 * a column this importer does not map.
 */
function rawSignature(raw: Record<string, string | null>): string {
  const keys = Object.keys(raw).sort();
  return JSON.stringify(keys.map((key) => [key, raw[key] ?? null]));
}

async function loadExistingIndex(
  tx: QueryRunner,
  sourceId: string | null,
): Promise<ExistingIndex> {
  const index = emptyExistingIndex();

  const exerciseRows = await tx
    .select({
      id: schema.exercises.id,
      slug: schema.exercises.slug,
      createdBy: schema.exercises.createdBy,
    })
    .from(schema.exercises);

  for (const row of exerciseRows) {
    index.bySlug.set(row.slug, row.id);
    // The importer never sets `created_by`; the custom-exercise form does. That
    // makes a non-null value the marker for "a person wrote this", and the
    // importer owns none of them.
    if (row.createdBy !== null) index.userAuthored.add(row.id);
  }

  const aliasRows = await tx
    .select({
      exerciseId: schema.exerciseAliases.exerciseId,
      normalizedAlias: schema.exerciseAliases.normalizedAlias,
    })
    .from(schema.exerciseAliases)
    // The catalog's aliases only: a user's own name for a clip is not a match
    // key for the shared dataset.
    .where(isNull(schema.exerciseAliases.ownerId));

  for (const row of aliasRows) {
    // First alias wins; an alias pointing at two exercises is a data problem
    // the importer cannot resolve, and overwriting would hide it.
    if (!index.byNormalizedAlias.has(row.normalizedAlias)) {
      index.byNormalizedAlias.set(row.normalizedAlias, row.exerciseId);
    }
  }

  if (sourceId !== null) {
    const referenceRows = await tx
      .select({
        externalId: schema.externalReferences.externalId,
        entityId: schema.externalReferences.entityId,
      })
      .from(schema.externalReferences)
      .where(
        and(
          eq(schema.externalReferences.sourceId, sourceId),
          eq(schema.externalReferences.entityType, ENTITY_TYPE_EXERCISE),
        ),
      );

    for (const row of referenceRows) {
      index.byExternalId.set(row.externalId, row.entityId);
    }
  }

  return index;
}

/**
 * Verbatim rows from the most recent successful import of this source, keyed by
 * the exercise they produced. Lets a re-import tell "unchanged" from "changed"
 * exactly, rather than re-writing every matched row on every run.
 */
async function loadPreviousSignatures(tx: QueryRunner): Promise<Map<string, string>> {
  const signatures = new Map<string, string>();

  const [latestRun] = await tx
    .select({ id: schema.importRuns.id })
    .from(schema.importRuns)
    .where(
      and(
        eq(schema.importRuns.sourceName, SOURCE_NAME),
        eq(schema.importRuns.status, "completed"),
        eq(schema.importRuns.dryRun, false),
      ),
    )
    .orderBy(desc(schema.importRuns.startedAt))
    .limit(1);

  if (!latestRun) return signatures;

  const records = await tx
    .select({
      exerciseId: schema.exerciseImportRecords.exerciseId,
      rawData: schema.exerciseImportRecords.rawData,
    })
    .from(schema.exerciseImportRecords)
    .where(
      and(
        eq(schema.exerciseImportRecords.importRunId, latestRun.id),
        isNotNull(schema.exerciseImportRecords.exerciseId),
      ),
    );

  for (const record of records) {
    if (record.exerciseId === null) continue;

    signatures.set(
      record.exerciseId,
      rawSignature(record.rawData as Record<string, string | null>),
    );
  }

  return signatures;
}

async function findSource(tx: QueryRunner): Promise<string | null> {
  const [existing] = await tx
    .select({ id: schema.exerciseSources.id })
    .from(schema.exerciseSources)
    .where(
      and(
        eq(schema.exerciseSources.name, SOURCE_NAME),
        eq(schema.exerciseSources.version, SOURCE_VERSION),
      ),
    )
    .limit(1);

  return existing?.id ?? null;
}

async function ensureSource(tx: QueryRunner): Promise<string> {
  const existing = await findSource(tx);
  if (existing !== null) return existing;

  const [created] = await tx
    .insert(schema.exerciseSources)
    .values({
      name: SOURCE_NAME,
      version: SOURCE_VERSION,
      url: SOURCE_URL,
      license: SOURCE_LICENSE,
      attribution: SOURCE_ATTRIBUTION,
      kind: "dataset",
    })
    .returning({ id: schema.exerciseSources.id });

  if (!created) throw new Error("Failed to create exercise_sources row.");

  return created.id;
}

type TaxonomyMaps = {
  muscles: Map<string, string>;
  equipment: Map<string, string>;
  movementPatterns: Map<string, string>;
};

/**
 * Upserts the controlled taxonomies and returns name → id maps.
 *
 * Muscles are inserted parentless first and re-parented afterwards: the broad
 * group (column F) is itself a muscle row, so a single insert pass would have
 * to order children after parents, and a name can arrive as a child before it
 * is ever seen as a group.
 */
async function upsertTaxonomies(
  tx: QueryRunner,
  rows: NormalizedExercise[],
): Promise<TaxonomyMaps> {
  const muscleSpecs = new Map<
    string,
    { slug: string; region: string | null; parentName: string | null }
  >();
  const equipmentNames = new Map<string, string>();
  const patternNames = new Map<string, string>();

  /**
   * Pass 1: tally, do not decide.
   *
   * A muscle's group is decided by majority across the whole file rather than
   * by whichever row mentions it first. Column F describes the *exercise's*
   * target group, not the anatomy of every muscle the row lists, and v2.9 is
   * inconsistent: 9 of 42 specific muscles have a first-occurrence group that
   * disagrees with their own majority, which is how "Anterior Deltoids" ends up
   * under Abdominals off a single core exercise against 359 rows that say
   * Shoulders. Majority is also stable — re-importing the same file reproduces
   * it, where first-occurrence depends on row order.
   */
  const allMuscleNames = new Set<string>();
  const groupNames = new Set<string>();
  const regionTallies = new Map<string, Map<string, number>>();

  for (const row of rows) {
    for (const muscle of row.muscles) {
      allMuscleNames.add(muscle.name);

      // A name used as a target group is a root of the tree. Only one name in
      // v2.9 appears both ways (Trapezius, 19 times as a group against 6 as a
      // specific), and it is genuinely a group.
      if (muscle.role === "target") {
        groupNames.add(muscle.name);
        continue;
      }

      if (muscle.region === null || muscle.region === muscle.name) continue;

      const tally = regionTallies.get(muscle.name) ?? new Map<string, number>();
      tally.set(muscle.region, (tally.get(muscle.region) ?? 0) + 1);
      regionTallies.set(muscle.name, tally);
    }

    for (const item of row.equipment) {
      if (!equipmentNames.has(item.name)) {
        equipmentNames.set(item.name, slugify(item.name));
      }
    }

    for (const pattern of row.movementPatterns) {
      if (!patternNames.has(pattern.name)) {
        patternNames.set(pattern.name, slugify(pattern.name));
      }
    }
  }

  /** Most-cited group for a muscle; ties break alphabetically so runs agree. */
  const modalRegion = (name: string): string | null => {
    const tally = regionTallies.get(name);
    if (!tally) return null;

    let best: string | null = null;
    let bestCount = -1;

    for (const [region, count] of [...tally].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (count > bestCount) {
        best = region;
        bestCount = count;
      }
    }

    return best;
  };

  // Pass 2: decide, now that every row has been counted.
  for (const name of allMuscleNames) {
    if (groupNames.has(name)) {
      muscleSpecs.set(name, {
        slug: slugify(name),
        region: null,
        parentName: null,
      });
      continue;
    }

    const region = modalRegion(name);

    muscleSpecs.set(name, { slug: slugify(name), region, parentName: region });
  }

  const muscleValues = [...muscleSpecs.entries()].map(([name, spec]) => ({
    name,
    slug: spec.slug,
    region: spec.region,
  }));

  // The conflict target is `name`, not "any unique constraint on the table".
  // These tables are unique on BOTH name and slug, and an untargeted
  // ON CONFLICT DO NOTHING would swallow a slug collision between two
  // different names — the second name would silently fail to insert, and
  // `writeExerciseRows` would then drop that exercise's link to it without a
  // warning anywhere. Targeting `name` turns that into a loud unique-violation
  // on `slug` instead, matching how the rest of the pipeline behaves: hard-fail
  // on a structural surprise, warn-and-null only on known-dirty row data.
  // (No collision exists in v2.9 — 57 muscles, 39 equipment, 40 patterns — but
  // nothing structurally prevents one in a later version.)
  for (const batch of chunk(muscleValues, JOIN_CHUNK)) {
    if (batch.length === 0) continue;
    await tx
      .insert(schema.muscles)
      .values(batch)
      .onConflictDoNothing({ target: schema.muscles.name });
  }

  for (const batch of chunk(
    [...equipmentNames.entries()].map(([name, slug]) => ({ name, slug })),
    JOIN_CHUNK,
  )) {
    if (batch.length === 0) continue;
    await tx
      .insert(schema.equipment)
      .values(batch)
      .onConflictDoNothing({ target: schema.equipment.name });
  }

  for (const batch of chunk(
    [...patternNames.entries()].map(([name, slug]) => ({ name, slug })),
    JOIN_CHUNK,
  )) {
    if (batch.length === 0) continue;
    await tx
      .insert(schema.movementPatterns)
      .values(batch)
      .onConflictDoNothing({ target: schema.movementPatterns.name });
  }

  const maps: TaxonomyMaps = {
    muscles: new Map(),
    equipment: new Map(),
    movementPatterns: new Map(),
  };

  for (const row of await tx
    .select({ id: schema.muscles.id, name: schema.muscles.name })
    .from(schema.muscles)) {
    maps.muscles.set(row.name, row.id);
  }

  for (const row of await tx
    .select({ id: schema.equipment.id, name: schema.equipment.name })
    .from(schema.equipment)) {
    maps.equipment.set(row.name, row.id);
  }

  for (const row of await tx
    .select({ id: schema.movementPatterns.id, name: schema.movementPatterns.name })
    .from(schema.movementPatterns)) {
    maps.movementPatterns.set(row.name, row.id);
  }

  // Second pass: link specific muscles to their broad group.
  for (const [name, spec] of muscleSpecs) {
    if (spec.parentName === null) continue;

    const childId = maps.muscles.get(name);
    const parentId = maps.muscles.get(spec.parentName);
    if (childId === undefined || parentId === undefined) continue;

    await tx
      .update(schema.muscles)
      .set({ parentId })
      .where(and(eq(schema.muscles.id, childId), sql`"parent_id" is null`));
  }

  return maps;
}

/** Deletes the source-derived join rows for exercises being re-imported. */
async function clearJoinRows(
  tx: QueryRunner,
  exerciseIds: string[],
  sourceId: string,
): Promise<void> {
  for (const batch of chunk(exerciseIds, JOIN_CHUNK)) {
    if (batch.length === 0) continue;

    await tx
      .delete(schema.exerciseMuscles)
      .where(inArray(schema.exerciseMuscles.exerciseId, batch));
    await tx
      .delete(schema.exerciseEquipment)
      .where(inArray(schema.exerciseEquipment.exerciseId, batch));
    await tx
      .delete(schema.exerciseMovementPatterns)
      .where(inArray(schema.exerciseMovementPatterns.exerciseId, batch));
    await tx
      .delete(schema.exercisePlanes)
      .where(inArray(schema.exercisePlanes.exerciseId, batch));

    // Only this source's media: a user-added thumbnail must survive a re-import.
    await tx
      .delete(schema.exerciseMedia)
      .where(
        and(
          inArray(schema.exerciseMedia.exerciseId, batch),
          eq(schema.exerciseMedia.sourceId, sourceId),
        ),
      );
  }
}

async function writeExerciseRows(
  tx: QueryRunner,
  planned: PlannedRow[],
  sourceId: string,
  taxonomies: TaxonomyMaps,
): Promise<void> {
  const created = planned.filter((row) => row.status === "created");
  const updated = planned.filter((row) => row.status === "updated");

  const provenance = {
    sourceId,
    sourceVersion: SOURCE_VERSION,
    attribution: SOURCE_ATTRIBUTION,
    license: SOURCE_LICENSE,
  };

  for (const batch of chunk(created, EXERCISE_CHUNK)) {
    if (batch.length === 0) continue;

    await tx.insert(schema.exercises).values(
      batch.map((row) => {
        const normalized = row.normalized;
        if (!normalized || row.exerciseId === null) {
          throw new Error("Planned create row is missing normalized data.");
        }

        return {
          id: row.exerciseId,
          name: normalized.name,
          slug: normalized.slug,
          modality: normalized.modality,
          // Only a new row derives it. The update below leaves the column out,
          // so a re-import never clears a flag someone set or corrected.
          assisted: deriveAssisted(normalized.name, normalized.modality),
          laterality: normalized.laterality,
          difficulty: normalized.difficulty,
          mechanics: normalized.mechanics,
          category: normalized.category,
          bodyRegion: normalized.bodyRegion,
          posture: normalized.posture,
          loadType: normalized.loadType,
          forceType: normalized.forceType,
          externalSourceId: normalized.normalizedAlias,
          ...provenance,
        };
      }),
    );
  }

  // Updates are one statement each: they only happen when the workbook itself
  // changed, which is rare, and a bulk UPDATE ... FROM (VALUES ...) would trade
  // real readability for speed nobody is waiting on.
  for (const row of updated) {
    const normalized = row.normalized;
    if (!normalized || row.exerciseId === null) continue;

    await tx
      .update(schema.exercises)
      .set({
        name: normalized.name,
        slug: normalized.slug,
        modality: normalized.modality,
        laterality: normalized.laterality,
        difficulty: normalized.difficulty,
        mechanics: normalized.mechanics,
        category: normalized.category,
        bodyRegion: normalized.bodyRegion,
        posture: normalized.posture,
        loadType: normalized.loadType,
        forceType: normalized.forceType,
        externalSourceId: normalized.normalizedAlias,
        ...provenance,
      })
      .where(eq(schema.exercises.id, row.exerciseId));
  }

  const writable = [...created, ...updated];

  const muscleRows: (typeof schema.exerciseMuscles.$inferInsert)[] = [];
  const equipmentRows: (typeof schema.exerciseEquipment.$inferInsert)[] = [];
  const patternRows: (typeof schema.exerciseMovementPatterns.$inferInsert)[] = [];
  const planeRows: (typeof schema.exercisePlanes.$inferInsert)[] = [];
  const mediaRows: (typeof schema.exerciseMedia.$inferInsert)[] = [];
  const aliasRows: (typeof schema.exerciseAliases.$inferInsert)[] = [];
  const referenceRows: (typeof schema.externalReferences.$inferInsert)[] = [];

  for (const row of writable) {
    const normalized = row.normalized;
    const exerciseId = row.exerciseId;
    if (!normalized || exerciseId === null) continue;

    for (const muscle of normalized.muscles) {
      const muscleId = taxonomies.muscles.get(muscle.name);
      if (muscleId === undefined) continue;

      muscleRows.push({ exerciseId, muscleId, role: muscle.role });
    }

    for (const item of normalized.equipment) {
      const equipmentId = taxonomies.equipment.get(item.name);
      if (equipmentId === undefined) continue;

      equipmentRows.push({
        exerciseId,
        equipmentId,
        role: item.role,
        quantity: item.quantity,
      });
    }

    for (const pattern of normalized.movementPatterns) {
      const movementPatternId = taxonomies.movementPatterns.get(pattern.name);
      if (movementPatternId === undefined) continue;

      patternRows.push({ exerciseId, movementPatternId, rank: pattern.rank });
    }

    for (const plane of normalized.planes) {
      planeRows.push({ exerciseId, plane: plane.plane, rank: plane.rank });
    }

    for (const media of normalized.media) {
      mediaRows.push({
        exerciseId,
        kind: "external_demo_url",
        externalUrl: media.url,
        position: media.position,
        sourceId,
        license: MEDIA_LICENSE,
        attribution: MEDIA_LICENSE,
      });
    }

    aliasRows.push({
      exerciseId,
      alias: normalized.name,
      normalizedAlias: normalized.normalizedAlias,
      source: SOURCE_NAME,
    });

    referenceRows.push({
      entityType: ENTITY_TYPE_EXERCISE,
      entityId: exerciseId,
      sourceId,
      externalId: normalized.normalizedAlias,
    });
  }

  for (const batch of chunk(muscleRows, JOIN_CHUNK)) {
    if (batch.length > 0) {
      await tx.insert(schema.exerciseMuscles).values(batch).onConflictDoNothing();
    }
  }

  for (const batch of chunk(equipmentRows, JOIN_CHUNK)) {
    if (batch.length > 0) {
      await tx.insert(schema.exerciseEquipment).values(batch).onConflictDoNothing();
    }
  }

  for (const batch of chunk(patternRows, JOIN_CHUNK)) {
    if (batch.length > 0) {
      await tx
        .insert(schema.exerciseMovementPatterns)
        .values(batch)
        .onConflictDoNothing();
    }
  }

  for (const batch of chunk(planeRows, JOIN_CHUNK)) {
    if (batch.length > 0) {
      await tx.insert(schema.exercisePlanes).values(batch).onConflictDoNothing();
    }
  }

  for (const batch of chunk(mediaRows, JOIN_CHUNK)) {
    if (batch.length > 0) await tx.insert(schema.exerciseMedia).values(batch);
  }

  for (const batch of chunk(aliasRows, JOIN_CHUNK)) {
    if (batch.length > 0) {
      await tx.insert(schema.exerciseAliases).values(batch).onConflictDoNothing();
    }
  }

  for (const batch of chunk(referenceRows, JOIN_CHUNK)) {
    if (batch.length > 0) {
      await tx.insert(schema.externalReferences).values(batch).onConflictDoNothing();
    }
  }
}

/**
 * Decides create / update / skip / fail for every parsed row, without touching
 * the database. Runs identically for dry and real runs, which is what makes
 * dry-run parity a property of the design rather than a thing to remember.
 */
function planRows(
  rows: ParsedRow[],
  index: ExistingIndex,
  previousSignatures: Map<string, string>,
): PlannedRow[] {
  const planned: PlannedRow[] = [];
  const seenInRun = new Map<string, ParsedRow>();

  for (const parsed of rows) {
    let normalized: NormalizedExercise;

    try {
      normalized = normalizeRow(parsed, deriveModality);
    } catch (error) {
      if (!(error instanceof MissingExerciseNameError)) throw error;

      planned.push({
        parsed,
        normalized: null,
        status: "failed",
        exerciseId: null,
        warnings: [
          {
            field: "name",
            message: "Row has no exercise name; nothing to identify it by",
            value: null,
          },
        ],
      });
      continue;
    }

    const firstOccurrence = seenInRun.get(normalized.normalizedAlias);

    if (firstOccurrence) {
      planned.push({
        parsed,
        normalized,
        status: "skipped_duplicate",
        exerciseId: null,
        warnings: [...normalized.warnings, duplicateWarning(firstOccurrence, parsed)],
      });
      continue;
    }

    seenInRun.set(normalized.normalizedAlias, parsed);

    const existing = findExisting(index, normalized);

    if (existing.outcome === "new") {
      planned.push({
        parsed,
        normalized,
        // Ids are minted here, before any write, so join rows can be built in
        // memory instead of round-tripping for each RETURNING id.
        status: "created",
        exerciseId: uuidv7(),
        warnings: normalized.warnings,
      });
      continue;
    }

    if (existing.outcome === "conflict") {
      // The row names an exercise a person created. Overwriting it would
      // destroy their work, and creating alongside it would violate the slug
      // uniqueness constraint, so the only honest outcome is to import neither
      // and say so. `failed` rather than a new status: the row did not import,
      // the existing enum already says that, and the warning carries the why.
      planned.push({
        parsed,
        normalized,
        status: "failed",
        exerciseId: null,
        warnings: [
          ...normalized.warnings,
          conflictWarning(
            existing.kind,
            existing.kind === "slug" ? normalized.slug : normalized.name,
          ),
        ],
      });
      continue;
    }

    const previous = previousSignatures.get(existing.exerciseId);
    const unchanged = previous !== undefined && previous === rawSignature(parsed.raw);

    // No "already imported" note in `warnings`: `status` already says it, and
    // on an idempotent re-run of the full file 3,240 such notes would crowd
    // every real warning out of the report's bounded sample.
    planned.push({
      parsed,
      normalized,
      status: unchanged ? "skipped_duplicate" : "updated",
      exerciseId: existing.exerciseId,
      warnings: normalized.warnings,
    });
  }

  return planned;
}

async function writeImportRecords(
  tx: QueryRunner,
  importRunId: string,
  planned: PlannedRow[],
  dryRun: boolean,
): Promise<void> {
  const values = planned.map((row) => ({
    importRunId,
    // Dry runs never claim to have produced an exercise, even when they know
    // which one a row would have matched.
    exerciseId: dryRun ? null : row.exerciseId,
    sourceRowNumber: row.parsed.sourceRowNumber,
    rawData: row.parsed.raw,
    status: row.status,
    warnings: row.warnings.length > 0 ? row.warnings : null,
  }));

  for (const batch of chunk(values, JOIN_CHUNK)) {
    if (batch.length > 0) await tx.insert(schema.exerciseImportRecords).values(batch);
  }
}

/**
 * Runs the whole pipeline for one file.
 *
 * Never throws for data problems — those become warnings, statuses, and a
 * report. It throws only for genuine faults (unreadable file, database error).
 */
export async function runImport(options: ImportOptions): Promise<ImportOutcome> {
  const { db, filePath } = options;
  const dryRun = options.dryRun ?? false;
  const force = options.force ?? false;

  const startedAt = Date.now();
  const contents = readFileSync(filePath);
  const fileHash = hashFile(contents);

  let rows: ParsedRow[];

  try {
    rows = parseWorkbookBuffer(contents).rows;
  } catch (error) {
    if (!(error instanceof HeaderMismatchError)) throw error;

    // Audit history matters even here: a failed run is evidence the file
    // changed shape, and that is exactly what someone will want to look up.
    const report = headerFailureReport(error.diff, Date.now() - startedAt);

    const [run] = await db
      .insert(schema.importRuns)
      .values({
        sourceName: SOURCE_NAME,
        sourceVersion: SOURCE_VERSION,
        fileHash,
        kind: "exercise_excel",
        dryRun,
        status: "failed",
        completedAt: new Date(),
        report,
      })
      .returning({ id: schema.importRuns.id });

    return {
      status: "failed",
      importRunId: run?.id ?? null,
      fileHash,
      dryRun,
      rowsSeen: 0,
      report,
      message: error.message,
    };
  }

  if (!dryRun && !force) {
    const [previous] = await db
      .select({ id: schema.importRuns.id })
      .from(schema.importRuns)
      .where(
        and(
          eq(schema.importRuns.sourceName, SOURCE_NAME),
          eq(schema.importRuns.fileHash, fileHash),
          eq(schema.importRuns.status, "completed"),
          eq(schema.importRuns.dryRun, false),
        ),
      )
      .limit(1);

    if (previous) {
      return {
        status: "refused",
        importRunId: null,
        fileHash,
        dryRun,
        rowsSeen: rows.length,
        report: emptyReport(Date.now() - startedAt),
        message:
          `This exact file (sha256 ${fileHash.slice(0, 12)}…) already completed ` +
          `an import (run ${previous.id}). Re-run with --force to import it again.`,
      };
    }
  }

  return db.transaction(async (tx) => {
    const transaction: QueryRunner = tx;

    const [run] = await transaction
      .insert(schema.importRuns)
      .values({
        sourceName: SOURCE_NAME,
        sourceVersion: SOURCE_VERSION,
        fileHash,
        kind: "exercise_excel",
        dryRun,
        status: "running",
        rowsSeen: rows.length,
      })
      .returning({ id: schema.importRuns.id });

    if (!run) throw new Error("Failed to create import_runs row.");

    // A dry run must not create the source row — it would be a write to the
    // knowledge base, and it would make the next real run see a different
    // starting state, breaking dry-run parity.
    const sourceId = dryRun
      ? await findSource(transaction)
      : await ensureSource(transaction);

    const index = await loadExistingIndex(transaction, sourceId);
    const previousSignatures = await loadPreviousSignatures(transaction);
    const planned = planRows(rows, index, previousSignatures);

    const builder = new ReportBuilder();

    for (const row of planned) {
      builder.countRow(row.status);
      builder.addWarnings(row.parsed.sourceRowNumber, row.warnings);
    }

    if (!dryRun && sourceId !== null) {
      const writable = planned.filter(
        (row) => row.status === "created" || row.status === "updated",
      );

      const normalizedRows = writable
        .map((row) => row.normalized)
        .filter((value): value is NormalizedExercise => value !== null);

      const taxonomies = await upsertTaxonomies(transaction, normalizedRows);

      const reimported = planned
        .filter((row) => row.status === "updated" && row.exerciseId !== null)
        .map((row) => row.exerciseId as string);

      await clearJoinRows(transaction, reimported, sourceId);
      await writeExerciseRows(transaction, planned, sourceId, taxonomies);
    }

    await writeImportRecords(transaction, run.id, planned, dryRun);

    const report = builder.build(Date.now() - startedAt);

    await transaction
      .update(schema.importRuns)
      .set({
        status: "completed",
        completedAt: new Date(),
        rowsSeen: rows.length,
        rowsCreated: builder.rowsCreated,
        rowsUpdated: builder.rowsUpdated,
        rowsSkipped: builder.rowsSkipped,
        rowsFailed: builder.rowsFailed,
        report,
      })
      .where(eq(schema.importRuns.id, run.id));

    return {
      status: "completed" as const,
      importRunId: run.id,
      fileHash,
      dryRun,
      rowsSeen: rows.length,
      report,
    };
  });
}
