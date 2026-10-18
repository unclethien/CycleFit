import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HistorySegment } from "@/features/stats/history-segment";
import {
  getSyncEngine,
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { getOfflineDb } from "@/lib/offline/db";
import { enqueueOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { workoutKeys } from "@/lib/query/keys";
import type { SessionSummary } from "@/server/repositories/session-history";

/**
 * The one thing history has to say that the server cannot tell it.
 *
 * `/history` is a server read, so a workout finished in airplane mode is on the
 * phone and absent from the list. Without a word about it, the screen is a
 * confident, complete-looking history that silently omits the workout the user
 * just did — indistinguishable, to them, from having lost it.
 *
 * OFFLINE_SYNC.md §8 forbids claiming server persistence for local-only data;
 * these cover the mirror obligation, which is not to deny local data either.
 * They also pin what the island must NOT do: render the queued workout as a
 * history entry, which would be the queue merged into a server read for display
 * (§2) and would show a half-delivered workout twice.
 */

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let userId: string;

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: newOperationId(),
    status: "completed",
    startedAt: new Date("2026-08-27T17:00:00.000Z"),
    completedAt: new Date("2026-08-27T18:05:00.000Z"),
    timezone: "America/Chicago",
    energy: 3,
    soreness: 2,
    dayName: "Lower A",
    exerciseCount: 3,
    completedSetCount: 7,
    painFlagCount: 0,
    imported: false,
    ...overrides,
  };
}

/** A workout begun and then ended on this device, with nothing delivered. */
async function queueEndedSession(
  kind: "finish_session" | "abandon_session" = "finish_session",
): Promise<string> {
  const db = getOfflineDb(userId);
  const sessionId = newOperationId();

  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind,
      entityId: sessionId,
      // Both payloads are just the instant; only the kind differs.
      payload: { completedAt: "2026-08-27T18:05:00.000Z" },
    },
    queueGroup: `session:${sessionId}`,
  });

  return sessionId;
}

function queryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 60_000 },
      mutations: { retry: false },
    },
  });
}

