import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/**
 * Three projects (ARCHITECTURE.md "Testing strategy").
 *
 * `unit` and `dom` are pure and hermetic — together they are what `pnpm verify`
 * runs, so the gate never depends on a database being up. They are separate
 * projects only because they need different environments: `unit` is `node`, and
 * loading jsdom for every pure test would slow the gate for no benefit.
 * `integration` needs a real Postgres (docker-compose.dev.yml) and runs on
 * demand.
 */
const sharedResolve = {
  alias: {
    "@": fileURLToPath(new URL("./src", import.meta.url)),
    /**
     * `server-only` is a guard for the Next bundler: its client build throws on
     * import so a server module can never reach the browser. Vitest resolves
     * that client build and every server module would fail to load. Stubbing it
     * out restores the ability to unit-test server code; the real protection
     * still applies where it matters, in `next build`.
     */
    "server-only": fileURLToPath(
      new URL("./tests/stubs/server-only.ts", import.meta.url),
    ),
  },
};

export default defineConfig({
  resolve: sharedResolve,
  test: {
    // Root-only (a per-project value is ignored): "list" runs dom/setup.ts's
    // cleanup() before a file-level afterEach resets the sync engine; "stack"
    // runs it last. Unit and integration files never pair same-suite after-hooks.
    sequence: { hooks: "list" },
    projects: [
      {
        resolve: sharedResolve,
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/unit/**/*.test.ts"],
        },
      },
      {
        resolve: sharedResolve,
        test: {
          name: "dom",
          /**
           * Everything that needs a browser environment, React or not.
           *
           * Component tests for the pieces whose whole job is wiring — the
           * library table has to turn its own state into request params, and
           * FRONTEND_DATA_ARCHITECTURE.md §8 asks for a guard that a mocked
           * Route Handler receives them. A test of the mapping function alone
           * would stay green if the component stopped calling it.
           *
           * Also the offline queue, which is not React but is thoroughly a
           * browser: it needs IndexedDB, `window` and `document` to exist at
           * all. Hence `.test.ts` as well as `.test.tsx` — the project is
           * defined by its environment, not by whether JSX appears in the file.
           */
          environment: "jsdom",
          // Node 25 and later define their own `localStorage` global, which
          // stays undefined without a backing file and keeps jsdom's from
          // being installed. Turning Node's off lets jsdom's through; Node 24
          // accepts the flag and changes nothing.
          execArgv: ["--no-experimental-webstorage"],
          include: ["tests/dom/**/*.test.ts", "tests/dom/**/*.test.tsx"],
          setupFiles: ["tests/dom/setup.ts"],
        },
      },
      {
        resolve: sharedResolve,
        test: {
          name: "integration",
          environment: "node",
          include: ["tests/integration/**/*.test.ts"],
          // Must run before any server module is imported — env.ts validates
          // at module evaluation.
          setupFiles: ["tests/integration/setup.ts"],
          // Fails once, clearly, when the database is not up or not migrated.
          globalSetup: ["tests/integration/global-setup.ts"],
          // Integration tests share one database; parallel files would race on
          // the same tables.
          fileParallelism: false,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
