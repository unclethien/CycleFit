import type {
  InspirationMimeType,
  InspirationResolver,
} from "@/lib/inspiration/contract";

import type {
  PublicHttpRefusal,
  PublicHttpRequest,
  PublicHttpResponse,
  PublicHttpResult,
} from "../public-http.ts";
import { parsePublicHttpUrl } from "./public-url.ts";

/**
 * The resolver contract (docs/INSPIRATION_PIPELINE.md "Why a resolver
 * abstraction").
 *
 * Scraping is never a hard dependency of the inbox: a resolver that cannot get
 * the bytes answers `upload_needed`, which is a normal outcome the screen turns
 * into "attach the file yourself", not a failure. `refused` is reserved for a
 * URL we will not touch at all — the wrong scheme, a host that resolves inside
 * the network, a type we do not serve, or a body over the cap.
 *
 * The transport and `lookup` are injected rather than imported so the tests can
 * point every one of those branches at fixture servers on loopback. Production
 * wiring (`index.ts`) only ever passes `requestPublicHttp`, whose policy admits
 * public addresses alone; the test-only factory is kept out of `src/` by lint.
 */

/** Media in hand: the bytes are ready to be stored. */
export type ResolvedInspirationMedia = {
  kind: "media";
  resolver: InspirationResolver;
  bytes: Uint8Array;
  mime: InspirationMimeType;
  title: string | null;
};

/** The link is understood but the bytes have to come from the user. */
export type InspirationUploadNeeded = {
  kind: "upload_needed";
  resolver: InspirationResolver;
  title: string | null;
};

export const RESOLUTION_REFUSAL_REASONS = [
  "not_http",
  "private_host",
  "unsupported_type",
  "too_large",
  "unreachable",
] as const;
export type ResolutionRefusalReason = (typeof RESOLUTION_REFUSAL_REASONS)[number];

export type InspirationResolutionRefused = {
  kind: "refused";
  reason: ResolutionRefusalReason;
};

export type InspirationResolution =
  ResolvedInspirationMedia | InspirationUploadNeeded | InspirationResolutionRefused;

/** The pinned transport's shape: `requestPublicHttp` in production. */
export type PublicHttp = (
  url: URL | string,
  request: PublicHttpRequest,
) => Promise<PublicHttpResult>;

/** `dns.promises.lookup(hostname, { all: true })`, narrowed to what we check. */
export type LookupFn = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;

export type ResolverDeps = { http: PublicHttp; lookup: LookupFn };

export type MediaResolver = {
  readonly name: InspirationResolver;
  canHandle(url: URL): boolean;
  resolve(url: URL, deps: ResolverDeps): Promise<InspirationResolution>;
};

export function refuse(reason: ResolutionRefusalReason): InspirationResolutionRefused {
  return { kind: "refused", reason };
}

/**
 * A page or file name turned into something worth showing as a title.
 *
 * Best-effort by design: it is a placeholder the user can overwrite, so an
 * unreadable basename becomes null rather than a guess.
 */
export function titleFromUrl(url: URL): string | null {
  const segment = url.pathname.split("/").filter(Boolean).at(-1);
  if (segment === undefined) return null;

  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // A malformed escape is not worth failing a resolution over.
  }

  const title = decoded
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/[-_+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return title === "" ? null : title.slice(0, 200);
}

/** Titles from a third party are text we store and display, so they are capped. */
export function cleanTitle(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;

  const title = raw.replace(/\s+/g, " ").trim();
  return title === "" ? null : title.slice(0, 200);
}

const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * The `user-agent` Node's `fetch` sent before the resolvers moved onto the
 * pinned transport. The rest of fetch's request headers are not copied, and no
 * `accept-encoding` is sent: there is no decompression step to bound, so a
 * body that arrives encoded anyway is refused (`isIdentityEncoded`), never
 * stored or parsed as it came.
 */
const USER_AGENT = "node";

export type HopRequest = {
  method: "HEAD" | "GET";
  accept: string;
  /** Per request, body included. */
  timeoutMs: number;
  maxBodyBytes: number;
  /** Shared by every hop, for a deadline that covers the whole chain. */
  signal?: AbortSignal;
};

