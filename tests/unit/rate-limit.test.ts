import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AUTH_RATE_LIMIT,
  checkQuota,
  checkRateLimit,
  clientKey,
  peekQuota,
  peekRateLimit,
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

describe("the bound on tracked keys", () => {
  const rule = { limit: 1, windowMs: 60_000 };
  const CAP = 10_000;

  function fill(count: number, prefix = "k"): void {
    for (let index = 0; index < count; index += 1) {
      checkRateLimit(`${prefix}${String(index)}`, rule);
    }
  }

  /** Whether the limiter still remembers a key: a spent window is blocked. */
  function remembers(key: string): boolean {
    return !peekRateLimit(key, rule).ok;
  }

  it("keeps every window while the map has room", () => {
    fill(CAP);

    expect(remembers("k0")).toBe(true);
    expect(remembers(`k${String(CAP - 1)}`)).toBe(true);
  });

  it("sheds the oldest-inserted windows first, not the ones that expire first", () => {
    // The first keys get the LONGEST window, so by expiry time they are the
    // latest to go; insertion order is what must decide.
    const long = { limit: 1, windowMs: 24 * 60 * 60_000 };
    for (let index = 0; index < 100; index += 1) {
      checkRateLimit(`long${String(index)}`, long);
    }
    fill(CAP - 100);

    checkRateLimit("one-more", rule);

    // The earliest inserted are gone even though they would have outlived the rest.
    expect(peekRateLimit("long0", long).ok).toBe(true);
    expect(peekRateLimit("long99", long).ok).toBe(true);
    // The most recent windows and the new key are kept.
    expect(remembers(`k${String(CAP - 101)}`)).toBe(true);
    expect(remembers("one-more")).toBe(true);
  });

  it("makes room by a batch, so the next inserts do not each pay for it", () => {
    fill(CAP);
    checkRateLimit("one-more", rule);

    // Well past the shed batch: still tracked.
    expect(remembers("k5000")).toBe(true);
    expect(remembers(`k${String(CAP - 1)}`)).toBe(true);

    // Further new keys fit in the room that was made, evicting nothing more.
    checkRateLimit("another", rule);
    expect(remembers("k5000")).toBe(true);
  });

  it("drops expired windows before it drops live ones", () => {
    vi.useFakeTimers();
    fill(5_000, "old");
    vi.advanceTimersByTime(rule.windowMs + 1);
    fill(CAP - 5_000, "live");

    checkRateLimit("one-more", rule);

    // The expired ones cleared the space, so no live window was shed.
    expect(remembers("live0")).toBe(true);
    expect(remembers(`live${String(CAP - 5_001)}`)).toBe(true);
  });

  it("does not sort the map when it sheds", () => {
    const sort = vi.spyOn(Array.prototype, "sort");
    fill(CAP);
    checkRateLimit("one-more", rule);

    expect(sort).not.toHaveBeenCalled();
    sort.mockRestore();
  });
});

describe("counters that are not keyed by a client address", () => {
  const CAP = 10_000;
  const rule = { limit: 1, windowMs: 60 * 60_000 };

  /** As many distinct client addresses as the address map holds, and one more. */
  function churnAddresses(): void {
    const perAddress = { limit: 1, windowMs: 60_000 };
    for (let index = 0; index <= CAP; index += 1) {
      checkRateLimit(
        `mutation:10.${String(index >> 8)}.${String(index & 0xff)}.1`,
        perAddress,
      );
    }
  }

  it("keeps a spent quota however many client addresses arrive after it", () => {
    expect(checkQuota("ai-quota:planner:user-a:hour", rule).ok).toBe(true);
    expect(checkQuota("auth-login-global", rule).ok).toBe(true);

    churnAddresses();

    expect(peekQuota("ai-quota:planner:user-a:hour", rule).ok).toBe(false);
    expect(peekQuota("auth-login-global", rule).ok).toBe(false);
  });

  it("is a store of its own, chosen by the function and not by the key", () => {
    expect(checkQuota("shared-text", rule).ok).toBe(true);

    // The same text in the address map is a different, untouched window.
    expect(peekRateLimit("shared-text", rule).ok).toBe(true);
    expect(checkRateLimit("shared-text", rule).ok).toBe(true);
    expect(peekQuota("shared-text", rule).ok).toBe(false);
  });

  it("is cleared by resetRateLimits along with the address map", () => {
    checkQuota("ai-quota:coach:user-a:day", rule);
    checkRateLimit("mutation:203.0.113.7", rule);

    resetRateLimits();

    expect(peekQuota("ai-quota:coach:user-a:day", rule).ok).toBe(true);
    expect(peekRateLimit("mutation:203.0.113.7", rule).ok).toBe(true);
  });

  it("is bounded too, shedding its oldest window when full", () => {
    for (let index = 0; index < CAP; index += 1) {
      checkQuota(`ai-quota:planner:user-${String(index)}:hour`, rule);
    }
    checkQuota("one-more", rule);

    expect(peekQuota("ai-quota:planner:user-0:hour", rule).ok).toBe(true);
    expect(peekQuota("one-more", rule).ok).toBe(false);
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

    expect(clientKey(spoofed, "auth", 1, false)).toBe("auth:198.51.100.4");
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
          false,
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

    expect(clientKey(request, "auth", 2, false)).toBe("auth:198.51.100.4");
  });

  it("trusts nothing when no proxy is configured in front", () => {
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.4" },
    });

    expect(clientKey(request, "auth", 0, false)).toBe("auth:unknown");
  });

  it("refuses a chain shorter than the configured hop count", () => {
    // Fewer hops than expected means the request did not arrive through the
    // proxy; reaching further left would read a caller-supplied value.
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "203.0.113.7" },
    });

    expect(clientKey(request, "auth", 2, false)).toBe("auth:unknown");
  });

  it("rejects a hop that is not an IP address", () => {
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "not-an-ip" },
    });

    expect(clientKey(request, "auth", 1, false)).toBe("auth:unknown");
  });

  it("accepts IPv6, which the validation must not quietly exclude", () => {
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "2001:db8::1" },
    });

    expect(clientKey(request, "auth", 1, false)).toBe("auth:2001:db8:0:0::/64");
  });

  it("falls back to x-real-ip, then to a constant", () => {
    const realIp = new Request("https://example.com", {
      headers: { "x-real-ip": "198.51.100.4" },
    });
    expect(clientKey(realIp, "auth", 1, false)).toBe("auth:198.51.100.4");

    const none = new Request("https://example.com");
    expect(clientKey(none, "auth", 1, false)).toBe("auth:unknown");
  });

  it("scopes keys so one endpoint's budget is not another's", () => {
    const request = new Request("https://example.com", {
      headers: { "x-real-ip": "198.51.100.4" },
    });

    expect(clientKey(request, "auth", 1, false)).not.toBe(
      clientKey(request, "mutation", 1, false),
    );
  });
});
