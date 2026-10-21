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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * `scripts/backup-nightly.sh` against a stand-in `backup.sh` and `docker`.
 *
 * The nightly run is what keeps a copy of every user's data somewhere other
 * than the disk it lives on, unattended. What these pin is its order and its
 * refusals:
 * - nothing after a failed backup;
 * - local history kept when the off-host copy fails;
 * - the retention that decides which local files go;
 * - the weekly ledger sweep only after that night's dump.
 *
 * The off-host secrets must reach restic through an env file, never on a
 * command line another process can read. The stubs record every docker call;
 * nothing real is backed up.
 */

const STUB_BACKUP = `#!/usr/bin/env bash
set -eu
[[ -z "\${STUB_BACKUP_FAILS:-}" ]] || { echo "stub backup failed" >&2; exit 1; }
stamp="$(date +%Y%m%dT%H%M%S)"
printf 'dump' > "\${CYCLEFIT_BACKUP_PATH}/cyclefit-\${stamp}.dump"
printf 'media' > "\${CYCLEFIT_BACKUP_PATH}/media-\${stamp}.tar.gz"
if [[ -n "\${CYCLEFIT_BACKUP_RESULT:-}" ]]; then
  printf 'dump=%s\\nmedia=%s\\n' "\${CYCLEFIT_BACKUP_PATH}/cyclefit-\${stamp}.dump" "\${CYCLEFIT_BACKUP_PATH}/media-\${stamp}.tar.gz" > "\${CYCLEFIT_BACKUP_RESULT}"
fi
`;

const STUB_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${STUB_DOCKER_LOG}"
case "$*" in
  *" backup "*) [[ -z "\${STUB_RESTIC_FAILS:-}" ]] ;;
  *" forget "*) [[ -z "\${STUB_FORGET_FAILS:-}" ]] ;;
  *" cat config"*) [[ -n "\${STUB_REPO_EXISTS:-}" ]] ;;
  *"snapshots --tag seed --json"*) [[ -n "\${STUB_NO_SEED:-}" ]] && echo '[]' || echo '[{"id":"seed1"}]' ;;
  *) exit 0 ;;
