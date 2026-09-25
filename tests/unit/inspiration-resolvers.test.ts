import { once } from "node:events";
import type { OutgoingHttpHeaders, ServerResponse } from "node:http";
import net, { type AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  INSPIRATION_MIME_TYPES,
  MAX_URL_MEDIA_BYTES,
} from "@/lib/inspiration/contract";
import {
  createTestOnlyPublicHttp,
  type PublicHttpRequest,
  type PublicHttpResult,
} from "@/server/media/public-http";
import { resolveInspirationUrl } from "@/server/media/resolvers";
import {
  isPrivateAddress,
  parsePublicHttpUrl,
} from "@/server/media/resolvers/public-url";
import {
  fetchOembedTitle,
  type LookupFn,
  type PublicHttp,
} from "@/server/media/resolvers/types";

import {
  closeFixtures,
  scriptedResolver,
  startFixture,
  V4,
  V6,
  type Fixture,
  type Handler,
} from "../support/loopback-http";
import { createTestCertificates } from "../support/test-certificates";

/**
 * URL resolution over real sockets.
 *
 * Every request a resolver makes goes through the pinned transport, so these
 * tests give the resolvers the transport's test-only entry point — whose policy
 * admits exactly the loopback addresses it is handed and never a public one —
 * plus a scripted resolver, and serve the far side from fixture servers on
 * loopback that count every connection they accept and every one that closes.
 * Lookup and connection are never stubbed apart: the resolver's answer is the
 * only way a hostname reaches an address, and `fetch` is a trap that fails the
 * test if anything calls it.
 *
 * Two rules are worth more than the rest. A link that cannot be fetched is
 * never a failure — Instagram, TikTok and YouTube all answer `upload_needed`.
 * And a host that resolves inside the network gets no connection at all, on
 * the first hop, on any redirect, and on the GET after an allowed HEAD.
 */

type Answer = readonly { address: string; family: number }[];

const fetchTrap = vi.fn(() => {
  throw new Error("fetch must not be called on a resolver path");
});

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchTrap);

  // A dual-stack loopback is a precondition of the IPv6 cases, and saying so
  // loudly beats skipping them.
  const probe = net.createServer();
  probe.listen(0, "::1");
  await once(probe, "listening").catch(() => {
    throw new Error("::1 is not available here; the IPv6 resolver cases cannot run");
  });
  probe.close();
});

afterEach(async () => {
  await closeFixtures();
  const calls = fetchTrap.mock.calls.length;
  fetchTrap.mockClear();
  expect(calls, "fetch was called on a resolver path").toBe(0);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const loopback = createTestOnlyPublicHttp({ loopback: ["127.0.0.1", "::1"] });

/**
 * Admits 127.0.0.1 only, so a fixture listening on ::1 stands in for a
 * forbidden endpoint that is up and would answer if anything reached it.
 */
const v4Only = createTestOnlyPublicHttp({ loopback: ["127.0.0.1"] });

/** Minted for this run and never written anywhere; see tests/support. */
const certs = createTestCertificates();
const withCa = createTestOnlyPublicHttp({
  loopback: ["127.0.0.1", "::1"],
  ca: certs.ca,
});

const MEDIA_ACCEPT = Object.keys(INSPIRATION_MIME_TYPES).join(", ");
const CLIP = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);

/** Every answer per hostname, in order; the last one repeats. */
function resolverByHost(
  script: Record<string, Answer[]>,
): LookupFn & { calls: string[] } {
  const calls: string[] = [];
  const seen = new Map<string, number>();
  const resolve = (hostname: string) => {
    calls.push(hostname);
    const answers = script[hostname] ?? [];
    const index = seen.get(hostname) ?? 0;
    seen.set(hostname, index + 1);
    const answer = answers[Math.min(index, answers.length - 1)];
    return answer === undefined
      ? Promise.reject(new Error(`no answer scripted for ${hostname}`))
      : Promise.resolve(answer);
  };
  return Object.assign(resolve, { calls });
}

/** A transport that records the deadline it was asked for and uses a short one. */
function withDeadline(
  transport: PublicHttp,
  timeoutMs: number,
): PublicHttp & { asked: number[] } {
  const asked: number[] = [];
  const send: PublicHttp = (url, request) => {
    asked.push(request.timeoutMs);
    return transport(url, { ...request, timeoutMs });
  };
  return Object.assign(send, { asked });
}

const media =
  (mime = "video/mp4", bytes: Buffer = CLIP): Handler =>
  (req, res) => {
    res.writeHead(200, {
      "content-type": mime,
      "content-length": String(bytes.byteLength),
    });
    res.end(req.method === "HEAD" ? undefined : bytes);
  };

/**
 * A response whose body never ends, so only a discard frees its connection.
 * Flushed, because a HEAD answer has no body to carry the headers out.
 */
const heldOpen = (
  res: ServerResponse,
  status: number,
  headers: OutgoingHttpHeaders,
) => {
  res.writeHead(status, headers);
  res.flushHeaders();
  res.write("moved");
};

const redirectTo =
  (location: string, status = 302): Handler =>
  (_req, res) => {
    heldOpen(res, status, { location });
  };

/** Answers each path from its own handler; anything else is a 404. */
const routes =
  (table: Record<string, Handler>): Handler =>
  (req, res) => {
    const handler = table[new URL(req.url ?? "/", "http://fixture").pathname];
    if (handler !== undefined) {
      handler(req, res);
      return;
    }
    res.writeHead(404);
    res.end();
  };

/** `/0` redirects to `/1` and so on, `hops` times; the last path serves `last`. */
const chain =
  (hops: number, last: Handler = media()): Handler =>
  (req, res) => {
    const step = Number(new URL(req.url ?? "/", "http://fixture").pathname.slice(1));
    if (step < hops) {
      redirectTo(`/${String(step + 1)}`)(req, res);
      return;
    }
    last(req, res);
  };

/** Headers for a GET, then chunks for as long as the client keeps reading. */
const endless =
  (mime: string): Handler =>
  (req, res) => {
    res.writeHead(200, { "content-type": mime });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const chunk = Buffer.alloc(64 * 1024, 1);
    const pump = () => {
      while (!res.destroyed && res.write(chunk));
      if (!res.destroyed) res.once("drain", pump);
    };
    pump();
  };

/** Headers and a first chunk for a GET, then silence. */
const stalls =
  (mime: string, length = 1_000): Handler =>
  (req, res) => {
    res.writeHead(200, { "content-type": mime, "content-length": String(length) });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.write("first");
  };

/** Every connection the fixture accepted has closed, as the server saw it. */
async function expectAllClosed(fixture: Fixture): Promise<void> {
  await fixture.allClosed();
  expect(fixture.closes).toBe(fixture.accepts);
}

/**
 * A second fixture at the same port on the other loopback address: where a
 * connection would land if it followed an answer other than the one checked.
 */
async function besides(
  handler: Handler,
  trapHandler: Handler = media(),
): Promise<{ fixture: Fixture; trap: Fixture }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const fixture = await startFixture("127.0.0.1", handler);
    try {
      const trap = await startFixture("::1", trapHandler, undefined, fixture.port);
      return { fixture, trap };
    } catch {
      // Taken on ::1; this fixture is closed with the rest after the test.
    }
  }
  throw new Error("no port was free on both loopback addresses");
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  server.close();
  await once(server, "close");
  return port;
}

