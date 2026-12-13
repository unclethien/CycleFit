import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Heatmap } from "@/features/stats/heatmap";
import { SummaryTiles } from "@/features/stats/summary-tiles";
import {
  buildHeatmapGrid,
  gridStartDay,
  isoDay,
  summarizeHeatmap,
  type HeatmapColumn,
} from "@/lib/stats/heatmap-grid";
import type { HeatmapDay } from "@/server/stats/repository";

/**
 * The activity grid and the four numbers above it.
 *
 * Every case pins the calendar to a FIXED date. A grid built from `new Date()`
 * passes on a Wednesday and fails on the Monday the suite next runs, and the
 * bugs worth catching here — a week that starts on the wrong day, a square that
 * belongs to next month, a streak that resets every Monday morning — are
 * exactly the ones only a fixed date can expose.
 */

// A Thursday, so the column it lands in has three days of future in it.
const TODAY = new Date("2026-03-12T09:00:00");

const day = (date: string, over: Partial<HeatmapDay> = {}): HeatmapDay => ({
  date,
  sessions: 1,
  sets: 5,
  volumeKg: 1000,
  ...over,
});

/** Every cell of the grid, flattened, so a test can look one date up. */
function cellsOf(columns: readonly HeatmapColumn[]) {
  return columns.flatMap((column) => column.cells);
}

describe("buildHeatmapGrid", () => {
  it("draws one whole week per column, Monday first", () => {
    const columns = buildHeatmapGrid([], 4, TODAY);

    expect(columns).toHaveLength(4);
    for (const column of columns) {
      expect(column.cells).toHaveLength(7);
      expect(new Date(`${column.cells[0]!.date}T12:00:00`).getDay()).toBe(1);
    }
  });

  it("ends in the week that contains today, and marks it", () => {
    const columns = buildHeatmapGrid([], 4, TODAY);
    const last = columns.at(-1)!;

    expect(last.cells.map((cell) => cell.date)).toContain("2026-03-12");
    expect(last.cells.find((cell) => cell.date === "2026-03-12")?.isToday).toBe(true);
  });

  it("keeps the rest of this week rather than leaving a hole in it", () => {
    const columns = buildHeatmapGrid([], 4, TODAY);
    const future = columns.at(-1)!.cells.filter((cell) => cell.isFuture);

    // Friday, Saturday and Sunday have not happened; a week missing three days
    // stops reading as a week.
    expect(future.map((cell) => cell.date)).toEqual([
      "2026-03-13",
      "2026-03-14",
      "2026-03-15",
    ]);
  });

  it("shades relative to the days that have training, not to zero", () => {
    // Three quiet days and one hard one. With empty days in the quartiles every
    // threshold collapses and the hard day is the only one with any colour.
    const columns = buildHeatmapGrid(
      [
        day("2026-03-09", { sets: 3 }),
        day("2026-03-10", { sets: 6 }),
        day("2026-03-11", { sets: 9 }),
        day("2026-03-12", { sets: 20 }),
      ],
      4,
      TODAY,
    );
    const levels = new Map(cellsOf(columns).map((cell) => [cell.date, cell.level]));

    expect(levels.get("2026-03-09")).toBe(1);
    expect(levels.get("2026-03-12")).toBe(4);
    expect(levels.get("2026-03-10")).toBeGreaterThan(1);
    expect(levels.get("2026-03-11")).toBeGreaterThan(levels.get("2026-03-10")!);
  });

  it("gives a day with any training at all some colour", () => {
    // One set against forty. The light day still has to be visible, or the grid
    // says "you did not train" about a day the lifter did train.
    const columns = buildHeatmapGrid(
      [day("2026-03-09", { sets: 1 }), day("2026-03-12", { sets: 40 })],
      4,
      TODAY,
    );
    const levels = new Map(cellsOf(columns).map((cell) => [cell.date, cell.level]));

    expect(levels.get("2026-03-09")).toBeGreaterThan(0);
    expect(levels.get("2026-03-09")).toBeLessThan(levels.get("2026-03-12")!);
    expect(levels.get("2026-03-10")).toBe(0);
  });

  it("labels a column only where a month opens inside it", () => {
    // Ten weeks back from 12 March reaches 5 January, so the strip crosses
    // three months and must name each of them exactly once — a label on every
    // column would read as a ruler rather than as month boundaries.
    const columns = buildHeatmapGrid([], 10, TODAY);
    const labels = columns
      .map((column) => column.monthLabel)
      .filter((label) => label !== "");

    expect(labels).toEqual(["Jan", "Feb", "Mar"]);
    expect(columns.filter((column) => column.monthLabel !== "")).toHaveLength(3);
  });

  it("carries each day's own numbers onto its square", () => {
    const columns = buildHeatmapGrid(
      [day("2026-03-10", { sessions: 2, sets: 11, volumeKg: 4200 })],
      4,
      TODAY,
    );
    const cell = cellsOf(columns).find((entry) => entry.date === "2026-03-10");

    expect(cell).toMatchObject({ sessions: 2, sets: 11, volumeKg: 4200 });
  });
});

