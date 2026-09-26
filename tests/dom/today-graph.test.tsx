import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { TodayGraph } from "@/features/today/today-graph";
import { newOperationId } from "@/lib/offline/uuid";
import { isoDay } from "@/lib/stats/heatmap-grid";

/**
 * The training graph under Today's greeting. It is an addition the server
 * makes possible, so with an answer it draws the half year, this cycle
 * outlined and today ringed, while it waits it keeps its place unseen, and
 * without one it is simply not on the screen.
 */

let userId: string;

/** A local date `days` before today, as the grid keys its squares. */
function daysAgo(days: number): string {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return isoDay(date);
}

function snapshot(plan: Record<string, unknown> = {}) {
  return {
    activeSession: null,
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: daysAgo(5),
      date: daysAgo(0),
      dayOffset: 5,
      workoutDayId: newOperationId(),
      name: "Lower A",
      isRest: false,
      estimatedMinutes: 55,
      notes: null,
      groups: [],
      plannedExercises: [],
      progress: { sessionsDone: 2, streakWeeks: 1 },
      ...plan,
    },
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

const HEATMAP = {
  weeks: 26,
  since: daysAgo(180),
  days: [
    { date: daysAgo(2), sessions: 1, sets: 17, volumeKg: 4200 },
    { date: daysAgo(40), sessions: 1, sets: 12, volumeKg: 3100 },
  ],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderGraph({
  enabled = true,
  heatmap = "ok",
  plan = {},
}: {
  enabled?: boolean;
  heatmap?: "ok" | "error";
  plan?: Record<string, unknown>;
} = {}) {
  const fetchMock = vi.fn((url: string) => {
    if (url.startsWith("/api/stats/heatmap")) {
      return Promise.resolve(
        heatmap === "ok" ? json(HEATMAP) : json({ error: { message: "down" } }, 503),
      );
    }
    if (url.startsWith("/api/workouts/ops")) {
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    return Promise.resolve(json(snapshot(plan)));
  });
  vi.stubGlobal("fetch", fetchMock);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <SyncEngineProvider userId={userId}>
        <TodayGraph enabled={enabled} />
        <p data-testid="after-graph">The rest of Today</p>
      </SyncEngineProvider>
    </QueryClientProvider>,
  );

  return fetchMock;
}

function heatmapAsked(fetchMock: ReturnType<typeof vi.fn>): boolean {
  return fetchMock.mock.calls.some(([url]) =>
    String(url).startsWith("/api/stats/heatmap?weeks=26"),
  );
}

beforeEach(() => {
  userId = newOperationId();
});

afterEach(() => {
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("the training graph on today", () => {
  it("draws the half year from the Stats window, this cycle outlined and today ringed", async () => {
    renderGraph();

    const graph = await screen.findByTestId("today-graph");
    await waitFor(() =>
      expect(graph.querySelector("h2")?.textContent).toBe(
        "2 workouts in the last six months",
      ),
    );
    expect(graph.hasAttribute("data-pending")).toBe(false);
    expect(graph.hasAttribute("aria-hidden")).toBe(false);
    expect(
      screen.getByTestId(`today-graph-day-${daysAgo(0)}`).getAttribute("data-today"),
    ).toBe("true");
    expect(
      screen.getByTestId(`today-graph-day-${daysAgo(2)}`).getAttribute("data-level"),
    ).not.toBe("0");
    // The cycle comes from the snapshot, which lands on its own schedule.
    await waitFor(() =>
      expect(
        screen.getByTestId(`today-graph-day-${daysAgo(5)}`).getAttribute("data-cycle"),
      ).toBe("true"),
    );
    expect(
      screen.getByTestId(`today-graph-day-${daysAgo(6)}`).hasAttribute("data-cycle"),
    ).toBe(false);
    expect(graph.textContent).toContain("Outlined: this cycle");
  });

  it("outlines every day of a 17-day first cycle on its last day", async () => {
    renderGraph({
      plan: { cycleStartsOn: daysAgo(16), dayOffset: 16, cycleDayCount: 17 },
    });

    await waitFor(() =>
      expect(
        screen.getByTestId(`today-graph-day-${daysAgo(16)}`).getAttribute("data-cycle"),
      ).toBe("true"),
    );
    for (let days = 0; days <= 16; days += 1) {
      expect(
        screen
          .getByTestId(`today-graph-day-${daysAgo(days)}`)
          .getAttribute("data-cycle"),
      ).toBe("true");
    }
    expect(
      screen.getByTestId(`today-graph-day-${daysAgo(17)}`).hasAttribute("data-cycle"),
    ).toBe(false);
  });

  it("holds its place, empty and hidden, while the answer is on its way", async () => {
    const fetchMock = renderGraph();

    // The first frame, before the heatmap resolves.
    const graph = screen.getByTestId("today-graph");
    expect(graph.getAttribute("data-pending")).toBe("true");
    expect(graph.getAttribute("aria-hidden")).toBe("true");
    const squares = graph.querySelectorAll(".nx-graph-grid i[data-level]");
    expect(squares.length).toBeGreaterThan(0);
    expect(
      [...squares].every((square) => square.getAttribute("data-level") === "0"),
    ).toBe(true);
    await waitFor(() => expect(heatmapAsked(fetchMock)).toBe(true));
    await waitFor(() => expect(graph.hasAttribute("data-pending")).toBe(false));
  });

  it("is not there when the server cannot answer", async () => {
    const fetchMock = renderGraph({ heatmap: "error" });

    await waitFor(() => expect(heatmapAsked(fetchMock)).toBe(true));
    // Let the refusal settle before asserting on its absence.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("today-graph")).toBeNull();
    expect(screen.getByTestId("after-graph")).toBeDefined();
  });

  it("asks nothing and shows nothing offline", async () => {
    const fetchMock = renderGraph({ enabled: false });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heatmapAsked(fetchMock)).toBe(false);
    expect(screen.queryByTestId("today-graph")).toBeNull();
  });
});