const neverCalled = (what: string) => () => {
  throw new Error(`${what} must not be called`);
};

/**
 * A transport double for the routing cases only, where the question is which
 * resolver runs and what it asks for. The oEmbed boundary itself is proven on
 * sockets further down, through `fetchOembedTitle`.
 */
function scriptedTransport(
  ...results: PublicHttpResult[]
): PublicHttp & { calls: { url: string; request: PublicHttpRequest }[] } {
  const calls: { url: string; request: PublicHttpRequest }[] = [];
  const send: PublicHttp = (url, request) => {
    calls.push({ url: url.toString(), request });
    const next = results[calls.length - 1];
    if (next === undefined) throw new Error(`unexpected request to ${url.toString()}`);
    return Promise.resolve(next);
  };
  return Object.assign(send, { calls });
}

const jsonResponse = (status: number, value: unknown): PublicHttpResult => ({
  ok: true,
  status,
  headers: new Headers({ "content-type": "application/json" }),
  remoteAddress: "93.184.216.34",
  readBody: () =>
    Promise.resolve({
      ok: true,
      bytes: new TextEncoder().encode(JSON.stringify(value)),
    }),
  discard: () => {},
});

describe("parsePublicHttpUrl", () => {
  it("accepts an ordinary https URL", () => {
    const result = parsePublicHttpUrl("https://example.com/clips/air-squat.mp4");
    expect(result.ok).toBe(true);
  });

  it.each([
    ["ftp://example.com/clip.mp4", "not_http"],
    ["file:///etc/passwd", "not_http"],
    ["javascript:alert(1)", "not_http"],
    ["nonsense", "not_http"],
    // Credentials in a URL exist in link-fetching bugs to smuggle a host past
    // a naive parser, so the shape is refused outright.
    ["https://user:pass@example.com/clip.mp4", "not_http"],
    ["http://localhost:3000/clip.mp4", "private_host"],
    ["http://127.0.0.1/clip.mp4", "private_host"],
    ["http://10.0.0.5/clip.mp4", "private_host"],
    ["http://[::1]/clip.mp4", "private_host"],
    ["http://nas.local/clip.mp4", "private_host"],
    ["http://api.internal/clip.mp4", "private_host"],
    ["http://router/clip.mp4", "private_host"],
  ])("refuses %s as %s", (url, reason) => {
    const result = parsePublicHttpUrl(url);
    expect(result.ok).toBe(false);
    expect(result.ok ? null : result.reason).toBe(reason);
  });
});

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.10.10",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "::ffff:192.168.0.1",
  ])("refuses %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:2800:220:1::1"])(
    "allows %s",
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );
});

