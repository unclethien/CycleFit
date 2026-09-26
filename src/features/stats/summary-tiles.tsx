"use client";

import type { HeatmapSummary } from "@/lib/stats/heatmap-grid";
import { fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";

/**
 * The Training box: five figures for the window the activity graph covers.
 *
 * Every figure but Records is read off the same payload the graph is drawn
 * from, so the numbers and the squares cannot disagree about how much
 * training there was.
 */
export function SummaryTiles({
  summary,
  weeks,
  unit,
  records,
}: {
  summary: HeatmapSummary;
  weeks: number;
  unit: EntryUnit;
  /**
   * Records set inside the same window, or null while that read is out or
   * failed. Null, not zero: "no records in half a year" is a claim about the
   * training that a failed request must not make.
   */
  records: number | null;
}) {
  // Grouped and with its unit: tonnage runs to six figures, and a bare number
  // here would read as a count.
  const volume = `${Math.round(fromKilograms(summary.volumeKg, unit)).toLocaleString()} ${unit}`;

  const figures = [
    { label: "Workouts", value: String(summary.sessions), testId: "tile-sessions" },
    { label: "Sets", value: String(summary.sets), testId: "tile-sets" },
    { label: "Week streak", value: String(summary.streakWeeks), testId: "tile-streak" },
    { label: "Volume", value: volume, testId: "tile-volume" },
    {
      label: "Records",
      value: records === null ? "—" : String(records),
      testId: "tile-records",
    },
  ];

  return (
    <section className="nx-box nx-figs">
      <div className="nx-box-head nx-headbar">
        <h2>Training</h2>
        <span>{weeks === 1 ? "Last week" : `Last ${String(weeks)} weeks`}</span>
      </div>
      <dl className="nx-figs-grid" data-testid="summary-tiles">
        {figures.map((figure) => (
          <div className="nx-fig" key={figure.testId}>
            <dt>{figure.label}</dt>
            <dd>
              <b data-testid={figure.testId}>{figure.value}</b>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
