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
 *
 * A second repository and a heartbeat are optional. Each repository's result is
 * recorded and the run carries on, so one failing never stops the other or the
 * sweep, and the heartbeat reports the night: its address is a secret, so it
 * reaches curl on standard input only, and a failed ping never changes the
 * run's exit code.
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

// STUB_FAIL_ENV fails the restic backup for one repository only: the call whose
// --env-file is that path.
const STUB_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${STUB_DOCKER_LOG}"
fails_here() { [[ -n "\${STUB_FAIL_ENV:-}" && "$*" == *"--env-file \${STUB_FAIL_ENV} "* ]]; }
case "$*" in
  *" backup "*) [[ -z "\${STUB_RESTIC_FAILS:-}" ]] && ! fails_here "$*" ;;
  *" forget "*) [[ -z "\${STUB_FORGET_FAILS:-}" ]] ;;
  *" cat config"*) [[ -n "\${STUB_REPO_EXISTS:-}" ]] ;;
  *"snapshots --tag seed --json"*) [[ -n "\${STUB_NO_SEED:-}" ]] && echo '[]' || echo '[{"id":"seed1"}]' ;;
  *"pnpm sweep:ledger"*) [[ -z "\${STUB_SWEEP_FAILS:-}" ]] ;;
  *) exit 0 ;;
esac
`;

// One line of arguments per call, and everything it read on standard input.
const STUB_CURL = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${STUB_CURL_LOG}"
cat >> "\${STUB_CURL_STDIN}"
exit "\${STUB_CURL_EXIT:-0}"
`;

const SECRET = "s3cr3t-value-that-must-not-appear";
const HEARTBEAT_TOKEN = "0f3c9d2e-heartbeat-token-that-must-not-appear";
const HEARTBEAT_URL = `https://hc.test/ping/${HEARTBEAT_TOKEN}`;

let root = "";
let backups = "";
let offsite = "";
let offsite2 = "";
let dockerLog = "";
let curlLog = "";
let curlStdin = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cyclefit-nightly-"));
  backups = join(root, "backups");
  offsite = join(root, "config", "offsite.env");
  offsite2 = join(root, "config", "b2", "offsite.env");
  dockerLog = join(root, "docker.log");
  curlLog = join(root, "curl.log");
  curlStdin = join(root, "curl.stdin");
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
  writeFileSync(join(root, "bin", "curl"), STUB_CURL);
  chmodSync(join(root, "bin", "curl"), 0o755);
  writeFileSync(join(root, ".env"), `CYCLEFIT_BACKUP_PATH=${backups}\n`);
  writeFileSync(dockerLog, "");
  writeFileSync(curlLog, "");
  writeFileSync(curlStdin, "");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeRepositoryFile(path: string, bucket: string): void {
  writeFileSync(
    path,
    [
      `RESTIC_REPOSITORY=s3:https://storage.test:9000/${bucket}`,
      `RESTIC_PASSWORD=${SECRET}`,
      "AWS_ACCESS_KEY_ID=key-id",
      `AWS_SECRET_ACCESS_KEY=${SECRET}`,
      "",
    ].join("\n"),
  );
}

function configureOffsite(): void {
  writeRepositoryFile(offsite, "cyclefit-backups");
}

/** The second repository, in its own directory as the Backblaze file is. */
function configureOffsite2(): void {
  mkdirSync(join(root, "config", "b2"), { recursive: true });
  writeRepositoryFile(offsite2, "cyclefit-offsite");
}

/** Adds lines to the repository `.env` the script sources. */
function addSetting(line: string): void {
  writeFileSync(
    join(root, ".env"),
    `${readFileSync(join(root, ".env"), "utf8")}${line}\n`,
  );
}

function enableHeartbeat(): void {
  addSetting(`CYCLEFIT_HEARTBEAT_URL=${HEARTBEAT_URL}`);
}

function curlCalls(): string[] {
  return readFileSync(curlLog, "utf8").split("\n").filter(Boolean);
}

/** The addresses curl was given in its configuration on standard input. */
function pingedUrls(): string[] {
  return [...readFileSync(curlStdin, "utf8").matchAll(/^url = "([^"]*)"$/gm)].map(
    (match) => match[1] ?? "",
  );
}

