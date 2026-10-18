import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Guards the compose files against project-name collision.
 *
 * Both files live in the repository root, so Compose derives the same project
 * name from the directory unless each declares one. Both also define a service
 * called `postgres`. Together that means starting the dev database REPLACES the
 * production container, joins its network, and takes over the `postgres` DNS
 * name — so the production `web` connects to the dev database, whose password
 * is a fixed public value.
 *
 * Observed symptom when this happened: `password authentication failed for
 * user "cyclefit"` in the server log, surfacing in the browser as the opaque
 * "Minified React error #441" (a Server Components render error). The dangerous
 * version is quieter: production pointed at a throwaway database.
 *
 * Parsed with a narrow regex rather than a YAML dependency — one top-level key
 * does not justify adding a parser to the toolchain.
 */

function topLevelName(file: string): string | null {
  const source = readFileSync(file, "utf8");
  // A top-level key starts at column 0; anything indented belongs to a service.
  const match = /^name:[ \t]*(\S+)[ \t]*$/m.exec(source);
  return match?.[1] ?? null;
}

function serviceNames(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const servicesIndex = source.indexOf("\nservices:");
  if (servicesIndex === -1) return [];

  return [...source.slice(servicesIndex).matchAll(/^ {2}([a-z0-9_-]+):$/gm)].map(
    (match) => match[1] ?? "",
  );
}

const PROD = "docker-compose.yml";
const DEV = "docker-compose.dev.yml";

describe("compose project isolation", () => {
  it("both files declare an explicit project name", () => {
    // Without these, Compose falls back to the directory name for both.
    expect(topLevelName(PROD)).toBe("cyclefit");
    expect(topLevelName(DEV)).toBe("cyclefit-dev");
  });

  it("the two projects are named differently", () => {
    expect(topLevelName(PROD)).not.toBe(topLevelName(DEV));
  });

  it("still share a service name, which is exactly why the names must differ", () => {
    // If this stops being true the collision risk drops — but the explicit
    // project names should stay regardless, so this documents the reason.
    expect(serviceNames(PROD)).toContain("postgres");
    expect(serviceNames(DEV)).toContain("postgres");
  });

  it("the dev database publishes a port and the production one does not", () => {
    const prod = readFileSync(PROD, "utf8");
    const dev = readFileSync(DEV, "utf8");

    // Production Postgres is reachable only over the compose network
    // (TRUENAS_DEPLOYMENT.md); the dev one is published on 5433 so host-side
    // tooling can reach it without colliding with a system Postgres on 5432.
    expect(dev).toContain('"127.0.0.1:5433:5432"');
    expect(prod).not.toContain("5432:5432");
  });
});
