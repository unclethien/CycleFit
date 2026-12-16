import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WeeklyVolumeRow } from "@/domain/stats/weekly-volume";
import { VolumeTrend } from "@/features/stats/volume-trend";

/**
 * The volume trend — the window control, the stacks, the legend and the table
 * beside them.
 *
 * The folding onto regions has its own suite. What is pinned here is the seam:
 * that a picked window is fetched rather than filtered out of the one already
 * held, that the bars and the hidden table report the same numbers in the
 * reader's own unit, and that a region with no volume is reachable
 * instead of being dropped for having no bar.
 */

const WEEKS = ["2026-08-17", "2026-08-24", "2026-08-31", "2026-09-07"];

const body = (rows: WeeklyVolumeRow[], weeks = 8) => ({
  weeks,
  since: WEEKS[0],
  weekStarts: WEEKS,
  rows,
});

/** Answers `/api/stats/volume` and records the windows it was asked for. */
function stubVolume(payload: unknown) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      asked.push(input);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(payload),
      });
    }),
  );
  return asked;
}

function renderTrend(unit: "kg" | "lb" = "kg") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <VolumeTrend unit={unit} />
    </QueryClientProvider>,
  );
}

describe("<VolumeTrend />", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens on eight weeks — long enough to be a trend, short enough to read", async () => {
    const asked = stubVolume(body([]));

    renderTrend();

    expect(
      screen.getByTestId("pick-volume-window-8").getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() => {
      expect(asked).toContain("/api/stats/volume?weeks=8");
    });
  });

  it("names the weeks its figures cover beside them", async () => {
    stubVolume(body([]));

    renderTrend();
    expect(screen.getByTestId("volume-span").textContent).toContain("last 8 weeks");
    await screen.findByTestId("volume-empty");
    await userEvent.click(screen.getByTestId("pick-volume-window-12"));

    expect(screen.getByTestId("volume-span").textContent).toContain("last 12 weeks");
  });

  it("asks the server for the window that was picked", async () => {
    const asked = stubVolume(body([]));

    renderTrend();
    await screen.findByTestId("volume-empty");
    await userEvent.click(screen.getByTestId("pick-volume-window-4"));

    // A shorter window is a different set of weeks, not a slice of the one on
    // screen: the buckets themselves come from the server.
    await waitFor(() => {
      expect(asked).toContain("/api/stats/volume?weeks=4");
    });
  });

  it("stacks each week's regions and names them in the legend", async () => {
    stubVolume(
      body([
        { weekStart: "2026-08-31", region: "chest", volumeKg: 4000, sets: 9 },
        { weekStart: "2026-08-31", region: "quadriceps", volumeKg: 6000, sets: 12 },
        { weekStart: "2026-09-07", region: "chest", volumeKg: 5000, sets: 10 },
      ]),
    );

    renderTrend();

    expect(await screen.findByTestId("volume-bar-2026-08-31-chest")).toBeDefined();
    expect(screen.getByTestId("volume-bar-2026-08-31-quadriceps")).toBeDefined();
    // A week with no training is still a column; it just has no bars in it.
    expect(screen.queryByTestId("volume-bar-2026-08-17-chest")).toBeNull();
    expect(screen.getByTestId("volume-week-2026-08-17")).toBeDefined();
    // Heaviest region first, so the same reading keeps the same colours.
    expect(screen.getByTestId("volume-legend").textContent).toContain("Quads · 6k kg");
    expect(screen.getByTestId("volume-legend-chest").textContent).toContain("9k kg");
  });

  it("says what the chart says, in a sentence and in a table", async () => {
    stubVolume(
      body([{ weekStart: "2026-09-07", region: "chest", volumeKg: 4000, sets: 9 }]),
    );

    renderTrend();

    const chart = await screen.findByTestId("volume-chart");
    const label = chart.getAttribute("aria-label") ?? "";
    expect(label).toContain("Training volume over 8 weeks");
    expect(label).toContain("1 of 4 weeks with load");
    expect(label).toContain("heaviest week");

    // The numbers themselves are in the table rather than in the sentence: a
    // paragraph of twelve weekly figures is not something anybody can skim.
    // Hidden by a wrapper rather than on the table itself, which keeps its
    // width when clipped and widened the page.
    const table = screen.getByTestId("volume-table");
    expect(table.parentElement?.tagName).toBe("DIV");
    expect(table.parentElement?.className).toBe("sr-only");
    expect(table.textContent).toContain("Chest");
    expect(table.textContent).toContain("4k");
  });

  it("reports the tonnage in the reader's own unit", async () => {
    stubVolume(
      body([{ weekStart: "2026-09-07", region: "chest", volumeKg: 1000, sets: 4 }]),
    );

    renderTrend("lb");

    // 1,000 kg is 2,205 lb. Volume is a load like any other and follows the
    // profile, or the axis and the summary tiles would disagree.
    expect((await screen.findByTestId("volume-legend-chest")).textContent).toContain(
      "2.2k lb",
    );
  });

  it("keeps a region with no volume out of the way but reachable", async () => {
    stubVolume(
      body([
        { weekStart: "2026-09-07", region: "chest", volumeKg: 4000, sets: 9 },
        { weekStart: "2026-09-07", region: "abs", volumeKg: 0, sets: 6 },
      ]),
    );

    renderTrend();

    await screen.findByTestId("volume-legend-chest");
    // A colour standing for a bar with no height explains nothing — but the
    // sets are real training, so the row is one tap away rather than gone.
    expect(screen.queryByTestId("volume-legend-abs")).toBeNull();

    const toggle = screen.getByTestId("volume-show-zero");
    expect(toggle.textContent).toBe("Show 1 region with no volume");
    await userEvent.click(toggle);

    expect(screen.getByTestId("volume-legend-abs").textContent).toContain(
      "6 sets, no volume",
    );
    expect(toggle.textContent).toBe("Hide regions with no volume");
  });

  it("offers nothing to hide when every region carried load", async () => {
    stubVolume(
      body([{ weekStart: "2026-09-07", region: "chest", volumeKg: 4000, sets: 9 }]),
    );

    renderTrend();

    await screen.findByTestId("volume-legend-chest");
    expect(screen.queryByTestId("volume-show-zero")).toBeNull();
  });

  it("says the window is empty rather than drawing a flat axis", async () => {
    stubVolume(body([]));

    renderTrend();

    expect(await screen.findByTestId("volume-empty")).toBeDefined();
    expect(screen.queryByTestId("volume-chart")).toBeNull();
  });

  it("reports a reading it could not fetch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline"))),
    );

    renderTrend();

    expect(await screen.findByTestId("volume-error")).toBeDefined();
    expect(screen.queryByTestId("volume-chart")).toBeNull();
  });
});
