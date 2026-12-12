import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Environment validation.
 *
 * `src/server/env.ts` validates at module evaluation, so each case has to
 * re-import it with a fresh module registry — hence `vi.resetModules()` and the
 * dynamic imports.
 */

const VALID_ENV = {
  APP_URL: "https://cyclefit.example.com",
  AUTH_SECRET: "a".repeat(44),
  PASSKEY_RP_ID: "cyclefit.example.com",
  PASSKEY_RP_NAME: "CycleFit",
  PASSKEY_ORIGIN: "https://cyclefit.example.com",
  DATABASE_URL: "postgres://cyclefit:pw@postgres:5432/cyclefit",
  ENABLE_AI: "false",
} as const;

const originalEnv = process.env;

beforeEach(() => {
  vi.resetModules();
  // A bare object, not a copy of process.env: the real one carries NEXT_PHASE
  // and other host variables that would change what is being tested.
  process.env = { NODE_ENV: "test" } as NodeJS.ProcessEnv;
});

afterEach(() => {
  process.env = originalEnv;
});

function setEnv(values: Record<string, string>): void {
  Object.assign(process.env, values);
}

describe("env validation", () => {
  it("accepts a complete AI-disabled configuration", async () => {
    setEnv({ ...VALID_ENV });

    const { env } = await import("@/server/env");

    expect(env.APP_URL).toBe("https://cyclefit.example.com");
    expect(env.ENABLE_AI).toBe(false);
    expect(env.DEFAULT_TIMEZONE).toBe("America/Chicago");
  });

  /**
   * Regression: docker-compose writes `${VAR:-}` as an empty string, so every
   * unset optional arrives as `""`. This exact case broke the first compose
   * boot — the app refused to start with ENABLE_AI=false because
   * AI_GATEWAY_BASE_URL was "" and therefore "not a URL".
   */
  it("treats empty optional variables as unset, the way compose passes them", async () => {
    setEnv({
      ...VALID_ENV,
      AI_GATEWAY_BASE_URL: "",
      AI_GATEWAY_API_KEY: "",
      AI_PLANNER_MODEL: "",
      AI_VIDEO_MODEL: "",
      AI_FAST_MODEL: "",
      AI_EMBEDDING_MODEL: "",
    });

    const { env } = await import("@/server/env");

    expect(env.ENABLE_AI).toBe(false);
    expect(env.AI_GATEWAY_BASE_URL).toBeUndefined();
  });

  it("defaults an empty embedding timeout the way compose passes it", async () => {
    setEnv({ ...VALID_ENV, AI_EMBEDDING_TIMEOUT_MS: "" });

    const { env } = await import("@/server/env");

    expect(env.AI_EMBEDDING_TIMEOUT_MS).toBe(30_000);
  });

  it("accepts a bounded embedding timeout override", async () => {
    setEnv({ ...VALID_ENV, AI_EMBEDDING_TIMEOUT_MS: "4500" });

    const { env } = await import("@/server/env");

    expect(env.AI_EMBEDDING_TIMEOUT_MS).toBe(4_500);
  });

  it.each([
    ["below the lower bound", "99"],
    ["above the upper bound", "300001"],
    ["not a whole number", "100.5"],
    ["not numeric", "soon"],
  ])("rejects an embedding timeout %s", async (_label, timeout) => {
    setEnv({ ...VALID_ENV, AI_EMBEDDING_TIMEOUT_MS: timeout });

    await expect(import("@/server/env")).rejects.toThrow(/AI_EMBEDDING_TIMEOUT_MS/);
  });

  it("leaves the coach input budget unset unless an operator sets it", async () => {
    setEnv({ ...VALID_ENV, COACH_INPUT_TOKEN_BUDGET: "" });

    const { env } = await import("@/server/env");

    expect(env.COACH_INPUT_TOKEN_BUDGET).toBeUndefined();
  });

  it("accepts a bounded coach input budget override", async () => {
    setEnv({ ...VALID_ENV, COACH_INPUT_TOKEN_BUDGET: "30000" });

    const { env } = await import("@/server/env");

    expect(env.COACH_INPUT_TOKEN_BUDGET).toBe(30_000);
  });

  it.each([
    ["too small to hold the fixed part of the prompt", "2000"],
    ["beyond any window the fast role has", "500000"],
    ["not a whole number", "30000.5"],
    ["not numeric", "plenty"],
  ])("rejects a coach input budget that is %s", async (_label, budget) => {
    setEnv({ ...VALID_ENV, COACH_INPUT_TOKEN_BUDGET: budget });

    await expect(import("@/server/env")).rejects.toThrow(/COACH_INPUT_TOKEN_BUDGET/);
  });

  it("leaves the setup token unset unless an operator sets one", async () => {
    setEnv({ ...VALID_ENV, SETUP_TOKEN: "" });

    const { env } = await import("@/server/env");

    expect(env.SETUP_TOKEN).toBeUndefined();
  });

  it("accepts a setup token of sensible length", async () => {
    setEnv({ ...VALID_ENV, SETUP_TOKEN: "s".repeat(48) });

    const { env } = await import("@/server/env");

    expect(env.SETUP_TOKEN).toBe("s".repeat(48));
  });

  it.each([
    ["too short to resist guessing", "short"],
    ["longer than the invite field can carry", "x".repeat(201)],
  ])("rejects a setup token that is %s", async (_label, token) => {
    setEnv({ ...VALID_ENV, SETUP_TOKEN: token });

    await expect(import("@/server/env")).rejects.toThrow(/SETUP_TOKEN/);
  });

  it("leaves the scheduler secret unset unless an operator sets one", async () => {
    setEnv({ ...VALID_ENV, CRON_SECRET: "" });

    const { env } = await import("@/server/env");

    expect(env.CRON_SECRET).toBeUndefined();
  });

  it("accepts a scheduler secret of 32 characters or more", async () => {
    setEnv({ ...VALID_ENV, CRON_SECRET: "c".repeat(32) });

    const { env } = await import("@/server/env");

    expect(env.CRON_SECRET).toBe("c".repeat(32));
  });

  it("rejects a scheduler secret shorter than 32 characters", async () => {
    setEnv({ ...VALID_ENV, CRON_SECRET: "c".repeat(31) });

    await expect(import("@/server/env")).rejects.toThrow(/CRON_SECRET/);
  });

  it("requires the AI settings when ENABLE_AI is true", async () => {
    setEnv({ ...VALID_ENV, ENABLE_AI: "true" });

    await expect(import("@/server/env")).rejects.toThrow(
      /AI_GATEWAY_BASE_URL is required when ENABLE_AI=true/,
    );
  });

  it("accepts ENABLE_AI=true once the AI settings are present", async () => {
    setEnv({
      ...VALID_ENV,
      ENABLE_AI: "true",
      AI_GATEWAY_BASE_URL: "https://omnirouter.example.com",
      AI_GATEWAY_API_KEY: "key",
      AI_PLANNER_MODEL: "planner",
      AI_VIDEO_MODEL: "video",
      AI_FAST_MODEL: "fast",
      AI_EMBEDDING_MODEL: "embedding",
    });

    const { env } = await import("@/server/env");
    expect(env.ENABLE_AI).toBe(true);
  });

  it("leaves push off, and asks for nothing, by default", async () => {
    setEnv({ ...VALID_ENV });

    const { env } = await import("@/server/env");

    expect(env.ENABLE_PUSH).toBe(false);
    expect(env.VAPID_PUBLIC_KEY).toBeUndefined();
  });

  it("treats an empty VAPID pair as unset, the way compose passes it", async () => {
    setEnv({
      ...VALID_ENV,
      VAPID_PUBLIC_KEY: "",
      VAPID_PRIVATE_KEY: "",
      VAPID_SUBJECT: "",
    });

    const { env } = await import("@/server/env");

    expect(env.ENABLE_PUSH).toBe(false);
    expect(env.VAPID_PRIVATE_KEY).toBeUndefined();
  });

  it("requires the VAPID settings when ENABLE_PUSH is true", async () => {
    setEnv({ ...VALID_ENV, ENABLE_PUSH: "true" });

    await expect(import("@/server/env")).rejects.toThrow(
      /VAPID_PUBLIC_KEY is required when ENABLE_PUSH=true/,
    );
  });

  it("accepts ENABLE_PUSH=true once the VAPID settings are present", async () => {
    setEnv({
      ...VALID_ENV,
      ENABLE_PUSH: "true",
      VAPID_PUBLIC_KEY: "public",
      VAPID_PRIVATE_KEY: "private",
      VAPID_SUBJECT: "mailto:ops@cyclefit.example.com",
    });

    const { env } = await import("@/server/env");

    expect(env.ENABLE_PUSH).toBe(true);
    expect(env.VAPID_SUBJECT).toBe("mailto:ops@cyclefit.example.com");
  });

  it("rejects a short AUTH_SECRET", async () => {
    setEnv({ ...VALID_ENV, AUTH_SECRET: "too-short" });

    await expect(import("@/server/env")).rejects.toThrow(/AUTH_SECRET/);
  });

  it("rejects a PASSKEY_RP_ID that includes a scheme or port", async () => {
    setEnv({ ...VALID_ENV, PASSKEY_RP_ID: "https://cyclefit.example.com:3000" });

    await expect(import("@/server/env")).rejects.toThrow(/PASSKEY_RP_ID/);
  });

  it("rejects an IP address as the relying party id", async () => {
    setEnv({
      ...VALID_ENV,
      APP_URL: "http://127.0.0.1:3000",
      PASSKEY_ORIGIN: "http://127.0.0.1:3000",
      PASSKEY_RP_ID: "127.0.0.1",
    });

    await expect(import("@/server/env")).rejects.toThrow(
      /PASSKEY_RP_ID must be a domain name, not an IP address/,
    );
  });

  it("rejects plain HTTP away from localhost", async () => {
    setEnv({
      ...VALID_ENV,
      APP_URL: "http://cyclefit.example.com",
      PASSKEY_ORIGIN: "http://cyclefit.example.com",
    });

    await expect(import("@/server/env")).rejects.toThrow(
      /must use HTTPS except on localhost/,
    );
  });

  it("rejects an origin carrying a path", async () => {
    setEnv({
      ...VALID_ENV,
      APP_URL: "https://cyclefit.example.com/app",
      PASSKEY_ORIGIN: "https://cyclefit.example.com/app",
    });

    await expect(import("@/server/env")).rejects.toThrow(/must be an origin only/);
  });

  it("requires the application and passkey origins to match", async () => {
    setEnv({
      ...VALID_ENV,
      PASSKEY_ORIGIN: "https://login.example.com",
      PASSKEY_RP_ID: "login.example.com",
    });

    await expect(import("@/server/env")).rejects.toThrow(
      /PASSKEY_ORIGIN must match APP_URL/,
    );
  });

  it("requires the relying party id to match the passkey hostname", async () => {
    setEnv({ ...VALID_ENV, PASSKEY_RP_ID: "example.com" });

    await expect(import("@/server/env")).rejects.toThrow(
      /PASSKEY_RP_ID must match the PASSKEY_ORIGIN hostname/,
    );
  });

  it("strips a trailing slash so WebAuthn origin comparison matches", async () => {
    // The origin check is an exact string match; a trailing slash would fail
    // every ceremony with an error that points nowhere useful.
    setEnv({
      ...VALID_ENV,
      PASSKEY_ORIGIN: "https://cyclefit.example.com/",
      APP_URL: "https://cyclefit.example.com/",
    });

    const { env } = await import("@/server/env");

    expect(env.PASSKEY_ORIGIN).toBe("https://cyclefit.example.com");
    expect(env.APP_URL).toBe("https://cyclefit.example.com");
  });

  it("reports a missing DATABASE_URL rather than starting", async () => {
    const { DATABASE_URL: _unused, ...rest } = VALID_ENV;
    setEnv({ ...rest });

    await expect(import("@/server/env")).rejects.toThrow(/DATABASE_URL/);
  });

  it("never echoes secret values in the error", async () => {
    setEnv({ ...VALID_ENV, AUTH_SECRET: "short-but-secret-value" });

    await expect(import("@/server/env")).rejects.toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining("short-but-secret-value") as string,
      }),
    );
  });

  it("marks a plain-http origin as insecure, so cookies are not sent Secure", async () => {
    setEnv({
      ...VALID_ENV,
      APP_URL: "http://localhost:3000",
      PASSKEY_ORIGIN: "http://localhost:3000",
      PASSKEY_RP_ID: "localhost",
    });

    const { isSecureOrigin } = await import("@/server/env");
    expect(isSecureOrigin).toBe(false);
  });

  /**
   * The hop count decides which `X-Forwarded-For` entry the rate limiter
   * trusts, so a wrong value is not a misconfiguration that shows up as an
   * error — it is a limiter that silently stops limiting.
   */
  it("defaults the trusted proxy hop count to the documented topology", async () => {
    setEnv({ ...VALID_ENV });

    const { env } = await import("@/server/env");

    expect(env.TRUSTED_PROXY_HOPS).toBe(1);
  });

  it("coerces the hop count from its string form and allows opting out", async () => {
    setEnv({ ...VALID_ENV, TRUSTED_PROXY_HOPS: "0" });

    const { env } = await import("@/server/env");

    expect(env.TRUSTED_PROXY_HOPS).toBe(0);
  });

  it("refuses a hop count that cannot mean anything", async () => {
    setEnv({ ...VALID_ENV, TRUSTED_PROXY_HOPS: "-1" });

    await expect(import("@/server/env")).rejects.toThrow();
  });

  it("refuses a non-numeric hop count rather than falling back to a default", async () => {
    // Coercion turns "many" into NaN; without the int check that would sail
    // through and produce an undefined array index at request time.
    setEnv({ ...VALID_ENV, TRUSTED_PROXY_HOPS: "many" });

    await expect(import("@/server/env")).rejects.toThrow();
  });

  /**
   * Any caller that reaches the app without going through Cloudflare can send
   * `CF-Connecting-IP`, so believing it has to be a deliberate choice.
   */
  it("does not trust the Cloudflare client header unless told to", async () => {
    setEnv({ ...VALID_ENV, TRUST_CF_CONNECTING_IP: "" });

    const { env } = await import("@/server/env");

    expect(env.TRUST_CF_CONNECTING_IP).toBe(false);
  });

  it("trusts the Cloudflare client header when it is switched on", async () => {
    setEnv({ ...VALID_ENV, TRUST_CF_CONNECTING_IP: "true" });

    const { env } = await import("@/server/env");

    expect(env.TRUST_CF_CONNECTING_IP).toBe(true);
  });

  it("refuses a Cloudflare trust value it cannot read as on or off", async () => {
    setEnv({ ...VALID_ENV, TRUST_CF_CONNECTING_IP: "sometimes" });

    await expect(import("@/server/env")).rejects.toThrow();
  });
});

