import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync("scripts/restore.sh", "utf8");

describe("restore script safety contract", () => {
  it("preflights both archives before resetting the database", () => {
    const mediaCheck = source.indexOf('tar -tzf "${media_path}"');
    const dumpCheck = source.indexOf("pg_restore --file=/dev/null");
    const schemaReset = source.indexOf("DROP SCHEMA IF EXISTS drizzle CASCADE");
    const restore = source.indexOf('echo "Restoring database from ${dump_path}');

    expect(mediaCheck).toBeGreaterThan(-1);
    expect(dumpCheck).toBeGreaterThan(-1);
    expect(schemaReset).toBeGreaterThan(-1);
    expect(restore).toBeGreaterThan(-1);
    expect(mediaCheck).toBeLessThan(schemaReset);
    expect(dumpCheck).toBeLessThan(schemaReset);
    expect(schemaReset).toBeLessThan(restore);
  });

  it("restores without the source server's roles, so a dump moves to a fresh server", () => {
    expect(source).toContain(
      'pg_restore \\\n  -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" --no-owner --no-privileges',
    );
  });

  it("decodes the whole dump in preflight, since --list reads only the table of contents", () => {
    expect(source).not.toContain("pg_restore --list");
    const decode = source.indexOf("pg_restore --file=/dev/null");
    const confirmation = source.indexOf('if [[ "${existing_tables}" != "0" ]]');
    expect(decode).toBeGreaterThan(-1);
    expect(decode).toBeLessThan(confirmation);
  });

  it("writes and verifies a safety dump after stopping web and before the schema reset", () => {
    const stop = source.indexOf("docker compose stop web");
    const safetyDump = source.indexOf("pg_dump", stop);
    const safetyDecode = source.indexOf("pg_restore --file=/dev/null", safetyDump);
    const schemaReset = source.indexOf("DROP SCHEMA IF EXISTS drizzle CASCADE");

    expect(safetyDump).toBeGreaterThan(stop);
    expect(safetyDecode).toBeGreaterThan(safetyDump);
    expect(schemaReset).toBeGreaterThan(safetyDecode);
    expect(source).toContain("umask 077");
    expect(source).toContain("docker compose start web");
  });

  it("reports a failed restore from an EXIT trap armed before the schema reset", () => {
    const schemaReset = source.indexOf("DROP SCHEMA IF EXISTS drizzle CASCADE");
    const exitTrap = source.indexOf("trap on_exit EXIT");
    const done = source.indexOf("restore_done=1");
    const start = source.indexOf('echo "Starting the full stack');

    expect(exitTrap).toBeGreaterThan(-1);
    expect(exitTrap).toBeLessThan(schemaReset);
    expect(source).toContain("trap 'exit 130' INT");
    expect(source).toContain("trap 'exit 129' HUP");
    expect(source).toContain("trap 'exit 143' TERM");
    expect(source).not.toMatch(/trap .*\bERR\b/);
    // Cleared once the data steps succeed, before the stack is started.
    expect(done).toBeGreaterThan(source.indexOf('step="media"'));
    expect(done).toBeLessThan(start);
    expect(source.indexOf("trap - EXIT INT HUP TERM", done)).toBeLessThan(start);
  });

  it("runs the repair with the host database values, like every other call", () => {
    expect(source).toContain(
      'docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${POSTGRES_DB}"',
    );
    expect(source).not.toContain("sh -c");
  });

  it("restores into empty application schemas rather than cleaning only archived objects", () => {
    expect(source).toContain("DROP SCHEMA IF EXISTS drizzle CASCADE");
    expect(source).toContain("DROP SCHEMA IF EXISTS public CASCADE");
    expect(source).toContain("CREATE SCHEMA public");

    const restoreStart = source.indexOf('echo "Restoring database from ${dump_path}');
    const restoreEnd = source.indexOf('if [[ -n "${media_path}" ]]', restoreStart);
    expect(source.slice(restoreStart, restoreEnd)).not.toContain("--clean");
  });

  it("stops application writers after confirmation and before schema reset", () => {
    const confirmation = source.indexOf(
      'if [[ "${confirmation}" != "${POSTGRES_DB}" ]]',
    );
    const stop = source.indexOf("docker compose stop web");
    const schemaReset = source.indexOf("DROP SCHEMA IF EXISTS drizzle CASCADE");

    expect(confirmation).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(confirmation);
    expect(schemaReset).toBeGreaterThan(stop);
  });

  it("treats migration metadata as existing data for confirmation", () => {
    expect(source).toContain("table_schema IN ('public', 'drizzle')");
  });

  it("applies newer migrations before starting any application writer", () => {
    const stop = source.indexOf("docker compose stop web");
    const restore = source.indexOf('echo "Restoring database from ${dump_path}');
    const migrate = source.indexOf("docker compose run --rm web pnpm db:migrate");
    const repair = source.indexOf("scripts/repair-assisted-records.sql", migrate);
    const media = source.indexOf("docker compose run --rm --no-deps web", migrate);
    const start = source.indexOf('echo "Starting the full stack', media);

    expect(stop).toBeGreaterThan(-1);
    expect(restore).toBeGreaterThan(stop);
    expect(migrate).toBeGreaterThan(restore);
    expect(repair).toBeGreaterThan(migrate);
    expect(media).toBeGreaterThan(repair);
    expect(start).toBeGreaterThan(media);
    expect(source).not.toContain("docker compose up -d web");
  });
});
