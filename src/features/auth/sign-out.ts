import type { useRouter } from "next/navigation";

import { documentAccountCoordinator } from "@/features/auth/account-provider";
import {
  loginPathAfterSignOut,
  type DeviceClearFlag,
} from "@/features/auth/device-clear-notice";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { toast } from "@/features/ui/sheet-store";
import { activeAccount } from "@/lib/auth/active-account";
import { replaceDocumentLocation } from "@/lib/auth/document-navigation";
import { removeDeviceData } from "@/lib/offline/device-data";
import { clearOnboardingDraft } from "@/lib/onboarding/draft-storage";
import { existingPushSubscription } from "@/lib/push/client";
import { pushUnsubscribeSchema } from "@/lib/push/contract";

type AppRouter = ReturnType<typeof useRouter>;

/** What became of this device's offline data, when removing it was asked for. */
export type DeviceClearOutcome = "cleared" | "failed" | "timed-out";

export type SignOutResult =
  | { signedOut: true; deviceData?: DeviceClearOutcome }
  | { signedOut: false; message: string };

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

/** The longest a sign-out waits for the browser to drop its push subscription. */
const UNSUBSCRIBE_WAIT_MS = 2000;

/** The longest a sign-out waits for the browser to say whether it is subscribed. */
const SUBSCRIPTION_READ_WAIT_MS = 1000;

const OFFLINE =
  "You're offline, so CycleFit couldn't sign you out. You're still signed in on this device.";
const REFUSED = "Sign-out didn't go through. You're still signed in.";

/**
 * Ends the session and leaves for the login screen, as one account transition.
 *
 * 0. Read this browser's push subscription, if it has one. Reading changes
 *    nothing, and once `begin` runs nothing may act for this account. A browser
 *    that does not answer is not waited on: the sign-out goes ahead and names
 *    no endpoint.
 * 1. `begin`, which blocks this account's screens at once and tells other tabs
 *    to recheck. When the device's data is to be removed, the destination
 *    already says it may remain, and stays that way until the removal is
 *    confirmed: another tab's recheck can replace this document at any moment
 *    after the session ends, and a departure before the data is known to be
 *    gone must not look like a clean one.
 * 2. Stop the sync engine and forget its queue handle, before the session
 *    changes, so no new delivery of this user's queued operations starts. One
 *    already in flight carries their queue-owner header, which any other
 *    session is refused under. That is all it does to the queue: the rows
 *    are theirs, named after them, and wait on the device for them to sign
 *    back in. Nothing in IndexedDB or site storage is deleted.
 * 3. Ask the server to end the session, and check the answer. The request
 *    names this browser's push endpoint, and the server forgets it for this
 *    account in the same request, so the next person to hold the device does
 *    not receive this account's notifications.
 * 4. Ended → the browser drops its subscription, best effort, and the
 *    device's data goes when that was asked for. Both run here, before
 *    `verify`, because a verification that finds nobody signed in replaces the
 *    document at once: work left until after it would race the navigation,
 *    and its outcome could no longer reach the login screen. When the data
 *    is confirmed gone, the transition's destination is re-aimed at the plain
 *    login address; when it failed, at the address that says so.
 * 5. `verify`: the server, not the logout response, says who is signed in now.
 * 6. Signed out → a fresh document on the login screen. Still signed in — the
 *    request failed, was refused or never left the device — → nothing was
 *    changed: the account comes back in a fresh epoch, still subscribed, and
 *    the user is told plainly that they are still signed in. Resolving fetch is
 *    not evidence the session ended.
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
  const subscription = await readSubscription();
  const clearing = options.removeDeviceData === true && leaving !== null;

  coordinator?.begin({
    destination: loginPathAfterSignOut(LOGIN_PATH, clearing ? "timed-out" : null),
  });
  resetSyncEngine();

  let logout: "ended" | "refused" | "unreachable";
  try {
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      // Named even when there is no body: a proxy may frame a bodiless write
      // as chunked, and the server judges a write by the type it declares.
      headers: { "content-type": "application/json" },
      ...logoutBody(subscription),
      cache: "no-store",
      credentials: "same-origin",
    });
    logout = response.ok ? "ended" : "refused";
  } catch {
    logout = "unreachable";
  }

  // The server has ended this session and forgotten this browser's endpoint, so
  // the device can be left now. Should `verify` still find someone signed in (a
  // second session cookie), the endpoint is gone on the server already and the
  // data the person chose to erase stays erased; they are told to try again.
  const left =
    logout === "ended"
      ? { deviceData: await leaveDevice(subscription, leaving, options) }
      : null;

  if (coordinator === null) {
    // Only outside the app's providers; there is no account state to settle.
    if (left !== null) {
      replaceDocumentLocation(
        loginPathAfterSignOut(LOGIN_PATH, flagFor(left.deviceData)),
      );
      return signedOutWith(left.deviceData);
    }
    return { signedOut: false, message: logout === "unreachable" ? OFFLINE : REFUSED };
  }

  // Where the departure the verification finds will send the document. A clear
  // began under the address for one still waiting, so it is re-aimed only once
  // its outcome is known to be something else.
  const flag = left !== null ? flagFor(left.deviceData) : clearing ? "timed-out" : null;
  if (left !== null && clearing && flag !== "timed-out") {
    coordinator.begin({ destination: loginPathAfterSignOut(LOGIN_PATH, flag) });
  }

  await coordinator.verify();
  const answer = coordinator.getAcceptedSession();
  // The server's own answer decides when it gave one; otherwise the logout
  // response is the only evidence there is.
  const signedOut = answer !== null ? answer.user === null : logout === "ended";

  if (signedOut) {
    // Signed out although the logout itself did not answer: the session went
    // some other way, and the device is left as the person asked all the same.
    // The document is already on its way; a removal started this late leaves
    // under the address that says the data may remain.
    const deviceData =
      left !== null
        ? left.deviceData
        : await leaveDevice(subscription, leaving, options);
    coordinator.replaceDocument(loginPathAfterSignOut(LOGIN_PATH, flag));
    return signedOutWith(deviceData);
  }

  const message = logout === "unreachable" ? OFFLINE : REFUSED;
  // A departure the verification found — someone else signed in meanwhile —
  // is already replacing the document; there is nobody left to tell.
  if (!coordinator.isBlocked()) toast(message);
  return { signedOut: false, message };
}

/**
 * This browser's push subscription, or null when it has none or does not say in
 * time. A browser that never answers must not turn the Sign out tap into
 * nothing: without an endpoint the session still ends, and the subscription is
 * left for the server to drop when a send to it fails.
 */
