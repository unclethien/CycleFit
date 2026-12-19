import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNull,
  like,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import type { CatalogExercise } from "@/domain/exercises/matching";
import { db, type TransactionRunner } from "@/server/db/client";
import { uniqueViolationConstraint } from "@/server/db/errors";
import {
  equipment,
  exerciseAliases,
  exerciseEquipment,
  exerciseMedia,
  exerciseMovementPatterns,
  exerciseMuscles,
  exercisePlanes,
  exerciseSources,
  exerciseVariants,
  exercises,
  movementPatterns,
  muscles,
} from "@/server/db/schema";
import { uuidv7 } from "uuidv7";

import { normalizeAlias, slugify } from "@/server/imports/exercise-database/normalize";
import type { ExerciseListParams } from "@/lib/exercises/list-params";

/**
 * Exercise catalog reads (docs/FRONTEND_DATA_ARCHITECTURE.md §5).
 *
 * Every filter, sort and page bound in `ExerciseListParams` becomes real
 * WHERE/ORDER BY/LIMIT/OFFSET here. ARCHITECTURE.md forbids shipping the
 * catalog to the client to filter there, and at 3,240 rows that is not a
 * theoretical rule — this module is the place the rule is either kept or
 * quietly broken.
 */

export type ExerciseListRow = {
  id: string;
  slug: string;
  name: string;
  modality: string;
  laterality: string | null;
  difficulty: string | null;
  mechanics: string | null;
  category: string | null;
  bodyRegion: string | null;
  active: boolean;
  /** True when a person created this by hand rather than the importer. */
  custom: boolean;
  /** The broad group (role `target`), e.g. Abdominals. */
  targetMuscles: string[];
  /** Specific muscles carrying role `primary`, e.g. Rectus Abdominis. */
  primaryMuscles: string[];
  equipment: string[];
  movementPatterns: string[];
  /**
   * The rank-1 pattern's slug, which the plan editor needs to tell whether an
   * exercise earns warm-up sets in its estimate. Optional on the type so a row
   * built without the relations (a fixture, a search hit) stays valid.
   */
  primaryPatternSlug?: string | null;
  /**
   * A set of it records assistance, never a load. Optional on the type, like the
   * pattern above, so a row built without it (a fixture) stays valid; absent
   * reads as not assisted.
   */
  assisted?: boolean;
  /**
   * `exercise_media.storage_path` for the still, or null for the great majority
   * of rows that have no picture (docs/DATA_SOURCES.md).
   */
  thumbnailPath: string | null;
};

export type ExerciseListResult = {
  rows: ExerciseListRow[];
  totalCount: number;
  pageIndex: number;
  pageSize: number;
};

/**
 * Escapes a user string for use inside a LIKE/ILIKE pattern.
 *
 * Without this, a query containing `%` matches everything and `_` matches any
 * character — the user typing "push_up" would silently get "push-up" too, and
 * a lone "%" would return the whole catalog through an endpoint whose entire
 * job is to never do that.
 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * "Someone created this by hand" — the flag the importer's conflict guard keys
 * on. Defined once so a future notion of ownership changes in one place.
 */
const IS_CUSTOM = sql<boolean>`${exercises.createdBy} is not null`;

/**
 * The one visibility rule for exercises: a built-in row (no creator) is
 * everyone's, a hand-made or inbox-approved row is its creator's alone.
 *
 * Every read that can surface an exercise to a person goes through this, so a
 * new query cannot forget the rule by accident. Raw SQL uses `visibleExerciseSql`,
 * which is the same predicate for a table alias.
 */
export function visibleExercisesFor(viewerId: string): SQL {
  // `or` is only undefined for an empty argument list; both are present.
  return or(isNull(exercises.createdBy), eq(exercises.createdBy, viewerId)) as SQL;
}

/** The catalog's aliases plus the ones the viewer's own inspiration links taught. */
export function visibleAliasesFor(viewerId: string): SQL {
  // `or` is only undefined for an empty argument list; both are present.
  return or(
    isNull(exerciseAliases.ownerId),
    eq(exerciseAliases.ownerId, viewerId),
  ) as SQL;
}

/** `visibleExercisesFor` for hand-written SQL, on the alias the query gave `exercises`. */
export function visibleExerciseSql(alias: string, viewerId: string): SQL {
  const column = sql`${sql.identifier(alias)}.created_by`;
  return sql`(${column} is null or ${column} = ${viewerId}::uuid)`;
}

const SORT_COLUMNS = {
  name: exercises.name,
  modality: exercises.modality,
  // Sorts by the Postgres enum's declaration order (beginner → expert), which
  // is the ordering a reader means, not the alphabetical one.
  difficulty: exercises.difficulty,
  category: exercises.category,
  bodyRegion: exercises.bodyRegion,
  createdAt: exercises.createdAt,
} as const;

/** `exists (select 1 from <join> where exercise matches and slug in (...))`. */
function hasMuscleSlug(slugs: string[]): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(exerciseMuscles)
      .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId))
      .where(
        and(eq(exerciseMuscles.exerciseId, exercises.id), inArray(muscles.slug, slugs)),
      ),
  );
}

function hasEquipmentSlug(slugs: string[]): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(exerciseEquipment)
      .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId))
      .where(
        and(
          eq(exerciseEquipment.exerciseId, exercises.id),
          inArray(equipment.slug, slugs),
        ),
      ),
  );
}

