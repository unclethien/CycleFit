import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RecordEntry } from "@/domain/stats/records";
import { OverviewSegment } from "@/features/stats/overview-segment";
import { isoDay } from "@/lib/stats/heatmap-grid";
import type { HeatmapDay } from "@/server/stats/repository";

/**
 * Overview — the wiring between one endpoint and the two things it draws.
 *
 * The grid arithmetic has its own suite against a fixed date, and the squares
 * have theirs. What is pinned here is the seam: that the window the screen was
 * given is the window it asks the server for, that the tiles and the squares
 * are built from THAT ONE answer so they cannot disagree, and that a reading
 * which cannot be fetched says so instead of drawing an empty half-year.
 */

const today = isoDay(new Date());

/** Answers the heatmap endpoint and records the URLs it was asked for. */
function stubHeatmap(body: unknown) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      asked.push(input);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(body),
      });
    }),
  );
  return asked;
}

function heatmapBody(days: HeatmapDay[]) {
  return { weeks: 26, since: "2026-03-01", days };
}

/**
 * Answers both of the Overview's endpoints from a table.
 *
 * A missing entry rejects rather than falling back, so a test that forgets one
 * fails on the request it forgot instead of on an assertion further down.
 */
function stubStats(bodies: { heatmap?: unknown; records?: unknown }) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      const body = input.startsWith("/api/stats/records")
        ? bodies.records
        : bodies.heatmap;
      if (body === undefined) return Promise.reject(new Error(`no stub for ${input}`));
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(body),
      });
    }),
  );
}

const record = (over: Partial<RecordEntry> = {}): RecordEntry => ({
  id: "11111111-1111-4111-8111-111111111111",
  category: "highest_e1rm",
  value: 120,
  secondaryValue: null,
  unit: "kg",
  achievedAt: "2026-04-01T17:00:00.000Z",
  exerciseId: "22222222-2222-4222-8222-222222222222",
  exerciseName: "Barbell Back Squat",
  setSummary: { loadKg: 100, reps: 5, durationSeconds: null, distanceM: null },
  ...over,
});

function renderOverview(weeks = 26) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <OverviewSegment weeks={weeks} unit="kg" />
    </QueryClientProvider>,
  );
}

describe("<OverviewSegment />", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for the window the screen was given", async () => {
    const asked = stubHeatmap(heatmapBody([]));

    renderOverview(12);

    await waitFor(() => {
      expect(asked).toContain("/api/stats/heatmap?weeks=12");
    });
  });

  it("draws the tiles and the squares from the one answer", async () => {
    stubHeatmap(heatmapBody([{ date: today, sessions: 2, sets: 11, volumeKg: 4200 }]));

    renderOverview();

    // Both readings come off the same payload on purpose: tiles fetched apart
    // from the grid can report a workout the grid has no square for.
    expect((await screen.findByTestId("tile-sessions")).textContent).toBe("2");
    expect(screen.getByTestId("tile-sets").textContent).toBe("11");
    expect(screen.getByTestId("tile-volume").textContent).toContain("4,200 kg");
    expect(screen.getByTestId(`heatmap-day-${today}`).getAttribute("data-level")).toBe(
      "4",
    );
  });

  it("holds the reading until the answer arrives", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => undefined)),
    );

    renderOverview();

    expect(screen.getByTestId("stats-overview-loading")).toBeDefined();
    expect(screen.queryByTestId("heatmap")).toBeNull();
  });

  it("counts the records set inside the window the grid draws", async () => {
    stubStats({
      heatmap: heatmapBody([]),
      records: {
        limit: 50,
        records: [
          record({ id: "inside", achievedAt: "2026-04-01T17:00:00.000Z" }),
          record({ id: "also-inside", achievedAt: "2026-03-01T02:00:00.000Z" }),
          record({ id: "before", achievedAt: "2026-01-05T17:00:00.000Z" }),
        ],
      },
    });

    renderOverview();

    // The window is the grid's own, taken from the payload the squares were
    // built from — a tile counting a different period would contradict them.
    expect((await screen.findByTestId("tile-records")).textContent).toBe("2");
    // The list itself is not windowed: a standing best from last year is still
    // the record you hold.
    expect(screen.getByTestId("record-before")).toBeDefined();
    expect(screen.getByTestId("records-timeline").textContent).toContain(
      "Barbell Back Squat",
    );
  });

  it("keeps the grid when the records read is the one that failed", async () => {
    stubStats({ heatmap: heatmapBody([]) });

    renderOverview();

    expect(await screen.findByTestId("records-error")).toBeDefined();
    // Two readings, two failures. Losing the records must not take the squares
    // with it, and the tile must not report a count it does not have.
    expect(screen.getByTestId("heatmap")).toBeDefined();
    expect(screen.getByTestId("tile-records").textContent).toBe("—");
  });

  it("says there are no records yet rather than leaving the card empty", async () => {
    stubStats({ heatmap: heatmapBody([]), records: { limit: 50, records: [] } });

    renderOverview();

    expect(await screen.findByTestId("records-empty")).toBeDefined();
    expect(screen.getByTestId("tile-records").textContent).toBe("0");
  });

  it("says the reading needs a connection rather than drawing an empty year", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline"))),
    );

    renderOverview();

    // Half a year of blank squares is a claim — "you trained on none of these
    // days" — and it is not one this screen is in a position to make.
    expect(await screen.findByTestId("stats-overview-error")).toBeDefined();
    expect(screen.queryByTestId("heatmap")).toBeNull();
  });
});
