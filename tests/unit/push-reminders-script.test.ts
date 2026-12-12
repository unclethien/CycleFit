import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * `scripts/push-reminders.sh` against a stand-in `docker` and `curl`.
 *
 * The host's crontab runs it every five minutes. What these pin is that it
 * asks the container (which holds the secret) rather than handling the secret
 * itself, that it fails loudly and leaves a line in its log on anything but
 * success, and that the heartbeat follows only a success, reaches curl on
 * standard input, and never changes the exit code.
 */

// Records its arguments (one line per call, the multi-line script folded) and
// whether it was handed the app's secret, prints what the case asks for, and
// exits with the case's status.
const STUB_DOCKER = `#!/usr/bin/env bash
args="$*"
printf '%s\\n' "\${args//$'\\n'/ }" >> "\${STUB_DOCKER_LOG}"
printf 'CRON_SECRET=%s\\n' "\${CRON_SECRET:-}" >> "\${STUB_DOCKER_ENV}"
[[ -z "\${STUB_DOCKER_OUTPUT:-}" ]] || printf '%s\\n' "\${STUB_DOCKER_OUTPUT}" >&2
exit "\${STUB_DOCKER_EXIT:-0}"
`;

const STUB_CURL = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "\${STUB_CURL_LOG}"
cat >> "\${STUB_CURL_STDIN}"
exit "\${STUB_CURL_EXIT:-0}"
`;

const CRON_SECRET = "fixture-cron-secret-that-must-not-appear-anywhere";
const HEARTBEAT_TOKEN = "7d1e5a90-reminder-heartbeat-that-must-not-appear";
const HEARTBEAT_URL = `https://hc.test/ping/${HEARTBEAT_TOKEN}`;

let root = "";

function path(...parts: string[]): string {
  return join(root, ...parts);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cyclefit-reminders-"));
  mkdirSync(path("scripts"));
  mkdirSync(path("bin"));
  copyFileSync(
    join(process.cwd(), "scripts", "push-reminders.sh"),
    path("scripts", "push-reminders.sh"),
  );
  writeFileSync(path("bin", "docker"), STUB_DOCKER);
  chmodSync(path("bin", "docker"), 0o755);
  writeFileSync(path("bin", "curl"), STUB_CURL);
  chmodSync(path("bin", "curl"), 0o755);
  writeFileSync(path(".env"), `CRON_SECRET=${CRON_SECRET}\n`);
  for (const log of ["docker.log", "docker.env", "curl.log", "curl.stdin"]) {
    writeFileSync(path(log), "");
  }
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function enableHeartbeat(): void {
  writeFileSync(
    path(".env"),
    `${readFileSync(path(".env"), "utf8")}CYCLEFIT_REMINDER_HEARTBEAT_URL=${HEARTBEAT_URL}\n`,
  );
}

function runScheduler(env: Record<string, string> = {}) {
  return spawnSync("bash", [path("scripts", "push-reminders.sh")], {
    encoding: "utf8",
    // Next's typings make NODE_ENV a required member of ProcessEnv; a child
    // needs none of it, so the narrower shape is cast rather than padded.
    env: {
      PATH: `${path("bin")}:${process.env.PATH ?? ""}`,
      HOME: root,
      STUB_DOCKER_LOG: path("docker.log"),
      STUB_DOCKER_ENV: path("docker.env"),
      STUB_CURL_LOG: path("curl.log"),
      STUB_CURL_STDIN: path("curl.stdin"),
      ...env,
    } as Record<string, string> as NodeJS.ProcessEnv,
  });
}

function read(name: string): string {
  return readFileSync(path(name), "utf8");
}

const LOG = [".local", "state", "cyclefit", "reminders.log"];

function logLines(): string[] {
  return existsSync(path(...LOG))
    ? read(join(...LOG))
        .split("\n")
        .filter(Boolean)
    : [];
}

/** Everything a secret could have leaked into. */
function everythingWritten(result: { stdout: string; stderr: string }): string {
  return [
    result.stdout,
    result.stderr,
    read("docker.log"),
    read("docker.env"),
    read("curl.log"),
    logLines().join("\n"),
  ].join("\n");
}

describe("push-reminders.sh", () => {
  it("asks the web container to call the route with its own secret, and is silent on success", () => {
    const result = runScheduler();

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(logLines()).toEqual([]);

    const [call, ...others] = read("docker.log").split("\n").filter(Boolean);
    expect(others).toEqual([]);
    expect(call).toMatch(/^compose exec -T web node -e /);
    expect(call).toContain("http://127.0.0.1:3000/api/internal/push/reminders");
    expect(call).toContain("process.env.CRON_SECRET");
    expect(call).not.toMatch(/cf-connecting-ip/i);

    // The secret in .env is not this script's to pass on.
    expect(read("docker.env")).toBe("CRON_SECRET=\n");
    expect(everythingWritten(result)).not.toContain(CRON_SECRET);
  });

  it("exits non-zero and logs one line when the route does not answer with success", () => {
    const result = runScheduler({
      STUB_DOCKER_EXIT: "1",
      STUB_DOCKER_OUTPUT: 'HTTP 401 {"error":{"code":"unauthorized"}}',
    });

    expect(result.status).not.toBe(0);
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ failed: HTTP 401 /);
    expect(result.stderr).toContain("HTTP 401");
    expect(everythingWritten(result)).not.toContain(CRON_SECRET);
  });

  it("does not send the heartbeat after a failure", () => {
    enableHeartbeat();

    const result = runScheduler({ STUB_DOCKER_EXIT: "1" });

    expect(result.status).not.toBe(0);
    expect(read("curl.log")).toBe("");
  });

  it("sends the heartbeat after a success, with the address on standard input only", () => {
    enableHeartbeat();

    const result = runScheduler();

    expect(result.status).toBe(0);
    expect(read("curl.log")).toContain("--config -");
    expect(read("curl.stdin")).toBe(`url = "${HEARTBEAT_URL}"\n`);
    expect(read("curl.log")).not.toContain(HEARTBEAT_TOKEN);
    expect(read("docker.log")).not.toContain(HEARTBEAT_TOKEN);
    expect(logLines()).toEqual([]);
  });

  it("logs a heartbeat that could not be sent without failing the run", () => {
    enableHeartbeat();

    const result = runScheduler({ STUB_CURL_EXIT: "22" });

    expect(result.status).toBe(0);
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("heartbeat: could not be sent");
    expect(lines.join("\n")).not.toContain(HEARTBEAT_TOKEN);
  });
});
