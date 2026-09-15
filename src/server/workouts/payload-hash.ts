import "server-only";
import { createHash } from "node:crypto";

/**
 * Payload fingerprinting for the operation ledger (docs/OFFLINE_SYNC.md §7).
 *
 * `client_operations.payload_hash` exists so an audit path can notice the same
 * operation id arriving with different contents — a client bug rather than a
 * retry. That only works if the same logical payload always produces the same
 * hash, so the JSON is canonicalized first: two requests that differ only in
 * key order describe the same write and must not look like tampering.
 *
 * Array order is preserved, because it is meaningful — the set rows of an
 * exercise are ordered, and reordering them is a different payload.
 */

/**
 * Bounds the recursion.
 *
 * The deepest real payload is a `start_session` carrying a frozen start
 * context: operation → payload → startContext → baseSlots → slot →
 * plannedSets → items → item, which reaches eight. The limit is left well
 * clear of that so a legitimate payload can never trip it; it exists to stop
 * a hostile or corrupt one from recursing without end.
 */
const MAX_DEPTH = 12;

export function canonicalizeJson(value: unknown, depth = 0): string {
  if (depth > MAX_DEPTH) {
    throw new Error("Operation payload is nested more deeply than any real payload");
  }

  if (value === null) return "null";

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item, depth + 1)).join(",")}]`;
  }

  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      // `undefined` has no JSON representation, so a key holding it is absent
      // rather than null — matching what JSON.stringify would have dropped.
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    return `{${entries
      .map(
        ([key, item]) => `${JSON.stringify(key)}:${canonicalizeJson(item, depth + 1)}`,
      )
      .join(",")}}`;
  }

  // Numbers, strings and booleans; JSON.stringify handles escaping.
  return JSON.stringify(value) ?? "null";
}

/** Hex sha256 of the canonicalized payload. */
export function hashPayload(payload: unknown): string {
  return createHash("sha256").update(canonicalizeJson(payload)).digest("hex");
}
