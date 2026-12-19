import { readFileSync } from "node:fs";

/**
 * Migration 0037 as the tests read it: the one UPDATE that will be deployed,
 * the slugs it moves, and the two undo lists its header comment keeps.
 */

export const holdMigration = readFileSync(
  new URL("../../drizzle/0037_hold-exercises.sql", import.meta.url),
  "utf8",
);

/** The SQL without its comment lines: the single UPDATE. */
export const holdMigrationStatement = holdMigration
  .split("\n")
  .filter((line) => !line.startsWith("--"))
  .join("\n")
  .trim();

/** The slugs the UPDATE moves. */
export const holdMigrationSlugs: string[] = [
  ...holdMigrationStatement.matchAll(/'([a-z0-9-]+)'/g),
]
  .map((match) => match[1] ?? "")
  .filter((value) => !["isometric", "bodyweight", "strength"].includes(value));

/** The slugs the header comment lists under the type they had before 0037. */
export function holdMigrationUndoSlugs(previous: "bodyweight" | "strength"): string[] {
  const heading = `-- Catalogued as ${previous} before this migration`;
  const start = holdMigration.indexOf(heading);
  if (start === -1) throw new Error(`the ${previous} list is missing from 0037`);

  const lines = holdMigration.slice(start).split("\n").slice(1);
  const end = lines.findIndex((line) => line.trim() === "--");

  return lines
    .slice(0, end === -1 ? lines.length : end)
    .join(" ")
    .replace(/--/g, " ")
    .split(/[\s,]+/)
    .filter((slug) => slug.length > 0);
}
