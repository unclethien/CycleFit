import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReauthenticationPrompt } from "@/features/offline/reauthentication-prompt";
import type { SessionOutcome } from "@/lib/auth/account-state";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import {
  accountWrapper,
  allowDocumentReplacement,
  answerSession,
  documentReplacements,
  resetTestAccount,
  signedInAs,
  testAccountCoordinator,
} from "../fixtures/account-provider";

const ceremony = vi.hoisted(() => ({
  authenticate: vi.fn<() => Promise<boolean>>(),
  error: null as string | null,
  pending: false,
}));

vi.mock("@/features/auth/use-passkey-ceremony", () => ({
  usePasskeyCeremony: () => ({ ...ceremony, register: vi.fn() }),
}));

const OWNER_ID = "01936b3c-0000-7000-8000-0000000000d1";
const OTHER_ID = "01936b3c-0000-7000-8000-0000000000d2";

const SIGNED_OUT: SessionOutcome = { kind: "session", user: null };

/**
 * Who the server says is signed in, before and after the user authenticates.
 *
 * The prompt is on screen because the queue owner's session ended: the device
 * still names their queue, the server names nobody, so the account is the
 * owner, offline. Authenticating is what changes the answer, to `after` — the
 * same person, somebody else, nobody, a lookup that fails, or one held open.
 * Keeping the credentials and the answer apart is the point: a refused
 * password must never reach the ownership check, and an accepted one must
 * never be taken as proof of ownership by itself.
 */
type After = string | null | "error" | Promise<SessionOutcome>;

function serverSession(after: After) {
  let authenticated = false;
  const asked: string[] = [];

  answerSession(async () => {
    if (!authenticated) return SIGNED_OUT;
    asked.push("/api/auth/session");
    if (after === "error") throw new TypeError("Failed to fetch");
    if (after === null) return SIGNED_OUT;
    if (typeof after === "string") return signedInAs(after);
    return after;
  });

  return {
    asked,
    authenticate: () => {
      authenticated = true;
    },
  };
}

/** A passkey ceremony that the authenticator completes. */
function passkeySucceeds(session: ReturnType<typeof serverSession>) {
  ceremony.authenticate.mockImplementation(async () => {
    session.authenticate();
    return true;
  });
}

/** The password route: `ok` signs in, `refused` answers the generic 401. */
function stubPasswordLogin(
  session: ReturnType<typeof serverSession>,
  login: "ok" | "refused",
): string[] {
  const calls: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      calls.push(url);
      if (url !== "/api/auth/password/login") {
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }
      if (login === "refused") {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: "Sign-in failed." } }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      session.authenticate();
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );

  return calls;
}

async function signInWithPassword(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId("reauth-username-input"), "sam");
  await user.type(screen.getByTestId("reauth-password-input"), "correct horse battery");
  await user.click(screen.getByTestId("reauthenticate-password"));
}

async function renderPrompt() {
  const engine = {
    markReauthenticated: vi.fn(() =>
      Promise.resolve({
        sent: 1,
        reauthRequired: false,
        failedGroups: [],
        retryGroups: [],
      }),
    ),
  } as unknown as SyncEngine;
  const onIdentityMismatch = vi.fn();
  const onIdentityConfirmed = vi.fn();

  const tree = (owner: string) => (
    <ReauthenticationPrompt
      queueOwnerId={owner}
      engine={engine}
      required
      pendingCount={1}
      onIdentityMismatch={onIdentityMismatch}
      onIdentityConfirmed={onIdentityConfirmed}
    />
  );

  const view = render(tree(OWNER_ID), { wrapper: accountWrapper(OWNER_ID) });
  await waitFor(() =>
    expect(testAccountCoordinator().getState().status).toBe("offline"),
  );

  return {
    engine,
    onIdentityMismatch,
    onIdentityConfirmed,
    unmount: view.unmount,
    /** Someone else's queue is the one on screen now. */
    setOwner: (owner: string) => {
      view.rerender(tree(owner));
    },
  };
}

beforeEach(() => {
  ceremony.authenticate.mockReset();
  ceremony.error = null;
  ceremony.pending = false;
  vi.unstubAllGlobals();
});

afterEach(() => {
  resetTestAccount();
});