export type HopOutcome =
  | { ok: true; response: PublicHttpResponse; url: URL }
  | { ok: false; reason: PublicHttpRefusal["reason"] };

/**
 * One request, following at most three redirects by hand.
 *
 * Every hop is a fresh call to the transport, so every hop resolves its own
 * name, checks every answer and connects only to what it checked — an open
 * redirect is where a public link turns into a request to the router. A
 * redirect's body is never wanted, so it is discarded the moment its
 * `Location` is read rather than holding the socket to the deadline. The
 * response handed back is the caller's to read or discard.
 */
export async function requestFollowingRedirects(
  start: URL,
  exchange: HopRequest,
  deps: ResolverDeps,
): Promise<HopOutcome> {
  let url = start;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: PublicHttpResult;

    try {
      response = await deps.http(url, {
        method: exchange.method,
        timeoutMs: exchange.timeoutMs,
        maxBodyBytes: exchange.maxBodyBytes,
        headers: { accept: exchange.accept, "user-agent": USER_AGENT },
        resolve: deps.lookup,
        ...(exchange.signal ? { signal: exchange.signal } : {}),
      });
    } catch {
      return { ok: false, reason: "unreachable" };
    }

    if (!response.ok) return { ok: false, reason: response.reason };
    if (!REDIRECT_STATUSES.has(response.status)) return { ok: true, response, url };

    const location = response.headers.get("location");
    response.discard();
    if (location === null) return { ok: false, reason: "unreachable" };

    let next: string;
    try {
      next = new URL(location, url).toString();
    } catch {
      return { ok: false, reason: "unreachable" };
    }

    const checked = parsePublicHttpUrl(next);
    if (!checked.ok) return { ok: false, reason: checked.reason };

    url = checked.url;
  }

  return { ok: false, reason: "unreachable" };
}

export const isSuccess = (status: number): boolean => status >= 200 && status < 300;

/**
 * Whether a body arrived as the bytes themselves: no `Content-Encoding`, or
 * only `identity`. Anything else is an encoding nobody asked for, and the
 * caller discards the response rather than decode it.
 */
export function isIdentityEncoded(headers: Headers): boolean {
  const header = headers.get("content-encoding");
  if (header === null) return true;

  return header
    .split(",")
    .map((coding) => coding.trim().toLowerCase())
    .every((coding) => coding === "" || coding === "identity");
}

/** oEmbed answers are a few hundred bytes; anything near this is not one. */
const MAX_OEMBED_BYTES = 64 * 1024;

/**
 * A title from a platform's public oEmbed endpoint.
 *
 * Shared by the platform resolvers, which all follow the same shape. The
 * endpoint is a constant of ours, but it is still reached through the pinned
 * transport with redirects followed by hand, because where it redirects is
 * the platform's choice and the user's URL rides along in the query. The
 * deadline is short because the title is a nicety and covers every hop, the
 * JSON is capped at 64 KiB, and any failure — refusal, network, status, an
 * encoded body, size, malformed JSON — answers null instead of propagating.
 * The user still gets the upload prompt, just without a name filled in.
 */
export async function fetchOembedTitle(
  endpoint: string,
  target: URL,
  deps: ResolverDeps,
  timeoutMs = 5_000,
): Promise<string | null> {
  try {
    const request = new URL(endpoint);
    request.searchParams.set("url", target.toString());
    request.searchParams.set("format", "json");

    const hop = await requestFollowingRedirects(
      request,
      {
        method: "GET",
        accept: "application/json",
        timeoutMs,
        maxBodyBytes: MAX_OEMBED_BYTES,
        signal: AbortSignal.timeout(timeoutMs),
      },
      deps,
    );
    if (!hop.ok) return null;

    if (!isSuccess(hop.response.status) || !isIdentityEncoded(hop.response.headers)) {
      hop.response.discard();
      return null;
    }

    const body = await hop.response.readBody();
    if (!body.ok) return null;

    const payload: unknown = JSON.parse(new TextDecoder().decode(body.bytes));

    if (typeof payload !== "object" || payload === null) return null;
    const title = (payload as { title?: unknown }).title;

    return typeof title === "string" ? cleanTitle(title) : null;
  } catch {
    return null;
  }
}