describe("gridStartDay", () => {
  /**
   * The server asks for the window this returns, so a disagreement with the
   * grid is a disagreement between the tiles and the squares: sets counted in
   * the totals with no square to show them, or a square drawn for a day the
   * query never looked at. Pinning it against the grid itself is the only
   * assertion that keeps the two from drifting apart.
   */
  it.each([4, 26, 104])("opens on the grid's own first day (%i weeks)", (weeks) => {
    const first = buildHeatmapGrid([], weeks, TODAY)[0]?.cells[0]?.date;

    expect(gridStartDay(isoDay(TODAY), weeks)).toBe(first);
  });

  it("agrees on a Monday and on a Sunday, where the week boundary bites", () => {
    for (const today of [
      new Date("2026-03-16T08:00:00"),
      new Date("2026-03-15T23:00:00"),
    ]) {
      const first = buildHeatmapGrid([], 26, today)[0]?.cells[0]?.date;

      expect(gridStartDay(isoDay(today), 26)).toBe(first);
    }
  });
});

describe("summarizeHeatmap", () => {
  it("adds up the window it was given", () => {
    const summary = summarizeHeatmap(
      [
        day("2026-03-10", { sessions: 1, sets: 5, volumeKg: 1000 }),
        day("2026-03-11", { sessions: 2, sets: 8, volumeKg: 2500 }),
      ],
      TODAY,
    );

    expect(summary).toMatchObject({ sessions: 3, sets: 13, volumeKg: 3500 });
  });

  it("counts consecutive weeks with training in them", () => {
    const summary = summarizeHeatmap(
      [day("2026-03-10"), day("2026-03-03"), day("2026-02-24")],
      TODAY,
    );

    expect(summary.streakWeeks).toBe(3);
  });

  it("stops the streak at the first week with nothing in it", () => {
    const summary = summarizeHeatmap([day("2026-03-10"), day("2026-02-24")], TODAY);

    expect(summary.streakWeeks).toBe(1);
  });

  it("does not break a streak just because this week has not started", () => {
    // Monday morning, having trained all of last week and none of this one.
    const monday = new Date("2026-03-16T08:00:00");
    const summary = summarizeHeatmap([day("2026-03-10"), day("2026-03-12")], monday);

    expect(summary.streakWeeks).toBe(1);
  });

  it("has no streak with no training at all", () => {
    expect(summarizeHeatmap([], TODAY).streakWeeks).toBe(0);
  });
});

describe("isoDay", () => {
  it("reads the date in the local zone rather than in UTC", () => {
    // 23:30 local on the 12th is the 13th in UTC; the grid is a local calendar.
    expect(isoDay(new Date("2026-03-12T23:30:00"))).toBe("2026-03-12");
  });
});