function hasMovementPatternSlug(slugs: string[]): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(exerciseMovementPatterns)
      .innerJoin(
        movementPatterns,
        eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
      )
      .where(
        and(
          eq(exerciseMovementPatterns.exerciseId, exercises.id),
          inArray(movementPatterns.slug, slugs),
        ),
      ),
  );
}

/**
 * Free-text match across the exercise name and its aliases.
 *
 * Aliases are stored pre-normalized (slug form) by the importer, so the query
 * is normalized the same way rather than the column being lowered at read
 * time. The `%...%` pattern starts with a wildcard, which a btree index cannot
 * serve (`exercise_aliases_normalized_alias_idx` only helps equality and prefix
 * lookups, such as the importer's); this match is a scan of the alias rows,
 * which the catalog's size keeps cheap.
 */
function matchesQuery(query: string, viewerId: string): SQL {
  const nameMatch = ilike(exercises.name, `%${escapeLike(query)}%`);

  // Normalization strips everything that is not alphanumeric, so a query made
  // entirely of punctuation reduces to "". Left alone that builds the pattern
  // `%%`, which matches every alias in the table — turning a one-character
  // search into a full-catalog fetch through the one endpoint whose whole
  // purpose is to never do that.
  const normalized = normalizeAlias(query);
  if (normalized === "") return nameMatch;

  const aliasMatch = exists(
    db
      .select({ one: sql`1` })
      .from(exerciseAliases)
      .where(
        and(
          eq(exerciseAliases.exerciseId, exercises.id),
          visibleAliasesFor(viewerId),
          sql`${exerciseAliases.normalizedAlias} like ${`%${escapeLike(normalized)}%`}`,
        ),
      ),
  );

  // `or` is only undefined for an empty argument list; both are always present.
  return or(nameMatch, aliasMatch) as SQL;
}

/** Translates validated params into the WHERE clause both queries share. */
function buildConditions(params: ExerciseListParams, viewerId: string): SQL {
  const conditions: SQL[] = [visibleExercisesFor(viewerId)];

  if (params.active !== "all") {
    conditions.push(eq(exercises.active, params.active));
  }
  if (params.q) conditions.push(matchesQuery(params.q, viewerId));
  if (params.modality.length > 0) {
    conditions.push(inArray(exercises.modality, params.modality));
  }
  if (params.difficulty.length > 0) {
    conditions.push(inArray(exercises.difficulty, params.difficulty));
  }
  if (params.mechanics.length > 0) {
    conditions.push(inArray(exercises.mechanics, params.mechanics));
  }
  if (params.laterality.length > 0) {
    conditions.push(inArray(exercises.laterality, params.laterality));
  }
  if (params.category.length > 0) {
    conditions.push(inArray(exercises.category, params.category));
  }
  if (params.bodyRegion.length > 0) {
    conditions.push(inArray(exercises.bodyRegion, params.bodyRegion));
  }
  if (params.muscle.length > 0) conditions.push(hasMuscleSlug(params.muscle));
  if (params.equipment.length > 0) {
    conditions.push(hasEquipmentSlug(params.equipment));
  }
  if (params.movementPattern.length > 0) {
    conditions.push(hasMovementPatternSlug(params.movementPattern));
  }

  return and(...conditions) as SQL;
}

/**
 * Muscle/equipment/pattern names for a bounded set of exercises.
 *
 * Correlated subqueries rather than joins with a GROUP BY: four one-to-many
 * relations joined in a single flat query multiply into a row explosion that
 * `distinct` then has to undo, and the aggregate would run before LIMIT could
 * bound it. Called only with one page's worth of ids.
 *
 * The correlation is written as literal `exercises.id`, NOT as an interpolated
 * `${exercises.id}`. Inside a select projection Drizzle renders a column
 * reference unqualified — plain `"id"` — which each subquery then resolves
 * against its own FROM (`muscles m`) instead of the outer table. The result is
 * a silently false predicate and an empty array for every row, with no error
 * anywhere. tests/integration/exercise-list.test.ts pins the behaviour.
 */
async function aggregateRelations(
  ids: string[],
): Promise<
  Map<
    string,
    Pick<
      ExerciseListRow,
      | "targetMuscles"
      | "primaryMuscles"
      | "equipment"
      | "movementPatterns"
      | "primaryPatternSlug"
      | "thumbnailPath"
    >
  >
