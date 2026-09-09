import { describe, expect, it } from "vitest";

import { MAX_URL_MEDIA_BYTES } from "@/lib/inspiration/contract";
import { resolveInspirationUrl } from "@/server/media/resolvers";
import {
  isPrivateAddress,
  parsePublicHttpUrl,
} from "@/server/media/resolvers/public-url";
import type { FetchFn, LookupFn } from "@/server/media/resolvers/types";

/**
 * URL resolution, with the network injected.
 *
 * No test here opens a socket: `fetch` and `lookup` are both stubs, which is
 * the point of injecting them. Two rules are worth more than the rest and most
 * of the cases below exist to hold them.
 *
 * A link that cannot be fetched is never a failure — Instagram, TikTok and
 * YouTube all answer `upload_needed`, because a platform blocking a scrape must
 * degrade to "attach the file" rather than to a stuck entry.
 *
 * And a host that resolves inside the network is refused before a request is
 * made. On a home server the reachable targets are the router, the NAS and the
 * container network, so the check runs lexically on the URL and again on the
 * resolved address of every redirect hop.
 */

const PUBLIC_ADDRESS = [{ address: "93.184.216.34", family: 4 }];

const publicLookup: LookupFn = () => Promise.resolve(PUBLIC_ADDRESS);

const neverCalled = (what: string) => () => {
  throw new Error(`${what} must not be called`);
};

type Call = { url: string; method: string; redirect: string | undefined };

function recordingFetch(responses: (Response | Error)[]): {
  fetch: FetchFn;
  calls: Call[];
} {
  const calls: Call[] = [];
  let index = 0;

  const fetch: FetchFn = (input, init) => {
    calls.push({
      url: input.toString(),
      method: init?.method ?? "GET",
      redirect: init?.redirect,
    });

    const next = responses[index];
    index += 1;

    if (next === undefined)
      throw new Error(`unexpected request to ${input.toString()}`);
    if (next instanceof Error) return Promise.reject(next);

    return Promise.resolve(next);
  };

  return { fetch, calls };
}

const mediaResponse = (bytes: Uint8Array<ArrayBuffer>, mime: string, length?: number) =>
  new Response(bytes, {
    status: 200,
    headers: {
      "content-type": mime,
      "content-length": String(length ?? bytes.byteLength),
    },
  });

const headResponse = (mime: string, length: number) =>
  new Response(null, {
    status: 200,
    headers: { "content-type": mime, "content-length": String(length) },
  });

const redirectResponse = (location: string) =>
  new Response(null, { status: 302, headers: { location } });

const oembedResponse = (title: string) =>
  new Response(JSON.stringify({ title, author_name: "someone" }), {
    status: 200,
    headers: { "content-type": "application/json" },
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
      {
        fetch: neverCalled("fetch"),
        lookup: neverCalled("lookup"),
      },
    );

    expect(result).toEqual({
      kind: "upload_needed",
      resolver: "instagram",
      title: null,
    });
  });

  it("reads a YouTube title from oEmbed and then asks for an upload", async () => {
    const { fetch, calls } = recordingFetch([oembedResponse("Air Squat Variation 01")]);

    const result = await resolveInspirationUrl("https://youtu.be/dQw4w9WgXcQ", {
      fetch,
      lookup: neverCalled("lookup"),
    });

    expect(result).toEqual({
      kind: "upload_needed",
      resolver: "youtube",
      title: "Air Squat Variation 01",
    });
    expect(calls[0]?.url).toContain("https://www.youtube.com/oembed");
    expect(calls[0]?.url).toContain("youtu.be");
  });

  it("still asks for an upload when the oEmbed endpoint refuses", async () => {
    const { fetch } = recordingFetch([new Response("no", { status: 401 })]);

    const result = await resolveInspirationUrl(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      { fetch, lookup: neverCalled("lookup") },
    );

    expect(result).toEqual({ kind: "upload_needed", resolver: "youtube", title: null });
  });

  it("asks for an upload when the oEmbed request throws", async () => {
    const { fetch } = recordingFetch([new Error("socket hang up")]);

    const result = await resolveInspirationUrl("https://www.tiktok.com/@a/video/7", {
      fetch,
      lookup: neverCalled("lookup"),
    });

    expect(result).toEqual({ kind: "upload_needed", resolver: "tiktok", title: null });
  });

  it("reads a TikTok title from oEmbed", async () => {
    const { fetch } = recordingFetch([oembedResponse("  Deep goblet squat  ")]);

    const result = await resolveInspirationUrl("https://vm.tiktok.com/ZMabc/", {
      fetch,
      lookup: neverCalled("lookup"),
    });

    expect(result).toEqual({
      kind: "upload_needed",
      resolver: "tiktok",
      title: "Deep goblet squat",
    });
  });
});

