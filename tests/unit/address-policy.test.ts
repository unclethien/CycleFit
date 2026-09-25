import { describe, expect, it } from "vitest";

import {
  checkAnswers,
  isPrivateAddress,
  parsePublicHttpUrl,
} from "@/server/media/resolvers/public-url";

/**
 * The address policy on its own: which resolved addresses this server will
 * open a connection to.
 *
 * The rule is an allowlist in IPv6 (global unicast `2000::/3` only, minus the
 * special-use blocks inside it) and a denylist in IPv4, judged by Node's own
 * parser so the check and the socket can never read one string two ways.
 * Anything the parser does not accept is refused, which is why the legacy and
 * garbage rows below matter as much as the ranges: the old classifier called
 * an address it could not parse "public".
 *
 * Every range is tested at its first and last address and one step outside on
 * each side, and every IPv6 wrapping of a forbidden IPv4 target is refused
 * without being unwrapped.
 */

const refused = (address: string) => expect(isPrivateAddress(address)).toBe(true);
const allowed = (address: string) => expect(isPrivateAddress(address)).toBe(false);

describe("IPv4 ranges", () => {
  it.each([
    // [first, last, just below, just above]; a null side is itself refused.
    ["0.0.0.0", "0.255.255.255", null, "1.0.0.0"],
    ["10.0.0.0", "10.255.255.255", "9.255.255.255", "11.0.0.0"],
    ["100.64.0.0", "100.127.255.255", "100.63.255.255", "100.128.0.0"],
    ["127.0.0.0", "127.255.255.255", "126.255.255.255", "128.0.0.0"],
    ["169.254.0.0", "169.254.255.255", "169.253.255.255", "169.255.0.0"],
    ["172.16.0.0", "172.31.255.255", "172.15.255.255", "172.32.0.0"],
    ["192.0.0.0", "192.0.0.255", "191.255.255.255", null],
    ["192.0.2.0", "192.0.2.255", "192.0.1.255", "192.0.3.0"],
    ["192.88.99.0", "192.88.99.255", "192.88.98.255", "192.88.100.0"],
    ["192.168.0.0", "192.168.255.255", "192.167.255.255", "192.169.0.0"],
    ["198.18.0.0", "198.19.255.255", "198.17.255.255", "198.20.0.0"],
    ["198.51.100.0", "198.51.100.255", "198.51.99.255", "198.51.101.0"],
    ["203.0.113.0", "203.0.113.255", "203.0.112.255", "203.0.114.0"],
    ["224.0.0.0", "239.255.255.255", "223.255.255.255", null],
    // 240/4 ends at the limited broadcast address.
    ["240.0.0.0", "255.255.255.255", null, null],
  ])("refuses %s through %s and allows either side", (first, last, below, above) => {
    refused(first);
    refused(last);
    if (below !== null) allowed(below);
    if (above !== null) allowed(above);
  });

  it("allows 192.0.1/24, the ordinary block between two refused ones", () => {
    allowed("192.0.1.0");
    allowed("192.0.1.255");
  });
});

describe("IPv6 ranges", () => {
  it("allows global unicast 2000::/3 from its first address", () => {
    allowed("2000::");
    allowed("3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff");
  });

  it("refuses everything outside 2000::/3", () => {
    refused("1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff");
    refused("4000::");
    refused("::");
    refused("::1");
    refused("100::1");
    refused("fc00::");
    refused("fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff");
    refused("fe80::1");
    refused("febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff");
    refused("fec0::1");
    refused("ff02::1");
    refused("ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff");
  });

  it.each([
    // [first, last, just below, just above]; a null side is itself refused.
    [
      "2001::",
      "2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff",
      "2000:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
      "2001:200::",
    ],
    [
      "2001:db8::",
      "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff",
      "2001:db7:ffff:ffff:ffff:ffff:ffff:ffff",
      "2001:db9::",
    ],
    [
      "2002::",
      "2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
      "2001:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
      "2003::",
    ],
    [
      "3fff::",
      "3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff",
      "3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
      "3fff:1000::",
    ],
    // Outside 2000::/3 as well, so both neighbours are refused too.
    ["5f00::", "5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff", null, null],
  ])("refuses %s through %s and allows either side", (first, last, below, above) => {
    refused(first);
    refused(last);
    if (below !== null) allowed(below);
    if (above !== null) allowed(above);
  });
});