> {
  if (ids.length === 0) return new Map();

  const rows = await db
    .select({
      id: exercises.id,
      targetMuscles: sql<string[]>`(
        select coalesce(array_agg(m.name order by m.name), '{}')
        from exercise_muscles em
        join muscles m on m.id = em.muscle_id
        where em.exercise_id = exercises.id and em.role = 'target'
      )`,
      primaryMuscles: sql<string[]>`(
        select coalesce(array_agg(m.name order by m.name), '{}')
        from exercise_muscles em
        join muscles m on m.id = em.muscle_id
        where em.exercise_id = exercises.id and em.role = 'primary'
      )`,
      equipment: sql<string[]>`(
        select coalesce(array_agg(distinct q.name order by q.name), '{}')
        from exercise_equipment ee
        join equipment q on q.id = ee.equipment_id
        where ee.exercise_id = exercises.id
      )`,
      movementPatterns: sql<string[]>`(
        select coalesce(array_agg(mp.name order by emp.rank), '{}')
        from exercise_movement_patterns emp
        join movement_patterns mp on mp.id = emp.movement_pattern_id
        where emp.exercise_id = exercises.id
      )`,
      primaryPatternSlug: sql<string | null>`(
        select mp.slug
        from exercise_movement_patterns emp
        join movement_patterns mp on mp.id = emp.movement_pattern_id
        where emp.exercise_id = exercises.id and emp.rank = 1
        limit 1
      )`,
      /*
       * The still the row's thumbnail shows. `order by position` then `id` so a
       * row with two stills answers the same way on every page load rather than
       * flickering between them; `external_demo_url` rows are excluded because
       * they are links to somebody's video, not a file this app can serve.
       */
      thumbnailPath: sql<string | null>`(
        select em.storage_path
        from exercise_media em
        where em.exercise_id = exercises.id
          and em.kind = 'image'
          and em.storage_path is not null
        order by em.position, em.id
        limit 1
      )`,
    })
    .from(exercises)
    .where(inArray(exercises.id, ids));

  return new Map(
    rows.map((row) => [
      row.id,
      {
        targetMuscles: row.targetMuscles,
        primaryMuscles: row.primaryMuscles,
        equipment: row.equipment,
        movementPatterns: row.movementPatterns,
        primaryPatternSlug: row.primaryPatternSlug,
        thumbnailPath: row.thumbnailPath,
      },
    ]),
  );
}

const EMPTY_RELATIONS: Pick<
  ExerciseListRow,
  | "targetMuscles"
  | "primaryMuscles"
  | "equipment"
  | "movementPatterns"
  | "primaryPatternSlug"
  | "thumbnailPath"
> = {
  targetMuscles: [],
  primaryMuscles: [],
  equipment: [],
  movementPatterns: [],
  primaryPatternSlug: null,
  thumbnailPath: null,
};

/**
 * One page of the exercise library.
 *
 * Two queries on purpose. The count needs the whole filtered set; the page
 * needs `pageSize` rows of it. Fusing them with `count(*) over()` would look
 * tidier and be wrong: a window count returns no row at all when the offset is
 * past the end, so an out-of-range page would report a total of 0 and the
 * table would lose its pagination controls exactly when the user needs them to
 * get back.
 */
export async function listExercises(
  params: ExerciseListParams,
  viewerId: string,
): Promise<ExerciseListResult> {
  const where = buildConditions(params, viewerId);
  const direction = params.sortDirection === "desc" ? desc : asc;
  const sortColumn = SORT_COLUMNS[params.sortKey];

  // Independent queries, issued together — the same fan-out this file uses in
  // `findExerciseBySlug` and `findVariants`. Neither reads the other's result.
  const [countRows, page] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(exercises)
      .where(where),

    db
      .select({
        id: exercises.id,
        slug: exercises.slug,
        name: exercises.name,
        modality: exercises.modality,
        laterality: exercises.laterality,
        difficulty: exercises.difficulty,
        mechanics: exercises.mechanics,
        category: exercises.category,
        bodyRegion: exercises.bodyRegion,
        active: exercises.active,
        assisted: exercises.assisted,
        custom: IS_CUSTOM,
      })
      .from(exercises)
      .where(where)
      // The `id` tiebreak is load-bearing, not decoration: `difficulty` has four
      // distinct values across the catalog and `modality` three, so paging on
      // either without a unique tiebreak lets Postgres return the same row twice
      // and skip another between adjacent pages.
      .orderBy(direction(sortColumn), asc(exercises.id))
      .limit(params.pageSize)
      .offset(params.pageIndex * params.pageSize),
  ]);

  const totalCount = countRows[0]?.count ?? 0;

  const relations = await aggregateRelations(page.map((row) => row.id));

  return {
    rows: page.map((row) => ({
      ...row,
      ...(relations.get(row.id) ?? EMPTY_RELATIONS),
    })),
    totalCount,
    pageIndex: params.pageIndex,
    pageSize: params.pageSize,
  };
}

/**
 * Hydrates rows for an already-ranked set of ids, preserving that order.
 *
 * Semantic search ranks in the vector query; SQL has no reason to return rows
 * in that order, so the ranking is reapplied here rather than trusted.
 */
export async function findExercisesByIds(
  ids: string[],
  viewerId: string,
): Promise<ExerciseListRow[]> {
  if (ids.length === 0) return [];

  const rows = await db
    .select({
      id: exercises.id,
      slug: exercises.slug,
      name: exercises.name,
      modality: exercises.modality,
      laterality: exercises.laterality,
      difficulty: exercises.difficulty,
      mechanics: exercises.mechanics,
      category: exercises.category,
      bodyRegion: exercises.bodyRegion,
      active: exercises.active,
      assisted: exercises.assisted,
      custom: IS_CUSTOM,
    })
    .from(exercises)
    .where(and(inArray(exercises.id, ids), visibleExercisesFor(viewerId)));

  const relations = await aggregateRelations(ids);
  const byId = new Map(rows.map((row) => [row.id, row]));

  // A plain loop rather than map+filter: the select's row type is narrower
  // than ExerciseListRow (Drizzle infers the enum unions), which a type
  // predicate cannot bridge without a cast.
  const ordered: ExerciseListRow[] = [];

  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    ordered.push({ ...row, ...(relations.get(id) ?? EMPTY_RELATIONS) });
  }

  return ordered;
}

