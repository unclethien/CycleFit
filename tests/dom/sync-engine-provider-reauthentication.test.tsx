import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  accountWrapper,
  allowDocumentReplacement,
  answerSession,
  documentReplacements,
  resetTestAccount,
  signedInAs,
} from "../fixtures/account-provider";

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

afterEach(() => {
  resetTestAccount();
});

describe("the sync provider's reauthentication boundary", () => {
  it("stops the old user's engine and preserves its database when someone else signs in", async () => {
    allowDocumentReplacement();
    // The owner's session ended; the device still names their queue.
    answerSession({ kind: "session", user: null });
    controls.authenticate.mockImplementation(async () => {
      answerSession(signedInAs(OTHER_ID));
      return true;
    });

    render(
      <SyncEngineProvider userId={OWNER_ID}>
        <p>Workout</p>
      </SyncEngineProvider>,
      { wrapper: accountWrapper(OWNER_ID) },
    );

    fireEvent.click(await screen.findByTestId("reauthenticate-sync"));

    // A departure: every screen blocks, the engine goes with them, and the
    // document is replaced for the account that signed in.
    await waitFor(() => expect(documentReplacements()).toHaveLength(1));
    expect(screen.queryByText("Workout")).toBeNull();
    await waitFor(() => expect(controls.engine.stop).toHaveBeenCalled());
    expect(controls.engine.markReauthenticated).not.toHaveBeenCalled();
    expect(controls.forgetOfflineDb).not.toHaveBeenCalled();
  });
});