describe("IPv6 wrappings of an IPv4 address", () => {
  it.each([
    // 127.0.0.1
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:7f00:1",
    "::7f00:1",
    "::127.0.0.1",
    "64:ff9b::7f00:1",
    "64:ff9b::127.0.0.1",
    "64:ff9b:1::7f00:1",
    "2002:7f00:1::",
    // 10.0.0.1
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "::a00:1",
    "64:ff9b::a00:1",
    "64:ff9b:1:ffff:ffff:ffff:ffff:ffff",
    "2002:a00:1::1",
    // 169.254.169.254, the cloud metadata address
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "::a9fe:a9fe",
    "64:ff9b::a9fe:a9fe",
    "2002:a9fe:a9fe::",
    // Teredo: server 65.54.227.120, client 127.0.0.1 stored inverted.
    "2001:0:4136:e378:8000:63bf:80ff:fffe",
  ])("refuses %s", (address) => {
    refused(address);
  });

  it("refuses a mapped public address too: the class is refused, never unwrapped", () => {
    refused("::ffff:8.8.8.8");
    refused("::ffff:808:808");
    refused("64:ff9b::808:808");
  });
});

describe("what the parser does not accept", () => {
  it.each([
    "127.1",
    "0x7f.1",
    "0x7f.0.0.1",
    "0177.0.0.1",
    "0x7f000001",
    "2130706433",
    "127.000.000.001",
    "01.2.3.4",
    "1.2.3.256",
    "::ffff:127.1",
  ])("refuses the legacy form %s", (address) => {
    refused(address);
  });

  it.each(["fe80::1%lo0", "2606:4700:4700::1111%eth0", "fe80::1%25en0"])(
    "refuses %s, which carries a zone",
    (address) => {
      refused(address);
    },
  );

  it.each(["", " ", " 8.8.8.8", "8.8.8.8 ", "[::1]", "[2606:4700:4700::1111]"])(
    "refuses %j",
    (address) => {
      refused(address);
    },
  );

  it.each(["garbage", "example.com", "8.8.8.8:53", "8.8.8.8/32", "localhost"])(
    "refuses %s",
    (address) => {
      refused(address);
    },
  );
});

describe("public addresses", () => {
  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
    "2a00:1450:4001:80b::200e",
  ])("allows %s", (address) => {
    allowed(address);
  });
});

describe("checkAnswers", () => {
  it("allows a set of public answers in both families", () => {
    const result = checkAnswers([
      { address: "8.8.8.8", family: 4 },
      { address: "2606:4700::1", family: 6 },
    ]);
    expect(result).toEqual({
      ok: true,
      addresses: [
        { address: "8.8.8.8", family: 4 },
        { address: "2606:4700::1", family: 6 },
      ],
    });
  });

  it.each([
    [{ address: "8.8.8.8", family: 6 }],
    [{ address: "2606:4700:4700::1111", family: 4 }],
    [{ address: "8.8.8.8", family: 0 }],
  ])("refuses %o, whose family does not match its address", (entry) => {
    expect(checkAnswers([entry])).toEqual({ ok: false, reason: "private_host" });
  });

  it("refuses a set that mixes public and forbidden answers", () => {
    const result = checkAnswers([
      { address: "8.8.8.8", family: 4 },
      { address: "::ffff:7f00:1", family: 6 },
    ]);
    expect(result).toEqual({ ok: false, reason: "private_host" });
  });

  it("refuses an answer it cannot parse instead of calling it public", () => {
    expect(checkAnswers([{ address: "127.1", family: 4 }])).toEqual({
      ok: false,
      reason: "private_host",
    });
  });

  it("reports an empty answer as unreachable", () => {
    expect(checkAnswers([])).toEqual({ ok: false, reason: "unreachable" });
  });
});

describe("parsePublicHttpUrl literal hosts", () => {
  it.each([
    // The URL parser rewrites every legacy spelling to dotted decimal first.
    "http://0x7f.1/clip.mp4",
    "http://2130706433/clip.mp4",
    "http://0177.0.0.1/clip.mp4",
    "http://8.8.8.8/clip.mp4",
    "http://[::ffff:7f00:1]/clip.mp4",
    "http://[2606:4700:4700::1111]/clip.mp4",
  ])("refuses %s as a literal address", (url) => {
    expect(parsePublicHttpUrl(url)).toEqual({ ok: false, reason: "private_host" });
  });
});

describe("parsePublicHttpUrl private names", () => {
  it.each([
    // Every trailing dot is stripped before the suffix rules, not just one.
    "http://foo.lan../clip.mp4",
    "http://localhost../clip.mp4",
    "http://nas.local.../clip.mp4",
    // RFC 8375, the special-use domain for home networks.
    "http://printer.home.arpa/clip.mp4",
    "http://home.arpa/clip.mp4",
    "http://home.arpa./clip.mp4",
  ])("refuses %s", (url) => {
    expect(parsePublicHttpUrl(url)).toEqual({ ok: false, reason: "private_host" });
  });

  it("keeps the URL as given, trailing dot included", () => {
    const result = parsePublicHttpUrl("https://media.example.com./clip.mp4");
    expect(result.ok && result.url.hostname).toBe("media.example.com.");
  });
});