/** Just enough of an exercise to name it on a screen. */
export type ExerciseNameRow = {
  id: string;
  name: string;
  slug: string;
  /** `exercises.modality` — which targets the exercise can even be given. */
  modality: string;
  active: boolean;
};

/**
 * Names for a set of ids, and nothing else.
 *
 * Separate from `findExercisesByIds` on purpose: the inspiration review screen
 * needs a name per ranked match, a decision needs to know the exercise it is
 * about still exists, and the review's offer needs to know how it is measured —
 * none of them wants the four relation aggregates that hydrating a library row
 * costs.
 */
export async function findExerciseNamesByIds(
  ids: readonly string[],
  viewerId: string,
  tx: TransactionRunner = db,
): Promise<ExerciseNameRow[]> {
  if (ids.length === 0) return [];

  return tx
    .select({
      id: exercises.id,
      name: exercises.name,
      slug: exercises.slug,
      modality: exercises.modality,
      active: exercises.active,
    })
    .from(exercises)
    .where(and(inArray(exercises.id, [...ids]), visibleExercisesFor(viewerId)));
}

/**
 * The whole active catalog as the candidate matching ladder reads it
 * (docs/INSPIRATION_PIPELINE.md "Candidate matching ladder").
 *
 * Four set-based reads issued together rather than one read per exercise: the
 * ladder scores a candidate against every row, so the snapshot is built once
 * per drain and the fan-out has to be flat. Aliases arrive already normalized —
 * `exercise_aliases.normalized_alias` is written by the importer with the same
 * `normalizeAlias` the ladder applies to a proposed name, which is what makes
 * the alias rung an equality test rather than a second normalization.
 *
 * Retired exercises are absent. Matching exists to offer the user something to
 * link a candidate to, and an exercise no plan may carry is not an offer.
 */
export async function findMatchingCatalog(
  viewerId: string,
): Promise<CatalogExercise[]> {
  const live = and(eq(exercises.active, true), visibleExercisesFor(viewerId));

  const [rows, aliasRows, muscleRows, equipmentRows] = await Promise.all([
    db
      .select({
        id: exercises.id,
        name: exercises.name,
        slug: exercises.slug,
        patternSlug: movementPatterns.slug,
      })
      .from(exercises)
      // Rank 1 is the exercise's own movement; the lower-ranked rows describe
      // what it also involves, which the structured rung would read as the
      // exercise being every pattern at once.
      .leftJoin(
        exerciseMovementPatterns,
        and(
          eq(exerciseMovementPatterns.exerciseId, exercises.id),
          eq(exerciseMovementPatterns.rank, 1),
        ),
      )
      .leftJoin(
        movementPatterns,
        eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
      )
      .where(live),

    db
      .select({
        exerciseId: exerciseAliases.exerciseId,
        normalizedAlias: exerciseAliases.normalizedAlias,
      })
      .from(exerciseAliases)
      .innerJoin(exercises, and(eq(exercises.id, exerciseAliases.exerciseId), live))
      .where(visibleAliasesFor(viewerId)),

    db
      .select({ exerciseId: exerciseMuscles.exerciseId, slug: muscles.slug })
      .from(exerciseMuscles)
      .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId))
      .innerJoin(exercises, and(eq(exercises.id, exerciseMuscles.exerciseId), live))
      .where(eq(exerciseMuscles.role, "primary")),

    db
      .select({ exerciseId: exerciseEquipment.exerciseId, slug: equipment.slug })
      .from(exerciseEquipment)
      .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId))
      .innerJoin(exercises, and(eq(exercises.id, exerciseEquipment.exerciseId), live))
      .where(eq(exerciseEquipment.role, "primary")),
  ]);

  const aliases = groupSlugs(
    aliasRows.map((row) => ({ ...row, slug: row.normalizedAlias })),
  );
  const muscleSlugs = groupSlugs(muscleRows);
  const equipmentSlugs = groupSlugs(equipmentRows);
  const patterns = new Map<string, string[]>();

  for (const row of rows) {
    if (row.patternSlug === null) continue;

    const listed = patterns.get(row.id) ?? [];
    if (!listed.includes(row.patternSlug)) listed.push(row.patternSlug);
    patterns.set(row.id, listed);
  }

  const byId = new Map<string, CatalogExercise>();

  for (const row of rows) {
    // A second rank-1 pattern row would otherwise list the exercise twice and
    // let it fill two slots of the ranked list.
    if (byId.has(row.id)) continue;

    byId.set(row.id, {
      id: row.id,
      name: row.name,
      slug: row.slug,
      aliases: aliases.get(row.id) ?? [],
      movementPatternSlugs: patterns.get(row.id) ?? [],
      primaryMuscleSlugs: muscleSlugs.get(row.id) ?? [],
      equipmentSlugs: equipmentSlugs.get(row.id) ?? [],
    });
  }

  return [...byId.values()];
}

/** Distinct slugs per exercise id, in the order the rows arrived. */
function groupSlugs(
  rows: readonly { exerciseId: string; slug: string }[],
): Map<string, string[]> {
  const grouped = new Map<string, string[]>();

  for (const row of rows) {
    const listed = grouped.get(row.exerciseId) ?? [];
    if (!listed.includes(row.slug)) listed.push(row.slug);
    grouped.set(row.exerciseId, listed);
  }

  return grouped;
}

