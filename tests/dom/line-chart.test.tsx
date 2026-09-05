import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LineChart, type ChartPoint } from "@/features/stats/line-chart";

/**
 * The SVG progress curve.
 *
 * There is no charting library behind it, so the arithmetic that a library
 * would own is this component's own: the y axis has to span the data, one point
 * has to draw as something, and a record has to be visible as a record. Those
 * are what these hold. The geometry is read out of the rendered `points`
 * attribute, which is the only honest place to read it from.
 */

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-03-01T10:00:00Z");

const at = (dayOffset: number, y: number, over: Partial<ChartPoint> = {}) => ({
  t: START + dayOffset * DAY,
  y,
  ...over,
});

/** The `x,y` pairs the polyline was actually drawn with. */
function polyline(): [number, number][] {
  const points = document.querySelector("polyline")?.getAttribute("points") ?? "";
  return points
    .split(" ")
    .filter(Boolean)
    .map((pair) => {
      const [x, y] = pair.split(",");
      return [Number(x), Number(y)] as [number, number];
    });
}

describe("<LineChart />", () => {
  it("says so rather than drawing an empty box", () => {
    render(<LineChart points={[]} testId="chart" />);

    expect(screen.getByTestId("chart").textContent).toContain("No data yet");
    expect(document.querySelector("polyline")).toBeNull();
  });

  it("puts a rising series higher on the canvas as it rises", () => {
    render(<LineChart points={[at(0, 100), at(7, 110), at(14, 130)]} />);
    const drawn = polyline();

    expect(drawn).toHaveLength(3);
    // SVG y grows downward, so a bigger value is a smaller y.
    expect(drawn[1]![1]).toBeLessThan(drawn[0]![1]);
    expect(drawn[2]![1]).toBeLessThan(drawn[1]![1]);
  });

  it("spaces points by when they happened, not by their order", () => {
    // Two sessions a day apart, then a month's break. Even spacing would draw
    // that break as one more step and hide the layoff entirely.
    render(<LineChart points={[at(0, 100), at(1, 101), at(31, 105)]} />);
    const drawn = polyline();

    const firstGap = drawn[1]![0] - drawn[0]![0];
    const secondGap = drawn[2]![0] - drawn[1]![0];

    expect(secondGap).toBeGreaterThan(firstGap * 20);
  });

  it("scales the axis to the data rather than to zero", () => {
    // A curve from 100 to 130 anchored at zero is a flat line near the top;
    // the whole point of the chart is the thirty kilos.
    render(<LineChart points={[at(0, 100), at(14, 130)]} height={150} />);
    const drawn = polyline();

    expect(Math.abs(drawn[1]![1] - drawn[0]![1])).toBeGreaterThan(60);
  });

  it("draws a single session as a point rather than as nothing", () => {
    render(<LineChart points={[at(0, 100)]} />);
    const drawn = polyline();

    expect(drawn).toHaveLength(2);
    expect(drawn[0]).toEqual(drawn[1]);
    expect(document.querySelectorAll("circle").length).toBeGreaterThan(0);
  });

  it("survives a flat series with no range to scale", () => {
    render(<LineChart points={[at(0, 100), at(7, 100), at(14, 100)]} />);

    for (const [, y] of polyline()) expect(Number.isFinite(y)).toBe(true);
  });

  it("rings the records and only the records", () => {
    render(
      <LineChart
        points={[
          at(0, 100, { record: true }),
          at(7, 110, { record: true }),
          at(14, 105),
          at(21, 108),
        ]}
      />,
    );

    expect(screen.getAllByTestId("chart-record")).toHaveLength(2);
  });

  it("has no record markers on a series that never improved", () => {
    render(<LineChart points={[at(0, 100), at(7, 90)]} />);

    expect(screen.queryAllByTestId("chart-record")).toHaveLength(0);
  });

  it("labels the value axis with round numbers", () => {
    render(<LineChart points={[at(0, 100), at(14, 130)]} />);
    const labels = [...document.querySelectorAll("text")].map(
      (node) => node.textContent,
    );

    // The step search picks 1, 2, 2.5, 5 or 10 times a power of ten, so every
    // label is a number a person would have chosen. A 100-to-130 span gets
    // twenties, not thirds of 37.2.
    expect(labels).toContain("100");
    expect(labels).toContain("120");
  });

  it("draws no axis furniture when asked for none", () => {
    render(<LineChart points={[at(0, 100), at(14, 130)]} axes={false} />);

    expect(document.querySelectorAll("text")).toHaveLength(0);
  });

  it("gives each chart on a screen its own gradient", () => {
    render(
      <>
        <LineChart points={[at(0, 100), at(7, 110)]} height={150} />
        <LineChart points={[at(0, 100), at(7, 110)]} height={90} />
      </>,
    );

    const ids = [...document.querySelectorAll("linearGradient")].map((node) => node.id);

    expect(new Set(ids).size).toBe(2);
  });

  it("names what it is plotting for a reader who cannot see it", () => {
    render(<LineChart points={[at(0, 100), at(7, 110)]} unit="kg" />);

    expect(screen.getByRole("img").getAttribute("aria-label")).toBe(
      "2 sessions plotted in kg",
    );
  });
});
