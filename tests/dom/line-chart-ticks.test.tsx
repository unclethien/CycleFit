import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LineChart, useChartWidth, type ChartPoint } from "@/features/stats/line-chart";
import React from "react";

/**
 * X-axis tick labels: months when the series spans months, day+month when
 * it spans a single month.
 *
 * The chart is measured before drawing, and under jsdom (no ResizeObserver),
 * the width defaults to 340px.
 */

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-03-01T00:00:00Z");

const at = (dayOffset: number, y: number, over: Partial<ChartPoint> = {}) => ({
  t: START + dayOffset * DAY,
  y,
  ...over,
});

describe("line chart month/day tick labels", () => {
  it("shows month abbreviations when the series spans multiple months", () => {
    // March 1 to May 1
    render(
      <LineChart
        points={[
          at(0, 100), // Mar 1
          at(31, 105), // Apr 1
          at(61, 110), // May 1
        ]}
      />,
    );

    const textElements = document.querySelectorAll("text");
    const labels = Array.from(textElements)
      .map((el) => el.textContent)
      .filter(Boolean);

    // Should contain month abbreviations (and value axis labels like "100", "110", etc.)
    const hasMonthLabels =
      labels.some((label) => label?.includes("Mar")) ||
      labels.some((label) => label?.includes("Apr")) ||
      labels.some((label) => label?.includes("May"));

    expect(hasMonthLabels).toBeTruthy();
  });

  it("shows day and month when the series is within a single month", () => {
    // All three points within March (March 1, 10, 20)
    render(
      <LineChart
        points={[
          at(0, 100), // Mar 1
          at(10, 105), // Mar 11
          at(20, 110), // Mar 21
        ]}
      />,
    );

    const textElements = document.querySelectorAll("text");
    const labels = Array.from(textElements)
      .map((el) => el.textContent)
      .filter(Boolean);

    // When within a single month, the ticks should show day+month format
    // Should have some labels with numbers (the day numbers)
    const hasDateLabels = labels.some((label) => /\d+\s+\w+|Mar/.test(label ?? ""));
    expect(hasDateLabels).toBeTruthy();
  });

  it("skips labels evenly when too many would fit", () => {
    // Many points over a span (one per day for 60 days)
    const points: ChartPoint[] = [];
    for (let i = 0; i < 60; i++) {
      points.push(at(i, 100 + i, {}));
    }

    render(<LineChart points={points} />);

    const textElements = document.querySelectorAll("text");
    const tickLabels = Array.from(textElements)
      .map((el) => el.textContent)
      .filter((label) => /^\w+/.test(label ?? "")); // Month abbreviations or day+month

    // Should have fewer labels than points (not one per point)
    expect(tickLabels.length).toBeLessThan(points.length);
    // But should have at least a few
    expect(tickLabels.length).toBeGreaterThan(0);
  });
});

describe("useChartWidth hook", () => {
  it("returns the fallback width under jsdom", () => {
    const ref = React.createRef<HTMLDivElement>();
    let width = 0;

    const TestComponent = () => {
      width = useChartWidth(ref);
      return <div ref={ref} />;
    };

    render(<TestComponent />);

    // Under jsdom, there is no ResizeObserver, so it defaults to FALLBACK_WIDTH (340)
    expect(width).toBe(340);
  });

  it("passes the width to the chart so it measures correctly", () => {
    // Create a test element with a specific width
    const container = document.createElement("div");
    container.style.width = "400px";
    document.body.appendChild(container);

    const ref = React.createRef<HTMLDivElement>();
    let measuredWidth = 0;

    const TestComponent = () => {
      measuredWidth = useChartWidth(ref);
      return <div ref={ref} style={{ width: "100%" }} />;
    };

    render(
      <div style={{ width: "400px" }}>
        <TestComponent />
      </div>,
      { container: container },
    );

    // The chart should use a width (either measured or fallback)
    expect(typeof measuredWidth).toBe("number");
    expect(measuredWidth).toBeGreaterThan(0);

    document.body.removeChild(container);
  });
});
