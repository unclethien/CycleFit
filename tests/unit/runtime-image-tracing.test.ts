import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";

/**
 * The runtime image must contain everything the one-off scripts import.
 *
 * Every script a doc tells the operator to run inside the deployed container
 * (`ENTRY_SCRIPTS` below) runs there as plain TypeScript on Node's type
 * stripping, so every module it reaches ships as raw source — nothing bundles
 * them. Dependency
 * tracing never sees them either, because no request path imports them, which
 * leaves `outputFileTracingIncludes["/api/health"]` in next.config.ts as the
 * only thing that copies their closure into the image.
 *
 * A hand-kept list of those files drifts the moment the schema imports one more
 * shared module, and drifts silently: the repo builds, the tests pass, and the
 * gap appears only on the deploy box. It did — `pnpm import:exercises` failed
 * there with ERR_MODULE_NOT_FOUND for src/lib/settings/appearance.ts, reached
 * through src/server/db/schema/profile.ts, and the package zod was missing for
 * the same reason: the compiled routes bundle zod, so tracing never copied it
 * for raw-source use. Later the nightly ledger sweep failed the same way, for
 * src/server/workouts/ledger-sweep.ts, because its script was not on this list.
 *
 * This walks the closure the way Node will and asserts the config still covers
 * it. It reads the include list from next.config.ts directly, by importing the
 * config module, so the test can never disagree with what the build uses.
 */

/**
 * The scripts themselves are copied by the Dockerfile (`COPY … /app/scripts`),
 * not by tracing, so they are walked but not required to match an include.
 *
 * A new script that a doc runs with `docker compose exec` or `run` belongs
 * here; one that cannot ship this way needs its doc to say where it runs.
 */
const ENTRY_SCRIPTS = [
  "scripts/db-migrate.ts",
  "scripts/import-exercises.ts",
  "scripts/import-opengym.ts",
  "scripts/set-password.ts",
  "scripts/sweep-ledger.ts",
  "scripts/backfill-records.ts",
  "scripts/backfill-embeddings.ts",
  "scripts/publish-training-knowledge.ts",
  "scripts/fetch-exercise-media.ts",
];

/**
 * Data files the scripts read from disk rather than import, which the walk
 * below cannot see: the catalog import reads the bundle and the reviewed
 * adoption map by path.
 */
const DATA_FILES = [
  "src/server/imports/opengym/data/exercises.json",
  "src/server/imports/opengym/data/adoption-map.json",
];

const HEALTH_INCLUDES = nextConfig.outputFileTracingIncludes?.["/api/health"] ?? [];

