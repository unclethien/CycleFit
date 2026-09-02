import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { createOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { workoutKeys } from "@/lib/query/keys";

const USER_A = "01936b3c-0000-7000-8000-0000000000a1";
const USER_B = "01936b3c-0000-7000-8000-0000000000b1";

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: "01936b3c-0000-7000-8000-0000000000b1" as string | null,
  engine: null,
  state: {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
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

function SnapshotProbe() {
  const { snapshot } = useWorkoutSnapshot();
  const marker = (snapshot as unknown as { marker?: string } | null)?.marker;
  return <p data-testid="snapshot-owner">{marker ?? "none"}</p>;
}

describe("workout snapshot query ownership", () => {
  it("never reuses another user's in-memory snapshot after an account switch", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(workoutKeys.cachedSnapshot(USER_A), {
      marker: "user-a-workout",
    });

    const db = createOfflineDb(`snapshot-owner-${crypto.randomUUID()}`);
    opened.push(db);
    sync.db = db;
    sync.queueOwnerId = USER_B;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <SnapshotProbe />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("snapshot-owner").textContent).toBe("none");
    expect(workoutKeys.cachedSnapshot(USER_A)).not.toEqual(
      workoutKeys.cachedSnapshot(USER_B),
    );
    expect(workoutKeys.pendingOps(USER_A)).not.toEqual(workoutKeys.pendingOps(USER_B));
  });
});
