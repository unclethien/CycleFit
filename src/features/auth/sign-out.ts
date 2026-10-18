import type { useRouter } from "next/navigation";

import { documentAccountCoordinator } from "@/features/auth/account-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import { activeAccount } from "@/lib/auth/active-account";
import { replaceDocumentLocation } from "@/lib/auth/document-navigation";
import { removeDeviceData } from "@/lib/offline/device-data";

type AppRouter = ReturnType<typeof useRouter>;

export type SignOutResult = { signedOut: true } | { signedOut: false; message: string };

export type SignOutOptions = {
  /**
   * Also delete this device's offline data for the account once the session is
   * gone: the queue, the snapshot and the local copies beside them. Anything
   * queued and not yet synced goes with it.
   */
  removeDeviceData?: boolean;
};

const LOGIN_PATH = "/login";

/** The longest a sign-out waits for the device's data to be deleted. */
const DEVICE_CLEAR_WAIT_MS = 4000;

const OFFLINE =
  "You're offline, so CycleFit couldn't sign you out. You're still signed in on this device.";
const REFUSED = "Sign-out didn't go through. You're still signed in.";

/**
 * Ends the session and leaves for the login screen, as one account transition.
 *
 * 1. `begin`, which blocks this account's screens at once and tells other tabs
 *    to recheck.
 * 2. Stop the sync engine and forget its queue handle, before the session
 *    changes, so no new delivery of this user's queued operations starts. One
 *    already in flight carries their queue-owner header, which any other
 *    session is refused under. That is all it does to the queue: the rows
 *    are theirs, named after them, and wait on the device for them to sign
 *    back in. Nothing in IndexedDB or site storage is deleted.
 * 3. Ask the server to end the session, and check the answer.
 * 4. `verify`: the server, not the logout response, says who is signed in now.
 * 5. Signed out → a fresh document on the login screen. Still signed in — the
 *    request failed, was refused or never left the device — → the account
 *    comes back in a fresh epoch and the user is told plainly that they are
 *    still signed in. Resolving fetch is not evidence the session ended.
 *
 * The router is accepted for the callers' sake and not used: the navigation is
 * a full-document one, so nothing rendered for this account survives it.
 */
export async function signOut(
  router?: AppRouter,
  options: SignOutOptions = {},
): Promise<SignOutResult> {
  void router;
  const coordinator = documentAccountCoordinator();
  // Read before the account is torn down: afterwards nothing says whose data it was.
  const leaving = activeAccount()?.ownerId ?? null;

  coordinator?.begin({ destination: LOGIN_PATH });
  resetSyncEngine();

  let logout: "ended" | "refused" | "unreachable";
  try {
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      // Named although there is no body: a proxy may frame a bodiless write as
      // chunked, and the server judges a write by the type it declares.
      headers: { "content-type": "application/json" },
      cache: "no-store",
      credentials: "same-origin",
    });
    logout = response.ok ? "ended" : "refused";
  } catch {
    logout = "unreachable";
  }

  if (coordinator === null) {
    // Only outside the app's providers; there is no account state to settle.
    if (logout === "ended") {
      await clearDevice(leaving, options);
      replaceDocumentLocation(LOGIN_PATH);
      return { signedOut: true };
    }
    return { signedOut: false, message: logout === "unreachable" ? OFFLINE : REFUSED };
  }

  await coordinator.verify();
  const answer = coordinator.getAcceptedSession();
  // The server's own answer decides when it gave one; otherwise the logout
  // response is the only evidence there is.
  const signedOut = answer !== null ? answer.user === null : logout === "ended";

  if (signedOut) {
    await clearDevice(leaving, options);
    coordinator.replaceDocument(LOGIN_PATH);
    return { signedOut: true };
  }

  const message = logout === "unreachable" ? OFFLINE : REFUSED;
  // A departure the verification found — someone else signed in meanwhile —
  // is already replacing the document; there is nobody left to tell.
  if (!coordinator.isBlocked()) toast(message);
  return { signedOut: false, message };
}

/**
 * The optional second half of a sign-out, run only once the session is gone.
 *
 * A failure is logged and swallowed: the person is signed out either way, and
 * stranding them on a screen for an account that no longer has a session would
 * be worse than leaving the files for the next sign-out to take.
 */
async function clearDevice(
  owner: string | null,
  options: SignOutOptions,
): Promise<void> {
  if (options.removeDeviceData !== true || owner === null) return;

  try {
    // Another open tab can hold the database and leave the delete waiting. The
    // request stays queued in the browser and finishes when that tab lets go, so
    // the sign-out does not wait on it any longer than this.
    await Promise.race([
      removeDeviceData(owner),
      new Promise<void>((resolve) => setTimeout(resolve, DEVICE_CLEAR_WAIT_MS)),
    ]);
  } catch (error) {
    console.warn("Could not remove this device's offline data.", error);
  }
}