describe("resolveInspirationUrl routing", () => {
  it("asks for an upload on an Instagram link without touching the network", async () => {
    const result = await resolveInspirationUrl(
      "https://www.instagram.com/reel/abc123/",
      { http: neverCalled("the transport"), lookup: neverCalled("lookup") },
    );

    expect(result).toEqual({
      kind: "upload_needed",
      resolver: "instagram",
      title: null,
    });
  });

  it("reads a YouTube title from oEmbed through the transport, then asks for an upload", async () => {
    const http = scriptedTransport(
      jsonResponse(200, { title: "Air Squat Variation 01", author_name: "someone" }),
    );
    const lookup = scriptedResolver(V4);

    const result = await resolveInspirationUrl("https://youtu.be/dQw4w9WgXcQ", {
      http,
      lookup,
    });

    expect(result).toEqual({
      kind: "upload_needed",
      resolver: "youtube",
      title: "Air Squat Variation 01",
    });
    const [call] = http.calls;
    expect(call?.url).toMatch(/^https:\/\/www\.youtube\.com\/oembed\?/);
    expect(new URL(call?.url ?? "").searchParams.get("url")).toBe(
      "https://youtu.be/dQw4w9WgXcQ",
    );
    // The injected resolver travels with the request, so the endpoint's name
    // is checked like any other.
    expect(call?.request).toMatchObject({
      method: "GET",
      timeoutMs: 5_000,
      maxBodyBytes: 64 * 1024,
      resolve: lookup,
    });
  });

  it("reads a TikTok title from oEmbed", async () => {
    const http = scriptedTransport(
      jsonResponse(200, { title: "  Deep goblet squat  " }),
    );

    const result = await resolveInspirationUrl("https://vm.tiktok.com/ZMabc/", {
      http,
      lookup: scriptedResolver(V4),
    });

    expect(result).toEqual({
      kind: "upload_needed",
      resolver: "tiktok",
      title: "Deep goblet squat",
    });
    expect(http.calls[0]?.url).toMatch(/^https:\/\/www\.tiktok\.com\/oembed\?/);
  });

  it.each([
    ["refused", { ok: false, reason: "private_host" } as const],
    ["unreachable", { ok: false, reason: "unreachable" } as const],
  ])(
    "still asks for an upload when the oEmbed request is %s",
    async (_label, refusal) => {
      const result = await resolveInspirationUrl(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        { http: scriptedTransport(refusal), lookup: scriptedResolver(V4) },
      );

      expect(result).toEqual({
        kind: "upload_needed",
        resolver: "youtube",
        title: null,
      });
    },
  );

  it("refuses a literal private host before any lookup or request", async () => {
    const result = await resolveInspirationUrl("http://192.168.1.1/clip.mp4", {
      http: neverCalled("the transport"),
      lookup: neverCalled("lookup"),
    });

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
  });
});

