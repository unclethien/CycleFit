/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/Heatmap.jsx — the scrolling week columns, the weekday
 * gutter, the five-step accent ramp and the legend), licensed AGPL-3.0-or-later;
 * see NOTICE.md. Adapted: the calendar arithmetic moved out to
 * `@/lib/stats/heatmap-grid` so it can be tested against a fixed date, and a
 * square with training in it carries an accessible name rather than a `title`
 * alone, which no touch device can reach.
 */
"use client";

import { useEffect, useRef } from "react";

import type { HeatmapColumn } from "@/lib/stats/heatmap-grid";

/**
 * The activity grid: one square per day, darker with more sets.
 *
 * Squares are not buttons. Everything one could reveal — how many sets, how
 * much volume — is already in the tiles above and the history below, so making
 * three hundred cells focusable would add a long tab-stop tunnel in front of
 * the rest of the screen and reveal nothing at the end of it.
 *
 * The days that were TRAINED are named for a screen reader; the empty ones are
 * hidden from it. A grid of a hundred and eighty squares read out one date at a
 * time is not a reading of anything, and "nothing on this day" is the one thing
 * the shape of the grid already says.
 */
export function Heatmap({ columns }: { columns: readonly HeatmapColumn[] }) {
  const scroller = useRef<HTMLDivElement>(null);

  // Opens at today. The grid is wider than a phone and the interesting end is
  // the right one; starting at the left shows an empty January.
  useEffect(() => {
    const node = scroller.current;
    if (node) node.scrollLeft = node.scrollWidth;
  }, [columns]);

  return (
    <>
      <div className="hm-wrap" ref={scroller} data-testid="heatmap">
        <div className="hm-months">
          {columns.map((column, index) => (
            <span key={index}>{column.monthLabel}</span>
          ))}
        </div>
        <div className="hm-body">
          <div className="hm-days" aria-hidden="true">
            <span>Mon</span>
            <span />
            <span>Wed</span>
            <span />
            <span>Fri</span>
            <span />
            <span />
          </div>
          <div className="hm-grid">
            {columns.map((column, index) => (
              <div className="hm-col" key={index}>
                {column.cells.map((cell) => (
                  <div
                    key={cell.date}
                    className={`hm-c l${String(cell.level)}${cell.isToday ? " today" : ""}${
                      cell.isFuture ? " future" : ""
                    }`}
                    data-testid={`heatmap-day-${cell.date}`}
                    data-level={cell.level}
                    title={describeCell(cell)}
                    {...(cell.sets > 0
                      ? { role: "img", "aria-label": describeCell(cell) }
                      : { "aria-hidden": true })}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="hm-legend">
        Less
        <div className="hm-c l0" />
        <div className="hm-c l1" />
        <div className="hm-c l2" />
        <div className="hm-c l3" />
        <div className="hm-c l4" />
        More
      </div>
    </>
  );
}

function describeCell(cell: HeatmapColumn["cells"][number]): string {
  if (cell.sets === 0) return cell.date;
  const sessions =
    cell.sessions === 1 ? "1 workout" : `${String(cell.sessions)} workouts`;
  const sets = cell.sets === 1 ? "1 set" : `${String(cell.sets)} sets`;
  return `${cell.date} · ${sessions} · ${sets}`;
}
