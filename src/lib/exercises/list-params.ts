import { z } from "zod";

/**
 * Exercise library list parameters — the single schema shared by the client
 * table, the query-key factory and the Route Handler
 * (docs/FRONTEND_DATA_ARCHITECTURE.md §5 and §6).
 *
 * "Shared" is the entire point. §5 requires table state to drive the query key,
 * which drives the Route Handler, which drives a real LIMIT/OFFSET/ORDER BY/
 * WHERE. If the client kept its own copy of this shape, the regression guard
 * against accidental client-side refiltering could only ever prove that two
 * copies agree today — not that the params the table sends are the params the
 * query runs.
 *
 * Deliberately free of `server-only` and of any Drizzle import: this module is
 * bundled into the browser. The enum values below are literal tuples rather
 * than reads of the pgEnum definitions for the same reason, and
 * tests/unit/exercise-list-params.test.ts asserts they still match the schema
 * exactly, so drift fails the hermetic gate rather than at runtime.
 */

export const EXERCISE_MODALITIES = [
  "strength",
  "bodyweight",
  "timed",
  "distance",
  "cardio",
  "isometric",
] as const;

export const EXERCISE_DIFFICULTIES = [
  "beginner",
  "intermediate",
  "advanced",
  "expert",
] as const;

export const EXERCISE_MECHANICS = ["compound", "isolation"] as const;

export const EXERCISE_LATERALITIES = [
  "bilateral",
  "unilateral",
  "contralateral",
  "ipsilateral",
  "none",
] as const;

/**
 * Sortable columns. Every one of these is either indexed or low-cardinality
 * over 3,240 rows; none of them is unique, which is why the repository always
 * appends an `id` tiebreak (a non-unique ORDER BY under LIMIT/OFFSET can
 * repeat and drop rows between pages).
 *
 * `difficulty` sorts by the Postgres enum's declaration order —
 * beginner → expert — not alphabetically, which is the ordering a user means.
 */
export const EXERCISE_SORT_KEYS = [
  "name",
  "modality",
  "difficulty",
  "category",
  "bodyRegion",
  "createdAt",
] as const;

export type ExerciseSortKey = (typeof EXERCISE_SORT_KEYS)[number];

export const DEFAULT_PAGE_SIZE = 25;

/**
 * Hard ceiling on rows per request. The catalog is 3,240 rows and
 * ARCHITECTURE.md forbids shipping it to the client to filter there, so this
 * cap is the enforcement point: no caller can turn the paginated endpoint back
 * into a full-table fetch by asking for a big enough page.
 */
export const MAX_PAGE_SIZE = 100;

/** Free-text queries longer than this are a mistake or an attack, not a search. */
const MAX_QUERY_LENGTH = 200;

const slug = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9-]+$/, "must be a lowercase slug");

/** Repeated query params (`?muscle=a&muscle=b`) arrive as an array already. */
const list = <S extends z.ZodType>(schema: S) =>
  z
    .array(schema)
    .default([])
    // Order must not affect the query key: two tables showing the same filter
    // in a different click order should share one cache entry, not two.
    .transform((values) => [...new Set(values)].sort());

/**
 * Tri-state active filter. `"all"` exists because the custom-exercise form
 * (phase step 7b) can deactivate a row, and someone has to be able to find it
 * again; the default stays `true` so the library never shows retired
 * exercises unless asked.
 */
const activeFilter = z
  .enum(["true", "false", "all"])
  .default("true")
  .transform((value) => (value === "all" ? ("all" as const) : value === "true"));

export const exerciseListParamsSchema = z.object({
  /** Matches exercise name and alias; see the repository for the SQL. */
  q: z.string().trim().min(1).max(MAX_QUERY_LENGTH).optional(),

  modality: list(z.enum(EXERCISE_MODALITIES)),
  difficulty: list(z.enum(EXERCISE_DIFFICULTIES)),
  mechanics: list(z.enum(EXERCISE_MECHANICS)),
  laterality: list(z.enum(EXERCISE_LATERALITIES)),

  /** Free-text taxonomy columns from the workbook, matched exactly. */
  category: list(z.string().trim().min(1).max(120)),
  bodyRegion: list(z.string().trim().min(1).max(120)),

  /** Controlled taxonomies, matched on slug so a filtered URL is shareable. */
  muscle: list(slug),
  equipment: list(slug),
  movementPattern: list(slug),

  active: activeFilter,

  pageIndex: z.coerce.number().int().min(0).default(0),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE),

  sortKey: z.enum(EXERCISE_SORT_KEYS).default("name"),
  sortDirection: z.enum(["asc", "desc"]).default("asc"),
});

export type ExerciseListParams = z.infer<typeof exerciseListParamsSchema>;

/** Keys whose values repeat in the query string rather than being scalars. */
const ARRAY_KEYS = [
  "modality",
  "difficulty",
  "mechanics",
  "laterality",
  "category",
  "bodyRegion",
  "muscle",
  "equipment",
  "movementPattern",
] as const;

const SCALAR_KEYS = [
  "q",
  "active",
  "pageIndex",
  "pageSize",
  "sortKey",
  "sortDirection",
] as const;

export type ParsedExerciseListParams =
  | { ok: true; params: ExerciseListParams }
  | { ok: false; issues: { path: string; message: string }[] };

/**
 * Parses a URL's search params into validated list params.
 *
 * Absent keys are left off the raw object entirely rather than passed as
 * `undefined`/`null`, so Zod's defaults apply instead of a type error.
 */
export function parseExerciseListParams(
  searchParams: URLSearchParams,
): ParsedExerciseListParams {
  const raw: Record<string, unknown> = {};

  for (const key of ARRAY_KEYS) {
    const values = searchParams.getAll(key);
    if (values.length > 0) raw[key] = values;
  }

  for (const key of SCALAR_KEYS) {
    const value = searchParams.get(key);
    if (value !== null && value !== "") raw[key] = value;
  }

  const result = exerciseListParamsSchema.safeParse(raw);

  if (!result.success) {
    return {
      ok: false,
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    };
  }

  return { ok: true, params: result.data };
}

/**
 * Serializes validated params back into a query string.
 *
 * Round-trips through `parseExerciseListParams` — the arrays are already
 * deduped and sorted by the schema, so the same filter state always produces
 * the same string and therefore the same HTTP cache entry.
 */
export function toSearchParams(params: ExerciseListParams): URLSearchParams {
  const search = new URLSearchParams();

  if (params.q) search.set("q", params.q);

  for (const key of ARRAY_KEYS) {
    for (const value of params[key]) search.append(key, value);
  }

  search.set("active", params.active === "all" ? "all" : String(params.active));
  search.set("pageIndex", String(params.pageIndex));
  search.set("pageSize", String(params.pageSize));
  search.set("sortKey", params.sortKey);
  search.set("sortDirection", params.sortDirection);

  return search;
}