describe("generic media over real sockets", () => {
  it.each([
    ["127.0.0.1", V4],
    ["::1", V6],
  ] as const)(
    "downloads from %s, connecting only to the address it checked",
    async (host, answer) => {
      const fixture = await startFixture(host, media("video/mp4; charset=binary"));
      const lookup = scriptedResolver(answer);

      const result = await resolveInspirationUrl(
        `http://media.example.com:${String(fixture.port)}/clips/Air_Squat-01.mp4`,
        { http: loopback, lookup },
      );

      expect(result).toMatchObject({
        kind: "media",
        resolver: "generic",
        mime: "video/mp4",
        title: "Air Squat 01",
      });
      expect(result.kind === "media" ? [...result.bytes] : []).toEqual([...CLIP]);

      // One lookup per connection, and each connection on its answer.
      expect(lookup.calls).toEqual(["media.example.com", "media.example.com"]);
      expect(fixture.requests).toEqual([
        {
          method: "HEAD",
          url: "/clips/Air_Squat-01.mp4",
          host: `media.example.com:${String(fixture.port)}`,
          remoteAddress: host,
          servername: undefined,
        },
        {
          method: "GET",
          url: "/clips/Air_Squat-01.mp4",
          host: `media.example.com:${String(fixture.port)}`,
          remoteAddress: host,
          servername: undefined,
        },
      ]);
      await expectAllClosed(fixture);
    },
  );

  it("sends the user agent fetch sent, the media Accept list, and no Accept-Encoding", async () => {
    const fixture = await startFixture("127.0.0.1", media());

    await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/a.mp4`,
      {
        http: loopback,
        lookup: scriptedResolver(V4),
      },
    );

    expect(fixture.headers).toHaveLength(2);
    for (const headers of fixture.headers) {
      expect(headers["user-agent"]).toBe("node");
      expect(headers.accept).toBe(MEDIA_ACCEPT);
      expect(headers["accept-encoding"]).toBeUndefined();
    }
  });

  it.each([
    ["127.0.0.1", V4],
    ["::1", V6],
  ] as const)(
    "verifies the certificate for the hostname over %s, and keeps it in SNI and Host",
    async (host, answer) => {
      const fixture = await startFixture(host, media("image/png"), certs.media);

      const result = await resolveInspirationUrl(
        `https://media.example.com:${String(fixture.port)}/goblet.png`,
        { http: withCa, lookup: scriptedResolver(answer) },
      );

      expect(result).toMatchObject({ kind: "media", mime: "image/png" });
      expect(fixture.requests.map((entry) => entry.servername)).toEqual([
        "media.example.com",
        "media.example.com",
      ]);
      expect(fixture.requests.map((entry) => entry.host)).toEqual([
        `media.example.com:${String(fixture.port)}`,
        `media.example.com:${String(fixture.port)}`,
      ]);
      expect(fixture.requests.map((entry) => entry.remoteAddress)).toEqual([
        host,
        host,
      ]);
    },
  );

  it.each([
    ["valid only for the address it connected to", certs.ipOnly],
    ["for a different name", certs.other],
    ["past its validity", certs.expired],
    ["signed by nobody it trusts", certs.selfSigned],
  ])("refuses a certificate %s", async (_label, certificate) => {
    const fixture = await startFixture("127.0.0.1", media(), certificate);

    const result = await resolveInspirationUrl(
      `https://media.example.com:${String(fixture.port)}/clip.mp4`,
      { http: withCa, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
    expect(fixture.requests).toHaveLength(0);
  });

  it("closes a download refused for its type on the GET", async () => {
    // The HEAD says video, the GET says HTML: each response is judged on its
    // own, and the refused one is closed rather than left to its deadline.
    let calls = 0;
    const fixture = await startFixture("127.0.0.1", (req, res) => {
      calls += 1;
      if (req.method === "HEAD") media()(req, res);
      else stalls("text/html")(req, res);
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.mp4`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "unsupported_type" });
    expect(calls).toBe(2);
    await expectAllClosed(fixture);
  });

  it("refuses on the HEAD without sending the GET, and closes it", async () => {
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      heldOpen(res, 200, { "content-type": "text/html" });
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/page`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "unsupported_type" });
    expect(fixture.requests.map((entry) => entry.method)).toEqual(["HEAD"]);
    await expectAllClosed(fixture);
  });

  it("refuses a declared length over the cap on the HEAD without sending the GET, and closes it", async () => {
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      heldOpen(res, 200, {
        "content-type": "video/mp4",
        "content-length": String(MAX_URL_MEDIA_BYTES + 1),
      });
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/huge.mp4`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "too_large" });
    expect(fixture.requests.map((entry) => entry.method)).toEqual(["HEAD"]);
    await expectAllClosed(fixture);
  });

  it.each([
    "gzip",
    "br",
    "deflate",
    "gzip, identity",
    "identity, br",
    "GZIP",
    "X-Gzip",
  ])(
    "refuses a GET body sent with content-encoding %s, unread and closed",
    async (encoding) => {
      // No accept-encoding was sent, so this is an answer nobody asked for, and
      // there is no bounded decompressor to hand it to.
      const fixture = await startFixture("127.0.0.1", (req, res) => {
        if (req.method === "HEAD") {
          media()(req, res);
          return;
        }
        heldOpen(res, 200, {
          "content-type": "video/mp4",
          "content-encoding": encoding,
        });
      });

      const result = await resolveInspirationUrl(
        `http://media.example.com:${String(fixture.port)}/clip.mp4`,
        { http: loopback, lookup: scriptedResolver(V4) },
      );

      expect(result).toEqual({ kind: "refused", reason: "unreachable" });
      await expectAllClosed(fixture);
    },
  );

  it("names the type first when an encoded GET body is not media", async () => {
    const fixture = await startFixture("127.0.0.1", (req, res) => {
      if (req.method === "HEAD") {
        media()(req, res);
        return;
      }
      heldOpen(res, 200, { "content-type": "text/html", "content-encoding": "gzip" });
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.mp4`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "unsupported_type" });
    await expectAllClosed(fixture);
  });

  it.each([
    ["identity", { "content-encoding": "identity" }],
    ["no content-encoding", {}],
  ])("keeps a GET body sent with %s", async (_label, encoding) => {
    const fixture = await startFixture("127.0.0.1", (req, res) => {
      res.writeHead(200, {
        "content-type": "video/mp4",
        "content-length": String(CLIP.byteLength),
        ...encoding,
      });
      res.end(req.method === "HEAD" ? undefined : CLIP);
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.mp4`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result.kind === "media" ? [...result.bytes] : result).toEqual([...CLIP]);
  });

  it("falls through to the GET when HEAD is refused, whatever length it declared", async () => {
    // A HEAD is closed, never read: reading it against the cap would turn a
    // large declared length on a refused HEAD into `too_large`.
    const fixture = await startFixture("127.0.0.1", (req, res) => {
      if (req.method === "HEAD") {
        res.writeHead(405, { "content-length": String(MAX_URL_MEDIA_BYTES * 10) });
        res.end();
        return;
      }
      media("video/webm")(req, res);
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.webm`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result).toMatchObject({ kind: "media", mime: "video/webm" });
    await expectAllClosed(fixture);
  });

  it("checks the GET's own declared length and closes it", async () => {
    const fixture = await startFixture("127.0.0.1", (req, res) => {
      if (req.method === "HEAD") media()(req, res);
      else stalls("video/mp4", MAX_URL_MEDIA_BYTES + 1)(req, res);
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.mp4`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "too_large" });
    await expectAllClosed(fixture);
  });

  it("refuses a streamed body past the cap and closes the connection", async () => {
    // No length on either response, so only the count can catch it; the
    // server keeps writing until the client hangs up.
    const fixture = await startFixture("127.0.0.1", endless("video/mp4"));

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/stream.mp4`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "too_large" });
    await expectAllClosed(fixture);
  });

  it("gives up at the per-request deadline and closes the connection", async () => {
    const fixture = await startFixture("127.0.0.1", stalls("video/mp4"));
    const http = withDeadline(loopback, 200);

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/slow.mp4`,
      { http, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
    // Twenty seconds for each request, body included.
    expect(http.asked).toEqual([20_000, 20_000]);
    await expectAllClosed(fixture);
  });

  it("accepts a body with no length and no chunking, ended by the close", async () => {
    const fixture = await startFixture("127.0.0.1", (req, res) => {
      if (req.method === "HEAD") {
        media()(req, res);
        return;
      }
      req.socket.end(
        "HTTP/1.1 200 OK\r\ncontent-type: video/mp4\r\nconnection: close\r\n\r\nclose-delimited",
      );
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.mp4`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result.kind === "media" && Buffer.from(result.bytes).toString()).toBe(
      "close-delimited",
    );
  });

  it("reports an empty body, a 404 and a refused connection as unreachable", async () => {
    const fixture = await startFixture(
      "127.0.0.1",
      routes({ "/empty.mp4": media("video/mp4", Buffer.alloc(0)) }),
    );
    const port = String(fixture.port);

    for (const path of ["/empty.mp4", "/gone.mp4"]) {
      const result = await resolveInspirationUrl(
        `http://media.example.com:${port}${path}`,
        { http: loopback, lookup: scriptedResolver(V4) },
      );
      expect(result).toEqual({ kind: "refused", reason: "unreachable" });
    }

    const nobody = await resolveInspirationUrl(
      `http://media.example.com:${String(await closedPort())}/clip.mp4`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );
    expect(nobody).toEqual({ kind: "refused", reason: "unreachable" });
  });

  it("reports an unresolvable host as unreachable", async () => {
    const fixture = await startFixture("127.0.0.1", media());

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.mp4`,
      { http: loopback, lookup: scriptedResolver(new Error("ENOTFOUND")) },
    );

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
    expect(fixture.accepts).toBe(0);
  });
});

describe("an answer that changes after it was checked", () => {
  it("cannot move a connection to a later answer", async () => {
    // The first two answers are the fixture; every answer after them points
    // at a trap on the same port. A connection that looked the name up again
    // after the check would land on the trap.
    const { fixture, trap } = await besides(media());
    const lookup = scriptedResolver(V4, V4, V6);

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.mp4`,
      { http: loopback, lookup },
    );

    expect(result).toMatchObject({ kind: "media" });
    expect(lookup.calls).toHaveLength(2);
    expect(fixture.requests.map((entry) => entry.remoteAddress)).toEqual([
      "127.0.0.1",
      "127.0.0.1",
    ]);
    expect(trap.accepts).toBe(0);
  });

  it("cannot move a connection across redirect hops either", async () => {
    // The redirect carries the port, which is only known once it is bound.
    let port = "";
    const { fixture, trap } = await besides(
      routes({
        "/short": (req, res) => {
          redirectTo(`http://cdn.example.com:${port}/final/goblet-squat.png`)(req, res);
        },
        "/final/goblet-squat.png": media("image/png"),
      }),
    );
    port = String(fixture.port);

    const lookup = resolverByHost({
      "media.example.com": [V4, V6],
      "cdn.example.com": [V4, V4, V6],
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${port}/short`,
      {
        http: loopback,
        lookup,
      },
    );

    expect(result).toMatchObject({
      kind: "media",
      mime: "image/png",
      title: "goblet squat",
    });
    // The first host, the redirect target on the HEAD, and the target again
    // on the GET: each hop checked on its own request, once.
    expect(lookup.calls).toEqual([
      "media.example.com",
      "cdn.example.com",
      "cdn.example.com",
    ]);
    expect(
      fixture.requests.map((entry) => [entry.method, entry.host, entry.remoteAddress]),
    ).toEqual([
      ["HEAD", `media.example.com:${port}`, "127.0.0.1"],
      ["HEAD", `cdn.example.com:${port}`, "127.0.0.1"],
      ["GET", `cdn.example.com:${port}`, "127.0.0.1"],
    ]);
    expect(trap.accepts).toBe(0);
    await expectAllClosed(fixture);
  });
});

describe("a forbidden endpoint gets no connection", () => {
  it("when the name resolves to it", async () => {
    const forbidden = await startFixture("::1", media());

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(forbidden.port)}/clip.mp4`,
      { http: v4Only, lookup: scriptedResolver(V6) },
    );

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
    expect(forbidden.accepts).toBe(0);
  });

  it("when one answer of several is forbidden", async () => {
    const fixture = await startFixture("127.0.0.1", media());

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/clip.mp4`,
      {
        http: v4Only,
        lookup: scriptedResolver([
          { address: "127.0.0.1", family: 4 },
          { address: "10.0.0.5", family: 4 },
        ]),
      },
    );

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
    expect(fixture.accepts).toBe(0);
  });

  it("when a redirect points at a name that resolves to it", async () => {
    const forbidden = await startFixture("::1", media());
    const allowed = await startFixture(
      "127.0.0.1",
      redirectTo(`http://internal.example.com:${String(forbidden.port)}/admin.mp4`),
    );
    const lookup = resolverByHost({
      "media.example.com": [V4],
      "internal.example.com": [V6],
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(allowed.port)}/short`,
      { http: v4Only, lookup },
    );

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
    expect(lookup.calls).toEqual(["media.example.com", "internal.example.com"]);
    expect(forbidden.accepts).toBe(0);
    await expectAllClosed(allowed);
  });

  it.each([
    ["an address literal", (port: number) => `http://[::1]:${String(port)}/admin.mp4`],
    ["localhost", (port: number) => `http://localhost:${String(port)}/admin.mp4`],
  ])("when a redirect points at it by %s", async (_label, location) => {
    const forbidden = await startFixture("::1", media());
    const allowed = await startFixture(
      "127.0.0.1",
      redirectTo(location(forbidden.port)),
    );
    const lookup = scriptedResolver(V4);

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(allowed.port)}/short`,
      { http: v4Only, lookup },
    );

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
    expect(lookup.calls).toEqual(["media.example.com"]);
    expect(forbidden.accepts).toBe(0);
  });

  it("when a HEAD was allowed and the name resolves to it for the GET", async () => {
    // Same name, same port: only the answer changed between the HEAD and the
    // GET, and the GET's answer is checked on its own.
    const { fixture: allowed, trap: forbidden } = await besides(media());

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(allowed.port)}/clip.mp4`,
      { http: v4Only, lookup: scriptedResolver(V4, V6) },
    );

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
    expect(allowed.requests.map((entry) => entry.method)).toEqual(["HEAD"]);
    expect(forbidden.accepts).toBe(0);
  });

  it("when the production entry point is used, which admits no loopback at all", async () => {
    const fixture = await startFixture("127.0.0.1", media());

    for (const answer of [V4, V6]) {
      const result = await resolveInspirationUrl(
        `http://media.example.com:${String(fixture.port)}/clip.mp4`,
        { lookup: scriptedResolver(answer) },
      );
      expect(result).toEqual({ kind: "refused", reason: "private_host" });
    }
    expect(fixture.accepts).toBe(0);
  });
});