describe("offline queue reauthentication", () => {
  it("leaves the queue parked when the passkey ceremony is cancelled or fails", async () => {
    serverSession(OWNER_ID);
    ceremony.authenticate.mockResolvedValue(false);
    const controls = await renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    await waitFor(() => expect(ceremony.authenticate).toHaveBeenCalledTimes(1));
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
  });

  it("resumes in place only after the server confirms the queue owner", async () => {
    const session = serverSession(OWNER_ID);
    passkeySucceeds(session);
    const controls = await renderPrompt();
    const before = testAccountCoordinator().getState();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    await waitFor(() =>
      expect(controls.engine.markReauthenticated).toHaveBeenCalledTimes(1),
    );
    expect(controls.onIdentityConfirmed).toHaveBeenCalledTimes(1);
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    // The same person keeps their account and its epoch; nothing is replaced.
    expect(testAccountCoordinator().getState()).toEqual({
      ownerId: OWNER_ID,
      epoch: before.epoch,
      status: "verified",
    });
    expect(testAccountCoordinator().getAcceptedSession()?.user?.id).toBe(OWNER_ID);
    expect(documentReplacements()).toEqual([]);
  });

  it("replaces the document, resuming nothing, when a passkey selects another user", async () => {
    allowDocumentReplacement();
    const session = serverSession(OTHER_ID);
    passkeySucceeds(session);
    const controls = await renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    await waitFor(() => expect(documentReplacements()).toHaveLength(1));
    // Every screen is blocked at once, the prompt included.
    expect(screen.getByRole("status").textContent).toContain(
      "Checking which account is signed in",
    );
    expect(screen.queryByTestId("reauthentication-prompt")).toBeNull();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
  });

  it("keeps the queue parked when the renewed session cannot be verified", async () => {
    const session = serverSession("error");
    passkeySucceeds(session);
    const controls = await renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    expect(
      await screen.findByText(/could not verify the signed-in account/i),
    ).toBeDefined();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
  });

  it("keeps the queue parked when authentication returns no session user", async () => {
    const session = serverSession(null);
    passkeySucceeds(session);
    const controls = await renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    expect(
      await screen.findByText(/could not verify the signed-in account/i),
    ).toBeDefined();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
  });

  it("resumes a password-only account after the server confirms the owner", async () => {
    const user = userEvent.setup();
    const session = serverSession(OWNER_ID);
    const calls = stubPasswordLogin(session, "ok");
    const controls = await renderPrompt();

    await signInWithPassword(user);

    await waitFor(() =>
      expect(controls.engine.markReauthenticated).toHaveBeenCalledTimes(1),
    );
    expect(controls.onIdentityConfirmed).toHaveBeenCalledTimes(1);
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(ceremony.authenticate).not.toHaveBeenCalled();
    expect([...calls, ...session.asked]).toEqual([
      "/api/auth/password/login",
      "/api/auth/session",
    ]);
  });

  it("submits the password form from the keyboard", async () => {
    const user = userEvent.setup();
    stubPasswordLogin(serverSession(OWNER_ID), "ok");
    const controls = await renderPrompt();

    await user.type(screen.getByTestId("reauth-username-input"), "sam");
    await user.type(
      screen.getByTestId("reauth-password-input"),
      "correct horse battery{Enter}",
    );

    await waitFor(() =>
      expect(controls.engine.markReauthenticated).toHaveBeenCalledTimes(1),
    );
  });

  it("leaves the queue parked when the password is refused", async () => {
    const user = userEvent.setup();
    const session = serverSession(OWNER_ID);
    const calls = stubPasswordLogin(session, "refused");
    const controls = await renderPrompt();

    await signInWithPassword(user);

    expect(await screen.findByText("Sign-in failed.")).toBeDefined();
    expect(calls).toEqual(["/api/auth/password/login"]);
    expect(session.asked).toEqual([]);
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
  });

  it("never treats the typed username as proof of ownership", async () => {
    const user = userEvent.setup();
    allowDocumentReplacement();
    stubPasswordLogin(serverSession(OTHER_ID), "ok");
    const controls = await renderPrompt();

    await signInWithPassword(user);

    await waitFor(() => expect(documentReplacements()).toHaveLength(1));
    expect(screen.queryByTestId("reauthentication-prompt")).toBeNull();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
  });

  it("keeps the queue parked when the session lookup fails after a password sign-in", async () => {
    const user = userEvent.setup();
    stubPasswordLogin(serverSession("error"), "ok");
    const controls = await renderPrompt();

    await signInWithPassword(user);

    expect(
      await screen.findByText(/could not verify the signed-in account/i),
    ).toBeDefined();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
  });

  it("ignores a session lookup that resolves after the prompt has gone", async () => {
    const user = userEvent.setup();
    let releaseSession = (): void => {};
    const held = new Promise<SessionOutcome>((resolve) => {
      releaseSession = () => resolve(signedInAs(OWNER_ID));
    });
    const session = serverSession(held);
    stubPasswordLogin(session, "ok");

    const controls = await renderPrompt();
    await signInWithPassword(user);
    await waitFor(() => expect(session.asked).toHaveLength(1));

    controls.unmount();
    releaseSession();
    await Promise.resolve();

    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
  });

  it("disables the other door while an attempt is being verified", async () => {
    const user = userEvent.setup();
    let releaseSession = (): void => {};
    const held = new Promise<SessionOutcome>((resolve) => {
      releaseSession = () => resolve(signedInAs(OWNER_ID));
    });
    const session = serverSession(held);
    stubPasswordLogin(session, "ok");
    ceremony.authenticate.mockResolvedValue(true);
    const controls = await renderPrompt();

    await signInWithPassword(user);

    const passkey = await screen.findByTestId("reauthenticate-sync");
    await waitFor(() => expect(passkey.hasAttribute("disabled")).toBe(true));
    expect(screen.getByTestId("reauthenticate-password").hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(passkey);
    expect(ceremony.authenticate).not.toHaveBeenCalled();

    releaseSession();
    await waitFor(() =>
      expect(controls.engine.markReauthenticated).toHaveBeenCalledTimes(1),
    );
  });

  it("ignores a session lookup that resolves after the queue owner changed", async () => {
    const user = userEvent.setup();
    let releaseSession = (): void => {};
    const held = new Promise<SessionOutcome>((resolve) => {
      releaseSession = () => resolve(signedInAs(OWNER_ID));
    });
    const session = serverSession(held);
    stubPasswordLogin(session, "ok");

    const controls = await renderPrompt();
    await signInWithPassword(user);
    await waitFor(() =>
      expect(
        screen.getByTestId("reauthenticate-password").hasAttribute("disabled"),
      ).toBe(true),
    );

    // Someone else's queue is now the one on screen. The in-flight answer is
    // about the previous owner and must not resume anything.
    controls.setOwner(OTHER_ID);
    releaseSession();
    await Promise.resolve();

    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
  });
});
