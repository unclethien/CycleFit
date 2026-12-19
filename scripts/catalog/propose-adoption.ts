/**
 * Propose what becomes of every workbook exercise something still references
 * when the openGym catalog replaces the workbook.
 *
 *   DATABASE_URL=… pnpm catalog:propose-adoption [--map <file.json>] [--review <file.md>]
 *
 * Runs only against a rehearsal restore (a database whose name starts with
 * `cyclefit_rehearsal`), inside one `begin read only` transaction, and never
 * writes to it. It:
 *
 * 1. Finds every table that references `exercises.id` from the foreign keys in
 *    `information_schema`, so a table added later is counted without an edit
 *    here. Catalog-owned tables (aliases, joins, media, embeddings) are not
 *    references.
 * 2. Classifies each referenced workbook row with the importer's own rule: a
 *    row a non-archived plan, a preference, an exercise restriction or a
 *    remembered import name points at is protected; the rest are history
 *    only (logs, records, archived plans).
 * 3. Scores every bundle entry against the row. An entry is a candidate only
 *    when the importer's compatibility check passes: the same modality,
 *    laterality, assisted flag and load-taking. Candidates rank by the same
 *    primary equipment, the same rank-1 pattern, the overlap of the
 *    movement words in the two names, and the same target muscle group.
 * 4. Proposes an adoption only for a strong match (below), one entry per row
 *    and one row per entry, protected rows choosing first. A protected row
 *    without one is kept as legacy, and any other row is retired.
 *
 * Writes the adoption map (default: the committed
 * src/server/imports/opengym/data/adoption-map.json, checked against its
 * schema) and, with `--review`, a Markdown table of every referenced row for
 * the owner. The map holds catalog slugs, openGym ids and outcomes only. Exits
 * non-zero when a referenced row ends up without an outcome.
 *
 * Plain node with type stripping, like the other scripts: relative imports and
 * type-only annotations.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { format, resolveConfig } from "prettier";

import * as schema from "../../src/server/db/schema/index.ts";
import {
  adoptionMapSchema,
  type AdoptionMap,
  type AdoptionOutcome,
} from "../../src/server/imports/opengym/adoption-map.ts";
import {
  BUILTIN_DUPLICATES,
  DEFAULT_ADOPTION_MAP_PATH,
  describeMismatch,
  loadBundle,
  loadProtectedReferences,
  takesLoad,
  WORKBOOK_SOURCE_NAME,
  type ImporterDatabase,
  type ProtectedReferences,
} from "../../src/server/imports/opengym/importer.ts";
import {
  MUSCLE_VOCABULARY,
  toCatalogRow,
  type CatalogRowSpec,
} from "../../src/server/imports/opengym/taxonomy.ts";

/** The only databases this script opens: local restores made for rehearsal. */
export const REHEARSAL_PREFIX = "cyclefit_rehearsal";

/**
 * Tables with a foreign key onto `exercises.id` that describe the catalog row
 * itself rather than something a person did with it.
 */
export const CATALOG_TABLES: ReadonlySet<string> = new Set([
  "exercise_aliases",
  "exercise_embeddings",
  "exercise_equipment",
  "exercise_import_records",
  "exercise_media",
  "exercise_movement_patterns",
  "exercise_muscles",
  "exercise_planes",
  "exercise_variants",
]);

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/**
 * Words that say nothing about the movement once equipment, laterality and the
 * assisted flag are compared on their own: the loaded implement (compared as
 * the primary equipment), "double" and "single" (laterality, and the implement
 * count below), and filler. "Lever", "machine" and "smith" stay: openGym files
 * some lever rows under the barbell, and the word is the only sign.
 */
const IGNORED_WORDS: ReadonlySet<string> = new Set([
  "double",
  "single",
  "barbell",
  "dumbbell",
  "kettlebell",
  "cable",
  "ezbar",
  "bodyweight",
  "a",
  "an",
  "and",
  "the",
  "of",
  "on",
  "to",
  "with",
  "in",
]);

/** Spellings that name the same thing, folded before the name is split. */
const SPELLINGS: readonly (readonly [RegExp, string])[] = [
  [/\bez[\s-]?bar(?:bell)?\b/g, "ezbar"],
  [/\bbody[\s-]?weight\b/g, "bodyweight"],
  [/\bskull[\s-]?crushers?\b/g, "skull crusher"],
  [/\brdl\b/g, "romanian deadlift"],
  [/\bdead[\s-]lift/g, "deadlift"],
  [/\b(pull|chin|push|sit)up(s?)\b/g, "$1 up$2"],
];