function callsFor(envFile: string): string[] {
  return dockerCalls().filter((call) => call.includes(`--env-file ${envFile} `));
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
      STUB_CURL_LOG: curlLog,
      STUB_CURL_STDIN: curlStdin,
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

  it("records an off-host env file that is missing a credential as a failed copy, and sends nothing", () => {
    writeFileSync(offsite, "RESTIC_REPOSITORY=s3:https://minio.test:9000/b\n");
    const old = seed(400);

    const result = runNightly();

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("has no RESTIC_PASSWORD");
    expect(dockerCalls()).toEqual([]);
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(true);
    expect(lastNightly()).toContain("status=failed step=offsite");
    expect(lastNightly()).toContain("offsite=failed prune=skipped");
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

  it("lets the command line pick the repository for a one-off run over the .env setting", () => {
    configureOffsite();
    configureOffsite2();
    addSetting(`CYCLEFIT_OFFSITE_ENV=${offsite}`);

    const result = runNightly({ CYCLEFIT_OFFSITE_ENV: offsite2 }, ["--check-offsite"]);

    expect(result.status, result.stderr).toBe(0);
    expect(callsFor(offsite2).some((call) => call.endsWith(" check"))).toBe(true);
    expect(callsFor(offsite)).toEqual([]);
  });

  it("runs the off-host check even when the ledger sweep fails, and reports the run failed", () => {
    configureOffsite();

    const result = runNightly({
      CYCLEFIT_SWEEP_WEEKDAY: todayWeekday(),
      STUB_SWEEP_FAILS: "1",
    });

    expect(result.status).not.toBe(0);
    expect(dockerCalls().some((call) => / check$/.test(call))).toBe(true);
    expect(lastNightly()).toContain("status=failed step=sweep");
    expect(lastNightly()).toContain("sweep=failed");
  });
});

describe("scripts/backup-nightly.sh heartbeat", () => {
  it("pings the address once after a full success", () => {
    configureOffsite();
    enableHeartbeat();

    const result = runNightly();

    expect(result.status, result.stderr).toBe(0);
    expect(curlCalls()).toHaveLength(1);
    expect(curlCalls()[0]).toContain("--config -");
    expect(pingedUrls()).toEqual([HEARTBEAT_URL]);
  });

  it("pings the failure address, with the status line as the body, when a step fails", () => {
    configureOffsite();
    enableHeartbeat();

    const result = runNightly({ STUB_RESTIC_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(pingedUrls()).toEqual([`${HEARTBEAT_URL}/fail`]);
    expect(curlCalls()[0]).toContain("status=failed step=offsite");
  });

  it("pings the failure address after a failed backup", () => {
    configureOffsite();
    enableHeartbeat();

    const result = runNightly({ STUB_BACKUP_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(pingedUrls()).toEqual([`${HEARTBEAT_URL}/fail`]);
  });

  it("treats a missing first repository file as a failure once a heartbeat is set", () => {
    enableHeartbeat();
    const old = seed(400);

    const result = runNightly();

    expect(result.status).not.toBe(0);
    expect(pingedUrls()).toEqual([`${HEARTBEAT_URL}/fail`]);
    expect(lastNightly()).toContain("status=failed step=offsite");
    expect(lastNightly()).toContain("offsite=failed");
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(true);
  });

  it("treats a missing second repository file as a failure once it is set", () => {
    configureOffsite();
    enableHeartbeat();
    addSetting(`CYCLEFIT_OFFSITE2_ENV=${offsite2}`);

    const result = runNightly();

    expect(result.status).not.toBe(0);
    expect(pingedUrls()).toEqual([`${HEARTBEAT_URL}/fail`]);
    expect(lastNightly()).toContain("offsite=ok");
    expect(lastNightly()).toMatch(/ offsite2=failed\n$/);
  });

  it("sends nothing when no heartbeat address is set", () => {
    configureOffsite();

    const failed = runNightly({ STUB_RESTIC_FAILS: "1" });
    const succeeded = runNightly();

    expect(failed.status).not.toBe(0);
    expect(succeeded.status, succeeded.stderr).toBe(0);
    expect(curlCalls()).toEqual([]);
  });

  it("keeps a successful run's exit code when the ping itself fails", () => {
    configureOffsite();
    enableHeartbeat();

    const result = runNightly({ STUB_CURL_EXIT: "7" });

    expect(result.status, result.stderr).toBe(0);
    expect(curlCalls()).toHaveLength(1);
    expect(lastNightly()).toContain("status=ok step=done");
  });

  it("keeps the address out of every argument list and every log line", () => {
    configureOffsite();
    configureOffsite2();
    enableHeartbeat();
    addSetting(`CYCLEFIT_OFFSITE2_ENV=${offsite2}`);

    const succeeded = runNightly({ CYCLEFIT_SWEEP_WEEKDAY: todayWeekday() });
    const failed = runNightly({ STUB_RESTIC_FAILS: "1", STUB_CURL_EXIT: "22" });

    expect(succeeded.status, succeeded.stderr).toBe(0);
    expect(failed.status).not.toBe(0);
    expect(pingedUrls()).toEqual([HEARTBEAT_URL, `${HEARTBEAT_URL}/fail`]);
    for (const text of [
      readFileSync(curlLog, "utf8"),
      readFileSync(dockerLog, "utf8"),
      succeeded.stdout,
      succeeded.stderr,
      failed.stdout,
      failed.stderr,
      lastNightly(),
    ]) {
      expect(text).not.toContain(HEARTBEAT_TOKEN);
    }
  });
});

describe("scripts/backup-nightly.sh second repository", () => {
  it("still tries the second repository and runs the sweep when the first fails", () => {
    configureOffsite();
    configureOffsite2();
    addSetting(`CYCLEFIT_OFFSITE2_ENV=${offsite2}`);
    const old = seed(400);

    const result = runNightly({
      CYCLEFIT_SWEEP_WEEKDAY: todayWeekday(),
      STUB_FAIL_ENV: offsite,
    });

    expect(result.status).not.toBe(0);
    expect(
      callsFor(offsite2).some((call) => call.includes(" backup --tag nightly ")),
    ).toBe(true);
    const calls = dockerCalls();
    const sweep = calls.findIndex((call) => call.includes("pnpm sweep:ledger"));
    expect(sweep).toBeGreaterThan(-1);
    // The check runs only where that night's backup succeeded.
    expect(callsFor(offsite2).some((call) => call.endsWith(" check"))).toBe(true);
    expect(callsFor(offsite).some((call) => call.endsWith(" check"))).toBe(false);
    // Local pruning still waits on the first repository.
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(true);
    expect(lastNightly()).toContain("status=failed step=offsite");
    expect(lastNightly()).toContain(
      "offsite=failed prune=skipped sweep=ok offsite2=ok",
    );
  });

  it("leaves the first repository ok and fails the run when the second fails", () => {
    configureOffsite();
    configureOffsite2();
    addSetting(`CYCLEFIT_OFFSITE2_ENV=${offsite2}`);
    const old = seed(400);

    const result = runNightly({ STUB_FAIL_ENV: offsite2 });

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("off-host copy failed");
    // The first repository has that night's copy and its seed: pruning goes ahead.
    expect(existsSync(join(backups, `cyclefit-${old}.dump`))).toBe(false);
    expect(lastNightly()).toContain("status=failed step=offsite2");
    expect(lastNightly()).toContain("offsite=ok prune=ok");
    expect(lastNightly()).toMatch(/ offsite2=failed\n$/);
  });

  it("sends both repositories the night's files when both are set", () => {
    configureOffsite();
    configureOffsite2();
    addSetting(`CYCLEFIT_OFFSITE2_ENV=${offsite2}`);

    const result = runNightly({ CYCLEFIT_SWEEP_WEEKDAY: todayWeekday() });

    expect(result.status, result.stderr).toBe(0);
    for (const envFile of [offsite, offsite2]) {
      const calls = callsFor(envFile);
      expect(
        calls.some((call) => /backup --tag nightly \/backups\/cyclefit-2/.test(call)),
      ).toBe(true);
      expect(calls.some((call) => call.includes(" forget --tag nightly "))).toBe(true);
      expect(calls.some((call) => call.endsWith(" check"))).toBe(true);
    }
    expect(dockerCalls().join("\n")).not.toContain(SECRET);
    expect(lastNightly()).toContain("status=ok step=done");
    expect(lastNightly()).toMatch(/ offsite2=ok\n$/);
  });

  it("behaves as before when no second repository is set", () => {
    configureOffsite();
    configureOffsite2();

    const result = runNightly();

    expect(result.status, result.stderr).toBe(0);
    expect(callsFor(offsite2)).toEqual([]);
    expect(dockerCalls()).toHaveLength(3);
    expect(lastNightly()).toContain("status=ok step=done");
    expect(lastNightly()).toContain("offsite=ok prune=ok sweep=skipped");
    expect(lastNightly()).toMatch(/ offsite2=skipped\n$/);
  });

  it("never hands the first repository's CA to the second", () => {
    configureOffsite();
    configureOffsite2();
    addSetting(`CYCLEFIT_OFFSITE2_ENV=${offsite2}`);
    writeFileSync(join(root, "config", "ca.pem"), "ca");

    const result = runNightly();

    expect(result.status, result.stderr).toBe(0);
    const first = callsFor(offsite).find((call) => call.includes(" backup "));
    const second = callsFor(offsite2).find((call) => call.includes(" backup "));
    expect(first).toContain("-e RESTIC_CACERT=/ca.pem");
    expect(second).toBeDefined();
    expect(second).not.toContain("RESTIC_CACERT");
    expect(second).not.toContain("ca.pem");
  });
});