export type ExerciseMuscleDetail = {
  name: string;
  slug: string;
  role: string;
  region: string | null;
};

export type ExerciseEquipmentDetail = {
  name: string;
  slug: string;
  role: string;
  quantity: number;
};

export type ExerciseMediaDetail = {
  kind: string;
  externalUrl: string | null;
  storagePath: string | null;
  attribution: string | null;
  license: string | null;
  position: number;
};

export type ExerciseVariantDetail = {
  slug: string;
  name: string;
  relationship: string;
  /** True when the linked row is the base and this exercise is the variant. */
  inverse: boolean;
};

export type ExerciseDetail = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  /** How to do it, one step per line; plain text, never markup. */
  instructions: string | null;
  modality: string;
  laterality: string | null;
  difficulty: string | null;
  mechanics: string | null;
  category: string | null;
  bodyRegion: string | null;
  posture: string | null;
  loadType: string | null;
  forceType: string | null;
  active: boolean;
  custom: boolean;
  createdAt: Date;
  updatedAt: Date;
  muscles: ExerciseMuscleDetail[];
  equipment: ExerciseEquipmentDetail[];
  movementPatterns: { name: string; slug: string; rank: number }[];
  planes: { plane: string; rank: number }[];
  aliases: string[];
  media: ExerciseMediaDetail[];
  variants: ExerciseVariantDetail[];
  /** Provenance, which docs/DATA_SOURCES.md makes a per-row obligation. */
  source: {
    name: string;
    url: string | null;
    version: string | null;
    license: string | null;
    attribution: string | null;
  } | null;
};

const MUSCLE_ROLE_ORDER = sql`case ${exerciseMuscles.role}
  when 'target' then 0 when 'primary' then 1
  when 'secondary' then 2 else 3 end`;

/**
 * Full record behind `/library/[slug]`.
 *
 * The relation queries fan out concurrently after the base row resolves — they
 * are independent, and the detail page cannot render until all of them land.
 * Returns null rather than throwing so the caller can produce a 404.
 */
/** What the progression engine needs to know about an exercise. */
export type ExerciseProgressionFacts = {
  modality: (typeof exercises.$inferSelect)["modality"];
  /** Whether a set of it records assistance, never a load. */
  assisted: boolean;
  /** Slugs of the broad groups carrying role `target`, e.g. `back`, `glutes`. */
  targetMuscleSlugs: string[];
};

/**
 * Modality and target muscle groups for a set of exercises, keyed by id.
 *
 * Same correlated-subquery shape as `aggregateRelations`, for the same reason,
 * and with the same literal `exercises.id` correlation — see the note there.
 */
export async function findExerciseProgressionFacts(
  ids: string[],
  viewerId: string,
  tx: TransactionRunner = db,
): Promise<Map<string, ExerciseProgressionFacts>> {
  if (ids.length === 0) return new Map();

  const rows = await tx
    .select({
      id: exercises.id,
      modality: exercises.modality,
      assisted: exercises.assisted,
      targetMuscleSlugs: sql<string[]>`(
        select coalesce(array_agg(m.slug order by m.slug), '{}')
        from exercise_muscles em
        join muscles m on m.id = em.muscle_id
        where em.exercise_id = exercises.id and em.role = 'target'
      )`,
    })
    .from(exercises)
    .where(and(inArray(exercises.id, ids), visibleExercisesFor(viewerId)));

  return new Map(
    rows.map((row) => [
      row.id,
      {
        modality: row.modality,
        assisted: row.assisted,
        targetMuscleSlugs: row.targetMuscleSlugs,
      },
    ]),
  );
}

