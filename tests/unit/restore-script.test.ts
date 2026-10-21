import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * `scripts/restore.sh` against a stand-in `docker`.
 *
 * A restore drops the application schemas, so what matters is the order of what
 * it does and what it leaves behind when a step fails: the source dump must be
 * fully readable before anything changes, a verified safety copy of existing data
 * must exist before the drop, and a failure after the drop must say how to put the
 * old data back. The stub logs every call, one line each, and answers only the
 * calls the script makes (anything else exits 99). A dump whose bytes contain
 * "TRUNCATED" fails the full decode, standing in for a truncated archive.
 */

const STUB_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"
case "$*" in
  "compose up -d postgres") ;;
  "compose up -d") ;;
  "compose stop web") ;;
  "compose start web") ;;
  "compose run --rm web pnpm db:migrate") ;;
  "compose exec -T postgres pg_isready "*) ;;
  "compose exec -T postgres pg_restore --file=/dev/null")
    ! grep -q TRUNCATED ;;
  "compose exec -T postgres pg_restore -U "*)
    cat > /dev/null; [[ -z "\${STUB_RESTORE_FAILS:-}" ]] ;;
  "compose exec -T postgres pg_dump "*) printf '%s' "\${STUB_DUMP_OUTPUT:-PGDMP-stub-dump}" ;;
  *"-tAc"*) printf '%s\\n' "\${STUB_TABLES:-0}" ;;
  *"DROP SCHEMA IF EXISTS drizzle CASCADE"*) ;;
  "compose exec -T postgres sh -c "*) cat > /dev/null ;;
  *) echo "unexpected docker call: $*" >&2; exit 99 ;;
