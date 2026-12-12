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
 * `scripts/backup.sh` against a stand-in `docker`.
 *
 * A dump is every user's data, so the script must create it readable by its
 * owner alone however permissive the login shell's umask is, and it must keep
 * doing the two things that make a backup trustworthy: fail loudly when any step
 * fails, and refuse a dump `pg_restore` cannot read back. The real Docker is not
 * involved — the stub answers just the calls the script makes and can be told to
 * fail one — so what is exercised is the script's own control flow and the
 * permissions of the files it leaves behind.
 */

// `exec` needs the web container running, as the real one does; a one-off
// `run` container mounts the media volume whether web is running or not.
const STUB_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${STUB_DOCKER_LOG:-/dev/null}"
case "$*" in
  *pg_dump*) printf 'PGDMP-stub-dump' ;;
  *pg_restore*) cat > /dev/null; [[ -z "\${STUB_RESTORE_FAILS:-}" ]] ;;
  *"exec -T web "*)
    if [[ -n "\${STUB_WEB_STOPPED:-}" ]]; then
      echo 'service "web" is not running' >&2
      exit 1
    fi
    printf 'stub-media-archive' ;;
  "compose run --rm --no-deps -T web tar -C /app/data/media -czf - .") printf 'stub-media-archive' ;;
  *) echo "unexpected docker call: $*" >&2; exit 99 ;;
