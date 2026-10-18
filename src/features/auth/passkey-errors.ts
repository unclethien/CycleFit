import { HttpError } from "@/lib/query/client";

/**
 * Turns an authenticator failure into something a user can act on.
 *
 * `NotAllowedError` is the one worth special-casing: it covers both "the user
 * cancelled" and "the RP ID does not match this origin", and without a hint
 * the second looks like the first while actually being a deploy
 * misconfiguration (TRUENAS_DEPLOYMENT.md troubleshooting).
 */
export function describePasskeyError(error: unknown): string {
  // The server's own refusals are fixed sentences, written so they can be shown.
  if (error instanceof HttpError) return error.message;

  if (error instanceof Error) {
    if (error.name === "NotAllowedError") {
      return "Passkey prompt was dismissed or timed out. If this keeps happening, check that the site's domain matches PASSKEY_RP_ID.";
    }
    if (error.name === "InvalidStateError") {
      return "This device already has a passkey for this account.";
    }
  }

  // Anything else is the browser's or the authenticator's own text, which names
  // internals and differs by platform; one sentence covers it.
  return "Something went wrong with the passkey. Try again.";
}
