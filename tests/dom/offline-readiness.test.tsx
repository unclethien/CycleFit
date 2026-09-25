import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OfflineReadiness } from "@/features/today/offline-readiness";
import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { createOfflineDb, writeSnapshot, type OfflineDb } from "@/lib/offline/db";
import type { ShellReadiness } from "@/lib/offline/shell-readiness";
import { localDateInZone } from "@/lib/offline/workout-readiness";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

/**
 * The Today line that says whether this device can open today's workout.
 *
 * The worker probe and the persistence answer are mocked, because neither
 * exists in jsdom and neither is what these tests are about: what is under test
 * is which evidence produces which sentence, that a check started before an
 * account switch or a newer check never publishes, and that the manual refresh
 * defers to a running drain instead of racing it.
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

vi.mock("@/features/pwa/service-worker-registrar", () => ({
  usePersistenceStatus: () => "denied" as const,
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

function renderLine() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <OfflineReadiness />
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
      <OfflineReadiness />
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
  return screen.getByTestId("offline-readiness-status").textContent ?? "";
}

function summaryText(): string {
  return screen.getByTestId("offline-readiness-summary").textContent ?? "";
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

describe("what the line reports", () => {
  it("is available, with the time of the check, when every input agrees", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));

    renderLine();

    await waitFor(() => expect(statusText()).toBe("Saved for offline"));
    expect(summaryText()).toContain("Today's offline copy checked at");
    // The quiet announcement is the status alone; the time sits beside it so a
    // repeated check does not re-announce a sentence that only differs by a
    // minute.
    const live = screen.getByTestId("offline-readiness-status");
    expect(live.getAttribute("aria-live")).toBe("polite");
  });

  it("formats the check time with no leading zero on the hour", async () => {
    // Verify hour: "numeric" produces a single-digit hour when applicable.
    // The format should be like "9:05" not "09:05" or "9:5".
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));

    renderLine();

    await waitFor(() => expect(statusText()).toBe("Saved for offline"));
    const summary = summaryText();
    // With hour: "numeric" and minute: "2-digit", the time format should be:
    // - Single digit hour (1-9) or double digit (10-12) without leading zero
    // - Double digit minute with leading zero (00-59)
    // Match pattern like "9:05" or "10:05", but never "09:05"
    expect(summary).toContain("Today's offline copy checked at");
    expect(summary).toMatch(/\d{1,2}:\d{2}/);
    // Ensure no double-digit hour with leading zero like "09:05"
    expect(summary).not.toMatch(/0\d:\d{2}/);
  });

  it("is missing when this device has no copy for the account", async () => {
    renderLine();

    await waitFor(() => expect(statusText()).toBe("Not saved"));
    expect(summaryText()).toContain("No workout is saved on this device");
  });

  it("is stale, naming the saved date, and still permits logging", async () => {
    const saved = yesterday();
    await writeSnapshot(sync.db!, payloadFor(saved, "UTC"));

    renderLine();

    await waitFor(() => expect(statusText()).toBe("Saved for another day"));
    expect(summaryText()).toContain(saved);
    expect(summaryText()).toContain("Logging still works");
  });

  it("is partial, naming the missing app files, when the worker is short one", async () => {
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

    await waitFor(() => expect(statusText()).toBe("Partly ready"));
    expect(summaryText()).toContain("/~offline");
  });

  it("is an error with an accessible retry when the device cannot be read", async () => {
    vi.spyOn(sync.db!.snapshot, "bulkGet").mockRejectedValue(new Error("UnknownError"));

    renderLine();

    await waitFor(() => expect(statusText()).toBe("Check failed"));
    expect(summaryText()).toContain("UnknownError");
    const retry = screen.getByTestId("offline-readiness-refresh");
    expect(retry.textContent).toBe("Retry");
    expect(retry.getAttribute("disabled")).toBeNull();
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

    await waitFor(() => expect(statusText()).toBe("Saved for offline"));
    expect(summaryText()).not.toContain("pending");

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
    await waitFor(() => expect(statusText()).toBe("Checking…"));

    // The account switches while the first probe is still open. The next
    // account's database is empty.
    sync.db = dbFor(OTHER_OWNER);
    sync.queueOwnerId = OTHER_OWNER;
    shell.probe = () => Promise.resolve(COMPLETE_SHELL);
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <OfflineReadiness />
      </QueryClientProvider>,
    );

    await act(async () => {
      releaseFirst(COMPLETE_SHELL);
      await Promise.resolve();
    });

    await waitFor(() => expect(statusText()).toBe("Not saved"));
    // The previous account's copy never becomes this account's verdict.
    expect(statusText()).not.toBe("Saved for offline");
  });

  it("ignores a slower check that answers after a newer one", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));

    let releaseFirst: (value: ShellReadiness) => void = () => {};
    shell.probe = () =>
      new Promise<ShellReadiness>((resolve) => {
        releaseFirst = resolve;
      });

    renderLine();
    await waitFor(() => expect(statusText()).toBe("Checking…"));

    shell.probe = () => Promise.resolve(COMPLETE_SHELL);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));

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

    expect(statusText()).toBe("Saved for offline");
  });
});

describe("the manual refresh", () => {
  it("defers while a drain is running, without touching the queue", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
    sync.engine = { isDraining: () => true };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    renderLine();
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));

    await act(async () => {
      screen.getByTestId("offline-readiness-refresh").click();
    });

    expect(screen.getByTestId("offline-readiness-notice").textContent).toContain(
      "syncing",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says so rather than pretending, with no connection", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    renderLine();
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));

    await act(async () => {
      screen.getByTestId("offline-readiness-refresh").click();
    });

    expect(screen.getByTestId("offline-readiness-notice").textContent).toContain(
      "offline",
    );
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
    await waitFor(() => expect(statusText()).toBe("Saved for another day"));

    await act(async () => {
      screen.getByTestId("offline-readiness-refresh").click();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));
    expect(screen.queryByTestId("offline-readiness-notice")).toBeNull();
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
      screen.getByTestId("offline-readiness-refresh").click();
    });
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));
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
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));

    await act(async () => {
      screen.getByTestId("offline-readiness-refresh").click();
    });

    await waitFor(() =>
      expect(screen.getByTestId("offline-readiness-notice").textContent).toContain(
        "kept the copy it had",
      ),
    );
    expect(statusText()).toBe("Saved for offline");
  });
});

describe("the details", () => {
  it("records a refresh that failed without unsaying the copy on the device", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );

    renderLine();
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));

    await act(async () => {
      screen.getByTestId("offline-readiness-refresh").click();
    });
    await waitFor(() =>
      expect(screen.getByTestId("offline-readiness-notice")).not.toBeNull(),
    );

    await act(async () => {
      screen.getByTestId("offline-readiness-details-toggle").click();
    });

    // What the device holds still passed every check, so the status is
    // unchanged; that the last round trip failed is a detail beside it, not a
    // verdict about the copy.
    await waitFor(() =>
      expect(screen.getByTestId("offline-readiness-details").textContent).toContain(
        "this copy was kept",
      ),
    );
    expect(statusText()).toBe("Saved for offline");
  });

  it("names the list its toggle expands", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));

    renderLine();
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));

    await act(async () => {
      screen.getByTestId("offline-readiness-details-toggle").click();
    });

    const toggle = screen.getByTestId("offline-readiness-details-toggle");
    const details = screen.getByTestId("offline-readiness-details");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(details.getAttribute("id"));
    expect(details.getAttribute("id")).not.toBeNull();
  });

  it("names the persistence answer without asking for it again", async () => {
    await writeSnapshot(sync.db!, payloadFor(today(), "UTC"));
    const persist = vi.fn();
    vi.stubGlobal("navigator", { ...navigator, storage: { persist } });

    renderLine();
    await waitFor(() => expect(statusText()).toBe("Saved for offline"));

    await act(async () => {
      screen.getByTestId("offline-readiness-details-toggle").click();
    });

    const details = screen.getByTestId("offline-readiness-details");
    expect(details.textContent).toContain("did not mark the saved data as persistent");
    // The one request belongs to the registrar (PWA.md §3); this control reads
    // its answer and never makes another.
    expect(persist).not.toHaveBeenCalled();
  });
});
