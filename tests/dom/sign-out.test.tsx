import "fake-indexeddb/auto";

import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signOut } from "@/features/auth/sign-out";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import type * as SyncEngineProviderModule from "@/features/offline/sync-engine-provider";
import { getUiState, resetUi } from "@/features/ui/sheet-store";
import { forgetOfflineDb, getOfflineDb } from "@/lib/offline/db";
import { enqueueOperation, listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import {
  ONBOARDING_DRAFT_KEY,
  writeOnboardingDraft,
} from "@/lib/onboarding/draft-storage";
import {
  allowDocumentReplacement,
  answerSession,
  documentReplacements,
  resetTestAccount,
  signedInAs,
  TestAccountProvider,
  testAccountCoordinator,
} from "../fixtures/account-provider";
import { completeSet } from "../fixtures/offline-operations";

/**
 * Sign-out is one account transition: block this account's screens, stop the
 * sync engine, ask the server to end the session, ask who is signed in now,
 * and only then leave — for a fresh `/login` document — or say plainly that
 * nothing changed. The queue is the user's, and survives it either way.
 */

vi.mock("next/navigation", () => ({ usePathname: () => "/settings" }));

vi.mock("@/features/offline/sync-engine-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof SyncEngineProviderModule>();
  return { ...actual, resetSyncEngine: vi.fn(actual.resetSyncEngine) };
});

const reset = vi.mocked(resetSyncEngine);

let owner: string;

function Screen() {
  return <p data-testid="private">Private screen</p>;
}

/** What happened, in order, across the logout request and the push stub. */
let timeline: string[] = [];

/** The logout route; `ended` also clears the companion cookie, as it does. */
function stubLogout(outcome: "ended" | "refused" | "unreachable") {
  const seen: {
    resetBeforeLogout: boolean;
    contentType: string | null;
    body?: unknown;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/auth/logout") throw new Error(`unexpected request: ${url}`);
      timeline.push("logout");
      seen.push({
        resetBeforeLogout: reset.mock.calls.length > 0,
        contentType: new Headers(init?.headers).get("content-type"),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (outcome === "unreachable") throw new TypeError("Failed to fetch");
      if (outcome === "refused") return new Response("{}", { status: 500 });
      document.cookie = "cyclefit_user=; max-age=0";
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }),
  );
  return seen;
}

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/this-browser";

/**
 * A browser that holds a push subscription for this origin.
 *
 * jsdom has no service worker or Push API, so the registration and the
 * subscription are stood in for with the shape `pushRegistration()` and
 * `getSubscription()` hand back; nothing else about the sign-out is doubled.
 */
function stubPushSubscription(unsubscribe: () => Promise<boolean> = async () => true) {
  const subscription = {
    endpoint: ENDPOINT,
    unsubscribe: vi.fn(async () => {
      timeline.push("unsubscribe");
      return unsubscribe();
    }),
  };
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", class {});
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      controller: null,
      getRegistration: () =>
        Promise.resolve({
          pushManager: {
            getSubscription: () => {
              timeline.push(
                testAccountCoordinator().isBlocked()
                  ? "read endpoint while blocked"
                  : "read endpoint",
              );
              return Promise.resolve(subscription);
            },
          },
        }),
    },
  });
  return subscription;
}

async function renderSignedIn(
  status: "verified" | "offline" = "verified",
): Promise<void> {
  render(<Screen />, { wrapper: TestAccountProvider });
  await act(async () => {
    await testAccountCoordinator().verify();
  });
  expect(testAccountCoordinator().getState()).toMatchObject({ ownerId: owner, status });
}

async function queueOneSet(): Promise<void> {
  await enqueueOperation(getOfflineDb(owner), {
    operation: completeSet(),
    queueGroup: newOperationId(),
  });
}

async function queuedRows(): Promise<number> {
  forgetOfflineDb();
  return (await listAllOps(getOfflineDb(owner))).length;
}

beforeEach(() => {
  timeline = [];
  owner = newOperationId();
  document.cookie = `cyclefit_user=${owner}`;
  window.localStorage.setItem("cyclefit.unrelated", "kept");
  reset.mockClear();
});

