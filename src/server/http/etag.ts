import { createHash } from "node:crypto";

/**
 * A strong validator for a response body: a quoted digest of its exact bytes.
 *
 * The body is what is hashed, not the data it was built from, so two requests
 * that build the same snapshot get the same tag and any change to a single
 * character of it gets another.
 */
export function etagOf(body: string): string {
  return `"${createHash("sha256").update(body).digest("base64url")}"`;
}

/**
 * Whether an `If-None-Match` header names `etag`, by the weak comparison that
 * RFC 9110 prescribes for it: a `W/` prefix is ignored on both sides, `*`
 * matches anything, and the header may carry a comma-separated list. A proxy
 * that recompresses a response turns a strong tag weak, and the client's copy is
 * still the same body.
 */
export function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (header === null) return false;

  const wanted = opaqueTag(etag);
  return header.split(",").some((candidate) => {
    const trimmed = candidate.trim();
    return trimmed === "*" || opaqueTag(trimmed) === wanted;
  });
}

function opaqueTag(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag;
}