describe("resolveInspirationUrl refusals", () => {
  it("refuses a private host before any lookup or request", async () => {
    const result = await resolveInspirationUrl("http://192.168.1.1/clip.mp4", {
      fetch: neverCalled("fetch"),
      lookup: neverCalled("lookup"),
    });

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
  });

  it("refuses a public name that resolves inside the network, before fetching", async () => {
    const result = await resolveInspirationUrl("https://nas.example.com/clip.mp4", {
      fetch: neverCalled("fetch"),
      lookup: () => Promise.resolve([{ address: "10.0.0.5", family: 4 }]),
    });

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
  });

  it("refuses when one of several answers is private", async () => {
    const result = await resolveInspirationUrl("https://split.example.com/clip.mp4", {
      fetch: neverCalled("fetch"),
      lookup: () =>
        Promise.resolve([
          { address: "93.184.216.34", family: 4 },
          { address: "127.0.0.1", family: 4 },
        ]),
    });

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
  });

  it("reports an unresolvable host as unreachable", async () => {
    const result = await resolveInspirationUrl("https://nope.example.com/clip.mp4", {
      fetch: neverCalled("fetch"),
      lookup: () => Promise.reject(new Error("ENOTFOUND")),
    });

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
  });

  it("reports a failed request as unreachable", async () => {
    const { fetch } = recordingFetch([new Error("connect ETIMEDOUT")]);

    const result = await resolveInspirationUrl("https://example.com/clip.mp4", {
      fetch,
      lookup: publicLookup,
    });

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
  });

  it("reports a 404 as unreachable", async () => {
    const { fetch } = recordingFetch([
      headResponse("video/mp4", 1_024),
      new Response("gone", { status: 404, headers: { "content-type": "text/html" } }),
    ]);

    const result = await resolveInspirationUrl("https://example.com/clip.mp4", {
      fetch,
      lookup: publicLookup,
    });

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
  });

  it("refuses a type it does not serve", async () => {
    const { fetch, calls } = recordingFetch([headResponse("text/html", 512)]);

    const result = await resolveInspirationUrl("https://example.com/page", {
      fetch,
      lookup: publicLookup,
    });

    expect(result).toEqual({ kind: "refused", reason: "unsupported_type" });
    // Refused on the HEAD: the body is never downloaded.
    expect(calls).toHaveLength(1);
  });

  it("refuses a declared length over the cap without downloading it", async () => {
    const { fetch, calls } = recordingFetch([
      headResponse("video/mp4", MAX_URL_MEDIA_BYTES + 1),
    ]);

    const result = await resolveInspirationUrl("https://example.com/huge.mp4", {
      fetch,
      lookup: publicLookup,
    });

    expect(result).toEqual({ kind: "refused", reason: "too_large" });
    expect(calls).toHaveLength(1);
  });

  it("refuses a body that runs past the cap while streaming", async () => {
    // No content-length, so the cap can only be enforced on the bytes read —
    // the same chunk is re-yielded, which costs the test one megabyte.
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;

    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > MAX_URL_MEDIA_BYTES + chunk.byteLength) {
          controller.close();
          return;
        }

        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });

    const { fetch } = recordingFetch([
      new Response(null, { status: 200, headers: { "content-type": "video/mp4" } }),
      new Response(body, { status: 200, headers: { "content-type": "video/mp4" } }),
    ]);

    const result = await resolveInspirationUrl("https://example.com/stream.mp4", {
      fetch,
      lookup: publicLookup,
    });

    expect(result).toEqual({ kind: "refused", reason: "too_large" });
  });
});

