import type { NextConfig } from "next";

/**
 * Next config.
 *
 * Deliberately NOT wrapped in `@serwist/next`'s `withSerwist`: that injects a
 * webpack config, and Next 16 builds with Turbopack by default, which refuses
 * to run alongside one. The service worker is built instead by Serwist's
 * "configurator mode" — a separate `serwist build` step after `next build`
 * (see serwist.config.js and the `build` script). That path is
 * bundler-agnostic and, because it runs after prerendering, can precache
 * routes webpack-lifecycle integration could not see.
 */
const nextConfig: NextConfig = {
  // TRUENAS_DEPLOYMENT.md "Compose architecture": the Dockerfile ships the
  // traced standalone server rather than the full dependency tree.
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,

  /**
   * Migrations run in the deployed image via
   * `docker compose run --rm web pnpm db:migrate` (TRUENAS_DEPLOYMENT.md).
   *
   * Dependency tracing only follows what the request path imports, and nothing
   * in the request path imports the migrator or reads the SQL files — so
   * without this, `db:migrate` would fail inside the container with a module
   * resolution error, and only at deploy time.
   *
   * The whole of drizzle-orm is included rather than just the migrator's own
   * files: a partial copy loses the package's `exports` map, and Node then
   * fails the subpath import with ERR_UNSUPPORTED_DIR_IMPORT.
   */
  outputFileTracingIncludes: {
    // The settings screen reads the licence notice from disk at request time.
    "/settings": ["./NOTICE.md"],
    "/api/health": [
      "./drizzle/**/*",
      "./node_modules/drizzle-orm/**/*",
      // The exercise import runs the same way
      // (`docker compose run --rm web pnpm import:exercises <file>`), and its
      // modules are likewise invisible to tracing: no route imports the
      // workbook parser, the import pipeline, or SheetJS.
      "./node_modules/xlsx/**/*",
      // The schema modules are copied as raw source, so their own runtime
      // dependency has to come along too — tracing only bundled it into the
      // compiled route output, which these files do not go through.
      "./node_modules/uuidv7/**/*",
      "./src/server/db/schema/**/*",
      "./src/server/imports/**/*",
    ],
  },
};

export default nextConfig;
