import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import {
  createOfflineDb,
  readSnapshot,
  writeSnapshot,
  type OfflineDb,
} from "@/lib/offline/db";
import { offlineDatabaseName } from "@/lib/offline/db";
import { refreshSnapshot } from "@/lib/offline/snapshot-refresh";
import { workoutKeys } from "@/lib/query/keys";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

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

function SnapshotProbe() {
  const { snapshot } = useWorkoutSnapshot();
  const marker = (snapshot as unknown as { marker?: string } | null)?.marker;
  return <p data-testid="snapshot-owner">{marker ?? "none"}</p>;
}

function PlanNameProbe() {
  const { snapshot } = useWorkoutSnapshot();
  return <p data-testid="snapshot-plan">{snapshot?.todayPlan?.name ?? "none"}</p>;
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

  it("never lands a response fetched for the previous account", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const dbA = createOfflineDb(offlineDatabaseName(USER_A));
    const dbB = createOfflineDb(offlineDatabaseName(USER_B));
    opened.push(dbA, dbB);

    let answer: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      ),
    );

    sync.db = dbA;
    sync.queueOwnerId = USER_A;

    const view = render(
      <QueryClientProvider client={queryClient}>
        <SnapshotProbe />
      </QueryClientProvider>,
    );

    // The account switches with the previous account's request still open.
    sync.db = dbB;
    sync.queueOwnerId = USER_B;
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <SnapshotProbe />
      </QueryClientProvider>,
    );

    await act(async () => {
      answer(
        new Response(JSON.stringify(payload()), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await Promise.resolve();
    });

    // The response describes USER_A and belongs in no database now: the queue
    // it was fetched for is not the one this device is reading.
    await waitFor(() =>
      expect(screen.getByTestId("snapshot-owner").textContent).toBe("none"),
    );
    expect(await readSnapshot(dbB)).toBeNull();
  });
});

describe("a copy replaced by another writer", () => {
  it("renders the copy that was committed, not the one it opened with", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    // Two Dexie handles on one database is what a second tab signed in as the
    // same user actually is: one IndexedDB, two runtimes writing to it.
    const screenDb = createOfflineDb(offlineDatabaseName(USER_A));
    const secondTab = createOfflineDb(offlineDatabaseName(USER_A));
    opened.push(screenDb, secondTab);
    await writeSnapshot(screenDb, planned("Upper A"));

    sync.db = screenDb;
    sync.queueOwnerId = USER_A;
    // This screen's own request is still open, which is the window the fence
    // exists for: whatever answers it now resolves to committed disk state.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <PlanNameProbe />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("snapshot-plan").textContent).toBe("Upper A"),
    );

    await act(async () => {
      const committed = await refreshSnapshot({
        db: secondTab,
        owner: USER_A,
        fetchSnapshot: () => Promise.resolve(planned("Lower B")),
      });
      expect(committed.status).toBe("committed");
    });

    // Without hearing the commit this screen would keep offering the plan the
    // device has already replaced, until something else happened to refetch.
    await waitFor(() =>
      expect(screen.getByTestId("snapshot-plan").textContent).toBe("Lower B"),
    );
  });
});

/** The same response with a plan whose name says which copy it is. */
function planned(name: string) {
  return workoutSnapshotSchema.parse({
    ...payload(),
    todayPlan: {
      cycleId: "018f9c3a-0000-7000-8000-000000000002",
      planRevision: 2,
      cycleStartsOn: "2026-09-07",
      date: "2026-09-13",
      dayOffset: 6,
      workoutDayId: "018f9c3a-0000-7000-8000-000000000003",
      name,
      isRest: false,
      estimatedMinutes: 45,
      notes: null,
      groups: [],
      plannedExercises: [],
      progress: { sessionsDone: 1, streakWeeks: 1 },
    },
  });
}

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
