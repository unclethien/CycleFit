/**
 * The signed-in user's id, as the client can see it offline.
 *
 * The server sets this beside the session cookie (src/server/auth/session.ts).
 * Reading it is what lets an offline cold start know which per-user IndexedDB
 * queue to open, in the one situation where `/api/auth/session` cannot answer:
 * a force-quit into airplane mode, which is the scenario the offline design
 * exists for.
 *
 * Not in the server module because that one is `server-only` — importing it
 * from a client component is a build error, and by design.
 */

/**
 * Declared here, not beside the session, because only this side can be imported
 * from both. `src/server/auth/session.ts` is `server-only`; a client component
 * importing it is a build error, and two copies of a cookie name that must
 * match is exactly the kind of duplication that drifts silently.
 */
export const USER_COOKIE_NAME = "cyclefit_user";

export function readUserIdCookie(cookieHeader?: string): string | null {
  const source = cookieHeader ?? documentCookie();
  if (source === null) return null;

  for (const part of source.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;

    if (part.slice(0, separator).trim() !== USER_COOKIE_NAME) continue;

    // Empty is the shape a cleared cookie can briefly take; it is not an id.
    const value = decodeURIComponent(part.slice(separator + 1).trim());
    return value === "" ? null : value;
  }

  return null;
}

/** Server renders have no `document`, and these shells really are rendered there. */
function documentCookie(): string | null {
  return typeof document === "undefined" ? null : document.cookie;
}
