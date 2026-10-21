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
 * "TRUNCATED" fails the full decode, standing in for a truncated archive. For the
 * calls that read stdin the stub also logs a checksum of what it received, so a
 * test can tell which file the script fed to which command. Failures, signals and
 * the answer to `compose ps` are driven by STUB_* environment variables.
 */

const STUB_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"
# Read all of stdin into a file, log its checksum under a label, print the path.
slurp() {
  local f
  f="$(mktemp)"
  cat > "$f"
  echo "$1 $(cksum < "$f")" >> "$STUB_SUMS"
  printf '%s' "$f"
}
case "$*" in
  "compose up -d postgres") ;;
  "compose up -d") ;;
  "compose stop web") ;;
  "compose start web") ;;
  "compose ps --status running --services") printf '%b\\n' "\${STUB_PS_OUTPUT:-web}" ;;
  "compose run --rm web pnpm db:migrate") [[ -z "\${STUB_MIGRATE_FAILS:-}" ]] ;;
  "compose run --rm --no-deps web tar "*) cat > /dev/null; [[ -z "\${STUB_MEDIA_FAILS:-}" ]] ;;
  "compose exec -T postgres pg_isready "*) ;;
  "compose exec -T postgres pg_restore --file=/dev/null")
    f="$(slurp decode)"
    status=0
    if grep -q TRUNCATED "$f"; then status=1; fi
    rm -f "$f"
    exit "$status" ;;
  "compose exec -T postgres pg_restore -U "*)
    f="$(slurp restore)"; rm -f "$f"
    # A signal sent to the script is acted on once this call returns.
    if [[ -n "\${STUB_SIGNAL:-}" ]]; then kill -"$STUB_SIGNAL" "$PPID"; fi
    [[ -z "\${STUB_RESTORE_FAILS:-}" ]] ;;
  "compose exec -T postgres pg_dump "*)
    [[ -z "\${STUB_DUMP_FAILS:-}" ]] || exit 1
    printf '%s' "\${STUB_DUMP_OUTPUT:-PGDMP-stub-dump}" ;;
  *"-tAc"*) printf '%s\\n' "\${STUB_TABLES:-0}" ;;
  *"DROP SCHEMA IF EXISTS drizzle CASCADE"*) ;;
  "compose exec -T postgres psql -v ON_ERROR_STOP=1 -U u -d d")
    f="$(slurp repair)"; rm -f "$f"
    [[ -z "\${STUB_REPAIR_FAILS:-}" ]] ;;
  *) echo "unexpected docker call: $*" >&2; exit 99 ;;
