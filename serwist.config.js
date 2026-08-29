// @ts-check
import { spawnSync } from "node:child_process";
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

export default serwist({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",

  /**
   * The shell routes are listed explicitly rather than left to
   * `precachePrerendered`, so their revision is the deploy's SHA and every
   * deploy invalidates them atomically. PWA.md §2 is explicit that per-asset
   * content hashing alone is not enough for the top-level shell entry.
   *
   * `/today` and `/workout` are the offline cold-start targets
   * (FRONTEND_DATA_ARCHITECTURE.md §1): force-quit → airplane mode → cold open
   * has to render both from these cached shells. The logger carries no session
   * id in its path precisely so it has a URL to list here — a dynamic route is
   * server-rendered on demand and cannot be precached (PWA.md §2).
   *
   * `/~offline` is the fallback document for every other navigation.
   */
  precachePrerendered: false,
  additionalPrecacheEntries: [
    { url: "/today", revision },
    { url: "/workout", revision },
    { url: "/~offline", revision },
  ],
});
