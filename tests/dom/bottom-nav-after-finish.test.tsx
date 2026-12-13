import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BottomNav } from "@/features/navigation/bottom-nav";
import {
  getSyncEngine,
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { enqueueOperation, listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { workoutKeys } from "@/lib/query/keys";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

import { accountWrapper, resetTestAccount } from "../fixtures/account-provider";

/**
 * The centre tab after a workout is finished, on a screen that does not read
 * the workout itself (Stats, Plan, the library). Only the bar is left to
 * notice that the finish reached the server and the saved copy moved on.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/stats",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: false }),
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

const PREFERENCES = {
  unitSystem: "metric",
  effortScale: "rir",
  bodyweightKg: null,
  bodyweightRecordedOn: null,
  restTimerDefaultSeconds: 120,
  wakeLockEnabled: true,
} as const;

function copy(activeSession: WorkoutSnapshotPayload["activeSession"]) {
  return {
    activeSession,
    todayPlan: null,
    exerciseNames: [],
    preferences: PREFERENCES,
  } as WorkoutSnapshotPayload;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** A server that applies every operation and then holds no open workout. */
function answeringServer(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/workouts/ops")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          operations?: { operationId: string }[];
        };
        return json(
          body.operations === undefined
            ? { ok: true }
            : {
                applied: body.operations.map(({ operationId }) => ({ operationId })),
                stopped: null,
              },
        );
      }
      if (url.startsWith("/api/workouts/snapshot")) return json(copy(null));
      return json({});
    }),
  );
}

afterEach(() => {
  cleanup();
  resetTestAccount();
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("the centre tab once a finished workout has synced", () => {
  it("says Start, not Resume, after the bar reads its queue again", async () => {
    const userId = newOperationId();
    const sessionId = newOperationId();
    const db = getOfflineDb(userId);
    // The server's last word was "a workout is open"; this phone has since
    // finished it and holds the finish to send.
    await writeSnapshot(
      db,
      copy({
        id: sessionId,
        cycleId: null,
        workoutDayId: null,
        startedAt: "2026-12-13T15:00:00.000Z",
        timezone: "America/Chicago",
        energy: null,
        soreness: null,
        notes: null,
        exerciseLogs: [],
      }),
    );
    await enqueueOperation(db, {
      queueGroup: `session:${sessionId}`,
      operation: {
        operationId: newOperationId(),
        kind: "finish_session",
        entityId: sessionId,
        payload: { completedAt: "2026-12-13T16:00:00.000Z" },
      },
    });
    answeringServer();

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider userId={userId}>
          <BottomNav />
        </SyncEngineProvider>
      </QueryClientProvider>,
      { wrapper: accountWrapper(userId) },
    );

    // The finish is delivered and the copy after it committed.
    await waitFor(async () => expect(await listAllOps(db)).toHaveLength(0));
    await waitFor(() => expect(getSyncEngine(userId)?.getState().pendingCount).toBe(0));

    // Anything that re-reads the queue, such as a return to the app.
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: workoutKeys.pendingOps(userId) });
    });

    await waitFor(() =>
      expect(screen.getByTestId("nav-start").textContent).toBe("Start"),
    );
    // And it stays that way: no later read turns it back.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByTestId("nav-start").textContent).toBe("Start");
  });
});
