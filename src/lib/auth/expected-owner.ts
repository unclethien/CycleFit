/**
 * The account a request was built for.
 *
 * Tabs share one session cookie, and the session can change between a screen
 * starting a request and the server receiving it: another tab signs in as
 * someone else, or a reauthentication picks a different passkey. A request that
 * names its intended owner lets the server refuse to act for anyone else.
 *
 * Optional, so a request without it behaves exactly as before. Once present it
 * is exact: the authenticated guards in `src/server/auth/middleware.ts` answer
 * 403 with `details.reason === ACCOUNT_MISMATCH_REASON` unless it equals the
 * session user's id — an empty value included, because a request that meant to
 * name an owner and named nobody is not one to guess about. A signed-out
 * request is still 401 first, so the reauthentication path is unchanged.
 *
 * Separate from `x-cyclefit-queue-owner` (src/lib/offline/queue-owner.ts),
 * which is mandatory on queue delivery and checked by those routes themselves.
 *
 * Declared outside `src/server` so client and server import one spelling.
 */
export const EXPECTED_OWNER_HEADER = "x-cyclefit-expected-owner";

/** Marks a 403 as "signed in as someone else", not "not allowed". */
export const ACCOUNT_MISMATCH_REASON = "account_mismatch";

/** The header pair an account-bound request carries. */
export function expectedOwnerHeaders(ownerId: string): Record<string, string> {
  return { [EXPECTED_OWNER_HEADER]: ownerId };
}