export async function findExerciseBySlug(
  slug: string,
  viewerId: string,
): Promise<ExerciseDetail | null> {
  const [base] = await db
    .select({
      id: exercises.id,
      slug: exercises.slug,
      name: exercises.name,
      description: exercises.description,
      instructions: exercises.instructions,
      modality: exercises.modality,
      laterality: exercises.laterality,
      difficulty: exercises.difficulty,
      mechanics: exercises.mechanics,
      category: exercises.category,
      bodyRegion: exercises.bodyRegion,
      posture: exercises.posture,
      loadType: exercises.loadType,
      forceType: exercises.forceType,
      active: exercises.active,
      custom: IS_CUSTOM,
      createdAt: exercises.createdAt,
      updatedAt: exercises.updatedAt,
      sourceName: exerciseSources.name,
      sourceUrl: exerciseSources.url,
      sourceVersion: exerciseSources.version,
      sourceLicense: exerciseSources.license,
      sourceAttribution: exerciseSources.attribution,
    })
    .from(exercises)
    // An inspiration's title and link are its owner's alone, so the join
    // yields no source for anyone else rather than a source with its text.
    .leftJoin(
      exerciseSources,
      and(
        eq(exerciseSources.id, exercises.sourceId),
        or(isNull(exerciseSources.ownerId), eq(exerciseSources.ownerId, viewerId)),
      ),
    )
    .where(and(eq(exercises.slug, slug), visibleExercisesFor(viewerId)))
    .limit(1);

  if (!base) return null;

  const [
    muscleRows,
    equipmentRows,
    patternRows,
    planeRows,
    aliasRows,
    mediaRows,
    variantRows,
  ] = await Promise.all([
    db
      .select({
        name: muscles.name,
        slug: muscles.slug,
        role: exerciseMuscles.role,
        region: muscles.region,
      })
      .from(exerciseMuscles)
      .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId))
      .where(eq(exerciseMuscles.exerciseId, base.id))
      .orderBy(MUSCLE_ROLE_ORDER, asc(muscles.name)),

    db
      .select({
        name: equipment.name,
        slug: equipment.slug,
        role: exerciseEquipment.role,
        quantity: exerciseEquipment.quantity,
      })
      .from(exerciseEquipment)
      .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId))
      .where(eq(exerciseEquipment.exerciseId, base.id))
      .orderBy(asc(exerciseEquipment.role), asc(equipment.name)),

    db
      .select({
        name: movementPatterns.name,
        slug: movementPatterns.slug,
        rank: exerciseMovementPatterns.rank,
      })
      .from(exerciseMovementPatterns)
      .innerJoin(
        movementPatterns,
        eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
      )
      .where(eq(exerciseMovementPatterns.exerciseId, base.id))
      .orderBy(asc(exerciseMovementPatterns.rank)),

    db
      .select({ plane: exercisePlanes.plane, rank: exercisePlanes.rank })
      .from(exercisePlanes)
      .where(eq(exercisePlanes.exerciseId, base.id))
      .orderBy(asc(exercisePlanes.rank)),

    db
      .select({ alias: exerciseAliases.alias })
      .from(exerciseAliases)
      .where(and(eq(exerciseAliases.exerciseId, base.id), visibleAliasesFor(viewerId)))
      .orderBy(asc(exerciseAliases.alias)),

    db
      .select({
        kind: exerciseMedia.kind,
        externalUrl: exerciseMedia.externalUrl,
        storagePath: exerciseMedia.storagePath,
        attribution: exerciseMedia.attribution,
        license: exerciseMedia.license,
        position: exerciseMedia.position,
      })
      .from(exerciseMedia)
      .where(eq(exerciseMedia.exerciseId, base.id))
      .orderBy(asc(exerciseMedia.position)),

    findVariants(base.id, viewerId),
  ]);

  return {
    id: base.id,
    slug: base.slug,
    name: base.name,
    description: base.description,
    instructions: base.instructions,
    modality: base.modality,
    laterality: base.laterality,
    difficulty: base.difficulty,
    mechanics: base.mechanics,
    category: base.category,
    bodyRegion: base.bodyRegion,
    posture: base.posture,
    loadType: base.loadType,
    forceType: base.forceType,
    active: base.active,
    custom: base.custom,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    muscles: muscleRows,
    equipment: equipmentRows,
    movementPatterns: patternRows,
    planes: planeRows,
    aliases: aliasRows.map((row) => row.alias),
    media: mediaRows,
    variants: variantRows,
    source: base.sourceName
      ? {
          name: base.sourceName,
          url: base.sourceUrl,
          version: base.sourceVersion,
          license: base.sourceLicense,
          attribution: base.sourceAttribution,
        }
      : null,
  };
}

/**
 * Variant links in both directions.
 *
 * `exercise_variants` stores one directed row per relationship, but the detail
 * page has to show the link from whichever side the reader arrived on — a
 * progression's page should list the exercise it progresses from. `inverse`
 * tells the UI which direction it is reading.
 */
async function findVariants(
  exerciseId: string,
  viewerId: string,
): Promise<ExerciseVariantDetail[]> {
  const visible = visibleExercisesFor(viewerId);

  const [forward, backward] = await Promise.all([
    db
      .select({
        slug: exercises.slug,
        name: exercises.name,
        relationship: exerciseVariants.relationship,
      })
      .from(exerciseVariants)
      .innerJoin(exercises, eq(exercises.id, exerciseVariants.variantExerciseId))
      .where(and(eq(exerciseVariants.baseExerciseId, exerciseId), visible))
      .orderBy(asc(exercises.name)),

    db
      .select({
        slug: exercises.slug,
        name: exercises.name,
        relationship: exerciseVariants.relationship,
      })
      .from(exerciseVariants)
      .innerJoin(exercises, eq(exercises.id, exerciseVariants.baseExerciseId))
      .where(and(eq(exerciseVariants.variantExerciseId, exerciseId), visible))
      .orderBy(asc(exercises.name)),
  ]);

  return [
    ...forward.map((row) => ({ ...row, inverse: false })),
    ...backward.map((row) => ({ ...row, inverse: true })),
  ];
}

/** Provenance row every hand-created exercise points at (docs/DATA_SOURCES.md). */
export const USER_SOURCE_NAME = "User created";
export const USER_SOURCE_UNIQUE_INDEX = "exercise_sources_one_user_idx";

/**
 * The name-derived stem of the slug an exercise created by a person gets.
 *
 * The hash fallback exists because a name can slugify to nothing — "!!!" and a
 * name written in a non-Latin script both do — and an empty slug is a URL
 * nothing can be found under. It is derived from the name so the same name
 * always lands on the same stem, which is what lets a duplicate be recognised.
 * The stored slug is this stem plus a random suffix; see `insertExerciseRow`.
 */