function singular(word: string): string {
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) {
    return word.slice(0, -1);
  }
  return word;
}

/** The words of a name that describe the movement, singular and lower case. */
export function movementWords(name: string): Set<string> {
  let text = name.toLowerCase();
  for (const [pattern, replacement] of SPELLINGS) {
    text = text.replace(pattern, replacement);
  }

  const words = new Set<string>();
  for (const raw of text.split(/[^a-z0-9]+/)) {
    if (raw === "") continue;
    const word = singular(raw);
    if (!IGNORED_WORDS.has(word)) words.add(word);
  }
  return words;
}

// ---------------------------------------------------------------------------
// Implement count
// ---------------------------------------------------------------------------

/**
 * Implements that come in pairs. A logged weight means one implement, so a
 * two-kettlebell row adopting a one-kettlebell entry would halve what its
 * history means.
 */
const PAIRED_EQUIPMENT: ReadonlySet<string> = new Set(["dumbbell", "kettlebell"]);

export type ImplementCount = "one" | "two" | null;

/** "Double …" names two implements, "Single …" one; anything else says nothing. */
export function workbookImplements(name: string): ImplementCount {
  const words = name.toLowerCase().split(/[^a-z]+/);
  if (words.includes("double")) return "two";
  if (words.includes("single")) return "one";
  return null;
}

const TWO_IMPLEMENTS =
  /\b(?:each hand|dumbbells|kettlebells|pair of|two (?:dumbbells|kettlebells|bells|weights)|both (?:dumbbells|kettlebells|bells|weights))\b/;
const ONE_IMPLEMENT = /\b(?:a|one|single|the) (?:dumbbell|kettlebell|bell)\b/;

/** How many implements an entry's name, description and steps describe. */
export function entryImplements(text: string): ImplementCount {
  const lower = text.toLowerCase();
  if (TWO_IMPLEMENTS.test(lower)) return "two";
  if (ONE_IMPLEMENT.test(lower)) return "one";
  return null;
}

