import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * The backfill is a top-level Node CLI, so importing it would parse argv, open
 * Postgres, and possibly write embeddings. Its taxonomy query is therefore
 * pinned as a source contract until that projection is extracted into a pure
 * helper.
 */
describe("embedding backfill taxonomy SQL", () => {
  const source = readFileSync("scripts/backfill-embeddings.ts", "utf8");

  it("qualifies correlated predicates against the outer exercises table", () => {
    expect(source).toContain("where ee.exercise_id = exercises.id");
    expect(source).toContain("where emp.exercise_id = exercises.id");
    expect(source).not.toContain("where ee.exercise_id = ${schema.exercises.id}");
    expect(source).not.toContain("where emp.exercise_id = ${schema.exercises.id}");
  });

  it("orders every taxonomy aggregate before hashing embedding text", () => {
    expect(source).toMatch(
      /array_agg\(distinct \$\{schema\.muscles\.name\} order by \$\{schema\.muscles\.name\}\)/,
    );
    expect(source).toContain("array_agg(distinct q.name order by q.name)");
    expect(source).toContain("array_agg(mp.name order by emp.rank, mp.name)");
  });
});
