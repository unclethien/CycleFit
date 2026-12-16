"use client";

import { useRef, type CSSProperties } from "react";

import type { HeatmapColumn } from "@/lib/stats/heatmap-grid";
import { useMonthLabelFit } from "@/lib/stats/month-label-fit";

type Cell = HeatmapColumn["cells"][number];

/** Mon, Wed and Fri label their rows, as on Today's graph. */
const DAY_LABELS = ["Mon", "", "Wed", "", "Fri", "", ""];

/**
 * The activity graph: a square a day, a column a week, darker with more sets.
 *
 * The same graph Today draws, at the width of its box: every column shares
 * it, so the window fits any phone without a sideways scroll.
 *
 * Squares are not buttons. What one could reveal is already in the figures
 * above and the History tab, and a hundred and eighty tab stops in front of
 * the rest of the screen would reveal nothing at the end. The trained days
 * are named for a screen reader; the empty ones are hidden from it, because
 * "nothing on this day" is what the shape of the graph already says.
 */
export function Heatmap({ columns }: { columns: readonly HeatmapColumn[] }) {
  const gridRef = useRef<HTMLDivElement>(null);
  useMonthLabelFit(gridRef, columns);

  return (
    <div
      className="nx-activity"
      data-testid="heatmap"
      style={{ "--nx-weeks": columns.length } as CSSProperties}
    >
      <div ref={gridRef} className="nx-graph-grid">
        <span aria-hidden="true" />
        {DAY_LABELS.map((label, row) => (
          <span key={row} className="nx-graph-day" aria-hidden="true">
            {label}
          </span>
        ))}
        {columns.map((column) => [
          // The same row Today's graph draws: a label in the last two columns
          // ends at its column, and the label before it gives way where the
          // two would crowd.
          <span
            key={`m-${column.cells[0]?.date ?? ""}`}
            className="nx-graph-month"
            data-end={column.labelEnds || undefined}
            aria-hidden="true"
          >
            {column.monthLabel}
          </span>,
          ...column.cells.map((cell) => (
            <i
              key={cell.date}
              data-testid={`heatmap-day-${cell.date}`}
              data-level={cell.level}
              data-today={cell.isToday || undefined}
              data-future={cell.isFuture || undefined}
              title={describeCell(cell)}
              {...(cell.sets > 0
                ? { role: "img", "aria-label": describeCell(cell) }
                : { "aria-hidden": true })}
            />
          )),
        ])}
      </div>
      <div className="nx-graph-foot">
        <span className="nx-graph-legend" aria-hidden="true">
          Less
          {[0, 1, 2, 3, 4].map((level) => (
            <i key={level} data-level={level} />
          ))}
          More
        </span>
      </div>
    </div>
  );
}

function describeCell(cell: Cell): string {
  if (cell.sets === 0) return cell.date;
  const sessions =
    cell.sessions === 1 ? "1 workout" : `${String(cell.sessions)} workouts`;
  const sets = cell.sets === 1 ? "1 set" : `${String(cell.sets)} sets`;
  return `${cell.date} · ${sessions} · ${sets}`;
}