/** False when the row and the entry hold a different number of implements. */
export function sameImplementCount(row: Profile, entry: Profile): boolean {
  if (row.primaryEquipment === null || !PAIRED_EQUIPMENT.has(row.primaryEquipment)) {
    return true;
  }
  if (row.implements === "two") return entry.implements === "two";
  if (row.implements === "one") return entry.implements !== "two";
  return true;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** What the comparison needs from a workbook row or a bundle entry. */
export type Profile = {
  modality: string;
  laterality: string | null;
  assisted: boolean;
  takesLoad: boolean;
  primaryEquipment: string | null;
  rank1Pattern: string | null;
  targetGroups: ReadonlySet<string>;
  words: ReadonlySet<string>;
  /** One or two dumbbells or kettlebells, when the text says. */
  implements: ImplementCount;
};

export type Confidence = "high" | "low";

export type Match = {
  score: number;
  confidence: Confidence | null;
  /** Workbook words the entry's name lacks. */
  missing: string[];
  /** Entry words the workbook name lacks. */
  extra: string[];
  sameEquipment: boolean;
  samePattern: boolean;
  sameTarget: boolean;
  sameImplements: boolean;
};

/**
 * Words whose absence on one side does not change the movement: the stance or
 * grip the other name leaves implicit. Anything else (box, deficit, pause,
 * incline, close grip, front rack…) makes it a different exercise.
 */
export const IMPLICIT_WORDS: ReadonlySet<string> = new Set(["standing", "flat"]);

/**
 * Compares a candidate with a workbook row, or returns null when the importer
 * would refuse the adoption (modality, laterality, assisted or load-taking
 * differ).
 *
 * The score (0-100) only orders candidates: 40 for the same primary
 * equipment, 25 for the same rank-1 pattern, up to 25 for shared movement
 * words, 10 for the same target group.
 *
 * Confidence decides whether the row is adopted:
 * - `high`: same primary equipment and implement count and the same movement
 *   words, give or take an implicit word, with the same rank-1 pattern and
 *   target group.
 * - `low`: same primary equipment and the same movement words, but the two
 *   rows file the movement under different patterns or target groups.
 * - null: anything else. The candidate is listed for the owner, never
 *   proposed.
 */
export function compareProfiles(row: Profile, entry: Profile): Match | null {
  const mismatch = describeMismatch(
    { modality: row.modality, laterality: row.laterality, assisted: row.assisted },
    row.takesLoad,
    entry,
    entry.takesLoad,
  );
  if (mismatch.length > 0) return null;

  const missing = [...row.words].filter((word) => !entry.words.has(word)).sort();
  const extra = [...entry.words].filter((word) => !row.words.has(word)).sort();
  const shared = row.words.size - missing.length;
  const union = row.words.size + extra.length;
  const overlap = union === 0 ? 0 : shared / union;

  const sameEquipment =
    row.primaryEquipment !== null && row.primaryEquipment === entry.primaryEquipment;
  const samePattern =
    row.rank1Pattern !== null && row.rank1Pattern === entry.rank1Pattern;
  const sameTarget = [...row.targetGroups].some((group) =>
    entry.targetGroups.has(group),
  );

  const score =
    (sameEquipment ? 40 : 0) +
    (samePattern ? 25 : 0) +
    Math.round(overlap * 25) +
    (sameTarget ? 10 : 0);

  const sameWords =
    shared > 0 &&
    missing.every((word) => IMPLICIT_WORDS.has(word)) &&
    extra.every((word) => IMPLICIT_WORDS.has(word));

  const sameImplements = sameImplementCount(row, entry);

  let confidence: Confidence | null = null;
  if (sameEquipment && sameImplements && sameWords) {
    confidence = samePattern && sameTarget ? "high" : "low";
  }

  return {
    score,
    confidence,
    missing,
    extra,
    sameEquipment,
    samePattern,
    sameTarget,
    sameImplements,
  };
}

export type Ranked = { entryId: string; name: string; match: Match };

/** Valid candidates for one row, best first; ties go to the lower upstream id. */
export function rankCandidates(
  row: Profile,
  entries: readonly { id: string; name: string; profile: Profile }[],
): Ranked[] {
  const ranked: Ranked[] = [];
  for (const entry of entries) {
    const match = compareProfiles(row, entry.profile);
    if (match) ranked.push({ entryId: entry.id, name: entry.name, match });
  }

  const tier = (match: Match) =>
    match.confidence === "high" ? 2 : match.confidence === "low" ? 1 : 0;

  return ranked.sort(
    (a, b) =>
      tier(b.match) - tier(a.match) ||
      b.match.score - a.match.score ||
      a.entryId.localeCompare(b.entryId),
  );
}

export type ProposalInput = {
  slug: string;
  protected: boolean;
  candidates: readonly Ranked[];
};

export type Proposal = {
  slug: string;
  chosen: Ranked | null;
  keep: "legacy" | "retire" | null;
};

/**
 * One adoption per row and per entry. Protected rows choose first, then rows
 * in slug order; each takes its best proposable candidate no earlier row took.
 */
export function assignProposals(inputs: readonly ProposalInput[]): Proposal[] {
  const order = [...inputs].sort(
    (a, b) => Number(b.protected) - Number(a.protected) || a.slug.localeCompare(b.slug),
  );
  const taken = new Set<string>();
  const proposals = new Map<string, Proposal>();

  for (const input of order) {
    const chosen =
      input.candidates.find(
        (candidate) =>
          candidate.match.confidence !== null && !taken.has(candidate.entryId),
      ) ?? null;

    if (chosen) {
      taken.add(chosen.entryId);
      proposals.set(input.slug, { slug: input.slug, chosen, keep: null });
    } else {
      proposals.set(input.slug, {
        slug: input.slug,
        chosen: null,
        keep: input.protected ? "legacy" : "retire",
      });
    }
  }

  return inputs.map((input) => proposals.get(input.slug) as Proposal);
}

// ---------------------------------------------------------------------------
// Database reads
// ---------------------------------------------------------------------------

type ReadOnlyTx = Parameters<Parameters<ImporterDatabase["transaction"]>[0]>[0];

type WorkbookRow = {
  id: string;
  slug: string;
  name: string;
  modality: string;
  laterality: string | null;
  assisted: boolean;
  equipment: { slug: string; role: string }[];
  patterns: { slug: string; rank: number }[];
  targetGroups: Set<string>;
};

type References = {
  livePlan: boolean;
  preference: boolean;
  restriction: boolean;
  mapping: boolean;
  /** Rows per referencing table. */
  rows: Map<string, number>;
  archivedPlanRows: number;
};

function rowsOf<T>(result: unknown): T[] {
  // node-postgres returns a QueryResult; drizzle passes it through.
  return (result as { rows: T[] }).rows;
}

async function assertRehearsal(tx: ReadOnlyTx): Promise<void> {
  const [row] = rowsOf<{ name: string }>(
    await tx.execute(sql`select current_database() as name`),
  );
  if (!row?.name.startsWith(REHEARSAL_PREFIX)) {
    throw new Error(
      `Refusing to run against database "${row?.name ?? "?"}": only a ${REHEARSAL_PREFIX}* restore is allowed.`,
    );
  }
}

/** Every (table, column) with a foreign key onto `exercises.id`. */
async function referencingColumns(
  tx: ReadOnlyTx,
): Promise<{ table: string; column: string }[]> {
  return rowsOf<{ table: string; column: string }>(
    await tx.execute(sql`
      select fk.table_name as "table", fk.column_name as "column"
      from information_schema.referential_constraints rc
      join information_schema.key_column_usage fk
        on fk.constraint_schema = rc.constraint_schema
       and fk.constraint_name = rc.constraint_name
      join information_schema.key_column_usage pk
        on pk.constraint_schema = rc.unique_constraint_schema
       and pk.constraint_name = rc.unique_constraint_name
       and pk.ordinal_position = fk.position_in_unique_constraint
      where pk.table_schema = current_schema()
        and pk.table_name = 'exercises'
        and pk.column_name = 'id'
      order by 1, 2
    `),
  );
}

async function loadReferences(
  tx: ReadOnlyTx,
  protectedRefs: ProtectedReferences,
): Promise<Map<string, References>> {
  const references = new Map<string, References>();
  const entry = (id: string): References => {
    let found = references.get(id);
    if (!found) {
      found = {
        livePlan: protectedRefs.livePlan.has(id),
        preference: protectedRefs.preference.has(id),
        restriction: protectedRefs.restriction.has(id),
        mapping: protectedRefs.mapping.has(id),
        rows: new Map(),
        archivedPlanRows: 0,
      };
      references.set(id, found);
    }
    return found;
  };

  const columns = (await referencingColumns(tx)).filter(
    (column) => !CATALOG_TABLES.has(column.table),
  );
  if (!columns.some((column) => column.table === "planned_exercises")) {
    throw new Error("No foreign key from planned_exercises onto exercises was found.");
  }

  for (const { table, column } of columns) {
    const counts = rowsOf<{ id: string; rows: number }>(
      await tx.execute(sql`
        select ${sql.identifier(column)}::text as id, count(*)::int as rows
        from ${sql.identifier(table)}
        where ${sql.identifier(column)} is not null
        group by 1
      `),
    );
    for (const count of counts) {
      const refs = entry(count.id);
      refs.rows.set(table, (refs.rows.get(table) ?? 0) + count.rows);
    }
  }

  const archived = rowsOf<{ id: string; rows: number }>(
    await tx.execute(sql`
      select pe.exercise_id::text as id, count(*)::int as rows
      from planned_exercises pe
      join workout_days wd on wd.id = pe.workout_day_id
      join training_cycles tc on tc.id = wd.cycle_id
      where tc.status = 'archived'
      group by 1
    `),
  );
  for (const count of archived) entry(count.id).archivedPlanRows = count.rows;

  // The protected sets come from the importer; every id in them is referenced.
  for (const set of Object.values(protectedRefs) as ReadonlySet<string>[]) {
    for (const id of set) entry(id);
  }

  return references;
}

/** Top-level muscle group per muscle slug, from the database's tree. */
async function loadMuscleGroups(tx: ReadOnlyTx): Promise<Map<string, string>> {
  const rows = await tx
    .select({
      id: schema.muscles.id,
      slug: schema.muscles.slug,
      parentId: schema.muscles.parentId,
    })
    .from(schema.muscles);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const groups = new Map<string, string>();

  for (const row of rows) {
    let top = row;
    for (let depth = 0; top.parentId !== null && depth < 10; depth += 1) {
      const parent = byId.get(top.parentId);
      if (!parent) break;
      top = parent;
    }
    groups.set(row.slug, top.slug);
  }

  // Vocabulary rows the database does not hold yet resolve through their own
  // declared parent.
  for (const [slug, value] of Object.entries(MUSCLE_VOCABULARY)) {
    if (!groups.has(slug)) groups.set(slug, value.parent ?? slug);
  }
  return groups;
}

async function loadWorkbookRows(
  tx: ReadOnlyTx,
  ids: readonly string[],
  muscleGroups: ReadonlyMap<string, string>,
): Promise<WorkbookRow[]> {
  if (ids.length === 0) return [];

  const sources = await tx
    .select({ id: schema.exerciseSources.id })
    .from(schema.exerciseSources)
    .where(eq(schema.exerciseSources.name, WORKBOOK_SOURCE_NAME));
  if (sources.length === 0) return [];

  const e = schema.exercises;
  const rows = await tx
    .select({
      id: e.id,
      slug: e.slug,
      name: e.name,
      modality: e.modality,
      laterality: e.laterality,
      assisted: e.assisted,
      sourceId: e.sourceId,
    })
    .from(e)
    .where(inArray(e.id, [...ids]));

  const workbookSources = new Set(sources.map((source) => source.id));
  const workbook = rows.filter(
    (row) => row.sourceId !== null && workbookSources.has(row.sourceId),
  );
  const workbookIds = workbook.map((row) => row.id);
  if (workbookIds.length === 0) return [];

  const equipment = await tx
    .select({
      exerciseId: schema.exerciseEquipment.exerciseId,
      slug: schema.equipment.slug,
      role: schema.exerciseEquipment.role,
    })
    .from(schema.exerciseEquipment)
    .innerJoin(
      schema.equipment,
      eq(schema.equipment.id, schema.exerciseEquipment.equipmentId),
    )
    .where(inArray(schema.exerciseEquipment.exerciseId, workbookIds));
  const patterns = await tx
    .select({
      exerciseId: schema.exerciseMovementPatterns.exerciseId,
      slug: schema.movementPatterns.slug,
      rank: schema.exerciseMovementPatterns.rank,
    })
    .from(schema.exerciseMovementPatterns)
    .innerJoin(
      schema.movementPatterns,
      eq(schema.movementPatterns.id, schema.exerciseMovementPatterns.movementPatternId),
    )
    .where(inArray(schema.exerciseMovementPatterns.exerciseId, workbookIds));
  const targets = await tx
    .select({
      exerciseId: schema.exerciseMuscles.exerciseId,
      slug: schema.muscles.slug,
    })
    .from(schema.exerciseMuscles)
    .innerJoin(schema.muscles, eq(schema.muscles.id, schema.exerciseMuscles.muscleId))
    .where(
      and(
        inArray(schema.exerciseMuscles.exerciseId, workbookIds),
        eq(schema.exerciseMuscles.role, "target"),
      ),
    );

  return workbook.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    modality: row.modality,
    laterality: row.laterality,
    assisted: row.assisted,
    equipment: equipment
      .filter((item) => item.exerciseId === row.id)
      .map((item) => ({ slug: item.slug, role: item.role }))
      .sort((a, b) => a.role.localeCompare(b.role) || a.slug.localeCompare(b.slug)),
    patterns: patterns
      .filter((item) => item.exerciseId === row.id)
      .map((item) => ({ slug: item.slug, rank: item.rank }))
      .sort((a, b) => a.rank - b.rank || a.slug.localeCompare(b.slug)),
    targetGroups: new Set(
      targets
        .filter((item) => item.exerciseId === row.id)
        .map((item) => muscleGroups.get(item.slug) ?? item.slug),
    ),
  }));
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