describe("resolveInspirationUrl generic media", () => {
  it("downloads a public direct media URL", async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const { fetch, calls } = recordingFetch([
      headResponse("video/mp4", bytes.byteLength),
      mediaResponse(bytes, "video/mp4; charset=binary"),
    ]);

    const result = await resolveInspirationUrl(
      "https://example.com/clips/Air_Squat-01.mp4",
      { fetch, lookup: publicLookup },
    );

    expect(result).toMatchObject({
      kind: "media",
      resolver: "generic",
      mime: "video/mp4",
      title: "Air Squat 01",
    });
    expect(result.kind === "media" ? [...result.bytes] : []).toEqual([...bytes]);
    expect(calls.map((call) => call.method)).toEqual(["HEAD", "GET"]);
    // Redirects are followed by hand so every hop is re-checked.
    expect(calls.every((call) => call.redirect === "manual")).toBe(true);
  });

  it("follows a redirect and re-checks the host it points at", async () => {
    const bytes = new Uint8Array([9, 9, 9]);
    const { fetch, calls } = recordingFetch([
      redirectResponse("https://cdn.example.com/final/goblet-squat.png"),
      headResponse("image/png", bytes.byteLength),
      mediaResponse(bytes, "image/png"),
    ]);

    const seen: string[] = [];
    const lookup: LookupFn = (hostname) => {
      seen.push(hostname);
      return Promise.resolve(PUBLIC_ADDRESS);
    };

    const result = await resolveInspirationUrl("https://example.com/short", {
      fetch,
      lookup,
    });

    expect(result).toMatchObject({
      kind: "media",
      mime: "image/png",
      title: "goblet squat",
    });
    // The initial host, the redirect target on the HEAD, and the same target
    // again on the GET: every hop is checked on its own request.
    expect(seen).toEqual(["example.com", "cdn.example.com", "cdn.example.com"]);
    expect(calls).toHaveLength(3);
  });

  it("refuses a redirect that points at a private host", async () => {
    const { fetch } = recordingFetch([
      redirectResponse("http://192.168.1.1/admin.mp4"),
    ]);

    const result = await resolveInspirationUrl("https://example.com/short", {
      fetch,
      lookup: publicLookup,
    });

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
  });

  it("refuses a redirect whose host resolves inside the network", async () => {
    const { fetch } = recordingFetch([
      redirectResponse("https://internal.example.com/admin.mp4"),
    ]);

    const lookup: LookupFn = (hostname) =>
      Promise.resolve(
        hostname === "example.com"
          ? PUBLIC_ADDRESS
          : [{ address: "172.16.4.4", family: 4 }],
      );

    const result = await resolveInspirationUrl("https://example.com/short", {
      fetch,
      lookup,
    });

    expect(result).toEqual({ kind: "refused", reason: "private_host" });
  });

  it("gives up after too many redirects", async () => {
    const { fetch } = recordingFetch([
      redirectResponse("https://example.com/1"),
      redirectResponse("https://example.com/2"),
      redirectResponse("https://example.com/3"),
      redirectResponse("https://example.com/4"),
    ]);

    const result = await resolveInspirationUrl("https://example.com/0", {
      fetch,
      lookup: publicLookup,
    });

    expect(result).toEqual({ kind: "refused", reason: "unreachable" });
  });

  it("falls through to the GET when the server refuses HEAD", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const { fetch } = recordingFetch([
      new Response("nope", { status: 405 }),
      mediaResponse(bytes, "video/webm"),
    ]);

    const result = await resolveInspirationUrl("https://example.com/clip.webm", {
      fetch,
      lookup: publicLookup,
    });

    expect(result).toMatchObject({ kind: "media", mime: "video/webm" });
  });
});