describe("redirects", () => {
  it.each([
    ["an ftp URL", "ftp://media.example.com/clip.mp4"],
    ["a file URL", "file:///etc/passwd"],
    ["a URL with credentials", "http://user:secret@media.example.com/clip.mp4"],
  ])(
    "refuses a redirect to %s as not_http without looking it up",
    async (_label, location) => {
      const fixture = await startFixture("127.0.0.1", redirectTo(location));
      const lookup = scriptedResolver(V4);

      const result = await resolveInspirationUrl(
        `http://media.example.com:${String(fixture.port)}/short`,
        { http: loopback, lookup },
      );

      expect(result).toEqual({ kind: "refused", reason: "not_http" });
      expect(lookup.calls).toEqual(["media.example.com"]);
      expect(fixture.requests).toHaveLength(1);
      await expectAllClosed(fixture);
    },
  );

  it("checks a redirect on the GET after a refused HEAD", async () => {
    // The HEAD's 405 is no answer about the file, so the GET goes out on its
    // own and its redirect gets the same checks as any other.
    const forbidden = await startFixture("::1", media());
    const allowed = await startFixture("127.0.0.1", (req, res) => {
      if (req.method === "HEAD") {
        res.writeHead(405);
        res.end();
        return;
      }
      redirectTo(`http://internal.example.com:${String(forbidden.port)}/admin.mp4`)(
        req,
        res,
      );
    });
    const lookup = resolverByHost({
      "media.example.com": [V4],
      "internal.example.com": [V6],
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(allowed.port)}/clip.mp4`,
      { http: v4Only, lookup },
    );

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
    expect(allowed.requests.map((entry) => entry.method)).toEqual(["HEAD", "GET"]);
    expect(lookup.calls).toEqual([
      "media.example.com",
      "media.example.com",
      "internal.example.com",
    ]);
    expect(forbidden.accepts).toBe(0);
    await expectAllClosed(allowed);
  });

  it.each([301, 302, 303, 307, 308])(
    "follows a %i by hand and checks the host it points at",
    async (status) => {
      let port = "";
      const fixture = await startFixture(
        "127.0.0.1",
        routes({
          "/short": (req, res) => {
            redirectTo(`http://cdn.example.com:${port}/b.png`, status)(req, res);
          },
          "/b.png": media("image/png"),
        }),
      );
      port = String(fixture.port);
      const lookup = resolverByHost({
        "media.example.com": [V4],
        "cdn.example.com": [V4],
      });

      const result = await resolveInspirationUrl(
        `http://media.example.com:${port}/short`,
        {
          http: loopback,
          lookup,
        },
      );

      expect(result).toMatchObject({ kind: "media", mime: "image/png" });
      expect(lookup.calls).toEqual([
        "media.example.com",
        "cdn.example.com",
        "cdn.example.com",
      ]);
      await expectAllClosed(fixture);
    },
  );

  it("follows three redirects and closes each without waiting for its body", async () => {
    const fixture = await startFixture("127.0.0.1", chain(3));
    const lookup = scriptedResolver(V4);

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/0`,
      { http: loopback, lookup },
    );

    expect(result).toMatchObject({ kind: "media" });
    expect(fixture.requests.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      "HEAD /0",
      "HEAD /1",
      "HEAD /2",
      "HEAD /3",
      "GET /3",
    ]);
    expect(lookup.calls).toHaveLength(5);
    // The redirects never end their bodies; only a discard frees them.
    await expectAllClosed(fixture);
  });

  it("refuses a fourth redirect without following it", async () => {
    const fixture = await startFixture("127.0.0.1", chain(4));
    const lookup = scriptedResolver(V4);

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/0`,
      { http: loopback, lookup },
    );

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
    expect(fixture.requests.map((entry) => entry.url)).toEqual([
      "/0",
      "/1",
      "/2",
      "/3",
    ]);
    expect(lookup.calls).toHaveLength(4);
    await expectAllClosed(fixture);
  });

  it("reports a redirect with no Location as unreachable", async () => {
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      heldOpen(res, 302, {});
    });

    const result = await resolveInspirationUrl(
      `http://media.example.com:${String(fixture.port)}/short`,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
    await expectAllClosed(fixture);
  });
});