export function deriveExerciseSlug(name: string): string {
  const derived = slugify(name);
  if (derived !== "") return derived;

  const identity = name.trim().normalize("NFKC").toLocaleLowerCase("en-US");
  const suffix = createHash("sha256").update(identity).digest("hex").slice(0, 16);
  return `exercise-${suffix}`;
}

/** Tries before giving up on finding an unused random suffix. */
const SLUG_SUFFIX_ATTEMPTS = 8;

/** Six characters from a 16-million space: short in a URL, rare enough to retry. */
function randomSlugSuffix(): string {
  return randomBytes(3).toString("hex");
}

export type InsertExerciseRowInput = {
  name: string;
  modality: (typeof exercises.$inferInsert)["modality"];
  /** The person who created it; a null here is what the importer reads as its own. */
  createdBy: string;
  /** The provenance row: the singleton `user` source, or an inspiration's own. */
  sourceId: string | null;
  attribution: string | null;
  muscleSlugs: string[];
  equipmentSlugs: string[];
  /** A set of it records assistance, never a load. Absent is false. */
  assisted?: boolean | undefined;
  /**
   * The pattern the planner buckets it by. Optional because the custom-exercise
   * form does not collect one; without it the row is library-only, since the
   * planner's candidate pool joins on the rank-1 pattern.
   */
  movementPatternSlug?: string | null;
};

export type InsertExerciseRowResult =
  | { ok: true; id: string; slug: string }
  /** `slug` belongs to an exercise the creator can see, never to anybody else's. */
  | { ok: false; reason: "slug_taken"; slug: string };

/**
 * The visible exercise a new name would duplicate, if there is one.
 *
 * Only what the creator can see counts: another person's private exercise with
 * the same name must neither block this one nor be hinted at by the answer. The
 * stem is compared against the slug and against the slug the stored name
 * derives, because an exercise created here carries a random suffix its stem
 * does not show.
 */
async function findVisibleClash(
  tx: TransactionRunner,
  stem: string,
  viewerId: string,
): Promise<string | null> {
  const rows = await tx
    .select({ slug: exercises.slug, name: exercises.name })
    .from(exercises)
    .where(
      and(
        visibleExercisesFor(viewerId),
        or(eq(exercises.slug, stem), like(exercises.slug, `${escapeLike(stem)}-%`)),
      ),
    )
    .orderBy(asc(exercises.createdAt), asc(exercises.id));

  const hit = rows.find(
    (row) => row.slug === stem || deriveExerciseSlug(row.name) === stem,
  );
  return hit?.slug ?? null;
}

/**
 * The write behind every hand-authored exercise: the row, its muscles and its
 * equipment, inside the caller's transaction.
 *
 * Shared by the custom-exercise form and by the inspiration inbox's two create
 * outcomes, which differ only in the provenance row they point at. One insert
 * for both, because "an exercise a person created" is one shape and two copies
 * of it would drift on the next column.
 *
 * The slug is the name's stem plus a random suffix, always. Slugs are unique
 * across everyone, and a counter (`-2`) or a bare stem that is sometimes free
 * and sometimes not would tell the caller that somebody else already owns that
 * name. The duplicate check looks at the creator's visible set only, and is
 * serialised per creator and name so two quick submissions cannot both pass it.
 *
 * A muscle slug the taxonomy does not contain aborts the caller's transaction
 * rather than being skipped, and that is deliberate: an exercise with no muscle
 * attached is invisible to every muscle filter in the library, so it is better
 * for the create to fail loudly than to succeed unfindably. Callers validate
 * the slugs before they get here.
 */
export async function insertExerciseRow(
  tx: TransactionRunner,
  input: InsertExerciseRowInput,
): Promise<InsertExerciseRowResult> {
  const stem = deriveExerciseSlug(input.name);

  // The lock is the FROM item: Drizzle sends no statement at all for a select
  // without one. Released with the transaction.
  await tx
    .select({ acquired: sql<number>`1` })
    .from(
      sql`pg_advisory_xact_lock(1129924169, hashtext(${`${input.createdBy}:${stem}`}))`,
    );

  // Reported rather than silently suffixed. The user typed a name that is
  // already in their library; creating a second one behind their back is a row
  // they did not ask for.
  const clash = await findVisibleClash(tx, stem, input.createdBy);
  if (clash !== null) return { ok: false, reason: "slug_taken", slug: clash };

  const id = uuidv7();
  let slug: string | null = null;

  for (let attempt = 0; attempt < SLUG_SUFFIX_ATTEMPTS && slug === null; attempt += 1) {
    const candidate = `${stem}-${randomSlugSuffix()}`;

    // A taken suffix is an empty result, not an error: an error would abort the
    // caller's transaction, and the slug space is shared with rows nobody here
    // may read.
    const inserted = await tx
      .insert(exercises)
      .values({
        id,
        name: input.name,
        slug: candidate,
        modality: input.modality,
        assisted: input.assisted ?? false,
        createdBy: input.createdBy,
        sourceId: input.sourceId,
        attribution: input.attribution,
      })
      .onConflictDoNothing({ target: exercises.slug })
      .returning({ id: exercises.id });

    if (inserted.length === 1) slug = candidate;
  }

  if (slug === null) throw new Error("No unused exercise slug suffix was found.");

  const muscleRows = await tx
    .select({ id: muscles.id })
    .from(muscles)
    .where(inArray(muscles.slug, input.muscleSlugs));

  await tx.insert(exerciseMuscles).values(
    muscleRows.map((muscle) => ({
      exerciseId: id,
      muscleId: muscle.id,
      // `primary` rather than `target`: the form collects "what this works",
      // and the two-level group/specific split the importer produces is a
      // property of the workbook, not something a person types in.
      role: "primary" as const,
    })),
  );

  if (input.equipmentSlugs.length > 0) {
    const equipmentRows = await tx
      .select({ id: equipment.id })
      .from(equipment)
      .where(inArray(equipment.slug, input.equipmentSlugs));

    await tx.insert(exerciseEquipment).values(
      equipmentRows.map((item) => ({
        exerciseId: id,
        equipmentId: item.id,
        role: "primary" as const,
        quantity: 1,
      })),
    );
  }

  if (input.movementPatternSlug != null) {
    const [pattern] = await tx
      .select({ id: movementPatterns.id })
      .from(movementPatterns)
      .where(eq(movementPatterns.slug, input.movementPatternSlug))
      .limit(1);

    // Missing rather than skipped, for the same reason an unknown muscle slug
    // aborts: an exercise the caller said to bucket and that ended up in no
    // bucket is one the planner will never offer, silently.
    if (pattern === undefined) {
      throw new Error(`Unknown movement pattern slug: ${input.movementPatternSlug}`);
    }

    await tx.insert(exerciseMovementPatterns).values({
      exerciseId: id,
      movementPatternId: pattern.id,
      // The primary pattern: the planner's pool reads rank 1 and nothing else.
      rank: 1,
    });
  }

  return { ok: true, id, slug };
}

