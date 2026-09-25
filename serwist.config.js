// @ts-check
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { serwist } from "@serwist/next/config";

/**
 * Service worker build (Serwist configurator mode).
 *
 * Runs as its own step after `next build` (see the `build` script), which is
 * what lets the SW build work under Turbopack — the webpack-plugin integration
 * cannot.
 *
 * PWA.md §2: the app shell must carry an explicit revision tied to the deploy,
 * or a stale SW-cached shell can survive a redeploy. GIT_SHA is supplied by the
 * Docker build; a local build falls back to asking git directly, and finally to
 * a random value so a build from a tarball with no .git still produces a
 * unique — if not reproducible — revision rather than a constant one.
 */
function deployRevision() {
  const fromEnv = process.env.GIT_SHA?.trim();
  if (fromEnv) return fromEnv;

  const git = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf-8" });
  const sha = git.status === 0 ? git.stdout.trim() : "";
  return sha || crypto.randomUUID();
}

const revision = deployRevision();

/**
 * The documents the app shell consists of (PWA.md §2).
 *
 * `/today` and `/workout` are the offline cold-start targets
 * (FRONTEND_DATA_ARCHITECTURE.md §1): force-quit → airplane mode → cold open
 * has to render both from these cached shells. The logger carries no session id
 * in its path precisely so it has a URL to list here — a dynamic route is
 * server-rendered on demand and cannot be precached. `/~offline` is the
 * fallback document for every other navigation.
 */
const SHELL_ROUTES = ["/today", "/workout", "/~offline"];

/**
 * Where `next build` leaves the prerendered document for a shell route.
 *
 * Resolved from this file rather than the process cwd so the SW build does not
 * depend on where it was started from.
 *
 * @param {string} url
 * @returns {string}
 */
function shellDocumentPath(url) {
  return join(import.meta.dirname, ".next", "server", "app", `${url.slice(1)}.html`);
}

/**
 * The byte length Serwist should report for a shell entry.
 *
 * Returns `{ size, warning }`; `warning` is a string when the document could
 * not be measured, so the caller can surface it through the transform's
 * `warnings` and the build prints it instead of silently precaching a zero.
 *
 * @param {string} url
 * @returns {{ size: number, warning?: string }}
 */
function shellDocumentSize(url) {
  const path = shellDocumentPath(url);
  try {
    return { size: statSync(path).size };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      size: 0,
      warning: `Shell route ${url}: could not measure ${path} (${reason}); precaching it with size 0.`,
    };
  }
}

/**
 * The interface font's files, which the shell documents reference through the
 * stylesheet.
 *
 * `next/font` emits them under `/_next/static/media`, which the manifest Next
 * hands over does not include, and without them an offline cold start draws
 * the shell in the fallback face. Their names are content hashes, so the URL
 * is the revision. A build with no media directory precaches no fonts.
 *
 * @returns {{ url: string, revision: null, size: number }[]}
 */
function fontEntries() {
  const dir = join(import.meta.dirname, ".next", "static", "media");
  /** @type {string[]} */
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".woff2"))
    .sort()
    .map((name) => ({
      url: `/_next/static/media/${name}`,
      revision: null,
      size: statSync(join(dir, name)).size,
    }));
}

export default serwist({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",

  /**
   * The shell routes are added by the transform below rather than left to
   * `precachePrerendered`, so their revision is ours to set. PWA.md §2 is
   * explicit that per-asset content hashing alone is not enough for the
   * top-level shell entry.
   */
  precachePrerendered: false,

  /**
   * The shell's revision, bound to the assets the shell actually references.
   *
   * The deploy's SHA alone cannot distinguish two builds of the same commit. It
   * usually does not have to — but Next's emitted chunk names are a function of
   * the toolchain as well as the source, so the same commit can produce
   * `/today` HTML pointing at different `/_next/static` files. With a bare SHA
   * as the revision, Serwist sees an unchanged shell entry, keeps the cached
   * HTML, precaches the new chunks beside the old ones, and the offline cold
   * start loads a document whose chunks are gone.
   *
   * So the revision is `<sha>.<digest>`, where the digest covers every emitted
   * asset's URL and revision, sorted. Same commit, same assets → same shell
   * revision and no needless re-download. Same commit, different assets → a new
   * shell revision, so the HTML that references them is re-precached with them.
   * The SHA stays in front as the trace back to the deploy.
   *
   * The three entries are produced here rather than through
   * `additionalPrecacheEntries` so exactly one thing emits them; whether that
   * option's entries reach a transform is not something this config should have
   * to assume. Any shell URL already in the manifest is replaced rather than
   * duplicated — two entries for one URL with different revisions is a build
   * error inside Serwist.
   *
   * Every manifest entry must also carry a `size`, which Serwist uses for its
   * build summary and its file-size limit — never as part of the cache key, so
   * it does not affect revisioning. The shell routes are not in the manifest
   * Next hands over, so their size is read off the prerendered document Next
   * emitted for the route. An unmeasurable document precaches at size 0 and
   * reports a warning rather than failing the build.
   */
  manifestTransforms: [
    async (entries) => {
      const listed = new Set(entries.map((entry) => entry.url));
      const assets = [
        ...entries.filter((entry) => !SHELL_ROUTES.includes(entry.url)),
        ...fontEntries().filter((entry) => !listed.has(entry.url)),
      ];

      const digest = createHash("sha256")
        .update(
          assets
            .map((entry) => `${entry.url}|${entry.revision ?? ""}`)
            .sort()
            .join("\n"),
        )
        .digest("hex")
        .slice(0, 16);

      const shellRevision = `${revision}.${digest}`;

      /** @type {string[]} */
      const warnings = [];
      const shell = SHELL_ROUTES.map((url) => {
        const { size, warning } = shellDocumentSize(url);
        if (warning) warnings.push(warning);
        return { url, revision: shellRevision, size };
      });

      return { manifest: [...assets, ...shell], warnings };
    },
  ],
});
