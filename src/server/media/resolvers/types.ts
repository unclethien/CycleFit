import type {
  InspirationMimeType,
  InspirationResolver,
} from "@/lib/inspiration/contract";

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
 * `fetch` and `lookup` are injected rather than imported so the unit tests can
 * cover every one of those branches without opening a socket.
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

export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** `dns.promises.lookup(hostname, { all: true })`, narrowed to what we check. */
export type LookupFn = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;

export type ResolverDeps = { fetch: FetchFn; lookup: LookupFn };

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

/**
 * A title from a platform's public oEmbed endpoint.
 *
 * Shared by the platform resolvers, which all follow the same shape: the
 * endpoint is a constant of ours (never user input, so no host checks apply),
 * the timeout is short because the title is a nicety, and any failure — network,
 * status, malformed JSON — answers null instead of propagating. The user still
 * gets the upload prompt, just without a name filled in.
 */
export async function fetchOembedTitle(
  endpoint: string,
  target: URL,
  deps: ResolverDeps,
  timeoutMs = 5_000,
): Promise<string | null> {
  const request = new URL(endpoint);
  request.searchParams.set("url", target.toString());
  request.searchParams.set("format", "json");

  try {
    const response = await deps.fetch(request, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json" },
    });

    if (!response.ok) return null;

    const payload: unknown = await response.json();

    if (typeof payload !== "object" || payload === null) return null;
    const title = (payload as { title?: unknown }).title;

    return typeof title === "string" ? cleanTitle(title) : null;
  } catch {
    return null;
  }
}
