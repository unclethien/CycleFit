import {
  INSPIRATION_MIME_TYPES,
  MAX_URL_MEDIA_BYTES,
  type InspirationMimeType,
} from "@/lib/inspiration/contract";

import {
  isIdentityEncoded,
  isSuccess,
  refuse,
  requestFollowingRedirects,
  titleFromUrl,
  type HopOutcome,
  type InspirationResolution,
  type MediaResolver,
  type ResolverDeps,
} from "./types.ts";

/**
 * Any direct media URL on a public host.
 *
 * The last resolver in the chain and the only one that downloads anything, so
 * it carries all of the transport rules: every request — the HEAD, the GET and
 * each of at most three redirects — goes through the pinned transport, which
 * checks the addresses it connects to on that very connection; a content type
 * from the whitelist; and a cap enforced twice — once against
 * `Content-Length`, which a server may lie about, and once against the bytes
 * actually read, which it cannot. Every response not read is discarded, so a
 * refusal closes its connection rather than leaving it to the deadline.
 */

const REQUEST_TIMEOUT_MS = 20_000;
const MEDIA_ACCEPT = Object.keys(INSPIRATION_MIME_TYPES).join(", ");

function mimeFromHeader(header: string | null): InspirationMimeType | null {
  if (header === null) return null;

  const mime = header.split(";")[0]?.trim().toLowerCase() ?? "";
  return mime in INSPIRATION_MIME_TYPES ? (mime as InspirationMimeType) : null;
}

/** A declared length over the cap saves the download entirely. */
function declaredLengthOverCap(header: string | null): boolean {
  if (header === null) return false;

  const length = Number.parseInt(header, 10);
  return Number.isFinite(length) && length > MAX_URL_MEDIA_BYTES;
}

function request(
  method: "HEAD" | "GET",
  url: URL,
  deps: ResolverDeps,
): Promise<HopOutcome> {
  return requestFollowingRedirects(
    url,
    {
      method,
      accept: MEDIA_ACCEPT,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBodyBytes: MAX_URL_MEDIA_BYTES,
    },
    deps,
  );
}

export async function resolveGenericMedia(
  url: URL,
  deps: ResolverDeps,
): Promise<InspirationResolution> {
  const head = await request("HEAD", url, deps);
  if (!head.ok) return refuse(head.reason);

  // Only the headers matter. A HEAD is never read: a declared length past the
  // cap would read as `too_large` even when the HEAD itself was refused.
  head.response.discard();

  // A HEAD that is refused or unimplemented is not an answer about the file:
  // plenty of servers only answer GET. The checks below then run on the GET
  // response instead, which is the one that matters anyway.
  if (isSuccess(head.response.status)) {
    if (mimeFromHeader(head.response.headers.get("content-type")) === null) {
      return refuse("unsupported_type");
    }

    if (declaredLengthOverCap(head.response.headers.get("content-length"))) {
      return refuse("too_large");
    }
  }

  const get = await request("GET", head.url, deps);
  if (!get.ok) return refuse(get.reason);

  const response = get.response;
  if (!isSuccess(response.status)) {
    response.discard();
    return refuse("unreachable");
  }

  const mime = mimeFromHeader(response.headers.get("content-type"));
  if (mime === null) {
    response.discard();
    return refuse("unsupported_type");
  }

  // An encoded body would be stored as it came, still compressed, under a
  // media type it is not; refused rather than decoded.
  if (!isIdentityEncoded(response.headers)) {
    response.discard();
    return refuse("unreachable");
  }

  if (declaredLengthOverCap(response.headers.get("content-length"))) {
    response.discard();
    return refuse("too_large");
  }

  // Capped as it arrives: the socket is destroyed at the first chunk past the
  // cap, so a server that streams 4 GB while claiming 1 MB costs us the cap.
  const body = await response.readBody();
  if (!body.ok) return refuse(body.reason);
  if (body.bytes.byteLength === 0) return refuse("unreachable");

  return {
    kind: "media",
    resolver: "generic",
    bytes: body.bytes,
    mime,
    title: titleFromUrl(get.url),
  };
}

export const genericResolver: MediaResolver = {
  name: "generic",
  /** The fallback: every URL that got past the public-URL rules lands here. */
  canHandle: () => true,
  resolve: resolveGenericMedia,
};
