import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER_ID = "01936b3c-0000-7000-8000-0000000000d1";
const OTHER_ID = "01936b3c-0000-7000-8000-0000000000d2";

const controls = vi.hoisted(() => {
  const stop = vi.fn();
  const state = {
    initialized: true,
    status: "pending",
    pendingCount: 1,
    reauthRequired: true,
    reachable: true,
  };
  const engine = {
    getState: vi.fn(() => state),
    subscribe: vi.fn(() => () => {}),
    start: vi.fn(() => stop),
    stop,
    markReauthenticated: vi.fn(),
  };

  return {
    authenticate: vi.fn<() => Promise<boolean>>(),
    engine,
    forgetOfflineDb: vi.fn(),
  };
});

vi.mock("@/features/auth/use-passkey-ceremony", () => ({
  usePasskeyCeremony: () => ({
    authenticate: controls.authenticate,
    register: vi.fn(),
    pending: false,
    error: null,
  }),
}));

vi.mock("@/lib/offline/db", () => ({
  getOfflineDb: vi.fn(() => ({ queueOwner: OWNER_ID })),
  forgetOfflineDb: controls.forgetOfflineDb,
}));

vi.mock("@/lib/offline/sync-engine", () => ({
  createSyncEngine: vi.fn(() => controls.engine),
}));

import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";

beforeEach(() => {
  controls.authenticate.mockReset();
  controls.engine.start.mockClear();
  controls.engine.stop.mockClear();
  controls.engine.markReauthenticated.mockClear();
  controls.forgetOfflineDb.mockClear();
  vi.unstubAllGlobals();
});

describe("the sync provider's reauthentication boundary", () => {
  it("stops the old user's engine and preserves its database on identity mismatch", async () => {
    controls.authenticate.mockResolvedValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              user: { id: OTHER_ID, displayName: "Other", isAdmin: false },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
      ),
    );

    render(
      <QueryClientProvider client={new QueryClient()}>
        <SyncEngineProvider userId={OWNER_ID}>
          <p>Workout</p>
        </SyncEngineProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByTestId("reauthenticate-sync"));

    await screen.findByText(/belongs to a different account/i);
    await waitFor(() => expect(controls.engine.stop).toHaveBeenCalled());
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.forgetOfflineDb).not.toHaveBeenCalled();
  });
});
