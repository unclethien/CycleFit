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
 * A second instance, with a model behind it.
 *
 * The coach journeys need a reply; the rest of the suite must keep proving that
 * the app works with no model at all, and `ENABLE_AI` is read once at boot. So
 * they are two servers rather than one, and the model is the stub on
 * MODEL_STUB_PORT — never a provider, in CI or out of it.
 */
const AI_PORT = Number(process.env.E2E_AI_PORT ?? 3101);
const STUB_PORT = Number(process.env.MODEL_STUB_PORT ?? 3199);

/**
 * `localhost`, never `127.0.0.1`: a WebAuthn Relying Party ID must be a
 * registrable domain, and a bare IP literal is rejected outright
 * ("127.0.0.1 is an invalid domain"). `localhost` is the one host the spec
 * exempts from the secure-origin requirement, so it works over plain http.
 */
const baseURL = `http://localhost:${PORT}`;
const aiBaseURL = `http://localhost:${AI_PORT}`;
const stubURL = `http://localhost:${STUB_PORT}`;

/** What both instances share; only the port and the AI wiring differ. */
const serverEnv = {
  // Fixed, non-secret value: this instance is thrown away after the run.
  AUTH_SECRET: "e2e-only-secret-value-not-used-anywhere-else-0123456789",
  PASSKEY_RP_ID: "localhost",
  PASSKEY_RP_NAME: "CycleFit e2e",
  DATABASE_URL:
    process.env.E2E_DATABASE_URL ??
    "postgres://cyclefit:cyclefit@localhost:5433/cyclefit_e2e",
  // Pinned for the same reason as ENABLE_AI: webServer.env merges over the
  // ambient environment, so without this a shell that had sourced .env
  // would boot the test server against a real embedding endpoint.
  ENABLE_EMBEDDINGS: "false",
  DEFAULT_TIMEZONE: "America/Chicago",
  MEDIA_STORAGE_PATH: "/tmp/cyclefit-e2e-media",
};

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
      testIgnore: /(coach-conversation|ai-next-cycle|inspiration-ai)\.spec\.ts/,
    },
    {
      // The journeys that need a model to exist at all, and only those:
      // everything else must keep running against a deployment with none.
      name: "chromium-ai",
      use: { ...devices["Desktop Chrome"], baseURL: aiBaseURL },
      testMatch: /(coach-conversation|ai-next-cycle|inspiration-ai)\.spec\.ts/,
    },
  ],

  webServer: [
    {
      // The real production artifact: the standalone server, serving a build
      // that actually contains a service worker. `next start` refuses to run
      // against `output: "standalone"`, and a dev server has no SW at all — the
      // PWA journeys would be meaningless against either.
      command: "pnpm start:standalone",
      url: `${baseURL}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...serverEnv,
        APP_URL: baseURL,
        PASSKEY_ORIGIN: baseURL,
        ENABLE_AI: "false",
        PORT: String(PORT),
      },
    },
    {
      command: "node e2e/support/model-stub.mjs",
      url: `${stubURL}/__health`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { MODEL_STUB_PORT: String(STUB_PORT) },
    },
    {
      // The same artifact again, with the stub as its model. The models are
      // named, not real: the gateway only needs a string to send.
      command: "pnpm start:standalone",
      url: `${aiBaseURL}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...serverEnv,
        APP_URL: aiBaseURL,
        PASSKEY_ORIGIN: aiBaseURL,
        ENABLE_AI: "true",
        AI_GATEWAY_BASE_URL: stubURL,
        AI_GATEWAY_API_KEY: "e2e-stub-key-not-a-credential",
        AI_PLANNER_MODEL: "stub/planner-model",
        AI_FAST_MODEL: "stub/coach-model",
        // The inspiration journey analyses an uploaded image through this
        // role, so the stub answers a media request under this name. Sampled
        // frames go out as image parts either way, which is why an image needs
        // no ffmpeg on the machine running the suite.
        AI_VIDEO_MODEL: "stub/video-model",
        // Named because boot validation demands the whole set with AI on:
        // embeddings stay off, so nothing asks this role for anything.
        AI_EMBEDDING_MODEL: "stub/embedding-model",
        PORT: String(AI_PORT),
      },
    },
  ],
});
