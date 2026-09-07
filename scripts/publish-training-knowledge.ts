import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { z } from "zod";
import { publicationBlockers } from "../src/lib/knowledge/knowledge-publication.ts";
import {
  parsePublicationArguments,
  PUBLICATION_USAGE,
  readKnowledgePublication,
} from "../src/server/knowledge/knowledge-publication-input.ts";
import {
  KnowledgePublicationError,
  publishTrainingKnowledge,
} from "../src/server/knowledge/publish-training-knowledge.ts";

export async function main(args = process.argv.slice(2)): Promise<number> {
  if (args.length === 1 && args[0] === "--help") {
    console.log(
      `${PUBLICATION_USAGE}\nDefault: read-only preview. --backup-confirmed attests you backed up and verified the target database.\nNo credential, professional-review or backup authenticity verification is performed.`,
    );
    return 0;
  }
  let options;
  try {
    options = parsePublicationArguments(args);
  } catch {
    console.error(`Invalid arguments. Usage: ${PUBLICATION_USAGE}`);
    return 1;
  }
  let packet;
  try {
    packet = await readKnowledgePublication(options.file);
  } catch (error) {
    // Never print raw parse/OS/DB errors: they can include source text, local
    // paths, connection credentials or reviewer identities.
    console.error(
      error instanceof z.ZodError
        ? `Invalid packet fields: ${error.issues.map((issue) => issue.path.join(".") || "packet").join(", ")}`
        : "Cannot read packet: use a regular UTF-8 JSON file no larger than 1 MiB.",
    );
    return 1;
  }
  const blockers = publicationBlockers(packet, new Date());
  if (blockers.length) {
    console.error(`Publication blocked: ${blockers.join("; ")}`);
    return 1;
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error(
      "DATABASE_URL is required for a database-aware preview or publication.",
    );
    return 1;
  }
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5_000,
  });
  try {
    const result = await publishTrainingKnowledge(
      drizzle(pool),
      packet,
      options.mode === "publish"
        ? { mode: "publish", backupConfirmed: true }
        : { mode: "dry-run" },
    );
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    console.error(
      error instanceof KnowledgePublicationError
        ? `Publication blocked: ${error.message}`
        : "Knowledge operation failed; no successful publication was confirmed. Check database availability, migrations and locks. Inspect database state before retrying after a connection loss.",
    );
    return 1;
  } finally {
    await pool.end();
  }
}

if (import.meta.main) process.exitCode = await main();
