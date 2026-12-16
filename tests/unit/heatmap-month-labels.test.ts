import { describe, expect, it } from "vitest";

import { buildHeatmapGrid } from "@/lib/stats/heatmap-grid";

/**
 * Month labels over the activity grid, as Today's graph and the Stats heatmap
 * both draw them from one builder. Each case pins the calendar to a fixed day.
 */

const WEEKS = 26;

function labels(today: Date) {
  return buildHeatmapGrid([], WEEKS, today)
    .map((column, index) => ({
      index,
      label: column.monthLabel,
      ends: column.labelEnds,
    }))
    .filter((column) => column.label !== "");
}

describe("the newest month's label", () => {
  it("is there from the month's first week, ending at its column in the last one", () => {
    // Wednesday 9 December 2026: the last column is the week from Monday the
    // 7th, which opens December.
    const shown = labels(new Date(2026, 11, 9, 12));

    expect(shown.at(-1)).toEqual({ index: WEEKS - 1, label: "Dec", ends: true });
    expect(shown.slice(0, -1).every((column) => !column.ends)).toBe(true);
  });

  it("ends at its column in the second-to-last one too", () => {
    const shown = labels(new Date(2026, 11, 16, 12));

    expect(shown.at(-1)).toEqual({ index: WEEKS - 2, label: "Dec", ends: true });
  });

  it("runs on to the right once it is three columns from the end", () => {
    const shown = labels(new Date(2026, 11, 23, 12));

    expect(shown.at(-1)).toEqual({ index: WEEKS - 3, label: "Dec", ends: false });
  });

  it("never marks a column without a label", () => {
    const columns = buildHeatmapGrid([], WEEKS, new Date(2026, 11, 23, 12));

    expect(columns.slice(-2).map((column) => column.labelEnds)).toEqual([false, false]);
  });
});