function workbookProfile(row: WorkbookRow): Profile {
  const primary = row.equipment.find((item) => item.role === "primary");
  const rank1 = row.patterns.find((item) => item.rank === 1);
  return {
    modality: row.modality,
    laterality: row.laterality,
    assisted: row.assisted,
    takesLoad: takesLoad(row.equipment.map((item) => item.slug)),
    primaryEquipment: primary?.slug ?? null,
    rank1Pattern: rank1?.slug ?? null,
    targetGroups: row.targetGroups,
    words: movementWords(row.name),
    implements: workbookImplements(row.name),
  };
}

export function entryProfile(
  spec: CatalogRowSpec,
  muscleGroups: ReadonlyMap<string, string>,
): Profile {
  return {
    modality: spec.modality,
    laterality: spec.laterality,
    assisted: spec.assisted,
    takesLoad: takesLoad(spec.equipment.map((item) => item.slug)),
    primaryEquipment: spec.equipment[0]?.slug ?? null,
    rank1Pattern: spec.patterns.find((item) => item.rank === 1)?.slug ?? null,
    targetGroups: new Set(
      spec.muscles
        .filter((muscle) => muscle.role === "target")
        .map((muscle) => muscleGroups.get(muscle.slug) ?? muscle.slug),
    ),
    words: movementWords(spec.name),
    implements: entryImplements(
      [spec.name, spec.description ?? "", spec.instructions ?? ""].join("\n"),
    ),
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

type Reviewed = {
  row: WorkbookRow;
  profile: Profile;
  refs: References;
  isProtected: boolean;
  logged: number;
  candidates: Ranked[];
  proposal: Proposal;
};

const TABLE_LABELS: Readonly<Record<string, string>> = {
  exercise_logs: "logged",
  personal_records: "records",
  estimated_1rms: "e1RM",
  planned_exercises: "plan rows",
  allowed_actions: "allowed actions",
  exercise_candidates: "import candidates",
  workout_import_records: "imported sets",
};

/** Tables already shown by a protected flag or the archived-plan count. */
const SUMMARISED_TABLES: ReadonlySet<string> = new Set([
  "planned_exercises",
  "user_exercise_preferences",
  "movement_restrictions",
  "exercise_name_mappings",
]);

function referenceSummary(refs: References): string {
  const parts: string[] = [];
  if (refs.livePlan) parts.push("live plan");
  if (refs.preference) parts.push("preference");
  if (refs.restriction) parts.push("restriction");
  if (refs.mapping) parts.push("mapping");

  const logged = refs.rows.get("exercise_logs");
  if (logged) parts.push(`logged ${String(logged)}`);
  if (refs.archivedPlanRows > 0) parts.push("archived plan");

  for (const [table, count] of [...refs.rows].sort(([a], [b]) => a.localeCompare(b))) {
    if (table === "exercise_logs" || SUMMARISED_TABLES.has(table)) continue;
    parts.push(`${TABLE_LABELS[table] ?? table} ${String(count)}`);
  }
  return parts.join(", ");
}

function adoptionNote(chosen: Ranked): string {
  const differences: string[] = [];
  if (!chosen.match.samePattern) differences.push("different pattern");
  if (!chosen.match.sameTarget) differences.push("different target group");
  const words = [...chosen.match.missing, ...chosen.match.extra];
  if (words.length > 0) differences.push(`implicit words: ${words.join(", ")}`);
  const suffix = differences.length > 0 ? ` (${differences.join("; ")})` : "";
  return `${chosen.match.confidence === "high" ? "Match" : "LOW CONFIDENCE"}: ${chosen.name}${suffix}`.slice(
    0,
    300,
  );
}

export function buildMap(reviewed: readonly Reviewed[]): AdoptionMap {
  const entries: [string, AdoptionOutcome][] = reviewed.map(
    ({ row, profile, proposal }) => {
      if (proposal.chosen) {
        return [
          row.slug,
          {
            openGymId: proposal.chosen.entryId,
            note: adoptionNote(proposal.chosen),
            expect: {
              modality: profile.modality,
              laterality: profile.laterality,
              assisted: profile.assisted,
              takesLoad: profile.takesLoad,
            },
          },
        ];
      }
      if (proposal.keep === null) throw new Error(`${row.slug} has no outcome.`);
      return [row.slug, { keep: proposal.keep }];
    },
  );

  entries.sort(([a], [b]) => a.localeCompare(b));
  return adoptionMapSchema.parse(Object.fromEntries(entries));
}

function cell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("\n", " ");
}

function candidateLabel(candidate: Ranked): string {
  const count = candidate.match.sameImplements ? "" : ", implement count differs";
  return `${candidate.name} (${candidate.entryId}, ${String(candidate.match.score)}${count})`;
}

function reviewMarkdown(reviewed: readonly Reviewed[], commit: string): string {
  const groups: { title: string; rows: Reviewed[]; blurb: string }[] = [
    {
      title: "Protected rows",
      blurb:
        "A live plan, a preference, a restriction or a remembered import name points at these. Each is adopted or kept as legacy; none is retired.",
      rows: reviewed.filter((item) => item.isProtected),
    },
    {
      title: "Logged rows",
      blurb:
        "Only history points at these: logs and records, sometimes archived plans too. Adopting keeps the history on the new catalog row; retiring keeps it on an inactive row.",
      rows: reviewed.filter((item) => !item.isProtected && item.logged > 0),
    },
    {
      title: "Other referenced rows",
      blurb: "Archived plans or other history only, never logged.",
      rows: reviewed.filter((item) => !item.isProtected && item.logged === 0),
    },
  ];

  const count = (predicate: (item: Reviewed) => boolean) =>
    String(reviewed.filter(predicate).length);
  const adopted = (item: Reviewed) => item.proposal.chosen !== null;
  const low = (item: Reviewed) => item.proposal.chosen?.match.confidence === "low";

  const lines: string[] = [
    "# Adoption review",
    "",
    `Generated by \`pnpm catalog:propose-adoption\` from a rehearsal restore, against the openGym bundle at \`${commit.slice(0, 8)}\`. Re-running the script overwrites this file.`,
    "",
    "For each row, answer: accept, pick another openGym entry (any runner-up, or an id), legacy, or retire. A protected row cannot be retired.",
    "",
    "**How to read it.** A candidate must keep the row's logging type, sides, assisted flag and load-taking, or the importer refuses it. The score (0-100) only orders candidates: 40 for the same primary equipment, 25 for the same main pattern, up to 25 for shared name words, 10 for the same target group. An adoption is proposed only when the equipment and the movement words match; **LOW** marks one where the two rows file the movement under a different pattern or target group. Rows without a proposal list their closest candidates so you can pick one.",
    "",
    "## Counts",
    "",
    "| Group | Rows | Adopt | Low confidence | Legacy | Retire |",
    "| --- | --- | --- | --- | --- | --- |",
  ];

  for (const group of groups) {
    const rows = group.rows;
    lines.push(
      `| ${group.title} | ${String(rows.length)} | ${String(rows.filter(adopted).length)} | ${String(rows.filter(low).length)} | ${String(rows.filter((item) => item.proposal.keep === "legacy").length)} | ${String(rows.filter((item) => item.proposal.keep === "retire").length)} |`,
    );
  }
  lines.push(
    `| All | ${String(reviewed.length)} | ${count(adopted)} | ${count(low)} | ${count((item) => item.proposal.keep === "legacy")} | ${count((item) => item.proposal.keep === "retire")} |`,
    "",
  );

  for (const group of groups) {
    lines.push(`## ${group.title}`, "", group.blurb, "");
    if (group.rows.length === 0) {
      lines.push("None.", "");
      continue;
    }

    lines.push(
      "| Workbook exercise | References | Proposed openGym (id) | Score | Outcome | Runner-up candidates |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    const sorted = [...group.rows].sort((a, b) => a.row.name.localeCompare(b.row.name));
    for (const item of sorted) {
      const { chosen, keep } = item.proposal;
      const others = item.candidates
        .filter((candidate) => candidate.entryId !== chosen?.entryId)
        .slice(0, 3)
        .map(candidateLabel)
        .join("; ");
      const outcome = chosen
        ? chosen.match.confidence === "low"
          ? `adopt, **LOW**: ${[
              chosen.match.samePattern ? null : "pattern differs",
              chosen.match.sameTarget ? null : "target differs",
            ]
              .filter(Boolean)
              .join(", ")}`
          : "adopt"
        : (keep ?? "legacy");

      lines.push(
        `| ${cell(item.row.name)} | ${cell(referenceSummary(item.refs))} | ${chosen ? cell(`${chosen.name} (${chosen.entryId})`) : "none"} | ${chosen ? String(chosen.match.score) : ""} | ${outcome} | ${cell(others || "no compatible entry")} |`,
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}

async function prettierWrite(
  path: string,
  text: string,
  parser: string,
): Promise<void> {
  const config = (await resolveConfig(path)) ?? {};
  writeFileSync(path, await format(text, { ...config, filepath: path, parser }));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

type CliOptions = { mapPath: string; reviewPath: string | null };

const USAGE =
  "Usage: DATABASE_URL=… pnpm catalog:propose-adoption [--map <file.json>] [--review <file.md>]";

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = { mapPath: DEFAULT_ADOPTION_MAP_PATH, reviewPath: null };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--map" || arg === "--review") {
      const value = argv[(index += 1)];
      if (!value) throw new Error(`${arg} needs a file path.\n${USAGE}`);
      if (arg === "--map") options.mapPath = resolve(value);
      else options.reviewPath = resolve(value);
    } else {
      throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
    }
  }
  return options;
}

function databaseName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
}

async function main(argv: readonly string[]): Promise<void> {
  const options = parseArgs(argv);
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error(`DATABASE_URL is required.\n${USAGE}`);

  // The same check runs again inside the transaction against current_database().
  if (!databaseName(databaseUrl).startsWith(REHEARSAL_PREFIX)) {
    throw new Error(`Refusing to run: only a ${REHEARSAL_PREFIX}* restore is allowed.`);
  }

  const bundle = loadBundle();
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });

  let reviewed: Reviewed[];
  try {
    const db = drizzle(pool, { schema });
    reviewed = await db.transaction(
      async (tx) => {
        await assertRehearsal(tx);

        const protectedRefs = await loadProtectedReferences(tx);
        const references = await loadReferences(tx, protectedRefs);
        const muscleGroups = await loadMuscleGroups(tx);
        const rows = await loadWorkbookRows(tx, [...references.keys()], muscleGroups);

        const entries = bundle.entries
          .filter((entry) => BUILTIN_DUPLICATES[entry.id] === undefined)
          .map((entry) => {
            const spec = toCatalogRow(entry, bundle.commit);
            return {
              id: entry.id,
              name: spec.name,
              profile: entryProfile(spec, muscleGroups),
            };
          });

        const items = rows.map((row) => {
          const refs = references.get(row.id) as References;
          const profile = workbookProfile(row);
          return {
            row,
            profile,
            refs,
            isProtected:
              refs.livePlan || refs.preference || refs.restriction || refs.mapping,
            logged: refs.rows.get("exercise_logs") ?? 0,
            candidates: rankCandidates(profile, entries),
          };
        });

        const proposals = assignProposals(
          items.map((item) => ({
            slug: item.row.slug,
            protected: item.isProtected,
            candidates: item.candidates,
          })),
        );
        return items.map((item, index) => ({
          ...item,
          proposal: proposals[index] as Proposal,
        }));
      },
      { accessMode: "read only" },
    );
  } finally {
    await pool.end();
  }

  const map = buildMap(reviewed);
  const unmapped = reviewed.filter(
    (item) =>
      map[item.row.slug] === undefined ||
      (item.proposal.chosen === null && item.proposal.keep === null),
  );
  if (unmapped.length > 0) {
    throw new Error(
      `Referenced workbook rows without an outcome: ${unmapped.map((item) => item.row.slug).join(", ")}`,
    );
  }

  await prettierWrite(options.mapPath, `${JSON.stringify(map, null, 2)}\n`, "json");
  console.log(
    `Wrote ${String(Object.keys(map).length)} outcomes to ${options.mapPath}`,
  );

  if (options.reviewPath) {
    await prettierWrite(
      options.reviewPath,
      reviewMarkdown(reviewed, bundle.commit),
      "markdown",
    );
    console.log(`Wrote the review table to ${options.reviewPath}`);
  }

  const tally = (predicate: (item: Reviewed) => boolean) =>
    String(reviewed.filter(predicate).length);
  console.log(
    [
      `  referenced workbook rows: ${String(reviewed.length)}`,
      `  protected:                ${tally((item) => item.isProtected)}`,
      `  logged only:              ${tally((item) => !item.isProtected && item.logged > 0)}`,
      `  other history only:       ${tally((item) => !item.isProtected && item.logged === 0)}`,
      `  adopt:                    ${tally((item) => item.proposal.chosen !== null)}`,
      `    low confidence:         ${tally((item) => item.proposal.chosen?.match.confidence === "low")}`,
      `  legacy:                   ${tally((item) => item.proposal.keep === "legacy")}`,
      `  retire:                   ${tally((item) => item.proposal.keep === "retire")}`,
    ].join("\n"),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