/** `import … from "x"`, including multi-line forms. */
const IMPORT_FROM = /^import\s+[^;'"]*?\sfrom\s*["']([^"']+)["']/gm;
/**
 * `import type … from "x"` — matched only to be discarded.
 *
 * Node's type stripping erases a type-only import statement whole, so the
 * specifier is never resolved at runtime and the file behind it does not need
 * to be in the image. Following it anyway would demand that `server-only` and
 * the app environment ship for a script that deliberately avoids both.
 */
const TYPE_ONLY_IMPORT = /^import\s+type\s+[^;'"]*?\sfrom\s*["']([^"']+)["']/gm;
/** `import "x"` — side-effect only. */
const SIDE_EFFECT_IMPORT = /^import\s*["']([^"']+)["']/gm;
/** `export * from "x"` / `export { … } from "x"`, type-only or not. */
const REEXPORT_FROM =
  /^export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*["']([^"']+)["']/gm;
/** `import("x")`. */
const DYNAMIC_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

type Closure = {
  /** Repo-relative paths of every source file the scripts reach. */
  files: Set<string>;
  /** Bare package names reached, without subpaths. */
  packages: Set<string>;
  /** Specifiers that looked local but resolved to no file. */
  unresolved: string[];
  /**
   * Local specifiers Node itself cannot load: an `@/` alias, or a relative
   * path without its file extension. The walk above still follows them, as
   * the bundler would, but plain `node` fails on them with ERR_MODULE_NOT_FOUND.
   */
  notNodeResolvable: string[];
};

function specifiers(source: string): Set<string> {
  const found = new Set<string>();

  for (const pattern of [
    IMPORT_FROM,
    SIDE_EFFECT_IMPORT,
    REEXPORT_FROM,
    DYNAMIC_IMPORT,
  ]) {
    for (const match of source.matchAll(pattern)) {
      found.add(match[1] as string);
    }
  }

  // `IMPORT_FROM` cannot tell a type-only import from a value one without
  // re-parsing, so they are subtracted here instead.
  for (const match of source.matchAll(TYPE_ONLY_IMPORT)) {
    found.delete(match[1] as string);
  }

  return found;
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/** `@/` maps to `src/` (tsconfig paths); everything else is relative. */
function resolveLocal(fromFile: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join("src", specifier.slice(2))
    : join(dirname(fromFile), specifier);

  return (
    [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find(isFile) ?? null
  );
}

/** `drizzle-orm/node-postgres` is installed as `drizzle-orm`. */
function packageName(specifier: string): string {
  const segments = specifier.split("/");

  return specifier.startsWith("@")
    ? segments.slice(0, 2).join("/")
    : (segments[0] ?? specifier);
}

function walkClosure(entries: string[]): Closure {
  const closure: Closure = {
    files: new Set(),
    packages: new Set(),
    unresolved: [],
    notNodeResolvable: [],
  };
  const queue = [...entries];

  while (queue.length > 0) {
    const file = queue.pop() as string;

    if (closure.files.has(file)) continue;
    closure.files.add(file);

    for (const specifier of specifiers(readFileSync(file, "utf8"))) {
      if (specifier.startsWith("node:")) continue;

      if (!specifier.startsWith(".") && !specifier.startsWith("@/")) {
        closure.packages.add(packageName(specifier));
        continue;
      }

      const target = resolveLocal(file, specifier);

      if (specifier.startsWith("@/") || !isFile(join(dirname(file), specifier))) {
        closure.notNodeResolvable.push(`${file} -> ${specifier}`);
      }

      if (target === null) closure.unresolved.push(`${file} -> ${specifier}`);
      else queue.push(target);
    }
  }

  return closure;
}

/**
 * The include globs are all directory copies, so a prefix test is enough:
 * an entry written as "./<dir>" followed by a recursive wildcard covers every
 * file under `<dir>/`. Anything else (a plain file such as "./NOTICE.md") is
 * matched literally.
 */
function coversPath(include: string, path: string): boolean {
  const directory = /^\.\/(.+)\/\*\*\/\*$/.exec(include)?.[1];

  return directory === undefined
    ? include === `./${path}`
    : path.startsWith(`${directory}/`);
}

describe("runtime image tracing", () => {
  const closure = walkClosure(ENTRY_SCRIPTS);

  it("walks a closure that actually reaches past the scripts", () => {
    // Guards the rest of the file against passing because the walk found
    // nothing: appearance.ts is the module whose absence broke the deploy.
    expect(closure.unresolved).toEqual([]);
    expect([...closure.files]).toContain("src/lib/settings/appearance.ts");
  });

  it("names every local import the way plain node resolves it", () => {
    // A bundler finds "./rest-preference"; Node finds only "./rest-preference.ts".
    // One such import in the schema's reach once stopped every script that
    // loads the schema from starting, the password reset among them.
    expect(closure.notNodeResolvable).toEqual([]);
  });

  it("includes every source file the scripts import in the runtime image", () => {
    const missing = [...closure.files]
      .filter((file) => !ENTRY_SCRIPTS.includes(file))
      .filter((file) => !HEALTH_INCLUDES.some((include) => coversPath(include, file)))
      .sort();

    expect(missing).toEqual([]);
  });

  it("includes the data files the catalog import reads by path", () => {
    for (const file of DATA_FILES) expect(isFile(file)).toBe(true);

    const missing = DATA_FILES.filter(
      (file) => !HEALTH_INCLUDES.some((include) => coversPath(include, file)),
    );

    expect(missing).toEqual([]);
  });

  it("walks the catalog import's own JSON imports", () => {
    expect([...closure.files]).toContain(
      "src/server/imports/opengym/data/builtin-duplicates.json",
    );
  });

  it("includes every package those files import, which bundling hides", () => {
    const missing = [...closure.packages]
      .filter((name) => !HEALTH_INCLUDES.includes(`./node_modules/${name}/**/*`))
      .sort();

    expect(missing).toEqual([]);
  });
});
