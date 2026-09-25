import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { usePasskeyCeremony } from "@/features/auth/use-passkey-ceremony";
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
});