afterEach(() => {
  resetTestAccount();
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  window.localStorage.clear();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signing out", () => {
  it("stops the engine first, then leaves for a fresh login document", async () => {
    allowDocumentReplacement();
    const deleteDatabase = vi.spyOn(indexedDB, "deleteDatabase");
    const seen = stubLogout("ended");
    await queueOneSet();
    await renderSignedIn();

    let result: Awaited<ReturnType<typeof signOut>> | undefined;
    await act(async () => {
      result = await signOut();
    });

    expect(result).toEqual({ signedOut: true });
    // A bodiless write still names its type, so a proxy that frames it as
    // chunked cannot get it refused as an undeclared body.
    expect(seen).toEqual([
      { resetBeforeLogout: true, contentType: "application/json" },
    ]);
    expect(documentReplacements()).toEqual(["/login"]);
    expect(screen.queryByTestId("private")).toBeNull();
    // The queue is theirs to come back to; nothing on the device is wiped.
    expect(await queuedRows()).toBe(1);
    expect(deleteDatabase).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("cyclefit.unrelated")).toBe("kept");
  });

  it("says so, and stays signed in, when the server refuses", async () => {
    stubLogout("refused");
    await queueOneSet();
    await renderSignedIn();

    let result: Awaited<ReturnType<typeof signOut>> | undefined;
    await act(async () => {
      result = await signOut();
    });

    expect(result).toEqual({
      signedOut: false,
      message: "Sign-out didn't go through. You're still signed in.",
    });
    expect(getUiState().toastMessage).toBe(
      "Sign-out didn't go through. You're still signed in.",
    );
    expect(documentReplacements()).toEqual([]);
    expect(testAccountCoordinator().getState()).toMatchObject({
      ownerId: owner,
      status: "verified",
    });
    expect(testAccountCoordinator().isBlocked()).toBe(false);
    expect(screen.getByTestId("private")).toBeTruthy();
    expect(await queuedRows()).toBe(1);
  });

  it("does not claim a sign-out that never left the device", async () => {
    stubLogout("unreachable");
    answerSession({ kind: "unreachable" });
    await renderSignedIn("offline");

    let result: Awaited<ReturnType<typeof signOut>> | undefined;
    await act(async () => {
      result = await signOut();
    });

    expect(result).toEqual({
      signedOut: false,
      message:
        "You're offline, so CycleFit couldn't sign you out. You're still signed in on this device.",
    });
    expect(documentReplacements()).toEqual([]);
    expect(testAccountCoordinator().getState()).toMatchObject({ ownerId: owner });
    expect(screen.getByTestId("private")).toBeTruthy();
  });

  it("believes the server over the logout response", async () => {
    // The logout answered 200, but the session is still there — a second
    // cookie, a proxy that swallowed the Set-Cookie. The server's own answer
    // decides.
    stubLogout("ended");
    await renderSignedIn();
    answerSession(signedInAs(owner));

    let result: Awaited<ReturnType<typeof signOut>> | undefined;
    await act(async () => {
      result = await signOut();
    });

    expect(result).toMatchObject({ signedOut: false });
    expect(documentReplacements()).toEqual([]);
  });

  describe("and clearing this device", () => {
    it("removes the account's offline data once the server ended the session", async () => {
      allowDocumentReplacement();
      stubLogout("ended");
      window.localStorage.setItem(`cyclefit.draft.${owner}`, "mine");
      await queueOneSet();
      await renderSignedIn();

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut(undefined, { removeDeviceData: true });
      });

      expect(result).toEqual({ signedOut: true, deviceData: "cleared" });
      expect(documentReplacements()).toEqual(["/login"]);
      expect(await queuedRows()).toBe(0);
      expect(window.localStorage.getItem(`cyclefit.draft.${owner}`)).toBeNull();
      // Someone else's keys, and keys that name nobody, are not this account's.
      expect(window.localStorage.getItem("cyclefit.unrelated")).toBe("kept");
    });

    it("keeps everything when the server refuses to sign out", async () => {
      stubLogout("refused");
      window.localStorage.setItem(`cyclefit.draft.${owner}`, "mine");
      await queueOneSet();
      await renderSignedIn();

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut(undefined, { removeDeviceData: true });
      });

      expect(result).toMatchObject({ signedOut: false });
      expect(await queuedRows()).toBe(1);
      expect(window.localStorage.getItem(`cyclefit.draft.${owner}`)).toBe("mine");
    });

    it("still signs out when the data cannot be removed", async () => {
      allowDocumentReplacement();
      stubLogout("ended");
      vi.spyOn(indexedDB, "deleteDatabase").mockImplementation(() => {
        throw new Error("storage refused");
      });
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await renderSignedIn();

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut(undefined, { removeDeviceData: true });
      });

      expect(result).toEqual({ signedOut: true, deviceData: "failed" });
      // The login screen says the data may still be here, and how to remove it.
      expect(documentReplacements()).toEqual(["/login?device-clear=failed"]);
    });

    it("says so when removing the data outlasts the wait", async () => {
      allowDocumentReplacement();
      stubLogout("ended");
      await renderSignedIn();
      // Another tab holding the database leaves the delete waiting forever.
      vi.spyOn(indexedDB, "deleteDatabase").mockImplementation(
        () => ({}) as IDBOpenDBRequest,
      );
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        const signingOut = signOut(undefined, { removeDeviceData: true });
        await vi.advanceTimersByTimeAsync(4000);
        result = await signingOut;
      });

      expect(result).toEqual({ signedOut: true, deviceData: "timed-out" });
      expect(documentReplacements()).toEqual(["/login?device-clear=timed-out"]);
    });

    it("says the data may remain when another tab's recheck replaces the document mid-removal", async () => {
      allowDocumentReplacement();
      stubLogout("ended");
      await renderSignedIn();
      // Another tab holding the database leaves the delete waiting.
      vi.spyOn(indexedDB, "deleteDatabase").mockImplementation(
        () => ({}) as IDBOpenDBRequest,
      );
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      let midRemoval: readonly string[] = [];
      await act(async () => {
        const signingOut = signOut(undefined, { removeDeviceData: true });
        // The logout has answered and the delete is still waiting.
        await vi.advanceTimersByTimeAsync(100);
        // That other tab saw the session end and told this one to recheck.
        await testAccountCoordinator().verify();
        midRemoval = documentReplacements();
        await vi.advanceTimersByTimeAsync(4000);
        await signingOut;
      });

      // The document left before the data was known to be gone, and said so.
      expect(midRemoval).toEqual(["/login?device-clear=timed-out"]);
      expect(documentReplacements()).toEqual(["/login?device-clear=timed-out"]);
    });
  });

  describe("and this browser's push subscription", () => {
    it("reads the endpoint first, sends it with the logout, and unsubscribes after", async () => {
      allowDocumentReplacement();
      const seen = stubLogout("ended");
      const subscription = stubPushSubscription();
      await renderSignedIn();

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut();
      });

      expect(result).toEqual({ signedOut: true });
      expect(seen).toEqual([
        {
          resetBeforeLogout: true,
          contentType: "application/json",
          body: { pushEndpoint: ENDPOINT },
        },
      ]);
      // Read while the account was still open; the browser lets go of it only
      // once the server has ended the session and forgotten the endpoint.
      expect(timeline).toEqual(["read endpoint", "logout", "unsubscribe"]);
      expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
      expect(documentReplacements()).toEqual(["/login"]);
    });

    it("does the same when the device is cleared too", async () => {
      allowDocumentReplacement();
      const seen = stubLogout("ended");
      stubPushSubscription();
      await renderSignedIn();

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut(undefined, { removeDeviceData: true });
      });

      expect(result).toEqual({ signedOut: true, deviceData: "cleared" });
      expect(seen[0]?.body).toEqual({ pushEndpoint: ENDPOINT });
      expect(timeline).toEqual(["read endpoint", "logout", "unsubscribe"]);
      expect(documentReplacements()).toEqual(["/login"]);
    });

    it("still signs out when the browser refuses to unsubscribe", async () => {
      allowDocumentReplacement();
      stubLogout("ended");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      stubPushSubscription(() => Promise.reject(new Error("push service unreachable")));
      await renderSignedIn();

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut();
      });

      expect(result).toEqual({ signedOut: true });
      expect(timeline).toEqual(["read endpoint", "logout", "unsubscribe"]);
      expect(documentReplacements()).toEqual(["/login"]);
      expect(warn).toHaveBeenCalled();
    });

    it("keeps the subscription when the server refuses to sign out", async () => {
      const seen = stubLogout("refused");
      const subscription = stubPushSubscription();
      await renderSignedIn();

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut();
      });

      expect(result).toMatchObject({ signedOut: false });
      expect(seen[0]?.body).toEqual({ pushEndpoint: ENDPOINT });
      expect(subscription.unsubscribe).not.toHaveBeenCalled();
      expect(documentReplacements()).toEqual([]);
    });

    it("keeps the subscription, and refuses, when the device is offline", async () => {
      stubLogout("unreachable");
      answerSession({ kind: "unreachable" });
      const subscription = stubPushSubscription();
      await renderSignedIn("offline");

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut();
      });

      expect(result).toEqual({
        signedOut: false,
        message:
          "You're offline, so CycleFit couldn't sign you out. You're still signed in on this device.",
      });
      expect(subscription.unsubscribe).not.toHaveBeenCalled();
      expect(documentReplacements()).toEqual([]);
      expect(screen.getByTestId("private")).toBeTruthy();
    });

    it("signs out, naming no endpoint, when the browser never says whether it is subscribed", async () => {
      allowDocumentReplacement();
      const seen = stubLogout("ended");
      vi.stubGlobal("PushManager", class {});
      vi.stubGlobal("Notification", class {});
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: {
          controller: null,
          getRegistration: () => new Promise<never>(() => undefined),
        },
      });
      await renderSignedIn();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        const signingOut = signOut();
        await vi.advanceTimersByTimeAsync(1000);
        result = await signingOut;
      });

      expect(result).toEqual({ signedOut: true });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.body).toBeUndefined();
      expect(documentReplacements()).toEqual(["/login"]);
    });

    it("clears a stored onboarding draft on confirmed sign-out", async () => {
      allowDocumentReplacement();
      stubLogout("ended");
      await renderSignedIn();
      writeOnboardingDraft(
        { step: 1, basis: "saved", values: { primaryGoal: "Private draft goal" } },
        owner,
      );
      expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).not.toBeNull();

      let result: Awaited<ReturnType<typeof signOut>> | undefined;
      await act(async () => {
        result = await signOut();
      });

      expect(result).toEqual({ signedOut: true });
      expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeNull();
    });
  });
});
