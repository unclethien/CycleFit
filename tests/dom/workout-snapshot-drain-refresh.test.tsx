import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { createOfflineDb, offlineDatabaseName, type OfflineDb } from "@/lib/offline/db";
import { refreshSnapshot } from "@/lib/offline/snapshot-refresh";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

const USER = "01936b3c-0000-7000-8000-0000000000c1";

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: "01936b3c-0000-7000-8000-0000000000c1" as string | null,
  engine: null,
  state: {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    failedCount: 0,
    reauthRequired: false,
    reachable: true,
    snapshotStale: false,
    drainRefreshes: 0,
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
  useSyncHandles: () => sync,
}));

let opened: OfflineDb[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

function Probe() {
  useWorkoutSnapshot();
  return null;
}

function setState(change: Partial<typeof sync.state>) {
  sync.state = { ...sync.state, ...change };
}

/** Mounts the hook against a server that counts how often it is asked for the snapshot. */
async function mountWithQueue(pendingCount: number) {
  const db = createOfflineDb(offlineDatabaseName(USER));
  opened.push(db);
  sync.db = db;
  sync.queueOwnerId = USER;
  setState({ pendingCount, snapshotStale: false, drainRefreshes: 0 });

  const snapshotRequests = vi.fn(
    () =>
      new Response(JSON.stringify(payload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(snapshotRequests())),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // A new element each time: re-rendering the same one would be skipped.
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <Probe />
    </QueryClientProvider>
  );
  const view = render(tree());

  await waitFor(() => expect(snapshotRequests).toHaveBeenCalledTimes(1));
  await settle();

  return { db, snapshotRequests, rerender: () => view.rerender(tree()) };
}

/** Lets a request that is going to be made get made. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
}

/** What the drain does after a group is delivered: refresh, and publish the commit. */
async function drainRefreshes(db: OfflineDb) {
  await act(async () => {
    const result = await refreshSnapshot({
      db,
      owner: USER,
      fetchSnapshot: () => Promise.resolve(payload()),
    });
    expect(result.status).toBe("committed");
  });
}

describe("the refresh after the queue empties", () => {
  it("asks the server once when the drain has already refreshed the copy", async () => {
    const { db, snapshotRequests, rerender } = await mountWithQueue(1);

    await drainRefreshes(db);
    setState({ pendingCount: 0, drainRefreshes: 1 });
    rerender();
    await settle();

    // The mount's own read is the only request this screen made: the drain's
    // refresh (not counted here, it is the engine's) already replaced the copy.
    expect(snapshotRequests).toHaveBeenCalledTimes(1);
  });

  it("asks again when the drain's refresh did not land", async () => {
    const { snapshotRequests, rerender } = await mountWithQueue(1);

    setState({ pendingCount: 0, snapshotStale: true });
    rerender();

    await waitFor(() => expect(snapshotRequests).toHaveBeenCalledTimes(2));
  });

  it("asks again when the queue emptied without a drain refresh, as a discard does", async () => {
    const { snapshotRequests, rerender } = await mountWithQueue(1);

    setState({ pendingCount: 0 });
    rerender();

    await waitFor(() => expect(snapshotRequests).toHaveBeenCalledTimes(2));
  });

  it("does not count a commit the drain did not make as its refresh", async () => {
    const { db, snapshotRequests, rerender } = await mountWithQueue(1);

    await drainRefreshes(db);
    setState({ pendingCount: 0 });
    rerender();

    await waitFor(() => expect(snapshotRequests).toHaveBeenCalledTimes(2));
  });
});

/** The smallest response the schema accepts, for a user with nothing planned. */
function payload() {
  return workoutSnapshotSchema.parse({
    activeSession: null,
    todayPlan: null,
    exerciseNames: [],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      timezone: "UTC",
    },
  });
}
