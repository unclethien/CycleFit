import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useOfflineReadiness } from "@/features/today/offline-readiness";
import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { createOfflineDb, writeSnapshot, type OfflineDb } from "@/lib/offline/db";
import type { ShellReadiness } from "@/lib/offline/shell-readiness";
import { localDateInZone } from "@/lib/offline/workout-readiness";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

/**
 * The check that says whether this device can open today's workout.
 *
 * The worker probe is mocked, because it does not exist in jsdom and is not
 * what these tests are about: what is under test is which evidence produces
 * which verdict, that a check started before an account switch or a newer check
 * never publishes, and that the manual refresh defers to a running drain
 * instead of racing it. How a verdict is worded on Today is the status row's
 * business (`today-status-row.test.tsx`).
 */

const OWNER = "01936b3c-0000-7000-8000-0000000000a1";
const OTHER_OWNER = "01936b3c-0000-7000-8000-0000000000b1";

const COMPLETE_SHELL: ShellReadiness = {
  status: "checked",
  buildId: "build-1",
  entries: [
    { url: "/today", kind: "route", cached: true },
    { url: "/workout", kind: "route", cached: true },
    { url: "/~offline", kind: "route", cached: true },
  ],
  missing: [],
  complete: true,
};

const shell = vi.hoisted(() => ({
  probe: null as null | (() => Promise<unknown>),
}));

vi.mock("@/lib/offline/shell-readiness", () => ({
  probeShellReadiness: () => shell.probe!(),
  REQUIRED_SHELL_ROUTES: ["/today", "/workout", "/~offline"] as const,
}));

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: null as string | null,
  engine: null as { isDraining: () => boolean } | null,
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

/** A database named as the provider would name it, so the owner check passes. */
function dbFor(userId: string): OfflineDb {
  const db = createOfflineDb(`cyclefit-offline-${userId}`);
  opened.push(db);
  return db;
}

function payloadFor(date: string, zone: string | null) {
  return workoutSnapshotSchema.parse({
    activeSession: null,
    todayPlan: {
      cycleId: "018f9c3a-0000-7000-8000-000000000002",
      planRevision: 2,
      cycleStartsOn: "2026-09-07",
      date,
      dayOffset: 3,
      workoutDayId: "018f9c3a-0000-7000-8000-000000000003",
      name: "Upper A",
      isRest: false,
      estimatedMinutes: 45,
      notes: null,
      groups: [],
      plannedExercises: [],
      progress: { sessionsDone: 1, streakWeeks: 1 },
    },
    exerciseNames: [],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      ...(zone === null ? {} : { timezone: zone }),
    },
  });
}

function today(): string {
  return localDateInZone("UTC", new Date())!;
}

function yesterday(): string {
  return localDateInZone("UTC", new Date(Date.now() - 86_400_000))!;
}

/** The hook's whole output on screen, so a test can read what it publishes. */
function Readiness() {
  const readiness = useOfflineReadiness();
  return (
    <div>
      <p data-testid="readiness-status">{readiness.status ?? "none"}</p>
      <p data-testid="readiness-notice">{readiness.notice ?? ""}</p>
      <button
        type="button"
        data-testid="readiness-refresh"
        onClick={readiness.refresh}
      />
    </div>
  );
}

function renderLine() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Readiness />
    </QueryClientProvider>,
  );
}

/**
 * The line beside the screen that reads the same snapshot.
 *
 * The cost of a manual refresh is only visible with the workout query mounted:
 * it is that query, active on Today, that a stray invalidation would send back
 * through the fence for a second request.
 */
function renderBesideTheWorkout() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Workout() {
    const { snapshot } = useWorkoutSnapshot();
    return <p data-testid="workout-plan-date">{snapshot?.todayPlan?.date ?? "none"}</p>;
  }

  return render(
    <QueryClientProvider client={queryClient}>
      <Workout />
      <Readiness />
    </QueryClientProvider>,
  );
}