esac
`;

let root = "";
let backups = "";
let sourceDump = "";
let log = "";
let sums = "";

const REPAIR_SQL = "-- distinctive repair script\nSELECT 'repair-marker';\n";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cyclefit-restore-"));
  backups = join(root, "out", "backups");
  log = join(root, "docker.log");
  sums = join(root, "stdin-sums.log");
  sourceDump = join(root, "source.dump");
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "bin"));
  copyFileSync(
    join(process.cwd(), "scripts", "restore.sh"),
    join(root, "scripts", "restore.sh"),
  );
  writeFileSync(join(root, "scripts", "repair-assisted-records.sql"), REPAIR_SQL);
  writeFileSync(join(root, "bin", "docker"), STUB_DOCKER);
  chmodSync(join(root, "bin", "docker"), 0o755);
  writeFileSync(
    join(root, ".env"),
    `POSTGRES_USER=u\nPOSTGRES_DB=d\nCYCLEFIT_BACKUP_PATH=${backups}\n`,
  );
  writeFileSync(sourceDump, "PGDMP-source-dump");
  writeFileSync(log, "");
  writeFileSync(sums, "");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

interface RunOptions {
  dump?: string;
  media?: string;
  /** Run in a new session, so /dev/tty cannot be opened and nothing can prompt. */
  noTerminal?: boolean;
}

function runRestore(extraEnv: Record<string, string> = {}, options: RunOptions = {}) {
  const args = [`"${options.dump ?? sourceDump}"`];
  if (options.media) args.push(`"${options.media}"`);
  return spawnSync(
    "bash",
    ["-c", `umask 022; "${root}/scripts/restore.sh" ${args.join(" ")}`],
    {
      encoding: "utf8",
      // Never a prompt: stdin is closed, and the cases that reach the gate set
      // CYCLEFIT_RESTORE_YES. Next's typings make NODE_ENV a required member of
      // ProcessEnv; a child needs none of it, so the narrower shape is cast.
      stdio: ["ignore", "pipe", "pipe"],
      // Node honours `detached` (setsid) in spawnSync although its typings omit it.
      ...({ detached: options.noTerminal ?? false } as object),
      env: {
        PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
        STUB_LOG: log,
        STUB_SUMS: sums,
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

/** Checksum (as `cksum` prints it) of some bytes, to compare with the stub's log. */
function cksum(bytes: string | Buffer): string {
  return spawnSync("cksum", { input: bytes, encoding: "utf8" }).stdout.trim();
}

/** Checksums the stub saw on stdin for one label, in call order. */
function seen(label: string): string[] {
  return readFileSync(sums, "utf8")
    .split("\n")
    .filter((line) => line.startsWith(`${label} `))
    .map((line) => line.slice(label.length + 1).trim());
}

const EXISTING_DATA = { CYCLEFIT_RESTORE_YES: "1", STUB_TABLES: "12" };

describe("scripts/restore.sh", () => {
  it("copies existing data first, then restores, repairs and starts in order", () => {
    const result = runRestore({ ...EXISTING_DATA });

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
    const repair = indexOfCall("psql -v ON_ERROR_STOP=1 -U u -d d");
    const start = indexOfCall("compose up -d", migrate);

    expect(stop).toBeGreaterThan(-1);
    expect(dump).toBeGreaterThan(stop);
    expect(safetyDecode).toBeGreaterThan(dump);
    expect(drop).toBeGreaterThan(safetyDecode);
    expect(restore).toBeGreaterThan(drop);
    expect(migrate).toBeGreaterThan(restore);
    expect(repair).toBeGreaterThan(migrate);
    expect(start).toBeGreaterThan(repair);
    expect(result.stdout).toContain("Restore complete");
    expect(result.stdout).toContain(safety);
  });

  it("feeds the source dump to the restore and the repair script to the repair", () => {
    const result = runRestore({ ...EXISTING_DATA });

    expect(result.status, result.stderr).toBe(0);
    const source = cksum(readFileSync(sourceDump));
    const safetyCopy = cksum("PGDMP-stub-dump");
    expect(source).not.toBe(safetyCopy);

    // Decoded twice (source, then the safety copy); only the source is restored.
    expect(seen("decode")).toEqual([source, safetyCopy]);
    expect(seen("restore")).toEqual([source]);
    expect(seen("repair")).toEqual([cksum(REPAIR_SQL)]);
  });

  it("refuses an unreadable source dump before stopping web or dropping anything", () => {
    writeFileSync(sourceDump, "PGDMP TRUNCATED");

    const result = runRestore({ ...EXISTING_DATA });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("is not readable by pg_restore");
    expect(indexOfCall("compose stop web")).toBe(-1);
    expect(indexOfCall("DROP SCHEMA")).toBe(-1);
    expect(indexOfCall("pg_dump")).toBe(-1);
    expect(safetyDumps()).toEqual([]);
  });

  it("does not stop web or drop anything when the confirmation is declined", () => {
    // No terminal and a closed stdin: the prompt reads nothing, which is a no.
    const result = runRestore({ STUB_TABLES: "12" }, { noTerminal: true });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Aborted");
    expect(indexOfCall("compose stop web")).toBe(-1);
    expect(indexOfCall("pg_dump")).toBe(-1);
    expect(indexOfCall("DROP SCHEMA")).toBe(-1);
    expect(safetyDumps()).toEqual([]);
  });

  it("does not drop anything and starts web again when the safety copy is unreadable", () => {
    const result = runRestore({
      ...EXISTING_DATA,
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

  it("does not drop anything and starts web again when pg_dump fails", () => {
    const result = runRestore({ ...EXISTING_DATA, STUB_DUMP_FAILS: "1" });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("could not write a safety copy");
    expect(result.stderr).toContain("Nothing was changed");
    expect(indexOfCall("DROP SCHEMA")).toBe(-1);
    expect(indexOfCall("pg_restore -U")).toBe(-1);
    const stop = indexOfCall("compose stop web");
    expect(indexOfCall("compose start web", stop)).toBeGreaterThan(stop);
    expect(safetyDumps()).toEqual([]);
  });

  it("leaves web stopped when the safety copy fails and web was not running", () => {
    const result = runRestore({
      ...EXISTING_DATA,
      STUB_PS_OUTPUT: "postgres",
      STUB_DUMP_FAILS: "1",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Nothing was changed");
    expect(result.stderr).toContain("stays stopped");
    expect(indexOfCall("compose stop web")).toBeGreaterThan(-1);
    expect(indexOfCall("compose start web")).toBe(-1);
    expect(indexOfCall("DROP SCHEMA")).toBe(-1);
  });

  it("names the safety copy, the step and the put-back command when the restore fails after the drop", () => {
    const result = runRestore({ ...EXISTING_DATA, STUB_RESTORE_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(indexOfCall("DROP SCHEMA")).toBeGreaterThan(-1);

    const files = safetyDumps();
    expect(files).toHaveLength(1);
    const safety = join(backups, files[0] as string);
    expect(result.stderr).toContain("during the 'restore' step");
    expect(result.stderr).toContain("may have been replaced");
    expect(result.stderr).toContain(safety);
    expect(result.stderr).toContain(
      `CYCLEFIT_RESTORE_YES=1 ${root}/scripts/restore.sh "${safety}"`,
    );
    // Nothing after the failed step ran: no migration, repair or start.
    expect(indexOfCall("pnpm db:migrate")).toBe(-1);
    expect(indexOfCall("psql -v ON_ERROR_STOP=1 -U u -d d")).toBe(-1);
    expect(indexOfCall("compose up -d", indexOfCall("pg_restore -U"))).toBe(-1);
    expect(result.stdout).not.toContain("Restore complete");
  });

  it("names the safety copy and the migrate step when migrating fails after the drop", () => {
    const result = runRestore({ ...EXISTING_DATA, STUB_MIGRATE_FAILS: "1" });

    expect(result.status).not.toBe(0);
    const safety = join(backups, safetyDumps()[0] as string);
    expect(result.stderr).toContain("during the 'migrate' step");
    expect(result.stderr).toContain("The database is incomplete");
    expect(result.stderr).toContain(`restore.sh "${safety}"`);
    expect(indexOfCall("psql -v ON_ERROR_STOP=1 -U u -d d")).toBe(-1);
    expect(indexOfCall("compose up -d", indexOfCall("pnpm db:migrate"))).toBe(-1);
  });

  it("says the data was loaded when only the repair fails", () => {
    const result = runRestore({ ...EXISTING_DATA, STUB_REPAIR_FAILS: "1" });

    expect(result.status).not.toBe(0);
    const safety = join(backups, safetyDumps()[0] as string);
    expect(result.stderr).toContain("during the 'repair' step");
    expect(result.stderr).toContain("The dump was loaded and migrated");
    expect(result.stderr).toContain("before rolling anything back");
    expect(result.stderr).not.toContain("The database is incomplete");
    expect(result.stderr).toContain(`restore.sh "${safety}"`);
    expect(indexOfCall("compose up -d", indexOfCall("pnpm db:migrate"))).toBe(-1);
  });

  it("says the data was loaded when only the media restore fails", () => {
    const media = join(root, "media.tar.gz");
    writeFileSync(join(root, "file.txt"), "x");
    expect(spawnSync("tar", ["-C", root, "-czf", media, "file.txt"]).status).toBe(0);

    const result = runRestore({ ...EXISTING_DATA, STUB_MEDIA_FAILS: "1" }, { media });

    expect(result.status).not.toBe(0);
    expect(indexOfCall("compose run --rm --no-deps web tar")).toBeGreaterThan(-1);
    expect(result.stderr).toContain("during the 'media' step");
    expect(result.stderr).toContain("The dump was loaded and migrated");
    expect(result.stdout).not.toContain("Restore complete");
    expect(indexOfCall("compose up -d", indexOfCall("pnpm db:migrate"))).toBe(-1);
  });

  it("names the dump being put back, not the new copy, when a put-back fails after the drop", () => {
    const putBack = join(root, "cyclefit-pre-restore-20261020T120000.dump");
    writeFileSync(putBack, "PGDMP-old-data");

    const result = runRestore(
      { ...EXISTING_DATA, STUB_MIGRATE_FAILS: "1", STUB_PS_OUTPUT: "postgres" },
      { dump: putBack },
    );

    expect(result.status).not.toBe(0);
    const copy = join(backups, safetyDumps()[0] as string);
    expect(result.stderr).toContain(
      `The dump you were putting back is unchanged: ${putBack}`,
    );
    expect(result.stderr).toContain(
      `CYCLEFIT_RESTORE_YES=1 ${root}/scripts/restore.sh "${putBack}"`,
    );
    expect(result.stderr).toContain(
      `A copy of the state before this attempt was saved to: ${copy}`,
    );
    expect(result.stderr).not.toContain(`restore.sh "${copy}"`);
    expect(result.stderr).not.toContain("The previous database was saved to");
    // The put-back dump itself was what got restored.
    expect(seen("restore")).toEqual([cksum("PGDMP-old-data")]);
  });

  it("names the dump being put back when its own safety copy fails, and leaves web stopped", () => {
    const putBack = join(root, "cyclefit-pre-restore-20261020T120000.dump");
    writeFileSync(putBack, "PGDMP-old-data");

    const result = runRestore(
      { ...EXISTING_DATA, STUB_DUMP_FAILS: "1", STUB_PS_OUTPUT: "postgres" },
      { dump: putBack },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Nothing was changed");
    expect(result.stderr).toContain(
      `The dump you were putting back is unchanged: ${putBack}. Fix the cause and run the same command again.`,
    );
    expect(indexOfCall("compose start web")).toBe(-1);
    expect(indexOfCall("DROP SCHEMA")).toBe(-1);
  });

  it.each([
    ["TERM", 143],
    ["INT", 130],
    ["HUP", 129],
  ])(
    "prints the put-back message when %s arrives during the restore",
    (signal, code) => {
      const result = runRestore({ ...EXISTING_DATA, STUB_SIGNAL: signal });

      expect(result.status).toBe(code);
      const safety = join(backups, safetyDumps()[0] as string);
      expect(result.stderr).toContain("during the 'restore' step");
      expect(result.stderr).toContain(`restore.sh "${safety}"`);
      expect(indexOfCall("pnpm db:migrate")).toBe(-1);
      expect(result.stdout).not.toContain("Restore complete");
    },
  );

  it("restores into an empty database without a safety copy or a prompt", () => {
    const result = runRestore({ STUB_TABLES: "0" });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("Type the database name");
    expect(result.stdout).not.toContain("WARNING");
    expect(indexOfCall("pg_dump")).toBe(-1);
    expect(safetyDumps()).toEqual([]);
    expect(indexOfCall("psql -v ON_ERROR_STOP=1 -U u -d d")).toBeGreaterThan(
      indexOfCall("pnpm db:migrate"),
    );
    expect(result.stdout).not.toContain("Safety copy of the previous database");
  });

  it("says there is nothing to put back when an empty database's restore fails", () => {
    const result = runRestore({ STUB_TABLES: "0", STUB_RESTORE_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("database was empty before");
    expect(result.stderr).not.toContain("scripts/restore.sh");
  });

  it("does not report a failure when starting the stack fails after the data steps", () => {
    // `compose up -d` (the last call) is not stubbed to fail, so emulate it with a
    // stack that refuses: the script must exit non-zero without a put-back message.
    writeFileSync(
      join(root, "bin", "docker"),
      STUB_DOCKER.replace('"compose up -d") ;;', '"compose up -d") exit 7 ;;'),
    );

    const result = runRestore({ ...EXISTING_DATA });

    expect(result.status).toBe(7);
    expect(result.stderr).not.toContain("the restore stopped");
    expect(result.stderr).not.toContain("restore.sh");
  });
});
