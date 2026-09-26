import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { CycleProgress } from "@/features/today/cycle-progress";
import { newOperationId } from "@/lib/offline/uuid";

/**
 * The "This cycle" card reads its three figures off the snapshot's
 * `todayPlan.progress`, so it renders in airplane mode from the cached copy and
 * never asks the server anything of its own.
 */

let userId: string;

function snapshot(todayPlan: Record<string, unknown> | null) {
  return {
    activeSession: null,
    todayPlan,
    exerciseNames: [],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
  };
}

function plan(progress: { sessionsDone: number; streakWeeks: number }) {
  return {
    cycleId: newOperationId(),
    cycleStartsOn: "2026-08-24",
    date: "2026-08-29",
    dayOffset: 5,
    workoutDayId: newOperationId(),
    name: "Lower A",
    isRest: false,
    estimatedMinutes: 55,
    notes: null,
    groups: [],
    plannedExercises: [],
    progress,
  };
}

function renderCard(body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/workouts/ops")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <SyncEngineProvider userId={userId}>
        <CycleProgress />
      </SyncEngineProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  userId = newOperationId();
});

afterEach(() => {
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("this cycle", () => {
  it("shows the day, the sessions finished and the streak from the snapshot", async () => {
    renderCard(snapshot(plan({ sessionsDone: 4, streakWeeks: 2 })));

    expect(await screen.findByTestId("cycle-progress")).toBeDefined();
    expect(screen.getByTestId("cycle-day").textContent).toBe("6 of 14");
    expect(screen.getByTestId("cycle-sessions").textContent).toBe("4 done");
    expect(screen.getByTestId("cycle-streak").textContent).toBe("2 weeks");
  });

  it("counts a first cycle's days on its own length, through its last day", async () => {
    renderCard(
      snapshot({
        ...plan({ sessionsDone: 6, streakWeeks: 3 }),
        cycleStartsOn: "2026-08-21",
        date: "2026-09-06",
        dayOffset: 16,
        cycleDayCount: 17,
      }),
    );

    expect((await screen.findByTestId("cycle-day")).textContent).toBe("17 of 17");
  });

  it("says week, singular, for a streak of one", async () => {
    renderCard(snapshot(plan({ sessionsDone: 1, streakWeeks: 1 })));

    expect((await screen.findByTestId("cycle-streak")).textContent).toBe("1 week");
  });

  it("renders nothing without a cycle to report on", async () => {
    renderCard(snapshot(null));

    // Give the snapshot query time to settle on "no plan".
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("cycle-progress")).toBeNull();
  });
});
