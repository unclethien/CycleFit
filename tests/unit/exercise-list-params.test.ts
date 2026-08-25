import { describe, expect, it } from "vitest";

import {
  DEFAULT_PAGE_SIZE,
  EXERCISE_DIFFICULTIES,
  EXERCISE_LATERALITIES,
  EXERCISE_MECHANICS,
  EXERCISE_MODALITIES,
  MAX_PAGE_SIZE,
  parseExerciseListParams,
  toSearchParams,
} from "@/lib/exercises/list-params";
import {
  exerciseDifficulty,
  exerciseLaterality,
  exerciseMechanics,
  exerciseModality,
} from "@/server/db/schema/exercises";

/**
 * The shared list-param schema (docs/FRONTEND_DATA_ARCHITECTURE.md §5, §6).
 *
 * This is the client's half of the "no client-side refiltering" guard: the
 * table, the query key and the Route Handler all parse through this schema, so
 * what it accepts is exactly what reaches SQL.
 */

const parse = (query: string) =>
  parseExerciseListParams(new URLSearchParams(query));

function expectOk(query: string) {
  const result = parse(query);
  if (!result.ok) {
    throw new Error(`expected params to parse: ${JSON.stringify(result.issues)}`);
  }
  return result.params;
}

describe("exercise enum values", () => {
  /**
   * list-params.ts declares these as literal tuples rather than reading the
   * pgEnum definitions, because it is bundled into the browser and importing
   * the Drizzle schema would drag drizzle-orm/pg-core along with it. That
   * duplication is only safe while something fails loudly on drift — this is
   * that something.
   */
  it("match the Postgres enums exactly", () => {
    expect([...EXERCISE_MODALITIES]).toEqual([...exerciseModality.enumValues]);
    expect([...EXERCISE_DIFFICULTIES]).toEqual([
      ...exerciseDifficulty.enumValues,
    ]);
    expect([...EXERCISE_MECHANICS]).toEqual([...exerciseMechanics.enumValues]);
    expect([...EXERCISE_LATERALITIES]).toEqual([
      ...exerciseLaterality.enumValues,
    ]);
  });
});

describe("parseExerciseListParams", () => {
  it("applies defaults to an empty query string", () => {
    const params = expectOk("");

    expect(params).toMatchObject({
      pageIndex: 0,
      pageSize: DEFAULT_PAGE_SIZE,
      sortKey: "name",
      sortDirection: "asc",
      active: true,
      modality: [],
      muscle: [],
    });
    expect(params.q).toBeUndefined();
  });

  it("reads repeated params as arrays", () => {
    const params = expectOk("modality=strength&modality=isometric&muscle=biceps");

    expect(params.modality).toEqual(["isometric", "strength"]);
    expect(params.muscle).toEqual(["biceps"]);
  });

  /**
   * Two tables showing the same filter chosen in a different order must share
   * one cache entry. Without normalization the query key differs and the same
   * page is fetched twice.
   */
  it("dedupes and sorts array values so key order is stable", () => {
    const a = expectOk("modality=strength&modality=bodyweight&modality=strength");
    const b = expectOk("modality=bodyweight&modality=strength");

    expect(a.modality).toEqual(["bodyweight", "strength"]);
    expect(a.modality).toEqual(b.modality);
  });

  it("treats active as tri-state", () => {
    expect(expectOk("active=true").active).toBe(true);
    expect(expectOk("active=false").active).toBe(false);
    expect(expectOk("active=all").active).toBe("all");
    expect(expectOk("").active).toBe(true);
  });

  it("rejects an unknown sort key", () => {
    const result = parse("sortKey=slug");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.path).toBe("sortKey");
  });

  it("rejects an unknown modality rather than ignoring it", () => {
    expect(parse("modality=telekinesis").ok).toBe(false);
  });

  /**
   * The ceiling is the enforcement point for "never load thousands of rows to
   * filter client-side" — a caller must not be able to widen the page until
   * pagination stops mattering. Rejecting beats clamping: a silently shrunk
   * page looks like a short catalog.
   */
  it("rejects a page size above the ceiling", () => {
    expect(expectOk(`pageSize=${String(MAX_PAGE_SIZE)}`).pageSize).toBe(
      MAX_PAGE_SIZE,
    );
    expect(parse(`pageSize=${String(MAX_PAGE_SIZE + 1)}`).ok).toBe(false);
    expect(parse("pageSize=3240").ok).toBe(false);
  });

  it("rejects a negative page index and a fractional page size", () => {
    expect(parse("pageIndex=-1").ok).toBe(false);
    expect(parse("pageSize=2.5").ok).toBe(false);
  });

  it("rejects a slug that is not slug-shaped", () => {
    expect(parse("muscle=Rectus Abdominis").ok).toBe(false);
    expect(parse("equipment=barbell%25").ok).toBe(false);
    expect(expectOk("muscle=rectus-abdominis").muscle).toEqual([
      "rectus-abdominis",
    ]);
  });

  it("trims a free-text query and rejects an over-long one", () => {
    expect(expectOk("q=%20%20front%20squat%20%20").q).toBe("front squat");
    expect(parse(`q=${"x".repeat(201)}`).ok).toBe(false);
  });
});

describe("toSearchParams", () => {
  it("round-trips through the parser unchanged", () => {
    const original = expectOk(
      "q=squat&modality=strength&modality=bodyweight&difficulty=beginner" +
        "&muscle=quadriceps&equipment=barbell&movementPattern=squat" +
        "&category=Bodybuilding&bodyRegion=Lower%20Body&laterality=bilateral" +
        "&mechanics=compound&active=all&pageIndex=3&pageSize=50" +
        "&sortKey=difficulty&sortDirection=desc",
    );

    const roundTripped = parseExerciseListParams(toSearchParams(original));

    expect(roundTripped.ok).toBe(true);
    if (roundTripped.ok) expect(roundTripped.params).toEqual(original);
  });

  it("round-trips defaults too", () => {
    const original = expectOk("");
    const roundTripped = parseExerciseListParams(toSearchParams(original));

    expect(roundTripped.ok).toBe(true);
    if (roundTripped.ok) expect(roundTripped.params).toEqual(original);
  });

  it("omits an absent free-text query rather than sending an empty one", () => {
    expect(toSearchParams(expectOk("")).has("q")).toBe(false);
  });
});
