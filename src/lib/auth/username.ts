import { z } from "zod";

/**
 * The name a user signs in with.
 *
 * Separate from the display name because the two answer different questions:
 * a display name is how the app greets someone and may be rewritten in
 * Settings, while this is the handle a login form and the per-name rate-limit
 * key are typed against, so it has to be stable and unambiguous. Lower-case
 * only — `Thien` and `thien` must never be two accounts — and the character
 * set is the one that survives a URL, a shell argument and a recovery script
 * without quoting.
 *
 * Browser-safe: the register form validates with the same object the Route
 * Handler re-validates with, so the two cannot drift.
 */
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Use at least 3 characters.")
  .max(32, "Use at most 32 characters.")
  .regex(
    /^[a-z0-9._-]{3,32}$/,
    "Use only lowercase letters, numbers, dots, dashes and underscores.",
  );

/**
 * The stored form of a typed-in name.
 *
 * Used where a name is looked up or keyed rather than validated — the login
 * lookup, the per-name rate-limit key, the decoy path — so that a caller who
 * typed `  Thien ` reaches the same row and the same limiter bucket as one who
 * typed `thien`.
 */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}
