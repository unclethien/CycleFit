import { defineConfig, devices } from "@playwright/test";

/**
 * e2e configuration (ARCHITECTURE.md "Testing strategy").
 *
 * The journey list is PRODUCT_SPEC.md §27; Phase 1 covers the auth and PWA
 * shell journeys, later phases add logging and offline cold-start.
 *
 * Chromium only: the passkey journeys drive a CDP virtual authenticator, which
 * WebKit and Firefox do not expose. iOS Face ID is verified by hand on a real
 * device — no browser automation can stand in for that anyway.
 */

const PORT = Number(process.env.E2E_PORT ?? 3100);

/**
 * `localhost`, never `127.0.0.1`: a WebAuthn Relying Party ID must be a
 * registrable domain, and a bare IP literal is rejected outright
 * ("127.0.0.1 is an invalid domain"). `localhost` is the one host the spec
 * exempts from the secure-origin requirement, so it works over plain http.
 */
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  // Runs before the web server starts, so the first journey meets a known
  // state instead of whatever an earlier run left behind.
  globalSetup: "./e2e/support/reset-database.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Tests share one database and one instance; parallel workers would race on
  // the first-user bootstrap state.
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  timeout: 60_000,

  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  webServer: {
    // The real production artifact: the standalone server, serving a build
    // that actually contains a service worker. `next start` refuses to run
    // against `output: "standalone"`, and a dev server has no SW at all — the
    // PWA journeys would be meaningless against either.
    command: "pnpm start:standalone",
    url: `${baseURL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      APP_URL: baseURL,
      // Fixed, non-secret value: this instance is thrown away after the run.
      AUTH_SECRET: "e2e-only-secret-value-not-used-anywhere-else-0123456789",
      PASSKEY_RP_ID: "localhost",
      PASSKEY_RP_NAME: "CycleFit e2e",
      PASSKEY_ORIGIN: baseURL,
      DATABASE_URL:
        process.env.E2E_DATABASE_URL ??
        "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_e2e",
      ENABLE_AI: "false",
      // Pinned for the same reason as ENABLE_AI: webServer.env merges over the
      // ambient environment, so without this a shell that had sourced .env
      // would boot the test server against a real embedding endpoint.
      ENABLE_EMBEDDINGS: "false",
      DEFAULT_TIMEZONE: "America/Chicago",
      MEDIA_STORAGE_PATH: "/tmp/cyclefit-e2e-media",
      PORT: String(PORT),
    },
  },
});
