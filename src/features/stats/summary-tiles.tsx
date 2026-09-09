/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Stats.jsx, the four-tile summary at the top of the
 * screen), licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: the tiles read
 * the same payload the grid below them draws, and the fourth is volume rather
 * than a bodyweight delta, which CycleFit does not track.
 */
"use client";

import { Icon } from "@/components/icon";
import type { HeatmapSummary } from "@/lib/stats/heatmap-grid";
import { fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";

/**
 * Four numbers for the window the grid covers.
 *
 * Derived from the heatmap payload rather than counted by a second query: two
 * queries answering "how much did I train" can disagree, and when they do the
 * screen is simply wrong with no way for the reader to tell which half.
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
   * Records set inside the same window, or null while that read is in flight
   * or failed. Null rather than zero: "no records in half a year" is a claim
   * about the training, and one this tile must not make on a failed fetch.
   */
  records: number | null;
}) {
  const volume = Math.round(fromKilograms(summary.volumeKg, unit));

  return (
    <>
      <div className="row between">
        <h2 className="sect-t">Training</h2>
        <span className="small dim">
          {weeks === 1 ? "Last week" : `Last ${String(weeks)} weeks`}
        </span>
      </div>
      <div className="tiles" data-testid="summary-tiles">
        <div className="tile">
          <div className="l">
            <Icon name="dumbbell" />
            Workouts
          </div>
          <div className="v" data-testid="tile-sessions">
            {summary.sessions}
          </div>
        </div>
        <div className="tile">
          <div className="l">
            <Icon name="list" />
            Sets
          </div>
          <div className="v" data-testid="tile-sets">
            {summary.sets}
          </div>
        </div>
        <div className="tile">
          <div className="l">
            <Icon name="flame" />
            Week streak
          </div>
          <div className="v" data-testid="tile-streak">
            {summary.streakWeeks}
          </div>
        </div>
        <div className="tile">
          <div className="l">
            <Icon name="scale" />
            Volume
          </div>
          {/* Tonnage runs to six figures fast, so it is grouped and the unit is
            spelled out; a bare number here reads as a set count. */}
          <div className="v tile-v-sm" data-testid="tile-volume">
            {volume.toLocaleString()} {unit}
          </div>
        </div>
        {/* Across the pair, because five tiles in two columns would otherwise
            leave one hanging beside a hole. */}
        <div className="tile" style={{ gridColumn: "1 / -1" }}>
          <div className="l">
            <Icon name="trophy" />
            Records
          </div>
          <div className="v" data-testid="tile-records">
            {records === null ? "—" : records}
          </div>
        </div>
      </div>
    </>
  );
}