/** Lets every queued microtask and timer-free continuation settle. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function statusText(): string {
  return screen.getByTestId("readiness-status").textContent ?? "";
}

function noticeText(): string {
  return screen.getByTestId("readiness-notice").textContent ?? "";
}

beforeEach(() => {
  shell.probe = () => Promise.resolve(COMPLETE_SHELL);
  sync.db = dbFor(OWNER);
  sync.queueOwnerId = OWNER;
  sync.engine = { isDraining: () => false };
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("what the check reports", () => {
  it("is available when every input agrees", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));

    renderLine();

    await waitFor(() => expect(statusText()).toBe("available"));
  });

  it("is checking until the first verdict publishes", async () => {
    shell.probe = () => new Promise<ShellReadiness>(() => {});
    renderLine();

    await settle();
    expect(statusText()).toBe("checking");
  });

  it("is missing when this device has no copy for the account", async () => {
    renderLine();

    await waitFor(() => expect(statusText()).toBe("missing"));
  });

  it("is stale when the saved copy is for another day", async () => {
    await writeSnapshot(sync.db!, payloadFor(yesterday(), "UTC"));

    renderLine();

    await waitFor(() => expect(statusText()).toBe("stale"));
  });

  it("is partial when the worker is short an app file", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
    shell.probe = () =>
      Promise.resolve({
        status: "checked",
        buildId: "build-1",
        entries: [{ url: "/today", kind: "route", cached: true }],
        missing: ["/~offline"],
        complete: false,
      } satisfies ShellReadiness);

    renderLine();

    await waitFor(() => expect(statusText()).toBe("partial"));
  });

  it("is an error when the device cannot be read", async () => {
    vi.spyOn(sync.db!.snapshot, "bulkGet").mockRejectedValue(new Error("UnknownError"));

    renderLine();

    await waitFor(() => expect(statusText()).toBe("error"));
  });

  it("has no verdict at all while there is no queue to check", async () => {
    sync.db = null;
    sync.queueOwnerId = null;

    renderLine();

    await settle();
    expect(statusText()).toBe("none");
  });

  it("says nothing about the queue, whatever the queue is doing", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
    // A failed queue is a separate problem with a separate control; it must not
    // make a usable local copy read as unusable.
    sync.state = {
      initialized: true,
      status: "failed",
      pendingCount: 4,
      reauthRequired: false,
      reachable: true,
    };

    renderLine();

    await waitFor(() => expect(statusText()).toBe("available"));

    sync.state = {
      initialized: true,
      status: "saved",
      pendingCount: 0,
      reauthRequired: false,
      reachable: true,
    };
  });
});

describe("the rollover timer", () => {
  it("arms the next one even when the check publishes the same date", async () => {
    // Only the timer is faked, so the clock keeps reading the same day: this
    // is a timer that fired a moment before the boundary it was aimed at,
    // which publishes a check identical to the last one. Nothing about the
    // published result can be what re-arms it, or the rollover is missed until
    // something else happens to trigger a check.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
      let checks = 0;
      shell.probe = () => {
        checks += 1;
        return Promise.resolve(COMPLETE_SHELL);
      };

      /** The database reads between the timer and the probe are not microtasks. */
      const runPendingCheck = async (ms: number): Promise<void> => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
          for (let turn = 0; turn < 10; turn += 1) {
            await new Promise((resolve) => setImmediate(resolve));
          }
        });
      };

      renderLine();
      await runPendingCheck(0);
      expect(checks).toBe(1);

      for (const expected of [2, 3]) {
        await runPendingCheck(86_400_000);
        expect(checks).toBe(expected);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("checks that must not publish", () => {
  it("drops a check that was started for the previous account", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));

    let releaseFirst: (value: ShellReadiness) => void = () => {};
    shell.probe = () =>
      new Promise<ShellReadiness>((resolve) => {
        releaseFirst = resolve;
      });

    const view = renderLine();
    await waitFor(() => expect(statusText()).toBe("checking"));

    // The account switches while the first probe is still open. The next
    // account's database is empty.
    sync.db = dbFor(OTHER_OWNER);
    sync.queueOwnerId = OTHER_OWNER;
    shell.probe = () => Promise.resolve(COMPLETE_SHELL);
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <Readiness />
      </QueryClientProvider>,
    );

    await act(async () => {
      releaseFirst(COMPLETE_SHELL);
      await Promise.resolve();
    });

    await waitFor(() => expect(statusText()).toBe("missing"));
    // The previous account's copy never becomes this account's verdict.
    expect(statusText()).not.toBe("available");
  });

  it("ignores a slower check that answers after a newer one", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));

    let releaseFirst: (value: ShellReadiness) => void = () => {};
    shell.probe = () =>
      new Promise<ShellReadiness>((resolve) => {
        releaseFirst = resolve;
      });

    renderLine();
    await waitFor(() => expect(statusText()).toBe("checking"));

    shell.probe = () => Promise.resolve(COMPLETE_SHELL);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(statusText()).toBe("available"));

    // The first probe finally answers, with an out-of-date verdict.
    await act(async () => {
      releaseFirst({
        status: "checked",
        buildId: "build-0",
        entries: [],
        missing: ["/workout"],
        complete: false,
      });
      await Promise.resolve();
    });

    expect(statusText()).toBe("available");
  });

  it("drops a check that answers after Today has gone", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));

    let release: (value: ShellReadiness) => void = () => {};
    shell.probe = () =>
      new Promise<ShellReadiness>((resolve) => {
        release = resolve;
      });

    const view = renderLine();
    await waitFor(() => expect(statusText()).toBe("checking"));
    view.unmount();

    // React reads window.event to schedule any state update, even one for an
    // unmounted screen; in a torn-down window that read throws.
    let updates = 0;
    Object.defineProperty(window, "event", {
      configurable: true,
      get() {
        updates += 1;
        return undefined;
      },
    });
    try {
      release(COMPLETE_SHELL);
      await settle();
      await settle();
      expect(updates).toBe(0);
    } finally {
      Reflect.deleteProperty(window, "event");
    }
  });
});

