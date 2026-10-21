import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The deploy files' security posture, pinned so an edit cannot quietly undo it.
 *
 * These are text-level guards, like the compose project-isolation ones: the
 * behaviour they stand for (the image carries no user data, the app runs
 * without privileges, the database is not published) was checked against a real
 * build and a real compose stack, and these keep it from drifting.
 */

const compose = readFileSync("docker-compose.yml", "utf8");

/** One service's block: from its `  name:` line to the next service or top-level key. */
function serviceBlock(name: string): string {
  const start = compose.search(new RegExp(`^  ${name}:$`, "m"));
  if (start === -1) throw new Error(`no ${name} service`);

  const rest = compose.slice(start + 1);
  const end = rest.search(/^(?: {2}[a-z0-9_-]+:|[a-z]+:)/m);
  return end === -1 ? rest : rest.slice(0, end);
}

describe(".dockerignore", () => {
  const lines = readFileSync(".dockerignore", "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

  it.each([
    "backups",
    "data",
    "**/*.dump",
    "out",
    "test-results",
    "**/.env*",
    "*.xlsx",
    "node_modules",
    ".git",
  ])("keeps %s out of the build context", (pattern) => {
    expect(lines).toContain(pattern);
  });

  it("lets only the example template past the env pattern", () => {
    // Order matters: a negation before the pattern it excepts does nothing.
    expect(lines.indexOf("!.env.example")).toBeGreaterThan(lines.indexOf("**/.env*"));
    expect(lines.filter((line) => line.startsWith("!"))).toEqual(["!.env.example"]);
  });
});

describe(".gitignore", () => {
  const lines = readFileSync(".gitignore", "utf8")
    .split("\n")
    .map((line) => line.trim());

  it.each(["/backups/", "/data/", "*.dump", ".env*"])("ignores %s", (pattern) => {
    expect(lines).toContain(pattern);
  });

  // Asked of git itself, so the patterns are judged by git's rules and not by
  // how they read. `--no-index` ignores whether a path is tracked, and an empty
  // `core.excludesFile` keeps a developer's global ignore from answering for a
  // rule this repository lacks. Exit 0 is "ignored", 1 is "not ignored"; any
  // other status (128 is a fatal error) is a broken probe and must not read as
  // either answer.
  function ignoredByGit(path: string): boolean {
    const result = spawnSync(
      "git",
      [
        "-c",
        "core.excludesFile=/dev/null",
        "check-ignore",
        "--no-index",
        "--quiet",
        path,
      ],
      { stdio: "ignore" },
    );
    if (result.error) throw result.error;
    if (result.status === 0) return true;
    if (result.status === 1) return false;
    throw new Error(`git check-ignore ${path} exited with ${String(result.status)}`);
  }

  it.each([
    ".env",
    ".env.local",
    ".env.production",
    ".env.production.local",
    ".env.staging",
    ".env.test",
  ])("ignores the env file %s", (path) => {
    expect(ignoredByGit(path)).toBe(true);
  });

  it("keeps the example template trackable", () => {
    expect(ignoredByGit(".env.example")).toBe(false);
  });
});

describe("the web service", () => {
  const web = serviceBlock("web");

  it("cannot gain privileges and holds no capability", () => {
    expect(web).toMatch(/security_opt:\s*\n\s*- no-new-privileges:true/);
    expect(web).toMatch(/cap_drop:\s*\n\s*- ALL/);
  });

  it("has a read-only image with /tmp as its one scratch area", () => {
    expect(web).toMatch(/^ {4}read_only: true$/m);
    expect(web).toMatch(/tmpfs:\s*\n(?:\s*#.*\n)*\s*- \/tmp[:\s]/);
  });

  it("bounds memory and process count so one bad upload cannot take the host", () => {
    expect(web).toMatch(/^ {4}mem_limit: 1536m$/m);
    expect(web).toMatch(/^ {4}pids_limit: 256$/m);
  });

  it("publishes on an interface an operator can narrow, defaulting to all", () => {
    expect(web).toContain(
      '"${CYCLEFIT_BIND_ADDRESS:-0.0.0.0}:${CYCLEFIT_PORT:-3000}:3000"',
    );
  });

  it("does not run privileged or mount the Docker socket", () => {
    expect(compose).not.toMatch(/^\s*privileged:/m);
    expect(compose).not.toContain("docker.sock");
  });
});

describe("the postgres service", () => {
  const postgres = serviceBlock("postgres");

  it("cannot gain privileges, and keeps the capabilities its entrypoint needs", () => {
    expect(postgres).toMatch(/security_opt:\s*\n\s*- no-new-privileges:true/);
    // `cap_drop: ALL` would stop the entrypoint preparing the data directory
    // before it drops to the postgres user.
    expect(postgres).not.toMatch(/^\s*cap_drop:/m);
  });

  it("publishes no port", () => {
    expect(postgres).not.toMatch(/^\s*ports:/m);
  });
});

describe("the dev database", () => {
  it("is published on the loopback interface only", () => {
    const dev = readFileSync("docker-compose.dev.yml", "utf8");
    const published = [...dev.matchAll(/^\s+- "([^"]*:\d+:\d+)"$/gm)].map((m) => m[1]);

    expect(published).toEqual(["127.0.0.1:5433:5432"]);
  });
});

describe("scripts/backup.sh", () => {
  const script = readFileSync("scripts/backup.sh", "utf8");

  it("restricts new files before it writes any", () => {
    const umaskAt = script.indexOf("umask 077");
    expect(umaskAt).toBeGreaterThan(-1);
    expect(umaskAt).toBeLessThan(script.indexOf("pg_dump"));
  });

  it("still verifies the dump with a full pg_restore decode", () => {
    expect(script).toContain("pg_restore --file=/dev/null");
    expect(script).not.toContain("pg_restore --list");
    expect(script).toContain("is not readable by pg_restore");
  });
});
