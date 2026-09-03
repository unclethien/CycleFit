import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TodaySyncBadge } from "@/features/today/today-sync-badge";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { enqueueOperation, markFailed } from "@/lib/offline/queue";
import type { SyncEngineState } from "@/lib/offline/sync-engine";

import { completeSet } from "../fixtures/offline-operations";

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: "today-owner" as string | null,
  state: {
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
    initialized: true,
  } as SyncEngineState,
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(() => Promise.resolve()),
    triggerDrain: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

let db: OfflineDb;

function renderBadge(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TodaySyncBadge />
      <Sheets />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  db = createOfflineDb(`today-sync-badge-${crypto.randomUUID()}`);
  sync.db = db;
  sync.queueOwnerId = "today-owner";
  sync.state = {
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
    initialized: true,
  };
});

afterEach(async () => {
  resetUi();
  db.close();
  await db.delete();
});

describe("Today aggregate sync badge", () => {
  it("does not claim Saved before the durable queue has been read", () => {
    sync.state = { ...sync.state, initialized: false };

    renderBadge();

    expect(screen.getByTestId("today-sync-badge").textContent).toBe("Checking sync…");
    expect(screen.queryByText(/Saved/)).toBeNull();
  });

  it.each([
    ["saved", 0, "Saved · 0 pending"],
    ["saving", 2, "Saving · 2 pending"],
    ["offline", 3, "Offline · 3 pending"],
    ["pending", 1, "Pending sync · 1 pending"],
  ] as const)(
    "renders %s from the shared engine state",
    (status, pendingCount, label) => {
      sync.state = { ...sync.state, status, pendingCount };

      renderBadge();

      expect(screen.getByTestId("today-sync-badge").textContent).toBe(label);
    },
  );

  it("opens the existing failed-operation recovery surface", async () => {
    const queued = await enqueueOperation(db, {
      operation: completeSet(),
      queueGroup: "session-a",
    });
    await markFailed(db, queued.seq, { error: "Conflict.", now: Date.now() });
    sync.state = { ...sync.state, status: "failed", pendingCount: 1 };

    renderBadge();
    const badge = await screen.findByTestId("today-sync-badge");
    expect(badge.textContent).toBe("Sync failed · 1 pending");

    fireEvent.click(badge);

    expect(await screen.findByTestId("failed-operations-sheet")).toBeDefined();
    expect(await screen.findByTestId(`discard-${queued.opId}`)).toBeDefined();
  });
});
