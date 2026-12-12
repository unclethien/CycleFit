import { describe, expect, it } from "vitest";

import { addressBucket, clientKey, ruleForKey } from "@/server/http/rate-limit";

/**
 * An IPv6 subscriber owns at least a /64, so the bucket must be the prefix, not
 * the address: otherwise one machine mints a fresh bucket per request.
 */

describe("addressBucket", () => {
  it("leaves an IPv4 address as its own bucket", () => {
    expect(addressBucket("203.0.113.7")).toBe("203.0.113.7");
  });

  it("buckets an IPv6 address by its first 64 bits", () => {
    expect(addressBucket("2001:db8:aaaa:bbbb:1:2:3:4")).toBe("2001:db8:aaaa:bbbb::/64");
  });

  it("puts two addresses of one /64 in one bucket", () => {
    expect(addressBucket("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(
      addressBucket("2001:db8:1:2::1"),
    );
  });

  it("separates two different /64s", () => {
    expect(addressBucket("2001:db8:1:2::1")).not.toBe(addressBucket("2001:db8:1:3::1"));
  });

  it("reads compressed forms the same as written-out ones", () => {
    expect(addressBucket("2001:db8::1")).toBe(addressBucket("2001:0db8:0:0:0:0:0:1"));
    expect(addressBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(addressBucket("::1")).toBe("0:0:0:0::/64");
  });

  it("collapses an IPv4-mapped address to the IPv4 address", () => {
    expect(addressBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(addressBucket("::ffff:cb00:7107")).toBe("203.0.113.7");
  });

  it("returns something that is not an address unchanged", () => {
    expect(addressBucket("not-an-address")).toBe("not-an-address");
  });
});

describe("clientKey with IPv6 clients", () => {
  const request = (forwarded: string) =>
    new Request("http://localhost/api/x", {
      headers: { "x-forwarded-for": forwarded },
    });

  it("gives every address in one /64 the same key", () => {
    expect(clientKey(request("2001:db8:9:9::1"), "scope", 1, false)).toBe(
      clientKey(request("2001:db8:9:9:ffff::2"), "scope", 1, false),
    );
  });

  it("keeps IPv4 clients separate", () => {
    expect(clientKey(request("203.0.113.7"), "scope", 1, false)).not.toBe(
      clientKey(request("203.0.113.8"), "scope", 1, false),
    );
  });
});

describe("clientKey behind Cloudflare", () => {
  const request = (headers: Record<string, string>) =>
    new Request("http://localhost/api/x", { headers });

  /** `TRUST_CF_CONNECTING_IP`, as the callers pass it in. */
  const TRUSTED = true;
  const NOT_TRUSTED = false;

  it("prefers the address Cloudflare reports over the forwarded chain", () => {
    expect(
      clientKey(
        request({
          "cf-connecting-ip": "198.51.100.9",
          "x-forwarded-for": "203.0.113.50, 192.168.1.10",
        }),
        "scope",
        1,
        TRUSTED,
      ),
    ).toBe("scope:198.51.100.9");
  });

  it("uses it even when the forwarded chain is absent", () => {
    expect(
      clientKey(request({ "cf-connecting-ip": "198.51.100.9" }), "scope", 1, TRUSTED),
    ).toBe("scope:198.51.100.9");
  });

  it("buckets an IPv6 client by its /64", () => {
    expect(
      clientKey(
        request({ "cf-connecting-ip": "2001:db8:1:2:3:4:5:6" }),
        "scope",
        1,
        TRUSTED,
      ),
    ).toBe("scope:2001:db8:1:2::/64");
  });

  it("ignores a value that is not an address and falls back to the chain", () => {
    expect(
      clientKey(
        request({ "cf-connecting-ip": "not-an-ip", "x-forwarded-for": "203.0.113.50" }),
        "scope",
        1,
        TRUSTED,
      ),
    ).toBe("scope:203.0.113.50");
  });

  it("trusts no header at all when no proxy is configured", () => {
    expect(
      clientKey(
        request({
          "cf-connecting-ip": "198.51.100.9",
          "x-forwarded-for": "203.0.113.50",
        }),
        "scope",
        0,
        TRUSTED,
      ),
    ).toBe("scope:unknown");
  });

  it("ignores the header unless trusting it is configured", () => {
    expect(
      clientKey(
        request({
          "cf-connecting-ip": "198.51.100.9",
          "x-forwarded-for": "203.0.113.50, 192.168.1.10",
        }),
        "scope",
        1,
        NOT_TRUSTED,
      ),
    ).toBe("scope:192.168.1.10");
  });

  it("gives a forged header no fresh bucket when it is not trusted", () => {
    const keys = new Set(
      ["1.1.1.1", "2.2.2.2", "2001:db8:dead::1"].map((forged) =>
        clientKey(
          request({ "cf-connecting-ip": forged, "x-forwarded-for": "198.51.100.4" }),
          "scope",
          1,
          NOT_TRUSTED,
        ),
      ),
    );

    expect([...keys]).toEqual(["scope:198.51.100.4"]);
  });

  it("does change the bucket per header value when it is trusted", () => {
    const keys = new Set(
      ["1.1.1.1", "2.2.2.2", "2001:db8:dead::1"].map((reported) =>
        clientKey(
          request({ "cf-connecting-ip": reported, "x-forwarded-for": "198.51.100.4" }),
          "scope",
          1,
          TRUSTED,
        ),
      ),
    );

    expect(keys.size).toBe(3);
  });

  it("falls back to X-Real-IP, then to the shared bucket, when not trusted", () => {
    expect(
      clientKey(
        request({ "cf-connecting-ip": "198.51.100.9", "x-real-ip": "203.0.113.60" }),
        "scope",
        1,
        NOT_TRUSTED,
      ),
    ).toBe("scope:203.0.113.60");

    expect(
      clientKey(
        request({ "cf-connecting-ip": "198.51.100.9" }),
        "scope",
        1,
        NOT_TRUSTED,
      ),
    ).toBe("scope:unknown");
  });
});

describe("ruleForKey", () => {
  const rule = { limit: 20, windowMs: 60_000 };

  it("leaves an identified client's rule alone", () => {
    expect(ruleForKey("scope:203.0.113.7", rule)).toBe(rule);
  });

  it("gives callers with no usable address a larger shared budget", () => {
    // Everyone whose address is missing shares one bucket, and the one real
    // user must not be locked out by a header that went missing on the path.
    const widened = ruleForKey("scope:unknown", rule);

    expect(widened.limit).toBeGreaterThan(rule.limit);
    expect(widened.windowMs).toBe(rule.windowMs);
  });
});
