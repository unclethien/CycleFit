import {
  INSPIRATION_MIME_TYPES,
  MAX_URL_MEDIA_BYTES,
  type InspirationMimeType,
} from "@/lib/inspiration/contract";

import { assertPublicAddress, parsePublicHttpUrl } from "./public-url.ts";
import {
  refuse,
  titleFromUrl,
  type InspirationResolution,
  type MediaResolver,
  type ResolverDeps,
} from "./types.ts";

/**
 * Any direct media URL on a public host.
 *
 * The last resolver in the chain and the only one that downloads anything, so
 * it carries all of the transport rules: three redirects at most with the
 * address of every hop re-checked, a content type from the whitelist, and a cap
 * enforced twice — once against `Content-Length`, which a server may lie about,
 * and once against the bytes actually read, which it cannot.
 */

const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT_MS = 20_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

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

type HopOutcome =
  | { ok: true; response: Response; url: URL }
  | { ok: false; refusal: InspirationResolution };

/**
 * One request, following redirects by hand.
 *
 * `redirect: "manual"` is the point: letting fetch follow them would send the
 * later hops without the host checks, which is where an open redirect turns
 * into a request to the router.
 */
async function request(
  method: "HEAD" | "GET",
  startUrl: URL,
  deps: ResolverDeps,
): Promise<HopOutcome> {
  let url = startUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const address = await assertPublicAddress(url.hostname, deps.lookup);
    if (!address.ok) return { ok: false, refusal: refuse(address.reason) };

    let response: Response;

    try {
      response = await deps.fetch(url, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { accept: Object.keys(INSPIRATION_MIME_TYPES).join(", ") },
      });
    } catch {
      return { ok: false, refusal: refuse("unreachable") };
    }

    if (!REDIRECT_STATUSES.has(response.status)) return { ok: true, response, url };

    const location = response.headers.get("location");
    if (location === null) return { ok: false, refusal: refuse("unreachable") };

    let next: string;
    try {
      next = new URL(location, url).toString();
    } catch {
      return { ok: false, refusal: refuse("unreachable") };
    }

    const checked = parsePublicHttpUrl(next);
    if (!checked.ok) return { ok: false, refusal: refuse(checked.reason) };

    url = checked.url;
  }

  return { ok: false, refusal: refuse("unreachable") };
}

/**
 * The body, or `null` when it runs past the cap.
 *
 * Read in chunks and abandoned the moment the total is exceeded, so a server
 * that streams 4 GB while claiming 1 MB costs us the cap and not the disk.
 */
async function readCappedBody(response: Response): Promise<Uint8Array | null> {
  const body = response.body;

  if (body === null) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    return buffer.byteLength > MAX_URL_MEDIA_BYTES ? null : buffer;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;

      total += value.byteLength;
      if (total > MAX_URL_MEDIA_BYTES) return null;

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

export async function resolveGenericMedia(
  url: URL,
  deps: ResolverDeps,
): Promise<InspirationResolution> {
  const head = await request("HEAD", url, deps);
  if (!head.ok) return head.refusal;

  // A HEAD that is refused or unimplemented is not an answer about the file:
  // plenty of servers only answer GET. The checks below then run on the GET
  // response instead, which is the one that matters anyway.
  if (head.response.ok) {
    if (mimeFromHeader(head.response.headers.get("content-type")) === null) {
      return refuse("unsupported_type");
    }

    if (declaredLengthOverCap(head.response.headers.get("content-length"))) {
      return refuse("too_large");
    }
  }

  const get = await request("GET", head.url, deps);
  if (!get.ok) return get.refusal;
  if (!get.response.ok) return refuse("unreachable");

  const mime = mimeFromHeader(get.response.headers.get("content-type"));
  if (mime === null) return refuse("unsupported_type");

  if (declaredLengthOverCap(get.response.headers.get("content-length"))) {
    return refuse("too_large");
  }

  let bytes: Uint8Array | null;

  try {
    bytes = await readCappedBody(get.response);
  } catch {
    return refuse("unreachable");
  }

  if (bytes === null) return refuse("too_large");
  if (bytes.byteLength === 0) return refuse("unreachable");

  return {
    kind: "media",
    resolver: "generic",
    bytes,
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
