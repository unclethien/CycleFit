import { z } from "zod";

/**
 * What a user may call themselves.
 *
 * One rule, three writers: the two WebAuthn ceremony routes that create the
 * account and the account route that renames it later. It lived inline in both
 * ceremony routes before Settings could edit the name, and a rename that
 * accepted what registration refused would leave a name no re-registration
 * could reproduce.
 *
 * Browser-safe: the Settings sheet validates with the same object the Route
 * Handler re-validates with, so the two cannot drift.
 */
export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a name.")
  .max(80, "Use at most 80 characters.");