async function readSubscription(): Promise<PushSubscription | null> {
  let found: PushSubscription | null = null;
  const reading = existingPushSubscription().then((subscription) => {
    found = subscription;
  });
  const answered = await settleWithin(reading, SUBSCRIPTION_READ_WAIT_MS);
  return answered ? found : null;
}

/**
 * The logout request's body: this browser's push endpoint when it has one the
 * server could have stored, and no body otherwise, exactly as before.
 */
function logoutBody(subscription: PushSubscription | null): { body?: string } {
  const endpoint = pushUnsubscribeSchema.shape.endpoint.safeParse(
    subscription?.endpoint,
  );
  return endpoint.success
    ? { body: JSON.stringify({ pushEndpoint: endpoint.data }) }
    : {};
}

function flagFor(outcome: DeviceClearOutcome | null): DeviceClearFlag | null {
  return outcome === "failed" || outcome === "timed-out" ? outcome : null;
}

function signedOutWith(deviceData: DeviceClearOutcome | null): SignOutResult {
  return deviceData === null ? { signedOut: true } : { signedOut: true, deviceData };
}

/**
 * What a confirmed sign-out leaves behind on this device, run only once the
 * session is gone: the push subscription goes, and the offline data too when
 * that was asked for. Both at once, and neither can keep the person here.
 */
async function leaveDevice(
  subscription: PushSubscription | null,
  owner: string | null,
  options: SignOutOptions,
): Promise<DeviceClearOutcome | null> {
  clearOnboardingDraft();
  const [, deviceData] = await Promise.all([
    unsubscribe(subscription),
    clearDevice(owner, options),
  ]);
  return deviceData;
}

/**
 * Drops this browser's push subscription, best effort.
 *
 * The server already forgot the endpoint in the logout request, so nothing is
 * sent to it whatever happens here; a subscription the browser keeps is a dead
 * one. A refusal is logged and swallowed, and a browser that never answers is
 * not waited on: neither undoes nor delays the sign-out.
 */
async function unsubscribe(subscription: PushSubscription | null): Promise<void> {
  if (subscription === null) return;
  try {
    await settleWithin(subscription.unsubscribe(), UNSUBSCRIBE_WAIT_MS);
  } catch (error) {
    console.warn("Could not unsubscribe this browser from notifications.", error);
  }
}

/**
 * The optional second half of a sign-out, run only once the session is gone.
 *
 * A failure is logged and reported, not thrown: the person is signed out either
 * way, and stranding them on a screen for an account that no longer has a
 * session would be worse than leaving the files. The login screen tells them
 * what may remain and how to remove it.
 */
async function clearDevice(
  owner: string | null,
  options: SignOutOptions,
): Promise<DeviceClearOutcome | null> {
  if (options.removeDeviceData !== true || owner === null) return null;

  try {
    // Another open tab can hold the database and leave the delete waiting. The
    // request stays queued in the browser and finishes when that tab lets go, so
    // the sign-out does not wait on it any longer than this.
    const settled = await settleWithin(removeDeviceData(owner), DEVICE_CLEAR_WAIT_MS);
    return settled ? "cleared" : "timed-out";
  } catch (error) {
    console.warn("Could not remove this device's offline data.", error);
    return "failed";
  }
}

/**
 * Whether `work` finished within `ms`: true when it did, false when the wait ran
 * out first. A rejection inside the window rejects; one after it is ignored.
 */
async function settleWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  // The loser of the race must not surface as an unhandled rejection.
  work.catch(() => undefined);
  try {
    return await Promise.race([work.then(() => true as const), expired]);
  } finally {
    clearTimeout(timer);
  }
}