describe("ALLOWED_ORIGINS", () => {
  it("defaults to no extra origins, also when compose passes it empty", async () => {
    setEnv({ ...VALID_ENV, ALLOWED_ORIGINS: "" });

    const { env } = await import("@/server/env");

    expect(env.ALLOWED_ORIGINS).toEqual([]);
  });

  it("is empty when the variable is absent", async () => {
    setEnv({ ...VALID_ENV });

    const { env } = await import("@/server/env");

    expect(env.ALLOWED_ORIGINS).toEqual([]);
  });

  it("reads a comma separated list, trimming blanks and trailing slashes", async () => {
    setEnv({
      ...VALID_ENV,
      ALLOWED_ORIGINS: " http://192.168.1.10:3000/ , https://app.example.com,, ",
    });

    const { env } = await import("@/server/env");

    expect(env.ALLOWED_ORIGINS).toEqual([
      "http://192.168.1.10:3000",
      "https://app.example.com",
    ]);
  });

  it.each([
    ["a path", "https://app.example.com/app"],
    ["a scheme that is not http or https", "ftp://app.example.com"],
    ["something that is not a URL", "app.example.com"],
    ["a good entry beside a bad one", "https://app.example.com,not-an-origin"],
    ["a query string", "https://app.example.com?x=1"],
  ])("refuses an entry with %s", async (_label, value) => {
    setEnv({ ...VALID_ENV, ALLOWED_ORIGINS: value });

    await expect(import("@/server/env")).rejects.toThrow(/ALLOWED_ORIGINS/);
  });
});

