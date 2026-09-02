import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

  render(
    <QueryClientProvider client={queryClient}>
      <ReauthenticationPrompt
        queueOwnerId={OWNER_ID}
        engine={engine}
        required
        pendingCount={1}
        onIdentityMismatch={onIdentityMismatch}
        onIdentityConfirmed={onIdentityConfirmed}
      />
    </QueryClientProvider>,
  );

  return { engine, onIdentityMismatch, onIdentityConfirmed, queryClient };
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
});
