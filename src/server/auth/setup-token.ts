import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

import { env } from "@/server/env";

/**
 * The optional gate on first-user registration (`SETUP_TOKEN`).
 *
 * Without it the first visitor to an instance with no users becomes its
 * administrator, which is right for a local install and a bet on a public
 * origin. With it, that window needs a secret only the operator holds. Nothing
 * here applies once a user exists: from then on registration needs an invite,
 * exactly as before.
 */

/** True when an operator has asked for the empty-instance window to be gated. */
export function setupTokenRequired(): boolean {
  return env.SETUP_TOKEN !== undefined;
}

/**
 * Whether `presented` is the configured token.
 *
 * Both sides are hashed first so the comparison is over equal-length digests,
 * which `timingSafeEqual` requires and which keeps the token's length out of
 * the timing. An instance with no token configured matches nothing: the caller
 * asks `setupTokenRequired` first, and a gate that opens for anyone would be
 * worse than none.
 */
export function matchesSetupToken(presented: string | undefined): boolean {
  const expected = env.SETUP_TOKEN;
  if (expected === undefined || presented === undefined) return false;

  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(expected), digest(presented));
}
