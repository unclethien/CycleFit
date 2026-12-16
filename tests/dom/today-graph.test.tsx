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

function snapshot(plan: Record<string, unknown> | null = {}) {
  return {
    activeSession: null,
    todayPlan:
      plan === null
        ? null
        : {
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
  heatmap?: "ok" | "empty" | "error";
  plan?: Record<string, unknown> | null;
} = {}) {
  const fetchMock = vi.fn((url: string) => {
    if (url.startsWith("/api/stats/heatmap")) {
      if (heatmap === "error") {
        return Promise.resolve(json({ error: { message: "down" } }, 503));
      }
      return Promise.resolve(
        json(heatmap === "empty" ? { ...HEATMAP, days: [] } : HEATMAP),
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
    // The half year's count is the note under the squares; the heading is
    // where the user is in the cycle.
    await waitFor(() =>
      expect(graph.querySelector(".nx-graph-note")?.textContent).toBe(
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

  it("draws no squares when the server cannot answer", async () => {
    const fetchMock = renderGraph({ heatmap: "error" });

    await waitFor(() => expect(heatmapAsked(fetchMock)).toBe(true));
    // Let the refusal settle before asserting on its absence.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("today-graph")).toBeNull();
    expect(screen.getByTestId("after-graph")).toBeDefined();
  });

  it("asks nothing and draws no squares offline", async () => {
    const fetchMock = renderGraph({ enabled: false });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heatmapAsked(fetchMock)).toBe(false);
    expect(screen.queryByTestId("today-graph")).toBeNull();
  });
});

describe("the month labels over the squares", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function monthLabels(graph: HTMLElement) {
    return [...graph.querySelectorAll<HTMLElement>(".nx-graph-month")].map((month) => ({
      text: month.textContent,
      end: month.dataset.end !== undefined,
    }));
  }

  it("labels the newest month from its first week, ending at its column in the last one", async () => {
    // Wednesday 9 December: the last column is the week from Monday the 7th,
    // which opens December.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 9, 12));
    renderGraph();

    const graph = await screen.findByTestId("today-graph");
    await waitFor(() =>
      expect(graph.querySelectorAll(".nx-graph-month").length).toBe(26),
    );
    const months = monthLabels(graph);
    expect(months.at(-1)).toEqual({ text: "Dec", end: true });
    expect(months.filter((month) => month.text !== "").at(-2)).toEqual({
      text: "Nov",
      end: false,
    });
  });

  it("ends the newest month's label at its column in the second-to-last one too", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 16, 12));
    renderGraph();

    const graph = await screen.findByTestId("today-graph");
    await waitFor(() =>
      expect(graph.querySelectorAll(".nx-graph-month").length).toBe(26),
    );
    const months = monthLabels(graph);
    expect(months.at(-2)).toEqual({ text: "Dec", end: true });
    expect(months.at(-1)).toEqual({ text: "", end: false });
  });

  it("lets a month three columns from the end read on to the right", async () => {
    // Wednesday 23 December: the week from Monday the 7th, which opens
    // December, is now third from the end.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 23, 12));
    renderGraph();

    const graph = await screen.findByTestId("today-graph");
    await waitFor(() =>
      expect(graph.querySelectorAll(".nx-graph-month").length).toBe(26),
    );
    expect(monthLabels(graph).at(-3)).toEqual({ text: "Dec", end: false });
  });
});

describe("the cycle position in the graph's heading", () => {
  it("says the day and the workouts done, from the snapshot, in the heading", async () => {
    renderGraph({
      plan: {
        dayOffset: 5,
        cycleDayCount: 14,
        progress: { sessionsDone: 4, streakWeeks: 2 },
      },
    });

    const position = await screen.findByTestId("cycle-progress");
    await waitFor(() =>
      expect(position.textContent).toContain("Day 6 of 14 · 4 workouts"),
    );
    expect(position.tagName).toBe("H2");
    expect(screen.getByTestId("cycle-day").textContent).toBe("6 of 14");
    expect(screen.getByTestId("cycle-sessions").textContent).toBe("4 workouts");
    expect(screen.getByTestId("cycle-streak").textContent).toContain("2-week streak");
  });

  it("keeps each trailing item whole: the flame stays with its streak, the dot with what follows it", async () => {
    renderGraph({
      plan: { dayOffset: 5, progress: { sessionsDone: 4, streakWeeks: 2 } },
    });

    const streak = await screen.findByTestId("cycle-streak");
    // One unit per trailing item, holding its separator, its icon and its
    // words, so a line can break only before the dot and never inside it.
    const unit = streak.closest(".nx-graph-title-more");
    expect(unit).not.toBeNull();
    expect(unit?.textContent).toBe("· 2-week streak");
    expect(unit?.querySelector("svg")?.parentElement).toBe(streak);
    const sessions = screen
      .getByTestId("cycle-sessions")
      .closest(".nx-graph-title-more");
    expect(sessions?.textContent).toBe("· 4 workouts");
    // The space a line may break at sits between the units, outside them.
    expect(unit?.previousSibling?.textContent).toBe(" ");
    expect(screen.getByTestId("cycle-progress").textContent).toBe(
      "Day 6 of 14 · 4 workouts · 2-week streak",
    );
  });

  it("counts a first cycle's days on its own length, through its last day", async () => {
    renderGraph({
      plan: {
        cycleStartsOn: daysAgo(16),
        dayOffset: 16,
        cycleDayCount: 17,
        progress: { sessionsDone: 6, streakWeeks: 3 },
      },
    });

    await waitFor(() =>
      expect(screen.getByTestId("cycle-day").textContent).toBe("17 of 17"),
    );
  });

  it("says one workout, and a one-week streak, in the singular", async () => {
    renderGraph({
      plan: { dayOffset: 5, progress: { sessionsDone: 1, streakWeeks: 1 } },
    });

    await waitFor(() =>
      expect(screen.getByTestId("cycle-sessions").textContent).toBe("1 workout"),
    );
    expect(screen.getByTestId("cycle-streak").textContent).toContain("1-week streak");
  });

  it("shows no streak while it is zero, and no session count before the first one", async () => {
    renderGraph({
      plan: { dayOffset: 0, progress: { sessionsDone: 0, streakWeeks: 0 } },
    });

    await waitFor(() =>
      expect(screen.getByTestId("cycle-progress").textContent).toContain("Day 1 of"),
    );
    expect(screen.queryByTestId("cycle-streak")).toBeNull();
    expect(screen.queryByTestId("cycle-sessions")).toBeNull();
    expect(screen.getByTestId("cycle-progress").textContent).not.toMatch(
      /\b0\b.*(session|week)/,
    );
  });

  it("names the half year instead, when there is no cycle to place the day in", async () => {
    renderGraph({ plan: null });

    const graph = await screen.findByTestId("today-graph");
    expect(screen.queryByTestId("cycle-progress")).toBeNull();
    expect(graph.querySelector("h2")?.textContent).toBe("Last six months");
  });

  it("names the half year instead, on a day outside the cycle's own", async () => {
    renderGraph({ plan: { dayOffset: -2, cycleDayCount: 14 } });

    await screen.findByTestId("today-graph");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("cycle-progress")).toBeNull();
  });

  it("still says where the day falls when the squares cannot be drawn", async () => {
    // The position is read from this device's own copy of the plan, so it
    // outlives the connection the history needs.
    renderGraph({ enabled: false, plan: { dayOffset: 5, cycleDayCount: 14 } });

    await waitFor(() =>
      expect(screen.getByTestId("cycle-progress").textContent).toContain("Day 6 of 14"),
    );
    expect(screen.queryByTestId("today-graph")).toBeNull();
    expect(screen.queryByTestId("today-graph-day-" + daysAgo(0))).toBeNull();
  });
});

describe("the caption under the squares", () => {
  it("says what fills a square while there is nothing to see yet", async () => {
    renderGraph({ heatmap: "empty" });

    const graph = await screen.findByTestId("today-graph");
    await waitFor(() =>
      expect(graph.querySelector(".nx-graph-note")?.textContent).toBe(
        "Each workout fills a square",
      ),
    );
    expect(graph.textContent).not.toContain("0 workouts");
  });

  it("counts the half year once there is a workout in it", async () => {
    renderGraph();

    const graph = await screen.findByTestId("today-graph");
    await waitFor(() =>
      expect(graph.querySelector(".nx-graph-note")?.textContent).toBe(
        "2 workouts in the last six months",
      ),
    );
  });
});
