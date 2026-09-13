import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReauthenticationPrompt } from "@/features/offline/reauthentication-prompt";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import { authKeys } from "@/lib/query/keys";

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

function sessionResponse(userId: string | null): Response {
  return new Response(
    JSON.stringify({
      user:
        userId === null ? null : { id: userId, displayName: "Lifter", isAdmin: false },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/**
 * A fetch that answers the two endpoints this screen uses.
 *
 * `login` decides whether the credentials are accepted; `session` decides who
 * the server then says is signed in. Keeping them separate is the point: a
 * refused password must never reach the ownership check, and an accepted one
 * must never be taken as proof of ownership by itself.
 */
function stubEndpoints(options: {
  login?: "ok" | "refused";
  session?: string | null | "error";
}) {
  const calls: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      calls.push(url);

      if (url === "/api/auth/password/login") {
        return options.login === "refused"
          ? Promise.resolve(
              new Response(JSON.stringify({ error: { message: "Sign-in failed." } }), {
                status: 401,
                headers: { "content-type": "application/json" },
              }),
            )
          : Promise.resolve(
              new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
      }

      if (url === "/api/auth/session") {
        if (options.session === "error") {
          return Promise.reject(new TypeError("Failed to fetch"));
        }
        return Promise.resolve(sessionResponse(options.session ?? null));
      }

      return Promise.reject(new Error(`unexpected request: ${url}`));
    }),
  );

  return calls;
}

async function signInWithPassword(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId("reauth-username-input"), "sam");
  await user.type(screen.getByTestId("reauth-password-input"), "correct horse battery");
  await user.click(screen.getByTestId("reauthenticate-password"));
}

function renderPrompt() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(authKeys.session(), { user: null });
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
    <QueryClientProvider client={queryClient}>
      <ReauthenticationPrompt
        queueOwnerId={owner}
        engine={engine}
        required
        pendingCount={1}
        onIdentityMismatch={onIdentityMismatch}
        onIdentityConfirmed={onIdentityConfirmed}
      />
    </QueryClientProvider>
  );

  const view = render(tree(OWNER_ID));

  return {
    engine,
    onIdentityMismatch,
    onIdentityConfirmed,
    queryClient,
    unmount: view.unmount,
    /** A different account signs in on this browser mid-attempt. */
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

describe("offline queue reauthentication", () => {
  it("leaves the queue parked when the passkey ceremony is cancelled or fails", async () => {
    ceremony.authenticate.mockResolvedValue(false);
    const controls = renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    await waitFor(() => expect(ceremony.authenticate).toHaveBeenCalledTimes(1));
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
  });

  it("resumes only after the session endpoint confirms the queue owner", async () => {
    ceremony.authenticate.mockResolvedValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(sessionResponse(OWNER_ID))),
    );
    const controls = renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    await waitFor(() =>
      expect(controls.engine.markReauthenticated).toHaveBeenCalledTimes(1),
    );
    expect(controls.onIdentityConfirmed).toHaveBeenCalledTimes(1);
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(controls.queryClient.getQueryData(authKeys.session())).toEqual({
      user: { id: OWNER_ID, displayName: "Lifter", isAdmin: false },
    });
  });

  it("halts the old engine when a discoverable passkey selects another user", async () => {
    ceremony.authenticate.mockResolvedValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(sessionResponse(OTHER_ID))),
    );
    const controls = renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    expect(await screen.findByText(/belongs to a different account/i)).toBeDefined();
    expect(screen.getByTestId("reauthenticate-sync").textContent).toBe(
      "Try another passkey",
    );
    expect(controls.onIdentityMismatch).toHaveBeenCalledTimes(1);
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
  });

  it("keeps the queue parked when the renewed session cannot be verified", async () => {
    ceremony.authenticate.mockResolvedValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    const controls = renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    expect(
      await screen.findByText(/could not verify the signed-in account/i),
    ).toBeDefined();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
  });

  it("keeps the queue parked when authentication returns no session user", async () => {
    ceremony.authenticate.mockResolvedValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(sessionResponse(null))),
    );
    const controls = renderPrompt();

    fireEvent.click(screen.getByTestId("reauthenticate-sync"));

    expect(
      await screen.findByText(/could not verify the signed-in account/i),
    ).toBeDefined();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
  });

  it("resumes a password-only account after the session confirms the owner", async () => {
    const user = userEvent.setup();
    const calls = stubEndpoints({ login: "ok", session: OWNER_ID });
    const controls = renderPrompt();

    await signInWithPassword(user);

    await waitFor(() =>
      expect(controls.engine.markReauthenticated).toHaveBeenCalledTimes(1),
    );
    expect(controls.onIdentityConfirmed).toHaveBeenCalledTimes(1);
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
    expect(ceremony.authenticate).not.toHaveBeenCalled();
    expect(calls).toEqual(["/api/auth/password/login", "/api/auth/session"]);
  });

  it("submits the password form from the keyboard", async () => {
    const user = userEvent.setup();
    stubEndpoints({ login: "ok", session: OWNER_ID });
    const controls = renderPrompt();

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
    const calls = stubEndpoints({ login: "refused" });
    const controls = renderPrompt();

    await signInWithPassword(user);

    expect(await screen.findByText("Sign-in failed.")).toBeDefined();
    expect(calls).toEqual(["/api/auth/password/login"]);
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.onIdentityMismatch).not.toHaveBeenCalled();
  });

  it("never treats the typed username as proof of ownership", async () => {
    const user = userEvent.setup();
    stubEndpoints({ login: "ok", session: OTHER_ID });
    const controls = renderPrompt();

    await signInWithPassword(user);

    expect(await screen.findByText(/that account is different/i)).toBeDefined();
    expect(controls.onIdentityMismatch).toHaveBeenCalledTimes(1);
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
  });

  it("keeps the queue parked when the session lookup fails after a password sign-in", async () => {
    const user = userEvent.setup();
    stubEndpoints({ login: "ok", session: "error" });
    const controls = renderPrompt();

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

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/auth/password/login") {
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return new Promise<Response>((resolve) => {
          releaseSession = () => resolve(sessionResponse(OWNER_ID));
        });
      }),
    );

    const controls = renderPrompt();
    await signInWithPassword(user);
    await waitFor(() => expect(releaseSession).toBeTruthy());

    controls.unmount();
    releaseSession();
    await Promise.resolve();

    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.onIdentityConfirmed).not.toHaveBeenCalled();
    expect(controls.queryClient.getQueryData(authKeys.session())).toEqual({
      user: null,
    });
  });

  it("disables the other door while an attempt is being verified", async () => {
    const user = userEvent.setup();
    let releaseSession = (): void => {};

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/auth/password/login") {
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return new Promise<Response>((resolve) => {
          releaseSession = () => resolve(sessionResponse(OWNER_ID));
        });
      }),
    );

    ceremony.authenticate.mockResolvedValue(true);
    const controls = renderPrompt();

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

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/auth/password/login") {
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return new Promise<Response>((resolve) => {
          releaseSession = () => resolve(sessionResponse(OWNER_ID));
        });
      }),
    );

    const controls = renderPrompt();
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
    expect(controls.queryClient.getQueryData(authKeys.session())).toEqual({
      user: null,
    });
  });
});
