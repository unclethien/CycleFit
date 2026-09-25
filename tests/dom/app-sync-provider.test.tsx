import "fake-indexeddb/auto";

import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import {
  resetSyncEngine,
  useSyncEngine,
} from "@/features/offline/sync-engine-provider";
import { newOperationId } from "@/lib/offline/uuid";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The `(app)` layout's single sync mount.
 *
 * It opens the queue of the document's account and nobody else's. That owner
 * comes from the companion cookie before the server answers, because the
 * layout must stay free of `cookies()` and `headers()` — `/today` and
 * `/workout` are prerendered shells the service worker precaches. That makes
 * the cookie's absence, and the server render that never has an owner, the two
 * cases worth pinning down.
 */

let userId: string;

/** What the tree below the provider can see through `useSyncEngine()`. */
function Probe() {
  const { engine, queueOwnerId } = useSyncEngine();

  return (
    <p data-testid="probe">
      {`${queueOwnerId ?? "no owner"} · ${engine === null ? "no engine" : "engine"}`}
    </p>
  );
}

beforeEach(() => {
  userId = newOperationId();
  // The engine drains through the network on start; nothing here is about what
  // it delivers.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
});

afterEach(() => {
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("AppSyncProvider", () => {
  it("renders the children with no engine when no one is signed in", () => {
    render(
      <AppSyncProvider>
        <Probe />
      </AppSyncProvider>,
      { wrapper: TestAccountProvider },
    );

    // Signed out there is no per-user queue to open, and the screens see the
    // same null engine they saw before the provider was lifted here.
    expect(screen.getByTestId("probe").textContent).toBe("no owner · no engine");
  });

  it("opens the queue of the user the cookie names", () => {
    document.cookie = `cyclefit_user=${userId}`;

    render(
      <AppSyncProvider>
        <Probe />
      </AppSyncProvider>,
      { wrapper: TestAccountProvider },
    );

    expect(screen.getByTestId("probe").textContent).toBe(`${userId} · engine`);
  });

  it("puts nothing of its own into the server render", () => {
    document.cookie = `cyclefit_user=${userId}`;

    const html = renderToStaticMarkup(
      <TestAccountProvider>
        <AppSyncProvider>
          <Probe />
        </AppSyncProvider>
      </TestAccountProvider>,
    );

    // The server snapshot has no owner even with a cookie in the document, so the
    // prerendered shell is the children alone — no provider markup to mismatch
    // against, and no IndexedDB touched where there is none.
    expect(html).toBe(
      renderToStaticMarkup(
        <>
          <Probe />
        </>,
      ),
    );
    expect(html).toContain("no owner · no engine");
  });
});
