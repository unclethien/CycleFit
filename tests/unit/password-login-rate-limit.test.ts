import { afterEach, describe, expect, it } from "vitest";

import {
  checkRateLimit,
  clearFailures,
  failureDelayMs,
  LOGIN_FAILURE_POLICY,
  LOGIN_GLOBAL_RATE_LIMIT,
  peekRateLimit,
  recordFailure,
  resetRateLimits,
} from "@/server/http/rate-limit";

/**
 * The failed-sign-in policy.
 *
 * Its whole point is that it counts FAILURES: the login route reads the delay
 * before verifying and records only when verification failed. An
 * implementation that counted attempts instead would slow a person down with
 * their own successful sign-ins, which is the failure mode these cases pin
 * down.
 */

const KEY = "auth-login-user:thien:203.0.113.7";
const T0 = 1_700_000_000_000;

afterEach(() => {
  resetRateLimits();
});

function failTimes(key: string, times: number, at: number): void {
  for (let index = 0; index < times; index += 1) recordFailure(key, at);
}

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
    const peeked = peekRateLimit(KEY, LOGIN_GLOBAL_RATE_LIMIT);

    expect(peeked.ok).toBe(true);
    expect(peeked.remaining).toBe(LOGIN_GLOBAL_RATE_LIMIT.limit);
    expect(peeked.retryAfterSeconds).toBe(0);
  });
});

describe("the failed sign-in delay", () => {
  it("costs nothing for a key that never failed", () => {
    expect(failureDelayMs(KEY, T0)).toBe(0);
  });

  it("keeps the first failures free, so a typo is never punished", () => {
    failTimes(KEY, LOGIN_FAILURE_POLICY.freeFailures, T0);

    expect(failureDelayMs(KEY, T0)).toBe(0);
  });

  it("starts the wait on the failure after the free ones", () => {
    failTimes(KEY, LOGIN_FAILURE_POLICY.freeFailures + 1, T0);

    expect(failureDelayMs(KEY, T0)).toBe(LOGIN_FAILURE_POLICY.baseDelayMs);
  });

  it("doubles the wait with every further failure", () => {
    failTimes(KEY, LOGIN_FAILURE_POLICY.freeFailures + 3, T0);

    expect(failureDelayMs(KEY, T0)).toBe(LOGIN_FAILURE_POLICY.baseDelayMs * 4);
  });

  it("counts the wait down as time passes and lifts it", () => {
    failTimes(KEY, LOGIN_FAILURE_POLICY.freeFailures + 1, T0);

    expect(failureDelayMs(KEY, T0 + 2_000)).toBe(
      LOGIN_FAILURE_POLICY.baseDelayMs - 2_000,
    );
    expect(failureDelayMs(KEY, T0 + LOGIN_FAILURE_POLICY.baseDelayMs)).toBe(0);
  });

  it("never waits longer than the cap", () => {
    failTimes(KEY, 60, T0);

    expect(failureDelayMs(KEY, T0)).toBe(LOGIN_FAILURE_POLICY.maxDelayMs);
  });

  it("forgets a key after a quiet spell, so a lockout always lifts", () => {
    failTimes(KEY, 60, T0);

    expect(failureDelayMs(KEY, T0 + LOGIN_FAILURE_POLICY.forgetAfterMs)).toBe(0);

    // The next failure starts from one, not from the old count.
    recordFailure(KEY, T0 + LOGIN_FAILURE_POLICY.forgetAfterMs + 1);
    expect(failureDelayMs(KEY, T0 + LOGIN_FAILURE_POLICY.forgetAfterMs + 1)).toBe(0);
  });

  it("clears on success", () => {
    failTimes(KEY, 20, T0);
    expect(failureDelayMs(KEY, T0)).toBeGreaterThan(0);

    clearFailures(KEY);

    expect(failureDelayMs(KEY, T0)).toBe(0);
  });

  it("keys names and clients separately, so one locked pair is not an outage", () => {
    failTimes(KEY, 20, T0);

    expect(failureDelayMs(KEY, T0)).toBeGreaterThan(0);
    // The same name from the owner's own network is untouched.
    expect(failureDelayMs("auth-login-user:thien:198.51.100.2", T0)).toBe(0);
    expect(failureDelayMs("auth-login-user:someone-else:203.0.113.7", T0)).toBe(0);
  });
});

describe("the global login window", () => {
  it("is far above what one person produces and finite for a flood", () => {
    expect(LOGIN_GLOBAL_RATE_LIMIT.limit).toBeGreaterThanOrEqual(100);

    for (let attempt = 0; attempt < LOGIN_GLOBAL_RATE_LIMIT.limit; attempt += 1) {
      expect(checkRateLimit("auth-login-global", LOGIN_GLOBAL_RATE_LIMIT).ok).toBe(
        true,
      );
    }

    // A flood of random usernames from many addresses still ends here.
    expect(checkRateLimit("auth-login-global", LOGIN_GLOBAL_RATE_LIMIT).ok).toBe(false);
  });
});
