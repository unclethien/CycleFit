import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Whether `presented` is the operator's configured secret.
 *
 * Both sides are hashed first so the comparison is over equal-length digests,
 * which `timingSafeEqual` requires and which keeps the secret's length out of
 * the timing. A secret that is not configured matches nothing, not even an
 * absent or empty presentation: every gate built on this stays shut until the
 * operator sets its secret, because a gate that opens for anyone would be worse
 * than none.
 */
export function matchesSecret(
  expected: string | undefined,
  presented: string | undefined,
): boolean {
  if (expected === undefined || presented === undefined) return false;

  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(expected), digest(presented));
}
