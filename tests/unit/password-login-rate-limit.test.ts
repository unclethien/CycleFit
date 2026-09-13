import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkRateLimit,
  PASSWORD_LOGIN_RATE_LIMIT,
  peekRateLimit,
  resetRateLimits,
} from "@/server/http/rate-limit";

/**
 * The per-username failure limit.
 *
 * Its whole point is that it counts FAILURES: the login route peeks before
 * verifying and records only when verification failed. An implementation that
 * counted attempts instead would lock a person out with their own successful
 * sign-ins, which is the failure mode these cases pin down.
 */

const KEY = "auth-login-user:thien";

afterEach(() => {
  resetRateLimits();
  vi.useRealTimers();
});

describe("peekRateLimit", () => {
  it("never spends budget, however often it is called", () => {
    const rule = { limit: 2, windowMs: 60_000 };

    for (let index = 0; index < 50; index += 1) {
      expect(peekRateLimit(KEY, rule).ok).toBe(true);
    }

    // The window is still untouched, so two real attempts remain.
    expect(checkRateLimit(KEY, rule).ok).toBe(true);
    expect(checkRateLimit(KEY, rule).ok).toBe(true);
    expect(peekRateLimit(KEY, rule).ok).toBe(false);
  });

  it("reports a fresh key as open with the full budget", () => {
    const peeked = peekRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT);

    expect(peeked.ok).toBe(true);
    expect(peeked.remaining).toBe(PASSWORD_LOGIN_RATE_LIMIT.limit);
    expect(peeked.retryAfterSeconds).toBe(0);
  });
});

describe("the per-username login window", () => {
  it("locks the name on the attempt after ten recorded failures", () => {
    for (let attempt = 1; attempt <= PASSWORD_LOGIN_RATE_LIMIT.limit; attempt += 1) {
      // Each attempt peeks first, as the route does, and is allowed through.
      expect(peekRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT).ok).toBe(true);
      checkRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT);
    }

    const locked = peekRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT);
    expect(locked.ok).toBe(false);
    expect(locked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("leaves a name signed in from many devices alone", () => {
    // Twenty successful sign-ins record nothing, so the eleventh one is not a
    // lockout of the person who knows the password.
    for (let index = 0; index < 20; index += 1) {
      expect(peekRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT).ok).toBe(true);
    }
  });

  it("keys names separately, so one locked name is not a global outage", () => {
    for (let attempt = 0; attempt < PASSWORD_LOGIN_RATE_LIMIT.limit; attempt += 1) {
      checkRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT);
    }

    expect(peekRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT).ok).toBe(false);
    expect(
      peekRateLimit("auth-login-user:someone-else", PASSWORD_LOGIN_RATE_LIMIT).ok,
    ).toBe(true);
  });

  it("reopens the name once the window elapses", () => {
    vi.useFakeTimers();

    for (let attempt = 0; attempt < PASSWORD_LOGIN_RATE_LIMIT.limit; attempt += 1) {
      checkRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT);
    }
    expect(peekRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT).ok).toBe(false);

    vi.advanceTimersByTime(PASSWORD_LOGIN_RATE_LIMIT.windowMs + 1);

    // A lockout that never lifted would need an operator to fix.
    expect(peekRateLimit(KEY, PASSWORD_LOGIN_RATE_LIMIT).ok).toBe(true);
  });
});

describe("the rule itself", () => {
  it("stays tight enough to stop guessing and loose enough for typos", () => {
    expect(PASSWORD_LOGIN_RATE_LIMIT.limit).toBe(10);
    expect(PASSWORD_LOGIN_RATE_LIMIT.windowMs).toBe(15 * 60_000);
  });
});