describe("the per-user model limits", () => {
  it("defaults to generous ceilings, also when compose passes them empty", async () => {
    setEnv({ ...VALID_ENV, AI_USER_HOURLY_LIMIT: "", AI_USER_DAILY_LIMIT: "" });

    const { env } = await import("@/server/env");

    expect(env.AI_USER_HOURLY_LIMIT).toBe(120);
    expect(env.AI_USER_DAILY_LIMIT).toBe(600);
  });

  it("coerces both from their string form", async () => {
    setEnv({ ...VALID_ENV, AI_USER_HOURLY_LIMIT: "30", AI_USER_DAILY_LIMIT: "200" });

    const { env } = await import("@/server/env");

    expect(env.AI_USER_HOURLY_LIMIT).toBe(30);
    expect(env.AI_USER_DAILY_LIMIT).toBe(200);
  });

  it.each([
    ["AI_USER_HOURLY_LIMIT", "0"],
    ["AI_USER_HOURLY_LIMIT", "-5"],
    ["AI_USER_HOURLY_LIMIT", "1.5"],
    ["AI_USER_HOURLY_LIMIT", "many"],
    ["AI_USER_HOURLY_LIMIT", "100001"],
    ["AI_USER_DAILY_LIMIT", "0"],
    ["AI_USER_DAILY_LIMIT", "2.5"],
    ["AI_USER_DAILY_LIMIT", "lots"],
    ["AI_USER_DAILY_LIMIT", "1000001"],
  ])("refuses %s=%s rather than falling back to a default", async (name, value) => {
    setEnv({ ...VALID_ENV, [name]: value });

    await expect(import("@/server/env")).rejects.toThrow(new RegExp(name));
  });

  it("accepts the largest value each allows", async () => {
    setEnv({
      ...VALID_ENV,
      AI_USER_HOURLY_LIMIT: "100000",
      AI_USER_DAILY_LIMIT: "1000000",
    });

    const { env } = await import("@/server/env");

    expect(env.AI_USER_HOURLY_LIMIT).toBe(100_000);
    expect(env.AI_USER_DAILY_LIMIT).toBe(1_000_000);
  });
});
