import type { AccountCoordinator } from "@/lib/auth/account-state";

/**
 * Signs in — with a password, a passkey, or by creating the account — as one
 * account transition, and finishes with a fresh document.
 *
 * The order is the contract (src/lib/auth/account-state.ts):
 *
 * 1. `begin` before any credential is sent, so nothing asked about the old
 *    session can be applied after the new one exists, and other tabs recheck.
 * 2. The credential request.
 * 3. `verify`, outside every query cache, so this document and every tab that
 *    hears about it settle on whoever the server now says is signed in.
 * 4. A full-document navigation to `destination`: Next's client router cache,
 *    server-rendered props and module-level stores were all built before the
 *    sign-in, and a soft navigation would keep them.
 *
 * When the credentials are refused — `send` resolves false or throws — the
 * transition settles back on whoever the server still holds and the public
 * page stays as it was, with its error. One exception: if the server now
 * names someone after all (the request went through and only its response was
 * lost), the sign-in happened, and the destination is where to go.
 *
 * Resolves true when the document is being replaced.
 */
export async function signInThenReplace(
  coordinator: AccountCoordinator,
  destination: string,
  send: () => Promise<boolean>,
): Promise<boolean> {
  coordinator.begin({ destination });

  let refusal: unknown = null;
  let sent = false;
  try {
    sent = await send();
  } catch (error) {
    refusal = error;
  }

  const settled = await coordinator.verify();

  if (sent || settled.state.status === "verified") {
    coordinator.replaceDocument(destination);
    return true;
  }

  if (refusal !== null) throw refusal;
  return false;
}
