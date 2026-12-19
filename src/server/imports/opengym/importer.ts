import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import { LOADED_EQUIPMENT } from "../../../lib/exercises/loaded-equipment.ts";
import { normalizeAlias } from "../../../lib/exercises/normalize.ts";
import * as schema from "../../db/schema/index.ts";
import {
  adoptionMapSchema,
  LEGACY_ALIAS_SOURCE,
  type AdoptionMap,
} from "./adoption-map.ts";
import { bundleSchema, type Bundle } from "./bundle-schema.ts";
import builtinDuplicatesJson from "./data/builtin-duplicates.json" with { type: "json" };
import {
  EQUIPMENT_VOCABULARY,
  MUSCLE_VOCABULARY,
  OPENGYM_SOURCE,
  PATTERN_VOCABULARY,
  toCatalogRow,
  type CatalogRowSpec,
  type EquipmentSlug,
  type MuscleSlug,
  type PatternSlug,
} from "./taxonomy.ts";

/**
 * Load the openGym bundle into the exercise catalog (`pnpm import:exercises`).
 *
 * One transaction: a run either applies in full or leaves the catalog as it
 * was. A second run over the same bundle and map changes nothing and reports
 * every entry unchanged, because each owned row is compared with what the
 * bundle says it should be rather than rewritten on every run.
 *
 * What the importer may write is decided by identity, never by name:
 *
 * - A row is the openGym source's when an `external_references` row of that
 *   source names it. Nothing matches by slug or alias across sources, so a
 *   built-in cardio row or a person's own exercise is never written.
 * - A workbook row changes hands only through the reviewed adoption map, and
 *   only when its modality, laterality, assisted flag and load-taking match the
 *   entry, because session start and History read those from the live row.
 *   An adopted row keeps its id, slug and `active` flag, so every plan, log and
 *   record that points at it keeps working.
 * - Every other entry becomes a new row, its slug suffixed against every slug
 *   already in the table, retired rows and built-ins included.
 * - Bundle entries that repeat a built-in cardio session are skipped
 *   (`data/builtin-duplicates.json`).
 *
 * `--retire-workbook` turns off the workbook rows that nothing still needs:
 * a row a non-archived plan, a preference, an exercise restriction or a
 * remembered import name points at is kept as it is. Planned rows are never
 * rewritten by any path here.
 *
 * The database handle is injected, and every import is relative, for the
 * reason the workbook importer gives: this runs under plain `node` from
 * scripts/import-opengym.ts inside the runtime image, where the app's db client
 * would pull in `server-only` and the full environment contract.
 */

export type ImporterDatabase = NodePgDatabase<typeof schema>;

/** The query builders a run needs; the transaction object satisfies it. */
export type QueryRunner = Pick<
  ImporterDatabase,
  "select" | "selectDistinct" | "insert" | "update" | "delete"
>;

/** The workbook's `exercise_sources.name`, as its importer wrote it. */
export const WORKBOOK_SOURCE_NAME = "Functional Fitness Exercise Database";

export const DEFAULT_BUNDLE_PATH = fileURLToPath(
  new URL("./data/exercises.json", import.meta.url),
);
export const DEFAULT_ADOPTION_MAP_PATH = fileURLToPath(
  new URL("./data/adoption-map.json", import.meta.url),
);

const ENTITY_TYPE_EXERCISE = "exercise";

/** Keeps every batched statement well under Postgres' 65535 bound parameters. */
const EXERCISE_CHUNK = 500;
const JOIN_CHUNK = 2000;

/** Media a person added (none yet) survives an adoption; everything else goes. */
const PERSONAL_SOURCE_KINDS = ["user", "inspiration"] as const;

// ---------------------------------------------------------------------------
// Reviewed inputs
// ---------------------------------------------------------------------------

/**
 * Bundle entries that repeat a built-in cardio session, by upstream id, with
 * the built-in row each one repeats. Variations a built-in does not cover (a
 * recumbent or air bike, a stepmill, backward treadmill walking) are not here.
 */
export const builtinDuplicatesSchema = z.record(
  z.string().regex(/^\d{4,5}$/),
  z.strictObject({
    builtIn: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    note: z.string().min(1).max(300),
  }),
);

export type BuiltinDuplicates = z.infer<typeof builtinDuplicatesSchema>;

export const BUILTIN_DUPLICATES: BuiltinDuplicates =
  builtinDuplicatesSchema.parse(builtinDuplicatesJson);

/** A run the importer refused. Nothing was written. */
export class OpenGymImportError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      problems.length === 1
        ? (problems[0] as string)
        : `${String(problems.length)} problems:\n${problems.map((line) => `  - ${line}`).join("\n")}`,
    );
    this.name = "OpenGymImportError";
    this.problems = problems;
  }
}