esac
`;

let root = "";
let backups = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cyclefit-backup-"));
  backups = join(root, "out", "backups");
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "bin"));
  copyFileSync(
    join(process.cwd(), "scripts", "backup.sh"),
    join(root, "scripts", "backup.sh"),
  );
  writeFileSync(join(root, "bin", "docker"), STUB_DOCKER);
  chmodSync(join(root, "bin", "docker"), 0o755);
  writeFileSync(
    join(root, ".env"),
    `POSTGRES_USER=u\nPOSTGRES_DB=d\nCYCLEFIT_BACKUP_PATH=${backups}\n`,
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function runBackup(umask: string, extraEnv: Record<string, string> = {}) {
  return spawnSync("bash", ["-c", `umask ${umask}; "${root}/scripts/backup.sh"`], {
    encoding: "utf8",
    // Next's typings make NODE_ENV a required member of ProcessEnv; a child
    // needs none of it, so the narrower shape is cast rather than padded.
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      ...extraEnv,
    } as Record<string, string> as NodeJS.ProcessEnv,
  });
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

describe("scripts/backup.sh", () => {
  it("writes the dump and the media archive readable by the owner only", () => {
    const result = runBackup("022");

    expect(result.status, result.stderr).toBe(0);

    const files = readdirSync(backups);
    const dump = files.find((name) => name.endsWith(".dump"));
    const media = files.find((name) => name.endsWith(".tar.gz"));
    expect(dump).toBeDefined();
    expect(media).toBeDefined();
    expect(mode(join(backups, dump as string))).toBe(0o600);
    expect(mode(join(backups, media as string))).toBe(0o600);
    expect(result.stdout).toContain("verified readable by pg_restore");
  });

  it("tightens backups written before the umask, and only backups", () => {
    mkdirSync(backups, { recursive: true });
    const oldDump = join(backups, "cyclefit-20260101T000000.dump");
    const oldMedia = join(backups, "media-20260101T000000.tar.gz");
    const unrelated = join(backups, "notes.txt");
    for (const path of [oldDump, oldMedia, unrelated]) {
      writeFileSync(path, "x");
      chmodSync(path, 0o644);
    }

    const result = runBackup("022");

    expect(result.status, result.stderr).toBe(0);
    expect(mode(oldDump)).toBe(0o600);
    expect(mode(oldMedia)).toBe(0o600);
    expect(mode(unrelated)).toBe(0o644);
  });

  it("still refuses a dump that pg_restore cannot read, and says so", () => {
    const result = runBackup("022", { STUB_RESTORE_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("is not readable by pg_restore");
    // The refusal stops the run before it can report a media archive as a
    // finished backup.
    expect(result.stdout).not.toContain("Backup complete");
    expect(existsSync(backups)).toBe(true);
    expect(readdirSync(backups).some((name) => name.endsWith(".tar.gz"))).toBe(false);
  });

  it("does not fail a finished backup because an older file cannot be tightened", () => {
    mkdirSync(backups, { recursive: true });
    const stale = join(backups, "cyclefit-20260101T000000.dump");
    writeFileSync(stale, "x");
    // A file this account may not change (owned by someone else) cannot be set
    // up portably in a test, so stand in with a `chmod` that always fails.
    writeFileSync(join(root, "bin", "chmod"), "#!/usr/bin/env bash\nexit 1\n");
    chmodSync(join(root, "bin", "chmod"), 0o755);

    const result = runBackup("022");

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("could not restrict permissions");
    expect(result.stdout).toContain("Backup complete");

    // With the sweep unable to help, the new files are private on the umask
    // alone: they were never readable by anyone else, not even briefly.
    const fresh = readdirSync(backups).filter(
      (name) => name !== "cyclefit-20260101T000000.dump",
    );
    expect(fresh).toHaveLength(2);
    for (const name of fresh) expect(mode(join(backups, name)), name).toBe(0o600);
  });

  it("leaves no file behind when the dump is refused, not even a partial one", () => {
    const result = runBackup("022", { STUB_RESTORE_FAILS: "1" });

    expect(result.status).not.toBe(0);
    expect(readdirSync(backups)).toEqual([]);
  });

  it("archives media from the named volume while the web container is stopped", () => {
    const dockerLog = join(root, "docker.log");

    const result = runBackup("022", {
      STUB_WEB_STOPPED: "1",
      STUB_DOCKER_LOG: dockerLog,
    });

    expect(result.status, result.stderr).toBe(0);
    const media = readdirSync(backups).find((name) => name.endsWith(".tar.gz"));
    expect(media).toBeDefined();
    expect(readFileSync(join(backups, media as string), "utf8")).toBe(
      "stub-media-archive",
    );
    expect(mode(join(backups, media as string))).toBe(0o600);
    // A one-off container reads the volume; nothing is started alongside it.
    expect(readFileSync(dockerLog, "utf8")).toContain(
      "compose run --rm --no-deps -T web tar",
    );
  });

  it("archives a bind-mounted media directory on the host, without Docker", () => {
    const mediaDir = join(root, "media");
    mkdirSync(join(mediaDir, "u1"), { recursive: true });
    writeFileSync(join(mediaDir, "u1", "clip.mp4"), "clip");
    const dockerLog = join(root, "docker.log");

    const result = runBackup("022", {
      CYCLEFIT_MEDIA_PATH: mediaDir,
      STUB_WEB_STOPPED: "1",
      STUB_DOCKER_LOG: dockerLog,
    });

    expect(result.status, result.stderr).toBe(0);
    const media = readdirSync(backups).find((name) => name.endsWith(".tar.gz"));
    expect(media).toBeDefined();
    const listing = spawnSync("tar", ["-tzf", join(backups, media as string)], {
      encoding: "utf8",
    });
    expect(listing.status, listing.stderr).toBe(0);
    expect(listing.stdout).toContain("./u1/clip.mp4");
    expect(readFileSync(dockerLog, "utf8")).not.toContain(" web ");
  });

  it("fails when the configured media directory is missing, and archives nothing in its place", () => {
    const dockerLog = join(root, "docker.log");

    const result = runBackup("022", {
      CYCLEFIT_MEDIA_PATH: join(root, "not-mounted"),
      STUB_DOCKER_LOG: dockerLog,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("CYCLEFIT_MEDIA_PATH");
    expect(readdirSync(backups).filter((name) => name.endsWith(".tar.gz"))).toEqual([]);
    expect(readFileSync(dockerLog, "utf8")).not.toContain(" web ");
  });

  it("names the two files it wrote, for the nightly run to send", () => {
    const report = join(root, "result.txt");

    const result = runBackup("022", { CYCLEFIT_BACKUP_RESULT: report });

    expect(result.status, result.stderr).toBe(0);
    const lines = readFileSync(report, "utf8").trim().split("\n");
    const dump = lines.find((line) => line.startsWith("dump="))?.slice(5) ?? "";
    const media = lines.find((line) => line.startsWith("media="))?.slice(6) ?? "";
    expect(dump).toMatch(/cyclefit-2\d{7}T\d{6}\.dump$/);
    expect(media).toMatch(/media-2\d{7}T\d{6}\.tar\.gz$/);
    expect(existsSync(dump)).toBe(true);
    expect(existsSync(media)).toBe(true);
  });
});
