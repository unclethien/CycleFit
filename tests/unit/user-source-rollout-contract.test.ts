import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL("../../drizzle/0009_preserve-single-user-source.sql", import.meta.url),
  "utf8",
);
const rollback = readFileSync(
  new URL("../../scripts/rollback-user-source-uniqueness.sql", import.meta.url),
  "utf8",
);
const recontract = readFileSync(
  new URL("../../scripts/recontract-user-source-uniqueness.sql", import.meta.url),
  "utf8",
);
const schema = readFileSync(
  new URL("../../src/server/db/schema/exercises.ts", import.meta.url),
  "utf8",
);
const deployment = readFileSync(
  new URL("../../docs/TRUENAS_DEPLOYMENT.md", import.meta.url),
  "utf8",
);

const OWNER_TABLES = ["exercises", "exercise_media", "external_references"] as const;

function expectConsolidationOrder(sql: string): void {
  const lock = sql.indexOf('LOCK TABLE "exercise_sources"');
  const updates = OWNER_TABLES.map((table) => sql.indexOf(`UPDATE "${table}"`));
  const deletion = sql.indexOf('DELETE FROM "exercise_sources"');
  const index = sql.indexOf('CREATE UNIQUE INDEX "exercise_sources_one_user_idx"');

  expect(lock).toBeGreaterThanOrEqual(0);
  for (const update of updates) expect(update).toBeGreaterThan(lock);
  expect(deletion).toBeGreaterThan(Math.max(...updates));
  expect(index).toBeGreaterThan(deletion);
}

function withoutComments(sql: string): string {
  return sql
    .replace(/^\s*--.*$/gm, "")
    .trim()
    .replace(/\s+/g, " ");
}

describe("single user-source migration and rollout", () => {
  it("locks every owner before repointing, deleting duplicates, and indexing", () => {
    expect(migration).toContain(
      'LOCK TABLE "exercise_sources", "exercises", "exercise_media", "external_references" IN SHARE ROW EXCLUSIVE MODE',
    );
    expectConsolidationOrder(migration);

    for (const table of OWNER_TABLES) {
      const update = migration.slice(migration.indexOf(`UPDATE "${table}"`));
      expect(update).toContain('SET "source_id" = survivor_id');
      expect(update).toContain(
        'SELECT "id" FROM "exercise_sources" WHERE "kind" = \'user\'',
      );
    }
  });

  it("creates the same partial singleton index in migration and schema", () => {
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX "exercise_sources_one_user_idx"[\s\S]*ON "exercise_sources"[\s\S]*\("kind"\)[\s\S]*WHERE kind = 'user'/,
    );
    expect(schema).toContain('uniqueIndex("exercise_sources_one_user_idx")');
    expect(schema).toContain(".where(sql`kind = 'user'`)");
  });

  it("rolls back only the unique index and preserves consolidated data", () => {
    expect(withoutComments(rollback)).toBe(
      'DROP INDEX IF EXISTS "exercise_sources_one_user_idx";',
    );
  });

  it("re-audits and reconsolidates every owner before restoring the index", () => {
    expect(recontract).toContain(
      "RAISE EXCEPTION 'duplicate user sources own conflicting external references",
    );
    expectConsolidationOrder(recontract);
  });

  it("documents rollback and recontract psql as fail-fast transactions", () => {
    const section = deployment.slice(
      deployment.indexOf("### One-time user-source uniqueness rollout"),
      deployment.indexOf("If an application rollback crosses the history-snapshot"),
    );
    const commands = section.match(/psql[^\n]*/g) ?? [];

    expect(commands).toHaveLength(2);
    for (const command of commands) {
      expect(command).toContain("-v ON_ERROR_STOP=1");
      expect(command).toMatch(/(?:^|\s)-1(?:\s|$)/);
    }
    expect(section).toContain("< scripts/rollback-user-source-uniqueness.sql");
    expect(section).toContain("< scripts/recontract-user-source-uniqueness.sql");
  });
});
