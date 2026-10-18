import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The "recently confirmed" cookie.
 *
 * A 75-day session proves little about who is at the keyboard, so adding a way
 * to sign in asks for a fresh confirmation. The proof is stateless: an HMAC of
 * the session it was earned in and its expiry. These cases hold it to being
 * bound to that session, bounded in time and unforgeable without the secret.
 */

const stubs = vi.hoisted(() => ({
  jar: new Map<string, string>(),
}));

vi.mock("@/server/env", () => ({
  env: {
    AUTH_SECRET: "a-secret-that-is-long-enough-for-the-test-suite-only",
    APP_URL: "https://cyclefit.example.com",
  },
  isSecureOrigin: true,
}));

vi.mock("@/server/db/client", () => ({ db: {} }));

vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = stubs.jar.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => {
        stubs.jar.set(name, value);
      },
      delete: (name: string) => {
        stubs.jar.delete(name);
      },
    }),
}));

const { hasRecentAuth, markRecentAuth, RECENT_AUTH_COOKIE_NAME } =
  await import("@/server/auth/session");

const SESSION_COOKIE = "cyclefit_session";

beforeEach(() => {
  stubs.jar.clear();
  vi.useRealTimers();
});

describe("hasRecentAuth", () => {
  it("is false for a session that never confirmed", async () => {
    stubs.jar.set(SESSION_COOKIE, "token-a");

    expect(await hasRecentAuth()).toBe(false);
  });

  it("is true right after a confirmation", async () => {
    stubs.jar.set(SESSION_COOKIE, "token-a");

    await markRecentAuth();

    expect(await hasRecentAuth()).toBe(true);
  });

  it("is false once the window has passed", async () => {
    vi.useFakeTimers();
    stubs.jar.set(SESSION_COOKIE, "token-a");
    await markRecentAuth();

    vi.advanceTimersByTime(10 * 60 * 1000 + 1_000);

    expect(await hasRecentAuth()).toBe(false);
  });

  it("does not carry over to another session", async () => {
    stubs.jar.set(SESSION_COOKIE, "token-a");
    await markRecentAuth();
    const proof = stubs.jar.get(RECENT_AUTH_COOKIE_NAME);

    // The same proof presented with a different session's cookie.
    stubs.jar.set(SESSION_COOKIE, "token-b");
    if (proof !== undefined) stubs.jar.set(RECENT_AUTH_COOKIE_NAME, proof);

    expect(await hasRecentAuth()).toBe(false);
  });

  it("refuses a proof whose expiry was pushed out", async () => {
    stubs.jar.set(SESSION_COOKIE, "token-a");
    await markRecentAuth();
    const [expires, signature] = (stubs.jar.get(RECENT_AUTH_COOKIE_NAME) ?? "").split(
      ".",
    );

    stubs.jar.set(
      RECENT_AUTH_COOKIE_NAME,
      `${String(Number(expires) + 86_400_000)}.${signature ?? ""}`,
    );

    expect(await hasRecentAuth()).toBe(false);
  });

  it("refuses malformed values without throwing", async () => {
    stubs.jar.set(SESSION_COOKIE, "token-a");

    for (const value of ["", "garbage", "123.", ".abc", "1.2.3", "NaN.deadbeef"]) {
      stubs.jar.set(RECENT_AUTH_COOKIE_NAME, value);
      expect(await hasRecentAuth()).toBe(false);
    }
  });

  it("needs a session at all", async () => {
    stubs.jar.set(SESSION_COOKIE, "token-a");
    await markRecentAuth();
    stubs.jar.delete(SESSION_COOKIE);

    expect(await hasRecentAuth()).toBe(false);
  });
});
