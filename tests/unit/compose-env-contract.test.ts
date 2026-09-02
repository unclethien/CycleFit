import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Every variable the app reads must actually reach the container.
 *
 * `docker-compose.yml` enumerates `web.environment` explicitly and has no
 * `env_file:`, so a variable documented in `.env.example` but missing from that
 * list is silently dropped: the container falls back to the schema default and
 * the operator's setting does nothing. Nothing fails, nothing logs.
 *
 * That is not hypothetical. `TRUSTED_PROXY_HOPS` was added to `env.ts`,
 * `.env.example` and the deployment doc — the three places `env.ts`'s own
 * comment names — and still could not be set in production, which would leave
 * `0` (direct exposure, trust no header) reading as `1` and hand a spoofing
 * caller a fresh rate-limit bucket per request. The four embedding variables
 * had the same gap from an earlier change, so `ENABLE_EMBEDDINGS=true` would
 * have been ignored and semantic search would have stayed silently off.
 */

/** Variables Compose itself consumes; the app never reads them. */
const COMPOSE_ONLY = new Set([
  // Host-side port mapping, interpolated into `ports:`.
  "CYCLEFIT_PORT",
  // Host bind-mount paths, interpolated into `volumes:`.
  "CYCLEFIT_DATA_PATH",
  "CYCLEFIT_MEDIA_PATH",
  "CYCLEFIT_BACKUP_PATH",
]);

function documentedVariables(): string[] {
  return readFileSync(".env.example", "utf8")
    .split("\n")
    .map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined)
    .filter((name) => !COMPOSE_ONLY.has(name));
}

/** Names assigned anywhere in the compose file's `environment:` blocks. */
function forwardedVariables(): Set<string> {
  return new Set(
    [
      ...readFileSync("docker-compose.yml", "utf8").matchAll(
        /^\s+([A-Z][A-Z0-9_]*):/gm,
      ),
    ].map((match) => match[1] as string),
  );
}

describe("compose environment contract", () => {
  it("forwards every documented application variable", () => {
    const forwarded = forwardedVariables();
    const missing = documentedVariables().filter((name) => !forwarded.has(name));

    expect(missing).toEqual([]);
  });

  it("still has no env_file, which is what makes the list load-bearing", () => {
    // If one is ever added, this guard's premise changes and it should be
    // rewritten rather than deleted.
    expect(readFileSync("docker-compose.yml", "utf8")).not.toMatch(/^\s*env_file:/m);
  });

  it("documents every variable it forwards", () => {
    // The reverse direction: a variable set in compose but absent from
    // `.env.example` is one an operator has no way to discover.
    const documented = new Set(documentedVariables());

    const notOperatorSettings = new Set([
      ...COMPOSE_ONLY,
      // Belong to the postgres service and are documented with it.
      "POSTGRES_USER",
      "POSTGRES_PASSWORD",
      "POSTGRES_DB",
      // Injected by the build and the runtime, not chosen by an operator.
      "GIT_SHA",
      "NODE_ENV",
    ]);

    const undocumented = [...forwardedVariables()].filter(
      (name) => !documented.has(name) && !notOperatorSettings.has(name),
    );

    expect(undocumented).toEqual([]);
  });

  it("does not give production image builds a reusable fallback revision", () => {
    const compose = readFileSync("docker-compose.yml", "utf8");
    const dockerfile = readFileSync("Dockerfile", "utf8");
    const buildScript = readFileSync("scripts/build-image.sh", "utf8");

    expect(compose).not.toMatch(/GIT_SHA:\s*\$\{GIT_SHA:-dev\}/);
    expect(compose).toContain("GIT_SHA: ${CYCLEFIT_BUILD_REVISION:-}");
    expect(dockerfile).toContain('test -n "$GIT_SHA"');
    expect(dockerfile).toContain('test "$GIT_SHA" != "dev"');
    expect(buildScript).toContain("git rev-parse --verify HEAD");
    expect(buildScript).toContain(
      'CYCLEFIT_BUILD_REVISION="${revision}" docker compose build',
    );
  });
});