esac
`;

let root = "";
let backups = "";
let sourceDump = "";
let log = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cyclefit-restore-"));
  backups = join(root, "out", "backups");
  log = join(root, "docker.log");
  sourceDump = join(root, "source.dump");
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "bin"));
  copyFileSync(
    join(process.cwd(), "scripts", "restore.sh"),
    join(root, "scripts", "restore.sh"),
  );
  writeFileSync(join(root, "scripts", "repair-assisted-records.sql"), "SELECT 1;\n");
  writeFileSync(join(root, "bin", "docker"), STUB_DOCKER);
  chmodSync(join(root, "bin", "docker"), 0o755);
  writeFileSync(
    join(root, ".env"),
    `POSTGRES_USER=u\nPOSTGRES_DB=d\nCYCLEFIT_BACKUP_PATH=${backups}\n`,
  );
  writeFileSync(sourceDump, "PGDMP-source-dump");
  writeFileSync(log, "");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function runRestore(extraEnv: Record<string, string> = {}) {
  return spawnSync(
    "bash",
    ["-c", `umask 022; "${root}/scripts/restore.sh" "${sourceDump}"`],
    {
      encoding: "utf8",
      // Never a prompt: stdin is closed, and the cases that reach the gate set
      // CYCLEFIT_RESTORE_YES. Next's typings make NODE_ENV a required member of
      // ProcessEnv; a child needs none of it, so the narrower shape is cast.
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
        STUB_LOG: log,
        ...extraEnv,
      } as Record<string, string> as NodeJS.ProcessEnv,
    },
  );
}

function calls(): string[] {
  return readFileSync(log, "utf8").split("\n").filter(Boolean);
}

function indexOfCall(needle: string, from = 0): number {
  const lines = calls();
  for (let i = from; i < lines.length; i += 1) {
    if (lines[i]?.includes(needle)) return i;
  }
  return -1;
}

function safetyDumps(): string[] {
  return existsSync(backups)
    ? readdirSync(backups).filter((name) => name.startsWith("cyclefit-pre-restore-"))
    : [];
}

describe("scripts/restore.sh", () => {
  it("copies existing data first, then restores, repairs and starts in order", () => {
    const result = runRestore({ CYCLEFIT_RESTORE_YES: "1", STUB_TABLES: "12" });

    expect(result.status, result.stderr).toBe(0);

    const files = safetyDumps();
    expect(files).toHaveLength(1);
    const safety = join(backups, files[0] as string);
    expect(statSync(safety).mode & 0o777).toBe(0o600);
    expect(readFileSync(safety, "utf8")).toBe("PGDMP-stub-dump");

    const stop = indexOfCall("compose stop web");
    const dump = indexOfCall("pg_dump");
    const safetyDecode = indexOfCall("pg_restore --file=/dev/null", dump);
    const drop = indexOfCall("DROP SCHEMA IF EXISTS drizzle CASCADE");
    const restore = indexOfCall("pg_restore -U");
    const migrate = indexOfCall("pnpm db:migrate");
    const repair = indexOfCall("exec -T postgres sh -c");
    const start = indexOfCall("compose up -d", migrate);

    expect(stop).toBeGreaterThan(-1);
    expect(dump).toBeGreaterThan(stop);
    expect(safetyDecode).toBeGreaterThan(dump);
    expect(drop).toBeGreaterThan(safetyDecode);
    expect(restore).toBeGreaterThan(drop);
    expect(migrate).toBeGreaterThan(restore);
    expect(repair).toBeGreaterThan(migrate);
    expect(start).toBeGreaterThan(repair);
    expect(calls()[repair]).toContain("ON_ERROR_STOP=1");
    expect(result.stdout).toContain("Restore complete");
    expect(result.stdout).toContain(safety);
  });

  it("refuses an unreadable source dump before stopping web or dropping anything", () => {
    writeFileSync(sourceDump, "PGDMP TRUNCATED");

    const result = runRestore({ CYCLEFIT_RESTORE_YES: "1", STUB_TABLES: "12" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("is not readable by pg_restore");
    expect(indexOfCall("compose stop web")).toBe(-1);
    expect(indexOfCall("DROP SCHEMA")).toBe(-1);
    expect(indexOfCall("pg_dump")).toBe(-1);
    expect(safetyDumps()).toEqual([]);
  });

  it("does not drop anything and starts web again when the safety copy is unreadable", () => {
    const result = runRestore({
      CYCLEFIT_RESTORE_YES: "1",
      STUB_TABLES: "12",
      STUB_DUMP_OUTPUT: "PGDMP TRUNCATED",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("safety copy");
    expect(result.stderr).toContain("Nothing was changed");
    expect(indexOfCall("DROP SCHEMA")).toBe(-1);
    expect(indexOfCall("pg_restore -U")).toBe(-1);
    const stop = indexOfCall("compose stop web");
    expect(stop).toBeGreaterThan(-1);
    expect(indexOfCall("compose start web", stop)).toBeGreaterThan(stop);
    expect(safetyDumps()).toEqual([]);
  });

  it("names the safety copy and the put-back command when the restore fails after the drop", () => {
    const result = runRestore({
      CYCLEFIT_RESTORE_YES: "1",
      STUB_TABLES: "12",
      STUB_RESTORE_FAILS: "1",
    });

    expect(result.status).not.toBe(0);
    expect(indexOfCall("DROP SCHEMA")).toBeGreaterThan(-1);

    const files = safetyDumps();
    expect(files).toHaveLength(1);
    const safety = join(backups, files[0] as string);
    expect(result.stderr).toContain(safety);
    expect(result.stderr).toContain(
      `CYCLEFIT_RESTORE_YES=1 ./scripts/restore.sh "${safety}"`,
    );
    // Nothing after the failed step ran: no migration, repair or start.
    expect(indexOfCall("pnpm db:migrate")).toBe(-1);
    expect(indexOfCall("exec -T postgres sh -c")).toBe(-1);
    expect(indexOfCall("compose up -d", indexOfCall("pg_restore -U"))).toBe(-1);
    expect(result.stdout).not.toContain("Restore complete");
  });

  it("restores into an empty database without a safety copy or a prompt", () => {
    const result = runRestore({ STUB_TABLES: "0" });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("Type the database name");
    expect(result.stdout).not.toContain("WARNING");
    expect(indexOfCall("pg_dump")).toBe(-1);
    expect(safetyDumps()).toEqual([]);
    expect(indexOfCall("exec -T postgres sh -c")).toBeGreaterThan(
      indexOfCall("pnpm db:migrate"),
    );
    expect(result.stdout).not.toContain("Safety copy of the previous database");
  });

  it("says there is nothing to put back when an empty database's restore fails", () => {
    const result = runRestore({ STUB_TABLES: "0", STUB_RESTORE_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("database was empty before");
    expect(result.stderr).not.toContain("./scripts/restore.sh");
  });
});