describe("fetchOembedTitle over real sockets", () => {
  const TARGET = new URL("https://youtu.be/dQw4w9WgXcQ");

  const oembed =
    (title: string): Handler =>
    (_req, res) => {
      const body = JSON.stringify({ title, author_name: "someone" });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    };

  it.each([
    ["127.0.0.1", V4],
    ["::1", V6],
  ] as const)(
    "reads the title over TLS from %s, verified for the endpoint's own name",
    async (host, answer) => {
      const fixture = await startFixture(
        host,
        oembed("  Deep goblet squat  "),
        certs.media,
      );
      const lookup = scriptedResolver(answer);

      const title = await fetchOembedTitle(
        `https://media.example.com:${String(fixture.port)}/oembed`,
        TARGET,
        { http: withCa, lookup },
      );

      expect(title).toBe("Deep goblet squat");
      expect(lookup.calls).toEqual(["media.example.com"]);
      const [recorded] = fixture.requests;
      expect(recorded?.servername).toBe("media.example.com");
      expect(recorded?.host).toBe(`media.example.com:${String(fixture.port)}`);
      expect(recorded?.remoteAddress).toBe(host);
      const query = new URL(recorded?.url ?? "", "https://fixture").searchParams;
      expect(query.get("url")).toBe(TARGET.toString());
      expect(query.get("format")).toBe("json");
      expect(fixture.headers[0]?.accept).toBe("application/json");
      expect(fixture.headers[0]?.["user-agent"]).toBe("node");
      expect(fixture.headers[0]?.["accept-encoding"]).toBeUndefined();
    },
  );

  it("refuses a certificate for another name", async () => {
    const fixture = await startFixture("127.0.0.1", oembed("nope"), certs.other);

    const title = await fetchOembedTitle(
      `https://media.example.com:${String(fixture.port)}/oembed`,
      TARGET,
      { http: withCa, lookup: scriptedResolver(V4) },
    );

    expect(title).toBeNull();
    expect(fixture.requests).toHaveLength(0);
  });

  it("follows the endpoint's redirects by hand, checking and closing each", async () => {
    const fixture = await startFixture(
      "127.0.0.1",
      routes({ "/oembed": redirectTo("/v2/oembed"), "/v2/oembed": oembed("Moved") }),
    );
    const lookup = scriptedResolver(V4);

    const title = await fetchOembedTitle(
      `http://media.example.com:${String(fixture.port)}/oembed`,
      TARGET,
      { http: loopback, lookup },
    );

    expect(title).toBe("Moved");
    expect(lookup.calls).toEqual(["media.example.com", "media.example.com"]);
    await expectAllClosed(fixture);
  });

  it("gets no connection to an endpoint that resolves forbidden", async () => {
    const forbidden = await startFixture("::1", oembed("never"));

    const title = await fetchOembedTitle(
      `http://media.example.com:${String(forbidden.port)}/oembed`,
      TARGET,
      { http: v4Only, lookup: scriptedResolver(V6) },
    );

    expect(title).toBeNull();
    expect(forbidden.accepts).toBe(0);
  });

  it.each([
    [
      "a name that resolves forbidden",
      (port: number) => `http://internal.example.com:${String(port)}/o`,
    ],
    ["an address literal", (port: number) => `http://[::1]:${String(port)}/o`],
  ])("gets no connection to a redirect at %s", async (_label, location) => {
    const forbidden = await startFixture("::1", oembed("never"));
    const allowed = await startFixture(
      "127.0.0.1",
      redirectTo(location(forbidden.port)),
    );

    const title = await fetchOembedTitle(
      `http://media.example.com:${String(allowed.port)}/oembed`,
      TARGET,
      {
        http: v4Only,
        lookup: resolverByHost({
          "media.example.com": [V4],
          "internal.example.com": [V6],
        }),
      },
    );

    expect(title).toBeNull();
    expect(forbidden.accepts).toBe(0);
    await expectAllClosed(allowed);
  });

  it("follows three redirects and refuses a fourth", async () => {
    const three = await startFixture("127.0.0.1", chain(3, oembed("Three hops")));
    const four = await startFixture("127.0.0.1", chain(4, oembed("Four hops")));

    const deps = { http: loopback, lookup: scriptedResolver(V4) };
    expect(
      await fetchOembedTitle(
        `http://media.example.com:${String(three.port)}/0`,
        TARGET,
        deps,
      ),
    ).toBe("Three hops");
    expect(
      await fetchOembedTitle(
        `http://media.example.com:${String(four.port)}/0`,
        TARGET,
        deps,
      ),
    ).toBeNull();
    expect(
      four.requests.map((entry) => new URL(entry.url, "http://f").pathname),
    ).toEqual(["/0", "/1", "/2", "/3"]);
  });

  it("reads JSON of exactly 64 KiB", async () => {
    const skeleton = JSON.stringify({ title: "Padded", pad: "" });
    const body = JSON.stringify({
      title: "Padded",
      pad: "x".repeat(64 * 1024 - skeleton.length),
    });
    expect(body.length).toBe(64 * 1024);
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });

    const title = await fetchOembedTitle(
      `http://media.example.com:${String(fixture.port)}/oembed`,
      TARGET,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(title).toBe("Padded");
  });

  it.each([
    [
      "declared",
      ((_req, res) => {
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": String(64 * 1024 + 1),
        });
        res.write('{"title":"');
      }) satisfies Handler,
    ],
    ["streamed", endless("application/json")],
  ])(
    "refuses JSON over 64 KiB, %s, and closes the connection",
    async (_label, handler) => {
      const fixture = await startFixture("127.0.0.1", handler);

      const title = await fetchOembedTitle(
        `http://media.example.com:${String(fixture.port)}/oembed`,
        TARGET,
        { http: loopback, lookup: scriptedResolver(V4) },
      );

      expect(title).toBeNull();
      await expectAllClosed(fixture);
    },
  );

  it.each(["gzip", "br", "deflate", "gzip, identity", "GZIP"])(
    "answers null for JSON sent with content-encoding %s, unread and closed",
    async (encoding) => {
      const fixture = await startFixture("127.0.0.1", (_req, res) => {
        heldOpen(res, 200, {
          "content-type": "application/json",
          "content-encoding": encoding,
        });
      });

      const title = await fetchOembedTitle(
        `http://media.example.com:${String(fixture.port)}/oembed`,
        TARGET,
        { http: loopback, lookup: scriptedResolver(V4) },
      );

      expect(title).toBeNull();
      await expectAllClosed(fixture);
    },
  );

  it("reads JSON sent with content-encoding identity", async () => {
    const fixture = await startFixture("127.0.0.1", (_req, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "content-encoding": "identity",
      });
      res.end(JSON.stringify({ title: "Plain" }));
    });

    const title = await fetchOembedTitle(
      `http://media.example.com:${String(fixture.port)}/oembed`,
      TARGET,
      { http: loopback, lookup: scriptedResolver(V4) },
    );

    expect(title).toBe("Plain");
  });

  it("answers null for a refusing status or a body that is not JSON", async () => {
    const fixture = await startFixture(
      "127.0.0.1",
      routes({
        "/refuses": (_req, res) => {
          res.writeHead(401, { "content-type": "application/json" });
          res.end('{"title":"hidden"}');
        },
        "/garbled": (_req, res) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("not json");
        },
      }),
    );

    for (const path of ["/refuses", "/garbled"]) {
      const title = await fetchOembedTitle(
        `http://media.example.com:${String(fixture.port)}${path}`,
        TARGET,
        { http: loopback, lookup: scriptedResolver(V4) },
      );
      expect(title).toBeNull();
    }
    await expectAllClosed(fixture);
  });

  it("spends one deadline across every hop, not one per hop", async () => {
    // Each redirect takes 150 ms, well inside the 400 ms deadline on its own;
    // three of them are not.
    const slowly =
      (handler: Handler): Handler =>
      (req, res) => {
        setTimeout(() => handler(req, res), 150);
      };
    const fixture = await startFixture("127.0.0.1", slowly(chain(3, oembed("Late"))));

    const title = await fetchOembedTitle(
      `http://media.example.com:${String(fixture.port)}/0`,
      TARGET,
      { http: loopback, lookup: scriptedResolver(V4) },
      400,
    );

    expect(title).toBeNull();
    expect(fixture.requests.length).toBeLessThan(4);
    await expectAllClosed(fixture);
  });

  it("gives up at its deadline and closes the connection", async () => {
    const fixture = await startFixture("127.0.0.1", stalls("application/json"));
    const http = withDeadline(loopback, 200);

    const title = await fetchOembedTitle(
      `http://media.example.com:${String(fixture.port)}/oembed`,
      TARGET,
      { http, lookup: scriptedResolver(V4) },
    );

    expect(title).toBeNull();
    expect(http.asked).toEqual([5_000]);
    await expectAllClosed(fixture);
  });
});
