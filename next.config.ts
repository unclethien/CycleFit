import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * The content security policy, in the form the installed Next guide documents
 * for an app without nonces.
 *
 * No nonce, on purpose. A nonce is minted per request, so every page would have
 * to be rendered per request — and `/today` and `/workout` are prerendered
 * shells that the service worker precaches so a cold start works with no
 * network. Next's own inline bootstrap scripts cannot be hashed ahead of time
 * either, so `'unsafe-inline'` stays on `script-src`; what the policy buys is
 * everything around it: no foreign script origin, no plugin, no foreign frame,
 * no foreign form target, no foreign connection.
 *
 * Every directive is same-origin because every resource the app loads is. The
 * typeface is self-hosted by next/font, exercise media is served by the app's
 * own routes, push goes through the browser rather than a page request, and the
 * YouTube buttons are plain links that open a new tab, not embeds. A new
 * external origin has to be added here deliberately.
 *
 * `'unsafe-eval'` is development only: React uses eval there to rebuild
 * server-side stacks in the browser, and production never needs it.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
  // The invite token travels in a query string; nothing cross-origin needs to
  // see where a visitor came from.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Superseded by `frame-ancestors` above; kept for browsers that predate it.
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
  // No `includeSubDomains` and no `preload`: this host may share a zone with
  // other sites, and a pin that reaches them is not this app's to set.
  { key: "Strict-Transport-Security", value: "max-age=15552000" },
];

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

  // The app never renders `next/image`: exercise media is served as-is by its
  // own private routes (re-encoding would flatten animations). `unoptimized`
  // makes the server answer `/_next/image` with a 404 before it parses a
  // request, so the optimizer — and the sharp decoder behind it — is not
  // reachable from outside.
  images: { unoptimized: true },

  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },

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
      // The migrator opens its own pool, so the driver belongs to the script's
      // closure as much as the ORM does. The image has it today only because a
      // compiled route happens to import it as an external — listing it stops
      // that from being a coincidence the next refactor can remove.
      "./node_modules/pg/**/*",
      // The exercise import runs the same way
      // (`docker compose run --rm web pnpm import:exercises <file>`), and its
      // modules are likewise invisible to tracing: no route imports the
      // workbook parser, the import pipeline, or SheetJS.
      "./node_modules/xlsx/**/*",
      // The schema modules are copied as raw source, so their own runtime
      // dependencies have to come along too — tracing only bundled them into
      // the compiled route output, which these files do not go through. zod is
      // here for exactly the reason uuidv7 is: the schema and the modules it
      // reaches evaluate zod at import time, so a missing package is not a
      // degraded feature but a script that cannot start.
      "./node_modules/uuidv7/**/*",
      "./node_modules/zod/**/*",
      // The break-glass password reset (`node scripts/set-password.ts`) hashes
      // with the same modules the app does, so they ship as raw source too.
      "./src/server/auth/**/*",
      "./src/server/db/schema/**/*",
      "./src/server/imports/**/*",
      // The nightly job runs the ledger sweep (`pnpm sweep:ledger`) inside the
      // container, and scripts/sweep-ledger.ts imports the sweep module from
      // here as raw source. Without it the sweep fails to start.
      "./src/server/workouts/**/*",
      // The records backfill (`pnpm db:backfill-records`) runs the app's own
      // record refresh. Single files, not their directories: the rest of
      // src/server/services and src/server/db is almost all request code behind
      // `server-only`, which a plain-node script could not load anyway, and
      // the tracing test names any new file the refresh starts to import.
      "./src/server/services/records.ts",
      "./src/server/db/bind-batches.ts",
      // The embeddings backfill (`pnpm backfill:embeddings`) calls the
      // embedding client directly; the rest of src/server/ai is the coach and
      // planner, which no script runs.
      "./src/server/ai/embeddings.ts",
      // Publishing reviewed training knowledge
      // (`pnpm knowledge:publish`) uses every module in this directory.
      "./src/server/knowledge/**/*",
      // The exercise media fetch (`pnpm media:fetch`) names each stored file's
      // content type with the same table the media route serves it by. Only
      // that module: the rest of src/server/media is request handling.
      "./src/server/media/serve.ts",
      // Whole directories, not the handful of files those trees reach
      // today. The schema's transitive imports change with every feature — a
      // column type borrowed from src/lib, a shared contract from src/domain —
      // and a hand-kept file list drifts silently: nothing in the repo fails,
      // and the gap only appears on the deploy box, as a module resolution
      // error the first time an operator runs the migrator or the importer.
      // That already happened once, for src/lib/settings/appearance.ts.
      // Copying both source trees whole costs a little image size and removes
      // the failure mode; tests/unit/runtime-image-tracing.test.ts keeps the
      // rest of this list honest.
      "./src/lib/**/*",
      "./src/domain/**/*",
    ],
  },
};

export default nextConfig;