esac
`;

const SECRET = "s3cr3t-value-that-must-not-appear";

let root = "";
let backups = "";
let offsite = "";
let dockerLog = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cyclefit-nightly-"));
  backups = join(root, "backups");
  offsite = join(root, "config", "offsite.env");
  dockerLog = join(root, "docker.log");
  mkdirSync(backups);
  mkdirSync(join(root, "config"));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "bin"));
  copyFileSync(
    join(process.cwd(), "scripts", "backup-nightly.sh"),
    join(root, "scripts", "backup-nightly.sh"),
  );
  writeFileSync(join(root, "scripts", "backup.sh"), STUB_BACKUP);
  chmodSync(join(root, "scripts", "backup.sh"), 0o755);
  writeFileSync(join(root, "bin", "docker"), STUB_DOCKER);
  chmodSync(join(root, "bin", "docker"), 0o755);
  writeFileSync(join(root, ".env"), `CYCLEFIT_BACKUP_PATH=${backups}\n`);
  writeFileSync(dockerLog, "");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function configureOffsite(): void {
  writeFileSync(
    offsite,
    [
      "RESTIC_REPOSITORY=s3:https://minio.test:9000/cyclefit-backups",
      `RESTIC_PASSWORD=${SECRET}`,
      "AWS_ACCESS_KEY_ID=key-id",
      `AWS_SECRET_ACCESS_KEY=${SECRET}`,
      "",
    ].join("\n"),
  );
}

/** Today's ISO weekday (1 Monday … 7 Sunday), as `date +%u` reads it. */
function todayWeekday(): string {
  return String(((new Date().getUTCDay() + 6) % 7) + 1);
}

function otherWeekday(): string {
  return todayWeekday() === "1" ? "2" : "1";
}

function runNightly(env: Record<string, string> = {}, args: string[] = []) {
  return spawnSync("bash", [join(root, "scripts", "backup-nightly.sh"), ...args], {
    encoding: "utf8",
    // Next's typings make NODE_ENV a required member of ProcessEnv; a child
    // needs none of it, so the narrower shape is cast rather than padded.
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      HOME: root,
      CYCLEFIT_OFFSITE_ENV: offsite,
      CYCLEFIT_SWEEP_WEEKDAY: otherWeekday(),
      STUB_DOCKER_LOG: dockerLog,
      ...env,
    } as Record<string, string> as NodeJS.ProcessEnv,
  });
}

function dockerCalls(): string[] {
  return readFileSync(dockerLog, "utf8").split("\n").filter(Boolean);
}

/** A backup file name for a moment `daysAgo` days back, in local time as backup.sh writes it. */
function stampDaysAgo(daysAgo: number): string {
  const at = new Date(Date.now() - daysAgo * 86_400_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}T${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
}

function seed(daysAgo: number): string {
  const stamp = stampDaysAgo(daysAgo);
  writeFileSync(join(backups, `cyclefit-${stamp}.dump`), "old");
  writeFileSync(join(backups, `media-${stamp}.tar.gz`), "old");
  return stamp;
}

function lastNightly(): string {
  return readFileSync(join(backups, ".last-nightly"), "utf8");
}

function dumps(): string[] {
  return readdirSync(backups)
    .filter((name) => name.endsWith(".dump"))
    .sort();
}

describe("scripts/backup-nightly.sh", () => {
  it("stops before anything else when the backup fails", () => {
    configureOffsite();
    const old = seed(40);

    const result = runNightly({ STUB_BACKUP_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(dockerCalls()).toEqual([]);
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(true);
    expect(lastNightly()).toContain("status=failed step=backup");
  });

  it("sends the new dump and archive off the host, with the secrets only in the env file", () => {
    configureOffsite();

    const result = runNightly();

    expect(result.status, result.stderr).toBe(0);
    const calls = dockerCalls();
    const backup = calls.find((call) => call.includes(" backup "));
    expect(backup).toMatch(/--env-file \S*offsite\.env/);
    expect(backup).toMatch(/\/backups\/cyclefit-2\d{7}T\d{6}\.dump/);
    expect(backup).toMatch(/\/backups\/media-2\d{7}T\d{6}\.tar\.gz/);
    const forget = calls.find((call) => call.includes(" forget "));
    expect(forget).toContain(
      "--group-by host,tags --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune",
    );
    expect(calls.join("\n")).not.toContain(SECRET);
    expect(lastNightly()).toContain("status=ok step=done");
    expect(lastNightly()).toContain("offsite=ok");
  });

  it("sends the file this run wrote, never a restore's safety copy beside it", () => {
    configureOffsite();
    // Named so it sorts after every dated dump: "latest by name" would pick it.
    writeFileSync(join(backups, "cyclefit-pre-restore-20991231T000000.dump"), "safety");

    const result = runNightly();

    expect(result.status, result.stderr).toBe(0);
    const backup = dockerCalls().find((call) => call.includes(" backup "));
    expect(backup).toMatch(/\/backups\/cyclefit-2\d{7}T\d{6}\.dump/);
    expect(backup).not.toContain("pre-restore");
  });

  it("keeps the local history when the off-host copy fails", () => {
    configureOffsite();
    // Old enough that a run which went on to prune would delete it.
    const old = seed(400);

    const result = runNightly({ STUB_RESTIC_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("off-host copy failed");
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(true);
    // The failure replaces the previous night's line rather than leaving it.
    expect(lastNightly()).toContain("status=failed step=offsite");
  });

  it("keeps the local history when the off-host retention fails", () => {
    configureOffsite();
    const old = seed(400);

    const result = runNightly({ STUB_FORGET_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(true);
    expect(lastNightly()).toContain("status=failed step=offsite");
  });

  it("runs without off-host storage, says so, and deletes nothing", () => {
    // With no copy anywhere else, an old file may be the only one there is.
    const old = seed(400);

    const result = runNightly();

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("the backup stays on this host");
    expect(dockerCalls()).toEqual([]);
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(true);
    expect(lastNightly()).toContain("offsite=skipped");
  });

  it("refuses an off-host env file that is missing a credential", () => {
    writeFileSync(offsite, "RESTIC_REPOSITORY=s3:https://minio.test:9000/b\n");

    const result = runNightly();

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("has no RESTIC_PASSWORD");
    expect(dockerCalls()).toEqual([]);
  });

  it("keeps two weeks of files and the newest of each older month, and never a restore's safety copy", () => {
    configureOffsite();
    const recent = seed(3);
    const twoMonthsNewest = seed(60);
    const twoMonthsOlder = seed(62);
    const beyondAYear = seed(400);
    const safety = join(backups, `cyclefit-pre-restore-${stampDaysAgo(90)}.dump`);
    writeFileSync(safety, "safety");

    const result = runNightly();

    expect(result.status, result.stderr).toBe(0);
    const kept = dumps();
    expect(kept).toContain(`cyclefit-${recent}.dump`);
    expect(kept).toContain(`cyclefit-${twoMonthsNewest}.dump`);
    expect(kept).not.toContain(`cyclefit-${beyondAYear}.dump`);
    expect(existsSync(safety)).toBe(true);
    // Day 60 and day 62 fall in one calendar month unless a month starts
    // between them; only then may both stay.
    if (twoMonthsNewest.slice(0, 6) === twoMonthsOlder.slice(0, 6)) {
      expect(kept).not.toContain(`cyclefit-${twoMonthsOlder}.dump`);
      expect(existsSync(join(backups, `media-${twoMonthsOlder}.tar.gz`))).toBe(false);
    }
  });

  it("sweeps the ledger on its weekday, after that night's backup", () => {
    configureOffsite();

    const result = runNightly({ CYCLEFIT_SWEEP_WEEKDAY: todayWeekday() });

    expect(result.status, result.stderr).toBe(0);
    const calls = dockerCalls();
    const sweep = calls.findIndex((call) => call.includes("pnpm sweep:ledger"));
    const backup = calls.findIndex((call) => call.includes(" backup "));
    expect(sweep).toBeGreaterThan(backup);
    expect(calls.some((call) => / check$/.test(call))).toBe(true);
    expect(readFileSync(join(backups, ".last-nightly"), "utf8")).toContain("sweep=ok");
  });

  it("leaves the ledger alone on the other days", () => {
    const result = runNightly();

    expect(result.status, result.stderr).toBe(0);
    expect(dockerCalls().some((call) => call.includes("sweep:ledger"))).toBe(false);
  });

  it("seeds the new repository with every file already on the host", () => {
    configureOffsite();

    const result = runNightly({}, ["--init-offsite"]);

    expect(result.status, result.stderr).toBe(0);
    const calls = dockerCalls();
    expect(calls.some((call) => call.endsWith(" init"))).toBe(true);
    expect(calls.some((call) => /backup --tag seed .* \/backups$/.test(call))).toBe(
      true,
    );
  });

  it("restores into the named directory, verifying a self-signed endpoint with its CA", () => {
    configureOffsite();
    writeFileSync(join(root, "config", "ca.pem"), "ca");
    const target = join(root, "restored");

    const result = runNightly({}, ["--restore-offsite", target]);

    expect(result.status, result.stderr).toBe(0);
    const restore = dockerCalls().find((call) => call.includes(" restore "));
    expect(restore).toContain(`-v ${target}:/restore`);
    expect(restore).toContain("-e RESTIC_CACERT=/ca.pem");
    expect(restore).toContain("restore latest --tag nightly --target /restore");
  });

  it("prunes nothing until the files from before the schedule are off the host as a seed", () => {
    configureOffsite();
    const old = seed(400);

    const result = runNightly({ STUB_NO_SEED: "1" });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("no seed snapshot");
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(true);
    expect(lastNightly()).toContain("offsite=ok prune=no-seed");
  });

  it("retries a seed against the repository an earlier attempt created", () => {
    configureOffsite();

    const result = runNightly({ STUB_REPO_EXISTS: "1" }, ["--init-offsite"]);

    expect(result.status, result.stderr).toBe(0);
    const calls = dockerCalls();
    expect(calls.some((call) => call.endsWith(" init"))).toBe(false);
    expect(calls.some((call) => /backup --tag seed .* \/backups$/.test(call))).toBe(
      true,
    );
  });
});
