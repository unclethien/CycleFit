import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AUTH_RATE_LIMIT,
  checkRateLimit,
  clientKey,
  resetRateLimits,
} from "@/server/http/rate-limit";

/**
 * The limiter is the public-exposure defence (ARCHITECTURE.md "Auth"), so its
 * two failure modes are worth pinning: letting a flood through, and locking a
 * legitimate user out permanently because the window never resets.
 */

afterEach(() => {
  resetRateLimits();
  vi.useRealTimers();
});

describe("checkRateLimit", () => {
  it("allows exactly `limit` requests inside one window", () => {
    const rule = { limit: 3, windowMs: 60_000 };

    expect(checkRateLimit("k", rule).ok).toBe(true);
    expect(checkRateLimit("k", rule).ok).toBe(true);
    expect(checkRateLimit("k", rule).ok).toBe(true);
    expect(checkRateLimit("k", rule).ok).toBe(false);
  });

  it("reports a retry-after the caller can act on when blocked", () => {
    const rule = { limit: 1, windowMs: 60_000 };
    checkRateLimit("k", rule);

    const blocked = checkRateLimit("k", rule);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("keys are independent — one caller cannot exhaust another's budget", () => {
    const rule = { limit: 1, windowMs: 60_000 };

    expect(checkRateLimit("a", rule).ok).toBe(true);
    expect(checkRateLimit("a", rule).ok).toBe(false);
    expect(checkRateLimit("b", rule).ok).toBe(true);
  });

  it("resets once the window elapses", () => {
    vi.useFakeTimers();
    const rule = { limit: 1, windowMs: 1_000 };

    expect(checkRateLimit("k", rule).ok).toBe(true);
    expect(checkRateLimit("k", rule).ok).toBe(false);

    vi.advanceTimersByTime(1_001);
    expect(checkRateLimit("k", rule).ok).toBe(true);
  });

  it("keeps the auth rule tight enough to matter", () => {
    // A regression that loosened this to, say, 10k/min would silently remove
    // the credential-stuffing defence without failing anything else.
    expect(AUTH_RATE_LIMIT.limit).toBeLessThanOrEqual(30);
    expect(AUTH_RATE_LIMIT.windowMs).toBeLessThanOrEqual(60_000);
  });
});

describe("clientKey", () => {
  it("prefers the first x-forwarded-for hop, since a proxy sits in front", () => {
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" },
    });

    expect(clientKey(request, "auth")).toBe("auth:203.0.113.7");
  });

  it("falls back to x-real-ip, then to a constant", () => {
    const realIp = new Request("https://example.com", {
      headers: { "x-real-ip": "198.51.100.4" },
    });
    expect(clientKey(realIp, "auth")).toBe("auth:198.51.100.4");

    const none = new Request("https://example.com");
    expect(clientKey(none, "auth")).toBe("auth:unknown");
  });

  it("scopes keys so one endpoint's budget is not another's", () => {
    const request = new Request("https://example.com", {
      headers: { "x-real-ip": "198.51.100.4" },
    });

    expect(clientKey(request, "auth")).not.toBe(clientKey(request, "mutation"));
  });
});