describe("the manual refresh", () => {
  it("defers while a drain is running, without touching the queue", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
    sync.engine = { isDraining: () => true };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    renderLine();
    await waitFor(() => expect(statusText()).toBe("available"));

    await act(async () => {
      screen.getByTestId("readiness-refresh").click();
    });

    expect(noticeText()).toContain("still saving");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says so rather than pretending, with no connection", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    renderLine();
    await waitFor(() => expect(statusText()).toBe("available"));

    await act(async () => {
      screen.getByTestId("readiness-refresh").click();
    });

    expect(noticeText()).toContain("offline");
    expect(fetchMock).not.toHaveBeenCalled();
    online.mockRestore();
  });

  it("fetches through the shared refresh when no drain is running", async () => {
    await writeSnapshot(sync.db!, payloadFor(yesterday(), "UTC"));
    const fresh = payloadFor(today(), "UTC");
    const fetchMock = vi.fn(
      () =>
        new Response(JSON.stringify(fresh), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderLine();
    await waitFor(() => expect(statusText()).toBe("stale"));

    await act(async () => {
      screen.getByTestId("readiness-refresh").click();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(statusText()).toBe("available"));
    expect(noticeText()).toBe("");
  });

  it("asks the server once per press, rather than twice for the same copy", async () => {
    await writeSnapshot(sync.db!, payloadFor(yesterday(), "UTC"));
    const fresh = payloadFor(today(), "UTC");
    const fetchMock = vi.fn(
      () =>
        new Response(JSON.stringify(fresh), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderBesideTheWorkout();

    // The screen's own query opens with one request of its own.
    await waitFor(() =>
      expect(screen.getByTestId("workout-plan-date").textContent).toBe(today()),
    );
    await settle();
    const beforePress = fetchMock.mock.calls.length;

    await act(async () => {
      screen.getByTestId("readiness-refresh").click();
    });
    await waitFor(() => expect(statusText()).toBe("available"));
    // A second request would arrive after the commit, so settle before counting.
    await settle();

    // The rows this press wrote are handed to the workout query directly; the
    // one control meant for a weak connection must not pay for them twice.
    expect(fetchMock.mock.calls.length).toBe(beforePress + 1);
  });

  it("keeps the copy it has when the refresh cannot reach the server", async () => {
    const saved = today();
    await writeSnapshot(sync.db!, payloadFor(saved, "UTC"));
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );

    renderLine();
    await waitFor(() => expect(statusText()).toBe("available"));

    await act(async () => {
      screen.getByTestId("readiness-refresh").click();
    });

    await waitFor(() => expect(noticeText()).toContain("kept the copy it had"));
    expect(statusText()).toBe("available");
  });
});