function readJson(path: string, what: string): unknown {
  let text: string;

  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new OpenGymImportError([
      `Could not read the ${what} at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new OpenGymImportError([
      `The ${what} at ${path} is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
}

export function loadBundle(path: string = DEFAULT_BUNDLE_PATH): Bundle {
  const parsed = bundleSchema.safeParse(readJson(path, "bundle"));
  if (!parsed.success) {
    throw new OpenGymImportError([
      `The bundle at ${path} is invalid:\n${z.prettifyError(parsed.error)}`,
    ]);
  }
  return parsed.data;
}

export function loadAdoptionMap(path: string = DEFAULT_ADOPTION_MAP_PATH): AdoptionMap {
  const parsed = adoptionMapSchema.safeParse(readJson(path, "adoption map"));
  if (!parsed.success) {
    throw new OpenGymImportError([
      `The adoption map at ${path} is invalid:\n${z.prettifyError(parsed.error)}`,
    ]);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// Outcome
// ---------------------------------------------------------------------------

export type ImportCounts = {
  /** New catalog rows. */
  inserted: number;
  /** openGym rows the bundle changed. */
  updated: number;
  /** Workbook rows rewritten from their mapped entry this run. */
  adopted: number;
  /** Workbook rows kept active and unchanged: protected, or mapped to legacy. */
  legacy: number;
  /** openGym rows already matching the bundle. */
  unchanged: number;
  /** Workbook rows turned off this run. */
  retired: number;
  /** Bundle entries that repeat a built-in cardio session. */
  skippedBuiltinDuplicates: number;
};

export type OpenGymImportOutcome = {
  dryRun: boolean;
  /** Null for a dry run, whose run row is rolled back with everything else. */
  importRunId: string | null;
  bundleCommit: string;
  counts: ImportCounts;
  /** Things the operator should know that did not stop the run. */
  notes: string[];
};

export type OpenGymImportOptions = {
  db: ImporterDatabase;
  adoption: AdoptionMap;
  /** Defaults to the committed bundle. */
  bundle?: Bundle;
  /** Defaults to the reviewed `data/builtin-duplicates.json`. */
  builtinDuplicates?: BuiltinDuplicates;
  retireWorkbook?: boolean;
  /** Runs every statement, then rolls the transaction back. */
  dryRun?: boolean;
};

/** Thrown out of the transaction to roll a dry run back with its outcome. */
class DryRunRollback extends Error {
  readonly outcome: OpenGymImportOutcome;

  constructor(outcome: OpenGymImportOutcome) {
    super("dry run");
    this.outcome = outcome;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const bucket = groups.get(key(row));
    if (bucket) bucket.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/** `stem`, or the first of `stem-2`, `stem-3`, … no row holds yet. Claims it. */
function claimSlug(stem: string, taken: Set<string>): string {
  if (!taken.has(stem)) {
    taken.add(stem);
    return stem;
  }

  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${stem}-${String(suffix)}`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
}

/** Whether any of the equipment puts an external load on the movement. */
export function takesLoad(equipmentSlugs: Iterable<string>): boolean {
  for (const slug of equipmentSlugs) {
    if (LOADED_EQUIPMENT.includes(slug)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Database reads
// ---------------------------------------------------------------------------

type ExerciseRow = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  instructions: string | null;
  modality: string;
  laterality: string | null;
  assisted: boolean;
  difficulty: string | null;
  mechanics: string | null;
  category: string | null;
  bodyRegion: string | null;
  posture: string | null;
  loadType: string | null;
  forceType: string | null;
  active: boolean;
  createdBy: string | null;
  sourceId: string | null;
  externalSourceId: string | null;
  sourceVersion: string | null;
  attribution: string | null;
  license: string | null;
};

async function loadExercises(tx: QueryRunner): Promise<ExerciseRow[]> {
  const e = schema.exercises;
  return tx
    .select({
      id: e.id,
      slug: e.slug,
      name: e.name,
      description: e.description,
      instructions: e.instructions,
      modality: e.modality,
      laterality: e.laterality,
      assisted: e.assisted,
      difficulty: e.difficulty,
      mechanics: e.mechanics,
      category: e.category,
      bodyRegion: e.bodyRegion,
      posture: e.posture,
      loadType: e.loadType,
      forceType: e.forceType,
      active: e.active,
      createdBy: e.createdBy,
      sourceId: e.sourceId,
      externalSourceId: e.externalSourceId,
      sourceVersion: e.sourceVersion,
      attribution: e.attribution,
      license: e.license,
    })
    .from(e);
}

/** Creates the openGym source row, or brings its version and terms up to date. */
async function upsertSource(tx: QueryRunner, commit: string): Promise<string> {
  const values = {
    url: OPENGYM_SOURCE.url,
    version: commit,
    license: OPENGYM_SOURCE.license,
    attribution: OPENGYM_SOURCE.attribution,
  };

  const [existing] = await tx
    .select({
      id: schema.exerciseSources.id,
      url: schema.exerciseSources.url,
      version: schema.exerciseSources.version,
      license: schema.exerciseSources.license,
      attribution: schema.exerciseSources.attribution,
    })
    .from(schema.exerciseSources)
    .where(
      and(
        eq(schema.exerciseSources.name, OPENGYM_SOURCE.name),
        eq(schema.exerciseSources.kind, "dataset"),
        isNull(schema.exerciseSources.ownerId),
      ),
    )
    .orderBy(schema.exerciseSources.createdAt, schema.exerciseSources.id)
    .limit(1);

  if (existing) {
    const stale =
      existing.url !== values.url ||
      existing.version !== values.version ||
      existing.license !== values.license ||
      existing.attribution !== values.attribution;

    if (stale) {
      await tx
        .update(schema.exerciseSources)
        .set(values)
        .where(eq(schema.exerciseSources.id, existing.id));
    }
    return existing.id;
  }

  const [created] = await tx
    .insert(schema.exerciseSources)
    .values({ name: OPENGYM_SOURCE.name, kind: "dataset", ...values })
    .returning({ id: schema.exerciseSources.id });

  if (!created) throw new Error("Failed to create the openGym exercise_sources row.");
  return created.id;
}

/** Why a row is protected: the exercise ids each kind of reference names. */
export type ProtectedReferences = {
  /** Planned rows of a cycle that is not archived. */
  livePlan: ReadonlySet<string>;
  preference: ReadonlySet<string>;
  /** Exercise-scoped movement restrictions. */
  restriction: ReadonlySet<string>;
  /** Remembered import name mappings. */
  mapping: ReadonlySet<string>;
};

function idSet(rows: readonly { id: string | null }[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.id !== null) ids.add(row.id);
  }
  return ids;
}

/**
 * Exercises something a person still relies on points at, by kind: a plan that
 * is not archived, a preference, an exercise restriction or a remembered
 * import name.
 */
export async function loadProtectedReferences(
  tx: QueryRunner,
): Promise<ProtectedReferences> {
  // One after another: a transaction is one connection, which runs one query
  // at a time.
  const planned = await tx
    .selectDistinct({ id: schema.plannedExercises.exerciseId })
    .from(schema.plannedExercises)
    .innerJoin(
      schema.workoutDays,
      eq(schema.workoutDays.id, schema.plannedExercises.workoutDayId),
    )
    .innerJoin(
      schema.trainingCycles,
      eq(schema.trainingCycles.id, schema.workoutDays.cycleId),
    )
    .where(ne(schema.trainingCycles.status, "archived"));
  const preferred = await tx
    .selectDistinct({ id: schema.userExercisePreferences.exerciseId })
    .from(schema.userExercisePreferences);
  const restricted = await tx
    .selectDistinct({ id: schema.movementRestrictions.exerciseId })
    .from(schema.movementRestrictions)
    .where(isNotNull(schema.movementRestrictions.exerciseId));
  const mapped = await tx
    .selectDistinct({ id: schema.exerciseNameMappings.exerciseId })
    .from(schema.exerciseNameMappings);

  return {
    livePlan: idSet(planned),
    preference: idSet(preferred),
    restriction: idSet(restricted),
    mapping: idSet(mapped),
  };
}

async function loadProtectedIds(tx: QueryRunner): Promise<Set<string>> {
  const references = await loadProtectedReferences(tx);
  return new Set([
    ...references.livePlan,
    ...references.preference,
    ...references.restriction,
    ...references.mapping,
  ]);
}

/** Equipment slugs per exercise, for the load-taking comparison. */
async function loadEquipmentSlugs(
  tx: QueryRunner,
  exerciseIds: readonly string[],
): Promise<Map<string, string[]>> {
  const slugs = new Map<string, string[]>();

  for (const batch of chunk(exerciseIds, JOIN_CHUNK)) {
    const rows = await tx
      .select({
        exerciseId: schema.exerciseEquipment.exerciseId,
        slug: schema.equipment.slug,
      })
      .from(schema.exerciseEquipment)
      .innerJoin(
        schema.equipment,
        eq(schema.equipment.id, schema.exerciseEquipment.equipmentId),
      )
      .where(inArray(schema.exerciseEquipment.exerciseId, batch));

    for (const row of rows) {
      const bucket = slugs.get(row.exerciseId);
      if (bucket) bucket.push(row.slug);
      else slugs.set(row.exerciseId, [row.slug]);
    }
  }

  return slugs;
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

type Vocabulary = {
  equipment: Map<EquipmentSlug, { id: string; slug: string }>;
  muscles: Map<MuscleSlug, string>;
  patterns: Map<PatternSlug, string>;
};

type VocabularyRow = { id: string; slug: string; name: string };

function findRow(rows: readonly VocabularyRow[], slug: string, name: string) {
  return rows.find((row) => row.slug === slug) ?? rows.find((row) => row.name === name);
}

/**
 * Every equipment, muscle and pattern row the specs name, by vocabulary slug.
 *
 * An existing row is found by slug, then by name; a row is inserted only when
 * both are new, so a curated name or category is never overwritten. A new
 * specific muscle is filed under its broad group, as the workbook import did.
 */
async function resolveVocabulary(
  tx: QueryRunner,
  specs: readonly CatalogRowSpec[],
): Promise<Vocabulary> {
  const equipmentSlugs = new Set<EquipmentSlug>();
  const muscleSlugs = new Set<MuscleSlug>();
  const patternSlugs = new Set<PatternSlug>();

  for (const spec of specs) {
    for (const item of spec.equipment) equipmentSlugs.add(item.slug);
    for (const pattern of spec.patterns) patternSlugs.add(pattern.slug);
    for (const muscle of spec.muscles) {
      muscleSlugs.add(muscle.slug);
      const parent = MUSCLE_VOCABULARY[muscle.slug].parent as MuscleSlug | null;
      if (parent !== null) muscleSlugs.add(parent);
    }
  }

  const vocabulary: Vocabulary = {
    equipment: new Map(),
    muscles: new Map(),
    patterns: new Map(),
  };

  const equipmentRows = await tx
    .select({
      id: schema.equipment.id,
      slug: schema.equipment.slug,
      name: schema.equipment.name,
    })
    .from(schema.equipment);

  for (const slug of [...equipmentSlugs].sort()) {
    const { name, category } = EQUIPMENT_VOCABULARY[slug];
    const found = findRow(equipmentRows, slug, name);

    if (found) {
      vocabulary.equipment.set(slug, { id: found.id, slug: found.slug });
      continue;
    }

    const [created] = await tx
      .insert(schema.equipment)
      .values({ name, slug, category })
      .returning({ id: schema.equipment.id });
    if (!created) throw new Error(`Failed to create the ${slug} equipment row.`);
    vocabulary.equipment.set(slug, { id: created.id, slug });
  }

  const patternRows = await tx
    .select({
      id: schema.movementPatterns.id,
      slug: schema.movementPatterns.slug,
      name: schema.movementPatterns.name,
    })
    .from(schema.movementPatterns);

  for (const slug of [...patternSlugs].sort()) {
    const name = PATTERN_VOCABULARY[slug];
    const found = findRow(patternRows, slug, name);

    if (found) {
      vocabulary.patterns.set(slug, found.id);
      continue;
    }

    const [created] = await tx
      .insert(schema.movementPatterns)
      .values({ name, slug })
      .returning({ id: schema.movementPatterns.id });
    if (!created) throw new Error(`Failed to create the ${slug} movement pattern row.`);
    vocabulary.patterns.set(slug, created.id);
  }

  const muscleRows = await tx
    .select({
      id: schema.muscles.id,
      slug: schema.muscles.slug,
      name: schema.muscles.name,
    })
    .from(schema.muscles);

  // Groups first, so a new specific muscle can name its group's row.
  const ordered = [...muscleSlugs].sort((a, b) => {
    const aIsGroup = MUSCLE_VOCABULARY[a].parent === null ? 0 : 1;
    const bIsGroup = MUSCLE_VOCABULARY[b].parent === null ? 0 : 1;
    return aIsGroup - bIsGroup || a.localeCompare(b);
  });

  for (const slug of ordered) {
    const { name } = MUSCLE_VOCABULARY[slug];
    const parent = MUSCLE_VOCABULARY[slug].parent as MuscleSlug | null;
    const found = findRow(muscleRows, slug, name);

    if (found) {
      vocabulary.muscles.set(slug, found.id);
      continue;
    }

    const parentId = parent === null ? null : (vocabulary.muscles.get(parent) ?? null);
    const [created] = await tx
      .insert(schema.muscles)
      .values({
        name,
        slug,
        region: parent === null ? null : MUSCLE_VOCABULARY[parent].name,
        parentId,
      })
      .returning({ id: schema.muscles.id });
    if (!created) throw new Error(`Failed to create the ${slug} muscle row.`);
    vocabulary.muscles.set(slug, created.id);
  }

  return vocabulary;
}

// ---------------------------------------------------------------------------
// The row a spec describes
// ---------------------------------------------------------------------------

type Joins = {
  muscles: { muscleId: string; role: "target" | "primary" | "secondary" }[];
  equipment: { equipmentId: string; role: "primary" | "secondary" }[];
  patterns: { movementPatternId: string; rank: number }[];
};

function vocabularyEntry<K, V>(map: Map<K, V>, key: K): V {
  const value = map.get(key);
  if (value === undefined) throw new Error(`Unresolved vocabulary row ${String(key)}`);
  return value;
}

function joinsFor(spec: CatalogRowSpec, vocabulary: Vocabulary): Joins {
  const equipment = new Map<string, Joins["equipment"][number]>();
  for (const item of spec.equipment) {
    const equipmentId = vocabularyEntry(vocabulary.equipment, item.slug).id;
    equipment.set(`${equipmentId}:${item.role}`, { equipmentId, role: item.role });
  }

  const muscles = new Map<string, Joins["muscles"][number]>();
  for (const muscle of spec.muscles) {
    const muscleId = vocabularyEntry(vocabulary.muscles, muscle.slug);
    muscles.set(`${muscleId}:${muscle.role}`, { muscleId, role: muscle.role });
  }

  const patterns = new Map<string, Joins["patterns"][number]>();
  for (const pattern of spec.patterns) {
    const movementPatternId = vocabularyEntry(vocabulary.patterns, pattern.slug);
    // The table holds one rank per pattern; the first (rank 1) wins.
    if (!patterns.has(movementPatternId)) {
      patterns.set(movementPatternId, { movementPatternId, rank: pattern.rank });
    }
  }

  return {
    muscles: [...muscles.values()],
    equipment: [...equipment.values()],
    patterns: [...patterns.values()],
  };
}

/** The catalog columns a spec writes. Slug, id and `active` are never among them. */
function catalogColumns(spec: CatalogRowSpec, sourceId: string) {
  return {
    name: spec.name,
    description: spec.description,
    instructions: spec.instructions,
    modality: spec.modality,
    laterality: spec.laterality,
    assisted: spec.assisted,
    difficulty: spec.difficulty,
    mechanics: spec.mechanics,
    category: spec.category,
    bodyRegion: spec.bodyRegion,
    // openGym has no posture, load type or force type; an adopted row's
    // workbook values described the old movement.
    posture: null,
    loadType: null,
    forceType: null,
    sourceId,
    externalSourceId: spec.provenance.externalSourceId,
    sourceVersion: spec.provenance.sourceVersion,
    attribution: spec.provenance.attribution,
    license: spec.provenance.license,
  };
}

type Stored = {
  row: ExerciseRow;
  muscles: string[];
  equipment: string[];
  patterns: string[];
  planes: number;
  aliases: string[];
};

function signature(
  columns: ReturnType<typeof catalogColumns>,
  joins: Joins,
  aliases: string[],
  planes: number,
): string {
  return JSON.stringify({
    columns: Object.entries(columns).sort(([a], [b]) => a.localeCompare(b)),
    muscles: joins.muscles.map((m) => `${m.muscleId}:${m.role}`).sort(),
    equipment: joins.equipment.map((q) => `${q.equipmentId}:${q.role}:1`).sort(),
    patterns: joins.patterns
      .map((p) => `${p.movementPatternId}:${String(p.rank)}`)
      .sort(),
    planes,
    aliases: [...aliases].sort(),
  });
}

function storedSignature(stored: Stored): string {
  const { row } = stored;
  return JSON.stringify({
    columns: Object.entries({
      name: row.name,
      description: row.description,
      instructions: row.instructions,
      modality: row.modality,
      laterality: row.laterality,
      assisted: row.assisted,
      difficulty: row.difficulty,
      mechanics: row.mechanics,
      category: row.category,
      bodyRegion: row.bodyRegion,
      posture: row.posture,
      loadType: row.loadType,
      forceType: row.forceType,
      sourceId: row.sourceId,
      externalSourceId: row.externalSourceId,
      sourceVersion: row.sourceVersion,
      attribution: row.attribution,
      license: row.license,
    }).sort(([a], [b]) => a.localeCompare(b)),
    muscles: [...stored.muscles].sort(),
    equipment: [...stored.equipment].sort(),
    patterns: [...stored.patterns].sort(),
    planes: stored.planes,
    aliases: [...stored.aliases].sort(),
  });
}

function aliasKey(name: string): string {
  return `${name}|${normalizeAlias(name)}`;
}

/** Joins and openGym aliases of every row the openGym source owns. */
async function loadOwnedState(
  tx: QueryRunner,
  sourceId: string,
  owned: ReadonlyMap<string, ExerciseRow>,
): Promise<Map<string, Stored>> {
  const ref = schema.externalReferences;
  const ownedBy = (column: AnyPgColumn) =>
    and(
      eq(ref.entityId, column),
      eq(ref.sourceId, sourceId),
      eq(ref.entityType, ENTITY_TYPE_EXERCISE),
    );

  const muscleRows = await tx
    .select({
      exerciseId: schema.exerciseMuscles.exerciseId,
      muscleId: schema.exerciseMuscles.muscleId,
      role: schema.exerciseMuscles.role,
    })
    .from(schema.exerciseMuscles)
    .innerJoin(ref, ownedBy(schema.exerciseMuscles.exerciseId));
  const equipmentRows = await tx
    .select({
      exerciseId: schema.exerciseEquipment.exerciseId,
      equipmentId: schema.exerciseEquipment.equipmentId,
      role: schema.exerciseEquipment.role,
      quantity: schema.exerciseEquipment.quantity,
    })
    .from(schema.exerciseEquipment)
    .innerJoin(ref, ownedBy(schema.exerciseEquipment.exerciseId));
  const patternRows = await tx
    .select({
      exerciseId: schema.exerciseMovementPatterns.exerciseId,
      movementPatternId: schema.exerciseMovementPatterns.movementPatternId,
      rank: schema.exerciseMovementPatterns.rank,
    })
    .from(schema.exerciseMovementPatterns)
    .innerJoin(ref, ownedBy(schema.exerciseMovementPatterns.exerciseId));
  const planeRows = await tx
    .select({ exerciseId: schema.exercisePlanes.exerciseId })
    .from(schema.exercisePlanes)
    .innerJoin(ref, ownedBy(schema.exercisePlanes.exerciseId));
  const aliasRows = await tx
    .select({
      exerciseId: schema.exerciseAliases.exerciseId,
      alias: schema.exerciseAliases.alias,
      normalizedAlias: schema.exerciseAliases.normalizedAlias,
    })
    .from(schema.exerciseAliases)
    .innerJoin(ref, ownedBy(schema.exerciseAliases.exerciseId))
    .where(
      and(
        isNull(schema.exerciseAliases.ownerId),
        eq(schema.exerciseAliases.source, OPENGYM_SOURCE.name),
      ),
    );

  const muscles = groupBy(muscleRows, (row) => row.exerciseId);
  const equipment = groupBy(equipmentRows, (row) => row.exerciseId);
  const patterns = groupBy(patternRows, (row) => row.exerciseId);
  const planes = groupBy(planeRows, (row) => row.exerciseId);
  const aliases = groupBy(aliasRows, (row) => row.exerciseId);

  const state = new Map<string, Stored>();
  for (const [exerciseId, row] of owned) {
    state.set(exerciseId, {
      row,
      muscles: (muscles.get(exerciseId) ?? []).map((m) => `${m.muscleId}:${m.role}`),
      equipment: (equipment.get(exerciseId) ?? []).map(
        (q) => `${q.equipmentId}:${q.role}:${String(q.quantity)}`,
      ),
      patterns: (patterns.get(exerciseId) ?? []).map(
        (p) => `${p.movementPatternId}:${String(p.rank)}`,
      ),
      planes: planes.get(exerciseId)?.length ?? 0,
      aliases: (aliases.get(exerciseId) ?? []).map(
        (a) => `${a.alias}|${a.normalizedAlias}`,
      ),
    });
  }
  return state;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

type Planned = { exerciseId: string; spec: CatalogRowSpec; joins: Joins };
type PlannedInsert = Planned & { slug: string };

async function deleteJoins(tx: QueryRunner, exerciseIds: readonly string[]) {
  for (const batch of chunk(exerciseIds, JOIN_CHUNK)) {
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
  }
}

async function insertJoins(tx: QueryRunner, planned: readonly Planned[]) {
  const muscleRows = planned.flatMap(({ exerciseId, joins }) =>
    joins.muscles.map((m) => ({ exerciseId, ...m })),
  );
  const equipmentRows = planned.flatMap(({ exerciseId, joins }) =>
    joins.equipment.map((q) => ({ exerciseId, ...q, quantity: 1 })),
  );
  const patternRows = planned.flatMap(({ exerciseId, joins }) =>
    joins.patterns.map((p) => ({ exerciseId, ...p })),
  );

  for (const batch of chunk(muscleRows, JOIN_CHUNK)) {
    await tx.insert(schema.exerciseMuscles).values(batch);
  }
  for (const batch of chunk(equipmentRows, JOIN_CHUNK)) {
    await tx.insert(schema.exerciseEquipment).values(batch);
  }
  for (const batch of chunk(patternRows, JOIN_CHUNK)) {
    await tx.insert(schema.exerciseMovementPatterns).values(batch);
  }
}

/**
 * The row's current name as its openGym alias. An existing catalog alias with
 * the same normalized form (an adopted row's old name, say) is taken over
 * rather than duplicated.
 */
async function upsertNameAliases(tx: QueryRunner, planned: readonly Planned[]) {
  const values = planned.map(({ exerciseId, spec }) => ({
    exerciseId,
    alias: spec.name,
    normalizedAlias: normalizeAlias(spec.name),
    source: OPENGYM_SOURCE.name,
  }));

  for (const batch of chunk(values, JOIN_CHUNK)) {
    await tx
      .insert(schema.exerciseAliases)
      .values(batch)
      .onConflictDoUpdate({
        target: [
          schema.exerciseAliases.exerciseId,
          schema.exerciseAliases.normalizedAlias,
          schema.exerciseAliases.ownerId,
        ],
        set: {
          alias: sql`excluded.alias`,
          source: sql`excluded.source`,
        },
      });
  }
}

async function insertReferences(
  tx: QueryRunner,
  sourceId: string,
  planned: readonly Planned[],
) {
  const values = planned.map(({ exerciseId, spec }) => ({
    entityType: ENTITY_TYPE_EXERCISE,
    entityId: exerciseId,
    sourceId,
    externalId: spec.provenance.externalSourceId,
  }));

  for (const batch of chunk(values, JOIN_CHUNK)) {
    await tx.insert(schema.externalReferences).values(batch);
  }
}

async function updateColumns(
  tx: QueryRunner,
  sourceId: string,
  planned: readonly Planned[],
) {
  // One statement per row: updates happen for adopted rows and for entries a
  // new bundle changed, both rare, and a bulk UPDATE … FROM (VALUES …) would
  // trade readability for speed nobody waits on.
  for (const { exerciseId, spec } of planned) {
    await tx
      .update(schema.exercises)
      .set({ ...catalogColumns(spec, sourceId), updatedAt: new Date() })
      .where(eq(schema.exercises.id, exerciseId));
  }
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

type Entry = { id: string; spec: CatalogRowSpec };

type RunInput = {
  bundle: Bundle;
  bundleHash: string;
  entries: readonly Entry[];
  duplicateOf: ReadonlyMap<string, string>;
  adoption: AdoptionMap;
  retireWorkbook: boolean;
  dryRun: boolean;
  startedAt: number;
};

/** What the database holds before any write, read once. */
type Catalog = {
  sourceId: string;
  workbookSourceIds: ReadonlySet<string>;
  rows: readonly ExerciseRow[];
  byId: ReadonlyMap<string, ExerciseRow>;
  /** Upstream id -> the row this source owns for it. */
  ownedByUpstreamId: ReadonlyMap<string, string>;
  ownedRows: ReadonlyMap<string, ExerciseRow>;
  /** Exercise id -> sources other than openGym that reference it. */
  foreignReferences: ReadonlyMap<string, ReadonlySet<string>>;
  protectedIds: ReadonlySet<string>;
};

function isWorkbookRow(catalog: Catalog, row: ExerciseRow): boolean {
  return row.sourceId !== null && catalog.workbookSourceIds.has(row.sourceId);
}

/** The fields session start and History read from the live row. */
export type LiveReadFields = Pick<ExerciseRow, "modality" | "laterality" | "assisted">;

/**
 * How adopting or updating to `spec` would change the four live-read fields,
 * one phrase per field; empty when the row and the entry are compatible.
 */
export function describeMismatch(
  row: LiveReadFields,
  rowLoaded: boolean,
  spec: LiveReadFields,
  specLoaded: boolean,
): string[] {
  const differences: string[] = [];
  if (row.modality !== spec.modality) {
    differences.push(`logged as ${row.modality} -> ${spec.modality}`);
  }
  if (row.laterality !== spec.laterality) {
    differences.push(`sides ${String(row.laterality)} -> ${String(spec.laterality)}`);
  }
  if (row.assisted !== spec.assisted) {
    differences.push(`assisted ${String(row.assisted)} -> ${String(spec.assisted)}`);
  }
  if (rowLoaded !== specLoaded) {
    differences.push(`takes load ${String(rowLoaded)} -> ${String(specLoaded)}`);
  }
  return differences;
}

/**
 * The catalog as this run finds it, and which rows the openGym source owns.
 * A reference that points at a row the source may not write is a problem.
 */
async function readCatalog(
  tx: QueryRunner,
  sourceId: string,
  problems: string[],
): Promise<Catalog> {
  const workbookSourceIds = new Set(
    (
      await tx
        .select({ id: schema.exerciseSources.id })
        .from(schema.exerciseSources)
        .where(eq(schema.exerciseSources.name, WORKBOOK_SOURCE_NAME))
    ).map((row) => row.id),
  );

  const rows = await loadExercises(tx);
  const byId = new Map(rows.map((row) => [row.id, row]));

  const references = await tx
    .select({
      entityId: schema.externalReferences.entityId,
      externalId: schema.externalReferences.externalId,
      sourceId: schema.externalReferences.sourceId,
    })
    .from(schema.externalReferences)
    .where(eq(schema.externalReferences.entityType, ENTITY_TYPE_EXERCISE));

  const ownedByUpstreamId = new Map<string, string>();
  const ownedRows = new Map<string, ExerciseRow>();
  const foreignReferences = new Map<string, Set<string>>();

  for (const reference of references) {
    if (reference.sourceId !== sourceId) {
      const sources = foreignReferences.get(reference.entityId) ?? new Set<string>();
      sources.add(reference.sourceId);
      foreignReferences.set(reference.entityId, sources);
      continue;
    }

    const row = byId.get(reference.entityId);
    if (!row) {
      problems.push(
        `openGym entry ${reference.externalId} is recorded against exercise ${reference.entityId}, which no longer exists.`,
      );
      continue;
    }
    if (row.sourceId !== sourceId || row.createdBy !== null) {
      problems.push(
        `Exercise ${row.slug} carries the openGym reference ${reference.externalId} but is not an openGym catalog row; it is never written.`,
      );
      continue;
    }

    ownedByUpstreamId.set(reference.externalId, row.id);
    ownedRows.set(row.id, row);
  }

  for (const [exerciseId, row] of ownedRows) {
    if (foreignReferences.has(exerciseId)) {
      problems.push(
        `Exercise ${row.slug} is referenced by another source as well as openGym; it is never written.`,
      );
    }
  }

  return {
    sourceId,
    workbookSourceIds,
    rows,
    byId,
    ownedByUpstreamId,
    ownedRows,
    foreignReferences,
    protectedIds: await loadProtectedIds(tx),
  };
}

type MapDecisions = {
  /** Upstream id -> the workbook row that adopts it this run. */
  adoptions: Map<string, ExerciseRow>;
  keptLegacy: Set<string>;
  markedRetire: Set<string>;
  unknownSlugs: string[];
};

/** Checks every map entry against the catalog and the bundle. */
function readAdoptionMap(
  catalog: Catalog,
  input: RunInput,
  problems: string[],
): MapDecisions {
  const bySlug = new Map(catalog.rows.map((row) => [row.slug, row]));
  const inBundle = new Set(input.entries.map((entry) => entry.id));
  const decisions: MapDecisions = {
    adoptions: new Map(),
    keptLegacy: new Set(),
    markedRetire: new Set(),
    unknownSlugs: [],
  };

  const entries = Object.entries(input.adoption).sort(([a], [b]) => a.localeCompare(b));

  for (const [slug, outcome] of entries) {
    const row = bySlug.get(slug);
    if (!row) {
      // A restore and a fresh install hold different workbook rows; the map
      // is reviewed against production and simply has nothing to say here.
      decisions.unknownSlugs.push(slug);
      continue;
    }

    const alreadyOwned = catalog.ownedRows.has(row.id);

    if ("openGymId" in outcome) {
      const upstreamId = outcome.openGymId;
      const holder = catalog.ownedByUpstreamId.get(upstreamId);
      const foreign = [...(catalog.foreignReferences.get(row.id) ?? [])].filter(
        (id) => !catalog.workbookSourceIds.has(id),
      );

      if (alreadyOwned) {
        if (holder !== row.id) {
          problems.push(
            `${slug} is already the openGym row for another entry; the map cannot hand it ${upstreamId}.`,
          );
        }
      } else if (!isWorkbookRow(catalog, row)) {
        problems.push(
          `${slug} is not a workbook row, so the map cannot hand it to openGym entry ${upstreamId}.`,
        );
      } else if (input.duplicateOf.has(upstreamId)) {
        problems.push(
          `${slug} maps to openGym entry ${upstreamId}, which is skipped as a copy of the built-in ${input.duplicateOf.get(upstreamId) ?? ""}.`,
        );
      } else if (!inBundle.has(upstreamId)) {
        problems.push(
          `${slug} maps to openGym entry ${upstreamId}, which is not in the bundle.`,
        );
      } else if (holder !== undefined) {
        problems.push(
          `${slug} maps to openGym entry ${upstreamId}, which is already imported as ${catalog.byId.get(holder)?.slug ?? holder}.`,
        );
      } else if (foreign.length > 0) {
        problems.push(
          `${slug} is referenced by a source other than the workbook; it is never written.`,
        );
      } else {
        decisions.adoptions.set(upstreamId, row);
      }
      continue;
    }

    if (alreadyOwned) {
      problems.push(
        `${slug} was adopted by an earlier run; the map cannot keep it as ${outcome.keep}.`,
      );
    } else if (!isWorkbookRow(catalog, row)) {
      problems.push(
        `${slug} is not a workbook row, so the map cannot keep it as ${outcome.keep}.`,
      );
    } else if (outcome.keep === "legacy") {
      decisions.keptLegacy.add(row.id);
    } else {
      decisions.markedRetire.add(row.id);
    }
  }

  return decisions;
}

type EntryPlan = {
  inserted: PlannedInsert[];
  updated: Planned[];
  adopted: Planned[];
  unchanged: number;
};

/**
 * What each bundle entry needs: nothing, an update of its own row, an
 * adoption, or a new row. Refuses any change to the four live-read fields of a
 * row something relies on.
 */
async function planEntries(
  tx: QueryRunner,
  catalog: Catalog,
  decisions: MapDecisions,
  input: RunInput,
  problems: string[],
): Promise<EntryPlan> {
  const vocabulary = await resolveVocabulary(
    tx,
    input.entries.map((entry) => entry.spec),
  );
  const equipmentSlugOf = new Map(
    [...vocabulary.equipment.values()].map((item) => [item.id, item.slug]),
  );
  const specTakesLoad = (joins: Joins) =>
    takesLoad(
      joins.equipment.map((item) => equipmentSlugOf.get(item.equipmentId) ?? ""),
    );

  const ownedState = await loadOwnedState(tx, catalog.sourceId, catalog.ownedRows);
  const currentEquipment = await loadEquipmentSlugs(tx, [
    ...[...decisions.adoptions.values()].map((row) => row.id),
    ...[...catalog.ownedRows.keys()].filter((id) => catalog.protectedIds.has(id)),
  ]);
  const rowTakesLoad = (exerciseId: string) =>
    takesLoad(currentEquipment.get(exerciseId) ?? []);

  const takenSlugs = new Set(catalog.rows.map((row) => row.slug));
  const plan: EntryPlan = { inserted: [], updated: [], adopted: [], unchanged: 0 };

  for (const { id: upstreamId, spec } of input.entries) {
    const joins = joinsFor(spec, vocabulary);
    const ownedId = catalog.ownedByUpstreamId.get(upstreamId);

    if (ownedId !== undefined) {
      const stored = ownedState.get(ownedId);
      if (!stored) throw new Error(`Owned exercise ${ownedId} has no loaded state.`);

      const wanted = signature(
        catalogColumns(spec, catalog.sourceId),
        joins,
        [aliasKey(spec.name)],
        0,
      );
      if (wanted === storedSignature(stored)) {
        plan.unchanged += 1;
        continue;
      }

      // The same guard as an adoption: a row someone still relies on keeps
      // the four fields session start and History read live.
      if (catalog.protectedIds.has(ownedId)) {
        const differences = describeMismatch(
          stored.row,
          rowTakesLoad(ownedId),
          spec,
          specTakesLoad(joins),
        );
        if (differences.length > 0) {
          problems.push(
            `${stored.row.slug} (openGym ${upstreamId}) is in use and the bundle would change it: ${differences.join(", ")}.`,
          );
          continue;
        }
      }

      plan.updated.push({ exerciseId: ownedId, spec, joins });
      continue;
    }

    const adopter = decisions.adoptions.get(upstreamId);
    if (adopter) {
      const differences = describeMismatch(
        adopter,
        rowTakesLoad(adopter.id),
        spec,
        specTakesLoad(joins),
      );
      if (differences.length > 0) {
        problems.push(
          `${adopter.slug} cannot adopt openGym ${upstreamId} (${spec.name}): ${differences.join(", ")}.`,
        );
        continue;
      }
      plan.adopted.push({ exerciseId: adopter.id, spec, joins });
      continue;
    }

    // Bundle order is id order, so the same entry gets the same suffix on
    // every database that starts from the same catalog.
    plan.inserted.push({
      exerciseId: uuidv7(),
      spec,
      joins,
      slug: claimSlug(spec.slugStem || `opengym-${upstreamId}`, takenSlugs),
    });
  }

  return plan;
}

async function writeEntries(tx: QueryRunner, catalog: Catalog, plan: EntryPlan) {
  const { sourceId } = catalog;

  for (const batch of chunk(plan.inserted, EXERCISE_CHUNK)) {
    await tx.insert(schema.exercises).values(
      batch.map(({ exerciseId, spec, slug }) => ({
        id: exerciseId,
        slug,
        ...catalogColumns(spec, sourceId),
      })),
    );
  }

  const rewritten = [...plan.updated, ...plan.adopted];

  await updateColumns(tx, sourceId, rewritten);
  await deleteJoins(
    tx,
    rewritten.map((row) => row.exerciseId),
  );
  await insertJoins(tx, [...plan.inserted, ...rewritten]);

  for (const batch of chunk(
    plan.updated.map((row) => row.exerciseId),
    JOIN_CHUNK,
  )) {
    // A renamed entry's previous name is not kept: only an adoption keeps one.
    await tx
      .delete(schema.exerciseAliases)
      .where(
        and(
          inArray(schema.exerciseAliases.exerciseId, batch),
          isNull(schema.exerciseAliases.ownerId),
          eq(schema.exerciseAliases.source, OPENGYM_SOURCE.name),
        ),
      );
  }

  const personalSources = tx
    .select({ id: schema.exerciseSources.id })
    .from(schema.exerciseSources)
    .where(inArray(schema.exerciseSources.kind, [...PERSONAL_SOURCE_KINDS]));

  for (const batch of chunk(
    plan.adopted.map((row) => row.exerciseId),
    JOIN_CHUNK,
  )) {
    // The workbook's names describe the movement the row used to be: still
    // searchable, never matched to media.
    await tx
      .update(schema.exerciseAliases)
      .set({ source: LEGACY_ALIAS_SOURCE })
      .where(
        and(
          inArray(schema.exerciseAliases.exerciseId, batch),
          isNull(schema.exerciseAliases.ownerId),
        ),
      );

    if (catalog.workbookSourceIds.size > 0) {
      await tx
        .delete(schema.externalReferences)
        .where(
          and(
            eq(schema.externalReferences.entityType, ENTITY_TYPE_EXERCISE),
            inArray(schema.externalReferences.entityId, batch),
            inArray(schema.externalReferences.sourceId, [...catalog.workbookSourceIds]),
          ),
        );
    }

    // Stills, animations and demo links were matched to the old movement. The
    // media fetch matches the new name again.
    await tx
      .delete(schema.exerciseMedia)
      .where(
        and(
          inArray(schema.exerciseMedia.exerciseId, batch),
          or(
            isNull(schema.exerciseMedia.sourceId),
            notInArray(schema.exerciseMedia.sourceId, personalSources),
          ),
        ),
      );
  }

  await upsertNameAliases(tx, [...plan.inserted, ...rewritten]);
  await insertReferences(tx, sourceId, [...plan.inserted, ...plan.adopted]);
}

/**
 * The workbook rows that did not change hands: kept as legacy when something
 * relies on them or the map says so, otherwise turned off by
 * `--retire-workbook`. Returns the legacy and retired counts.
 */
async function settleWorkbookRows(
  tx: QueryRunner,
  catalog: Catalog,
  decisions: MapDecisions,
  plan: EntryPlan,
  input: RunInput,
  notes: string[],
): Promise<{ legacy: number; retired: number }> {
  const adopted = new Set(plan.adopted.map((row) => row.exerciseId));
  const retire: string[] = [];
  const protectedMarkedRetire: string[] = [];
  let legacy = 0;

  for (const row of catalog.rows) {
    if (!isWorkbookRow(catalog, row) || adopted.has(row.id)) continue;

    if (catalog.protectedIds.has(row.id) || decisions.keptLegacy.has(row.id)) {
      legacy += 1;
      if (decisions.markedRetire.has(row.id)) protectedMarkedRetire.push(row.slug);
      continue;
    }

    if (input.retireWorkbook && row.active) retire.push(row.id);
  }

  if (protectedMarkedRetire.length > 0) {
    notes.push(
      `Kept as legacy although the map says retire, because something still points at them: ${protectedMarkedRetire.sort().join(", ")}.`,
    );
  }

  for (const batch of chunk(retire, JOIN_CHUNK)) {
    await tx
      .update(schema.exercises)
      .set({ active: false, updatedAt: new Date() })
      .where(inArray(schema.exercises.id, batch));
  }

  if (input.retireWorkbook && catalog.workbookSourceIds.size > 0) {
    await tx
      .delete(schema.exerciseMedia)
      .where(
        and(
          eq(schema.exerciseMedia.kind, "external_demo_url"),
          inArray(schema.exerciseMedia.sourceId, [...catalog.workbookSourceIds]),
        ),
      );
  }

  return { legacy, retired: retire.length };
}

async function importInTransaction(
  tx: QueryRunner,
  input: RunInput,
): Promise<OpenGymImportOutcome> {
  const problems: string[] = [];
  const notes: string[] = [];

  const sourceId = await upsertSource(tx, input.bundle.commit);
  const catalog = await readCatalog(tx, sourceId, problems);
  const decisions = readAdoptionMap(catalog, input, problems);
  const plan = await planEntries(tx, catalog, decisions, input, problems);

  if (problems.length > 0) throw new OpenGymImportError(problems);

  if (decisions.unknownSlugs.length > 0) {
    notes.push(
      `${String(decisions.unknownSlugs.length)} adoption map entries name no exercise in this database and were ignored.`,
    );
  }

  await writeEntries(tx, catalog, plan);
  const { legacy, retired } = await settleWorkbookRows(
    tx,
    catalog,
    decisions,
    plan,
    input,
    notes,
  );

  const counts: ImportCounts = {
    inserted: plan.inserted.length,
    updated: plan.updated.length,
    adopted: plan.adopted.length,
    legacy,
    unchanged: plan.unchanged,
    retired,
    skippedBuiltinDuplicates: input.duplicateOf.size,
  };

  // `exercise_excel` is the catalog-import kind; it predates the openGym
  // source, and the source name tells the runs apart.
  const [run] = await tx
    .insert(schema.importRuns)
    .values({
      sourceName: OPENGYM_SOURCE.name,
      sourceVersion: input.bundle.commit,
      fileHash: input.bundleHash,
      kind: "exercise_excel",
      dryRun: input.dryRun,
      status: "completed",
      completedAt: new Date(),
      rowsSeen: input.bundle.entries.length,
      rowsCreated: counts.inserted,
      rowsUpdated: counts.updated + counts.adopted,
      rowsSkipped: counts.unchanged + counts.skippedBuiltinDuplicates,
      rowsFailed: 0,
      report: {
        counts,
        notes,
        retireWorkbook: input.retireWorkbook,
        durationMs: Date.now() - input.startedAt,
      },
    })
    .returning({ id: schema.importRuns.id });

  if (!run) throw new Error("Failed to create the import_runs row.");

  return {
    dryRun: input.dryRun,
    importRunId: input.dryRun ? null : run.id,
    bundleCommit: input.bundle.commit,
    counts,
    notes,
  };
}

/**
 * Runs the import. Throws `OpenGymImportError` when the bundle, the map or the
 * database state make a run unsafe; nothing is written then, apart from a
 * failed `import_runs` row recording why.
 */
export async function runOpenGymImport(
  options: OpenGymImportOptions,
): Promise<OpenGymImportOutcome> {
  const startedAt = Date.now();
  const bundle = options.bundle ?? loadBundle();
  const duplicates = options.builtinDuplicates ?? BUILTIN_DUPLICATES;
  const dryRun = options.dryRun ?? false;
  const bundleHash = createHash("sha256").update(JSON.stringify(bundle)).digest("hex");

  const duplicateOf = new Map<string, string>();
  const entries: Entry[] = [];

  for (const entry of bundle.entries) {
    const duplicate = duplicates[entry.id];
    if (duplicate) {
      duplicateOf.set(entry.id, duplicate.builtIn);
      continue;
    }
    entries.push({ id: entry.id, spec: toCatalogRow(entry, bundle.commit) });
  }

  try {
    return await options.db.transaction(async (tx) => {
      const outcome = await importInTransaction(tx, {
        bundle,
        bundleHash,
        entries,
        duplicateOf,
        adoption: options.adoption,
        retireWorkbook: options.retireWorkbook ?? false,
        dryRun,
        startedAt,
      });

      if (dryRun) throw new DryRunRollback(outcome);
      return outcome;
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return error.outcome;

    if (error instanceof OpenGymImportError && !dryRun) {
      // The refusal is evidence worth keeping, outside the rolled-back
      // transaction. A failure to record it must not hide the refusal itself.
      try {
        await options.db.insert(schema.importRuns).values({
          sourceName: OPENGYM_SOURCE.name,
          sourceVersion: bundle.commit,
          fileHash: bundleHash,
          kind: "exercise_excel",
          dryRun,
          status: "failed",
          completedAt: new Date(),
          rowsSeen: bundle.entries.length,
          report: { problems: error.problems, durationMs: Date.now() - startedAt },
        });
      } catch (recordError) {
        throw new OpenGymImportError([
          ...error.problems,
          `The refusal could not be recorded in import_runs: ${recordError instanceof Error ? recordError.message : String(recordError)}`,
        ]);
      }
    }

    throw error;
  }
}
