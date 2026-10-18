import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { usePasskeyCeremony } from "@/features/auth/use-passkey-ceremony";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

/**
 * Adding a passkey is two requests with an authenticator prompt between them,
 * and neither request names an owner: the WebAuthn routes act for whoever the
 * session is when they land. The ceremony is bound to the account it started
 * for instead, so a sign-in in another tab during the prompt cannot attach
 * this account's new passkey to someone else's.
 */

const browser = vi.hoisted(() => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
}));

vi.mock("@simplewebauthn/browser", () => browser);
vi.mock("@/lib/query/fetch-json", () => ({ fetchJson: vi.fn() }));

const request = fetchJson as unknown as Mock;

let account: FakeAccount;

beforeEach(() => {
  account = bindFakeAccount("user-a");
  request.mockReset();
  request.mockResolvedValue({ ok: true });
  browser.startRegistration.mockReset();
  browser.startRegistration.mockResolvedValue({ id: "credential" });
});

afterEach(() => {
  account.unbind();
});

function verifyCalls(): unknown[] {
  return request.mock.calls.filter(([url]) => url === "/api/auth/webauthn/verify");
}

describe("adding a passkey", () => {
  it("finishes for the account it started for", async () => {
    const { result } = renderHook(() => usePasskeyCeremony());

    let added = false;
    await act(async () => {
      added = await result.current.register({ credentialLabel: "Phone" });
    });

    expect(added).toBe(true);
    expect(verifyCalls()).toHaveLength(1);
    expect(result.current.error).toBeNull();
  });

  it("does not attach the passkey once another account has signed in", async () => {
    browser.startRegistration.mockImplementation(async () => {
      // Another tab signs someone else in while the prompt is open.
      account.switchTo("user-b");
      return { id: "credential" };
    });
    const { result } = renderHook(() => usePasskeyCeremony());

    let added = true;
    await act(async () => {
      added = await result.current.register();
    });

    expect(added).toBe(false);
    expect(verifyCalls()).toHaveLength(0);
    expect(result.current.error).toBeNull();
    expect(result.current.pending).toBe(false);
  });

  it("does not attach the passkey while the account is changing", async () => {
    browser.startRegistration.mockImplementation(async () => {
      account.block();
      return { id: "credential" };
    });
    const { result } = renderHook(() => usePasskeyCeremony());

    let added = true;
    await act(async () => {
      added = await result.current.register();
    });

    expect(added).toBe(false);
    expect(verifyCalls()).toHaveLength(0);
  });

  it("does not start while the account is changing", async () => {
    account.block();
    const { result } = renderHook(() => usePasskeyCeremony());

    let added = true;
    await act(async () => {
      added = await result.current.register();
    });

    expect(added).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(browser.startRegistration).not.toHaveBeenCalled();
  });

  describe("when the server wants a fresh confirmation first", () => {
    const reauth = () =>
      new HttpError(403, "Confirm it's you to continue.", "reauth_required");

    function refuseFirstOptions() {
      let refused = false;
      request.mockImplementation((url: string) => {
        if (url === "/api/auth/webauthn/options" && !refused) {
          refused = true;
          return Promise.reject(reauth());
        }
        return Promise.resolve({ ok: true });
      });
    }

    it("stops after the confirmation and waits for the person to tap again", async () => {
      refuseFirstOptions();
      const confirm = vi.fn(async () => true);
      const { result } = renderHook(() => usePasskeyCeremony());

      let added = true;
      await act(async () => {
        added = await result.current.register({ confirmIdentity: confirm });
      });

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(added).toBe(false);
      // No authenticator prompt without a fresh tap: browsers refuse one, and
      // the refusal would read as a failure.
      expect(browser.startRegistration).not.toHaveBeenCalled();
      expect(verifyCalls()).toHaveLength(0);
      expect(result.current.error).toBeNull();
      expect(result.current.pending).toBe(false);
      expect(result.current.notice).toBe("Confirmed. Tap Add a passkey to continue.");
    });

    it("adds the passkey on the next tap and drops the notice", async () => {
      refuseFirstOptions();
      const { result } = renderHook(() => usePasskeyCeremony());

      await act(async () => {
        await result.current.register({ confirmIdentity: async () => true });
      });
      expect(result.current.notice).not.toBeNull();

      let added = false;
      await act(async () => {
        added = await result.current.register({ confirmIdentity: async () => true });
      });

      expect(added).toBe(true);
      expect(browser.startRegistration).toHaveBeenCalledTimes(1);
      expect(verifyCalls()).toHaveLength(1);
      expect(result.current.notice).toBeNull();
    });

    it("abandons quietly when the person cancels the confirmation", async () => {
      refuseFirstOptions();
      const { result } = renderHook(() => usePasskeyCeremony());

      let added = true;
      await act(async () => {
        added = await result.current.register({ confirmIdentity: async () => false });
      });

      expect(added).toBe(false);
      expect(result.current.error).toBeNull();
      expect(result.current.notice).toBeNull();
      expect(browser.startRegistration).not.toHaveBeenCalled();
    });

    it("shows the refusal when nothing can ask for the confirmation", async () => {
      refuseFirstOptions();
      const { result } = renderHook(() => usePasskeyCeremony());

      let added = true;
      await act(async () => {
        added = await result.current.register();
      });

      expect(added).toBe(false);
      expect(result.current.error).toBe("Confirm it's you to continue.");
    });

    it("asks once and never re-runs the ceremony by itself", async () => {
      request.mockImplementation((url: string) =>
        url === "/api/auth/webauthn/options"
          ? Promise.reject(reauth())
          : Promise.resolve({ ok: true }),
      );
      const confirm = vi.fn(async () => true);
      const { result } = renderHook(() => usePasskeyCeremony());

      await act(async () => {
        await result.current.register({ confirmIdentity: confirm });
      });

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(
        request.mock.calls.filter(([url]) => url === "/api/auth/webauthn/options"),
      ).toHaveLength(1);
      expect(browser.startRegistration).not.toHaveBeenCalled();
    });
  });
});
