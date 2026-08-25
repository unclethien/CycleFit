import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/**
 * Two projects, run by separate scripts (ARCHITECTURE.md "Testing strategy").
 *
 * `unit` is pure and hermetic — it is what `pnpm verify` runs, so the gate
 * never depends on a database being up. `integration` needs a real Postgres
 * (docker-compose.dev.yml) and runs on demand.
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
    "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
  },
};

export default defineConfig({
  resolve: sharedResolve,
  test: {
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
