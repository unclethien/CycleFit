import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every API route keeps the guards the edge relies on.
 *
 * Two properties are cheap to lose and expensive to notice: a new write handler
 * that forgets the limiter also forgets the cross-site check that rides with
 * it, and a new `[id]` route that hands its segment to Postgres unchecked turns
 * a typo into a 500. Reading the route files is a blunt instrument, and that is
 * the point: it fails the moment someone adds a handler without them.
 */

const API_ROOT = join(process.cwd(), "src", "app", "api");
const MUTATING = ["POST", "PUT", "PATCH", "DELETE"] as const;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return entry === "route.ts" ? [path] : [];
  });
}

/** The source of one exported handler, up to the next top-level export. */
function handlerSource(source: string, method: string): string | null {
  const start = source.search(new RegExp(`export (async )?function ${method}\\b`));
  if (start === -1) return null;

  const rest = source.slice(start + 1);
  const next = rest.search(/\nexport /);
  return next === -1 ? rest : rest.slice(0, next);
}

const ROUTES = routeFiles(API_ROOT).map((path) => ({
  path: relative(process.cwd(), path),
  source: readFileSync(path, "utf8"),
}));

/** Routes whose segment is a calendar date or has its own uuid check. */
const OWN_SEGMENT_CHECK = new Set(["src/app/api/checkins/[date]/route.ts"]);

describe("api routes", () => {
  it("finds the route files", () => {
    expect(ROUTES.length).toBeGreaterThan(40);
  });

  it.each(
    ROUTES.flatMap((route) =>
      MUTATING.filter((method) => handlerSource(route.source, method) !== null).map(
        (method) => ({ ...route, method }),
      ),
    ),
  )("limits $method in $path", ({ source, method }) => {
    const handler = handlerSource(source, method) ?? "";

    expect(handler).toMatch(/enforceRateLimit\(/);
  });

  it.each(
    ROUTES.filter(
      (route) => /\[[A-Za-z]+\]/.test(route.path) && !route.path.includes("[..."),
    ),
  )("checks the id segment of $path", ({ path, source }) => {
    if (OWN_SEGMENT_CHECK.has(path)) return;

    // Either the shared uuid helper, or a check that requires a uuid of its own.
    expect(source).toMatch(/uuidParams\(|z\.uuid\(\)|z\.string\(\)\.uuid\(\)/);
  });
});
