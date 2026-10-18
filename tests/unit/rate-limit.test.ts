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
  /**
   * The header is the whole attack surface. An appending proxy puts the address
   * it saw at the END, after anything the caller sent, so the trustworthy hop is
   * counted from the right — a caller can prepend hops but cannot append them.
   */
  it("takes the hop the trusted proxy appended, not the one the caller sent", () => {
    const spoofed = new Request("https://example.com", {
      // "203.0.113.7" is attacker-supplied; the proxy appended the real address.
      headers: { "x-forwarded-for": "203.0.113.7, 198.51.100.4" },
    });

    expect(clientKey(spoofed, "auth", 1)).toBe("auth:198.51.100.4");
  });

  it("gives a spoofing caller no way to mint a fresh bucket", () => {
    const keys = new Set(
      ["1.1.1.1", "2.2.2.2", "3.3.3.3"].map((spoof) =>
        clientKey(
          new Request("https://example.com", {
            headers: { "x-forwarded-for": `${spoof}, 198.51.100.4` },
          }),
          "auth",
          1,
        ),
      ),
    );

    // Rotating the spoofed value used to produce a fresh window every request,
    // which is the same as having no limit at all.
    expect(keys.size).toBe(1);
  });

  it("counts hops from the right when two proxies append", () => {
    const request = new Request("https://example.com", {
      // client → outer proxy → inner proxy: the client sits two from the end.
      headers: { "x-forwarded-for": "203.0.113.7, 198.51.100.4, 10.0.0.1" },
    });

    expect(clientKey(request, "auth", 2)).toBe("auth:198.51.100.4");
  });

  it("trusts nothing when no proxy is configured in front", () => {
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.4" },
    });

    expect(clientKey(request, "auth", 0)).toBe("auth:unknown");
  });

  it("refuses a chain shorter than the configured hop count", () => {
    // Fewer hops than expected means the request did not arrive through the
    // proxy; reaching further left would read a caller-supplied value.
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "203.0.113.7" },
    });

    expect(clientKey(request, "auth", 2)).toBe("auth:unknown");
  });

  it("rejects a hop that is not an IP address", () => {
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "not-an-ip" },
    });

    expect(clientKey(request, "auth", 1)).toBe("auth:unknown");
  });

  it("accepts IPv6, which the validation must not quietly exclude", () => {
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "2001:db8::1" },
    });

    expect(clientKey(request, "auth", 1)).toBe("auth:2001:db8:0:0::/64");
  });

  it("falls back to x-real-ip, then to a constant", () => {
    const realIp = new Request("https://example.com", {
      headers: { "x-real-ip": "198.51.100.4" },
    });
    expect(clientKey(realIp, "auth", 1)).toBe("auth:198.51.100.4");

    const none = new Request("https://example.com");
    expect(clientKey(none, "auth", 1)).toBe("auth:unknown");
  });

  it("scopes keys so one endpoint's budget is not another's", () => {
    const request = new Request("https://example.com", {
      headers: { "x-real-ip": "198.51.100.4" },
    });

    expect(clientKey(request, "auth", 1)).not.toBe(clientKey(request, "mutation", 1));
  });
});