export type CreateCustomExerciseResult =
  | { ok: true; slug: string; id: string }
  | { ok: false; reason: "slug_taken"; slug: string };

/**
 * Creates an exercise from the custom-exercise form.
 *
 * `createdBy` is not optional and not cosmetic. It is the only thing that marks
 * a row as hand-authored, and the importer's conflict guard keys on exactly
 * that: an exercise whose `created_by` is null is treated as importer-owned and
 * will be overwritten by the next workbook run. A row created without it is
 * therefore a row the user can lose without being told.
 *
 * One transaction: the exercise and its muscle/equipment links describe one
 * thing, and a committed exercise with no muscles attached is invisible to
 * every muscle filter in the library — created, then unfindable.
 *
 * A duplicate name is reported from a read that runs under a per-creator lock
 * (see `insertExerciseRow`), so concurrent identical creates are answered one
 * created and one conflict rather than two rows.
 */
export async function createCustomExercise(input: {
  name: string;
  modality: (typeof exercises.$inferInsert)["modality"];
  muscleSlugs: string[];
  equipmentSlugs: string[];
  assisted?: boolean | undefined;
  createdBy: string;
}): Promise<CreateCustomExerciseResult> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await insertCustomExercise(input);
    } catch (error) {
      // If another compatible writer won the singleton-source insert, retry
      // the whole transaction so it can reuse that row. The failed transaction
      // wrote no exercise, and this must not be misreported as a name conflict.
      if (
        attempt === 0 &&
        uniqueViolationConstraint(error) === USER_SOURCE_UNIQUE_INDEX
      ) {
        continue;
      }

      throw error;
    }
  }

  throw new Error("Custom exercise creation exhausted its source retry.");
}

/** The write itself, so the caller above stays a thin conflict boundary. */
async function insertCustomExercise(input: {
  name: string;
  modality: (typeof exercises.$inferInsert)["modality"];
  muscleSlugs: string[];
  equipmentSlugs: string[];
  assisted?: boolean | undefined;
  createdBy: string;
}): Promise<CreateCustomExerciseResult> {
  return db.transaction(async (tx) => {
    const sourceId = await ensureUserSource(tx);

    const inserted = await insertExerciseRow(tx, {
      name: input.name,
      modality: input.modality,
      createdBy: input.createdBy,
      sourceId,
      attribution: USER_SOURCE_NAME,
      muscleSlugs: input.muscleSlugs,
      equipmentSlugs: input.equipmentSlugs,
      assisted: input.assisted,
    });

    if (!inserted.ok) return inserted;
    return { ok: true, slug: inserted.slug, id: inserted.id } as const;
  });
}

/**
 * The single `kind='user'` provenance row, created on first use.
 *
 * One row for everyone rather than one per user: the attribution being recorded
 * is "a person typed this in", and splitting it per account records an author
 * that `exercises.created_by` already holds.
 */
async function ensureUserSource(tx: TransactionRunner): Promise<string> {
  // Stable two-key namespace ("CYFI", "USER"). This works before the unique
  // index exists, is released automatically with the transaction, and keeps
  // all compatible writers on the same acquisition boundary. The lock is the
  // FROM item: Drizzle sends no statement at all for a select without one.
  await tx
    .select({ acquired: sql<number>`1` })
    .from(sql`pg_advisory_xact_lock(1129924169, 1431520594)`);

  const [existing] = await tx
    .select({ id: exerciseSources.id })
    .from(exerciseSources)
    .where(eq(exerciseSources.kind, "user"))
    .orderBy(asc(exerciseSources.createdAt), asc(exerciseSources.id))
    .limit(1);

  if (existing) return existing.id;

  const id = uuidv7();
  await tx.insert(exerciseSources).values({ id, name: USER_SOURCE_NAME, kind: "user" });
  return id;
}
