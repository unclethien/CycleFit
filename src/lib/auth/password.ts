import { z } from "zod";

import { normalizeUsername } from "./username.ts";

/**
 * What a password has to be.
 *
 * Length only, deliberately: composition rules push people towards
 * `Password1!` and buy nothing a twelve-character minimum does not already buy.
 * The upper bound exists because the hash is scrypt and an unbounded input is
 * an unbounded amount of work per login attempt.
 *
 * Never trimmed — leading and trailing spaces are part of a password, and
 * silently dropping them here would refuse a password the user can type.
 *
 * Browser-safe: the register form and the Route Handler validate with this
 * same object.
 */
export const passwordSchema = z
  .string()
  .min(12, "Use at least 12 characters.")
  .max(256, "Use at most 256 characters.");

/**
 * Whether a password is just the username again.
 *
 * Applied as a refinement on the object schema rather than on the string,
 * because it needs both fields at once. Case-insensitive, since the username
 * is stored lower-case and `THIEN` as a password for `thien` is the same
 * guess.
 */
export function passwordMatchesUsername(password: string, username: string): boolean {
  return password.toLowerCase() === normalizeUsername(username);
}
