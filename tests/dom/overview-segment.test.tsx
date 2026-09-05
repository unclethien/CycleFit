import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