describe("<Heatmap />", () => {
  it("renders a square per day, carrying its level", () => {
    const columns = buildHeatmapGrid([day("2026-03-10", { sets: 7 })], 2, TODAY);
    render(<Heatmap columns={columns} />);

    expect(screen.getAllByTestId(/^heatmap-day-/)).toHaveLength(14);
    expect(
      screen.getByTestId("heatmap-day-2026-03-10").getAttribute("data-level"),
    ).toBe("4");
    expect(
      screen.getByTestId("heatmap-day-2026-03-09").getAttribute("data-level"),
    ).toBe("0");
  });

  it("ends a month's label at its column when the month opens in the last two columns, as Today's graph does", () => {
    // 1 June 2026 is a Monday, so on the 3rd June opens in the last column,
    // where a label has no room to its right to read into.
    const columns = buildHeatmapGrid([], 12, new Date(2026, 5, 3));
    const { container } = render(<Heatmap columns={columns} />);

    const months = [...container.querySelectorAll(".nx-graph-month")];
    expect(months).toHaveLength(columns.length);
    expect(months.at(-1)?.textContent).toBe("Jun");
    expect(months.at(-1)?.hasAttribute("data-end")).toBe(true);
    expect(months.slice(0, -1).some((month) => month.hasAttribute("data-end"))).toBe(
      false,
    );
  });

  it("leaves every label starting at its column when no month opens in the last two", () => {
    const columns = buildHeatmapGrid([], 12, new Date(2026, 5, 24));
    const { container } = render(<Heatmap columns={columns} />);

    const months = [...container.querySelectorAll(".nx-graph-month")];
    expect(months.some((month) => (month.textContent ?? "") !== "")).toBe(true);
    expect(months.some((month) => month.hasAttribute("data-end"))).toBe(false);
  });

  it("says what a worked day holds, and nothing for an empty one", () => {
    const columns = buildHeatmapGrid(
      [day("2026-03-10", { sessions: 2, sets: 7 })],
      2,
      TODAY,
    );
    render(<Heatmap columns={columns} />);

    expect(screen.getByTestId("heatmap-day-2026-03-10").getAttribute("title")).toBe(
      "2026-03-10 · 2 workouts · 7 sets",
    );
    expect(screen.getByTestId("heatmap-day-2026-03-09").getAttribute("title")).toBe(
      "2026-03-09",
    );
  });

  it("names the days that were trained and hides the rest from a screen reader", () => {
    const columns = buildHeatmapGrid(
      [day("2026-03-10", { sessions: 2, sets: 7 })],
      2,
      TODAY,
    );
    render(<Heatmap columns={columns} />);

    const worked = screen.getByTestId("heatmap-day-2026-03-10");
    expect(worked.getAttribute("role")).toBe("img");
    expect(worked.getAttribute("aria-label")).toBe("2026-03-10 · 2 workouts · 7 sets");

    const quiet = screen.getByTestId("heatmap-day-2026-03-09");
    expect(quiet.getAttribute("aria-hidden")).toBe("true");
    expect(quiet.getAttribute("role")).toBeNull();

    // Thirteen of the fourteen squares are empty. Announcing each of them by
    // date is not a reading of anything, and the shape of the grid already
    // says "nothing on this day".
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("marks today and the days that have not happened", () => {
    render(<Heatmap columns={buildHeatmapGrid([], 2, TODAY)} />);

    expect(
      screen.getByTestId("heatmap-day-2026-03-12").getAttribute("data-today"),
    ).toBe("true");
    expect(
      screen.getByTestId("heatmap-day-2026-03-13").getAttribute("data-future"),
    ).toBe("true");
    expect(
      screen.getByTestId("heatmap-day-2026-03-11").hasAttribute("data-future"),
    ).toBe(false);
  });
});

describe("<SummaryTiles />", () => {
  it("reports the window's totals in the reader's own unit", () => {
    render(
      <SummaryTiles
        summary={{ sessions: 12, sets: 140, volumeKg: 45359.2, streakWeeks: 4 }}
        weeks={26}
        unit="lb"
        records={3}
      />,
    );

    expect(screen.getByTestId("tile-sessions").textContent).toBe("12");
    expect(screen.getByTestId("tile-sets").textContent).toBe("140");
    expect(screen.getByTestId("tile-streak").textContent).toBe("4");
    expect(screen.getByTestId("tile-records").textContent).toBe("3");
    // 45,359.2 kg is 100,000 lb; a bare six-figure number reads as a set count,
    // so the tile groups it and spells the unit out.
    expect(screen.getByTestId("tile-volume").textContent).toContain("100,000 lb");
  });

  it("keeps kilograms as kilograms", () => {
    render(
      <SummaryTiles
        summary={{ sessions: 1, sets: 1, volumeKg: 1234, streakWeeks: 1 }}
        weeks={1}
        unit="kg"
        records={null}
      />,
    );

    expect(screen.getByTestId("tile-volume").textContent).toContain("1,234 kg");
  });

  it("says nothing about records it could not read rather than none", () => {
    render(
      <SummaryTiles
        summary={{ sessions: 1, sets: 1, volumeKg: 1234, streakWeeks: 1 }}
        weeks={1}
        unit="kg"
        records={null}
      />,
    );

    // "0 records in half a year" is a claim about the training; a failed fetch
    // is not in a position to make it.
    expect(screen.getByTestId("tile-records").textContent).toBe("—");
  });
});