function renderHistory(sessions: SessionSummary[] = [], client = queryClient()): void {
  render(
    <QueryClientProvider client={client}>
      {/* The `(app)` layout owns this provider in the app; the segment reads
          the queue through it. */}
      <SyncEngineProvider userId={userId}>
        <HistorySegment sessions={sessions} nextCursor={null} />
      </SyncEngineProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  router.refresh.mockClear();
  userId = newOperationId();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(() => {
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("history with nothing waiting on this device", () => {
  it("says nothing about syncing when the queue is empty", async () => {
    renderHistory([summary()]);

    // Waited for rather than asserted immediately: the queue read is async, and
    // asserting on absence before it resolves would pass whatever it found.
    await waitFor(() => expect(screen.getByTestId("history-list")).toBeDefined());
    expect(screen.queryByTestId("history-unsynced")).toBeNull();
  });

  it("ignores queued operations that do not end a workout", async () => {
    const db = getOfflineDb(userId);
    await enqueueOperation(db, {
      operation: {
        operationId: newOperationId(),
        kind: "complete_set",
        entityId: newOperationId(),
        payload: { completedAt: "2026-08-27T17:30:00.000Z", reps: 5 },
      },
      queueGroup: `session:${newOperationId()}`,
    });

    renderHistory([summary()]);

    await waitFor(() => expect(screen.getByTestId("history-list")).toBeDefined());
    // A set logged in a workout still under way is not a missing history entry —
    // that workout has not ended, so it does not belong in history at all.
    expect(screen.queryByTestId("history-unsynced")).toBeNull();
  });
});

describe("history with a workout still on this device", () => {
  it("says one workout has not reached the server", async () => {
    await queueEndedSession();
    renderHistory([summary()]);

    const notice = await screen.findByTestId("history-unsynced");

    expect(notice.textContent).toContain("1 workout");
    expect(notice.textContent).toContain("not reached the server");
  });

  it("counts an abandoned workout too", async () => {
    // The server has not heard of it either way, and abandoning keeps every set.
    await queueEndedSession("abandon_session");
    renderHistory([summary()]);

    expect((await screen.findByTestId("history-unsynced")).textContent).toContain(
      "1 workout",
    );
  });

  it("counts two separate workouts separately", async () => {
    await queueEndedSession();
    await queueEndedSession();
    renderHistory([summary()]);

    expect((await screen.findByTestId("history-unsynced")).textContent).toContain(
      "2 workouts",
    );
  });

  /**
   * A finish that parked as failed, then an abandon to get out of it: one
   * workout the server has not heard about, not two. Reporting two would send
   * the user looking for a workout that never existed.
   */
  it("counts a finish and an abandon of the same workout once", async () => {
    const db = getOfflineDb(userId);
    const sessionId = newOperationId();

    for (const kind of ["finish_session", "abandon_session"] as const) {
      await enqueueOperation(db, {
        operation: {
          operationId: newOperationId(),
          kind,
          entityId: sessionId,
          payload: { completedAt: "2026-08-27T18:05:00.000Z" },
        },
        queueGroup: `session:${sessionId}`,
      });
    }

    renderHistory([summary()]);

    expect((await screen.findByTestId("history-unsynced")).textContent).toContain(
      "1 workout",
    );
  });

  it("does not render the queued workout as a history entry", async () => {
    const sessionId = await queueEndedSession();
    renderHistory([]);

    await screen.findByTestId("history-unsynced");

    // The server list is empty and stays empty: merging the queue into it for
    // display is what §2 forbids, and is how a workout comes to appear twice
    // once it finally drains.
    expect(screen.queryByTestId(`history-session-${sessionId}`)).toBeNull();
    expect(screen.getByTestId("history-empty")).toBeDefined();
  });

  it("survives a rebuild, because the queue does", async () => {
    await queueEndedSession();
    renderHistory([summary()]);
    await screen.findByTestId("history-unsynced");

    cleanup();
    resetSyncEngine();
    renderHistory([summary()]);

    expect(await screen.findByTestId("history-unsynced")).toBeDefined();
  });

  it("waits for Dexie despite a fresh empty cache, then refreshes after drain", async () => {
    await queueEndedSession();
    const client = queryClient();
    client.setQueryData(workoutKeys.pendingOps(userId), []);
    let releasePost!: () => void;
    const postGate = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/workouts/ops")) await postGate;

        const body = url.includes("/api/workouts/snapshot")
          ? {
              activeSession: null,
              todayPlan: null,
              exerciseNames: [],
              preferences: {
                unitSystem: "imperial",
                effortScale: "rir",
                bodyweightKg: null,
                bodyweightRecordedOn: null,
                restTimerDefaultSeconds: 120,
                wakeLockEnabled: true,
              },
            }
          : {};

        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    renderHistory([summary()], client);
    await screen.findByTestId("history-unsynced");
    expect(router.refresh).not.toHaveBeenCalled();

    releasePost();

    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
    expect(await getOfflineDb(userId).pendingOps.count()).toBe(0);
  });

  it("refreshes when delivery finished before History observed the queue", async () => {
    await queueEndedSession();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const body = String(input).includes("/api/workouts/snapshot")
          ? {
              activeSession: null,
              todayPlan: null,
              exerciseNames: [],
              preferences: {
                unitSystem: "imperial",
                effortScale: "rir",
                bodyweightKg: null,
                bodyweightRecordedOn: null,
                restTimerDefaultSeconds: 120,
                wakeLockEnabled: true,
              },
            }
          : {};

        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    await getSyncEngine(userId)?.drain();
    expect(await getOfflineDb(userId).pendingOps.count()).toBe(0);

    renderHistory([summary({ status: "active", completedAt: null })]);

    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
  });
});

describe("the history list itself", () => {
  it("reports the sets that were performed", async () => {
    renderHistory([summary({ completedSetCount: 7, exerciseCount: 3 })]);

    const list = await screen.findByTestId("history-list");
    expect(list.textContent).toContain("7 sets");
    expect(list.textContent).toContain("3 exercises");
  });

  it("labels a workout that was never ended as still open, not as active", async () => {
    // "Active" would read as a workout under way right now, and send the user
    // looking for one. This is a session that was force-quit and never ended.
    renderHistory([summary({ status: "active", completedAt: null })]);

    expect((await screen.findByTestId("history-list")).textContent).toContain(
      "Still open",
    );
  });

  it("surfaces a pain flag in the list rather than only in the detail", async () => {
    const session = summary({ painFlagCount: 2 });
    renderHistory([session]);

    const flag = await screen.findByTestId(`history-pain-${session.id}`);

    // The chip reads "Pain 2" because that is what fits on a row; the count it
    // stands for has to reach a screen reader as a sentence.
    expect(flag.textContent).toContain("2");
    expect(flag.getAttribute("aria-label")).toContain("2 exercises");
  });

  it("names an ad-hoc workout rather than leaving the row blank", async () => {
    renderHistory([summary({ dayName: null })]);

    expect((await screen.findByTestId("history-list")).textContent).toContain(
      "Unplanned workout",
    );
  });
});
