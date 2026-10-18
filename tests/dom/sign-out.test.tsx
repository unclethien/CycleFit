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

/** The logout route; `ended` also clears the companion cookie, as it does. */
function stubLogout(outcome: "ended" | "refused" | "unreachable") {
  const seen: { resetBeforeLogout: boolean; contentType: string | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/auth/logout") throw new Error(`unexpected request: ${url}`);
      seen.push({
        resetBeforeLogout: reset.mock.calls.length > 0,
        contentType: new Headers(init?.headers).get("content-type"),
      });
      if (outcome === "unreachable") throw new TypeError("Failed to fetch");
      if (outcome === "refused") return new Response("{}", { status: 500 });
      document.cookie = "cyclefit_user=; max-age=0";
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }),
  );
  return seen;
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

      expect(result).toEqual({ signedOut: true });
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

      expect(result).toEqual({ signedOut: true });
      expect(documentReplacements()).toEqual(["/login"]);
    });
  });
});
