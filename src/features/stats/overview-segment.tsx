/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Stats.jsx — the tile strip above an activity card),
 * licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: the window is half a
 * year rather than twelve months and both the tiles and the squares are drawn
 * from one server aggregate, so the numbers and the grid cannot disagree.
 */
"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { summarizeRecords, type RecordEntry } from "@/domain/stats/records";
import { Heatmap } from "@/features/stats/heatmap";
import { RecordsTimeline } from "@/features/stats/records-timeline";
import { SummaryTiles } from "@/features/stats/summary-tiles";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import { buildHeatmapGrid, summarizeHeatmap } from "@/lib/stats/heatmap-grid";
import type { EntryUnit } from "@/lib/workouts/load-units";
import type { HeatmapDay } from "@/server/stats/repository";

type HeatmapResponse = { weeks: number; since: string; days: HeatmapDay[] };
type RecordsResponse = { limit: number; records: RecordEntry[] };

/**
 * How many records the timeline reads.
 *
 * A standing best per category per exercise trained, so fifty covers a long
 * history and the tile counts what the list was given rather than a second
 * number from somewhere else.
 */
const RECORD_LIMIT = 50;

/**
 * Overview — how much training there has been, and when.
 *
 * The grid is built in the browser rather than on the server because the
 * calendar it draws is the reader's own: the endpoint returns days keyed by the
 * local date each session was recorded in, and which week column a day belongs
 * to depends on where the reader is standing right now.
 */
export function OverviewSegment({ weeks, unit }: { weeks: number; unit: EntryUnit }) {
  const heatmap = useQuery({
    queryKey: statsKeys.heatmap(weeks),
    queryFn: () =>
      fetchJson<HeatmapResponse>(`/api/stats/heatmap?weeks=${String(weeks)}`),
    retry: false,
  });

  /*
   * A second read, and deliberately not folded into the heatmap payload: the
   * grid is an aggregate over days and this is a list of rows, so one endpoint
   * would make the cheap question wait on the long one. A failure here costs
   * the tile and the list, not the grid.
   */
  const records = useQuery({
    queryKey: statsKeys.records(RECORD_LIMIT),
    queryFn: () =>
      fetchJson<RecordsResponse>(`/api/stats/records?limit=${String(RECORD_LIMIT)}`),
    retry: false,
  });

  const days = heatmap.data?.days;

  // `useMemo` over a fixed `Date` so a re-render for any other reason cannot
  // shift the grid under the reader mid-session.
  const grid = useMemo(() => {
    if (!days) return null;
    const today = new Date();
    return {
      columns: buildHeatmapGrid(days, weeks, today),
      summary: summarizeHeatmap(days, today),
    };
  }, [days, weeks]);

  if (heatmap.isPending) {
    return (
      <p className="muted small" data-testid="stats-overview-loading">
        Loading…
      </p>
    );
  }

  if (!grid) {
    return (
      <p className="muted small" data-testid="stats-overview-error">
        Could not load your training. History needs a connection.
      </p>
    );
  }

  // Counted over the window the grid draws, taken from the payload the grid was
  // built from, so the tile and the squares cannot disagree about the period.
  const timeline = records.data?.records ?? [];
  const inWindow =
    records.isSuccess && heatmap.data
      ? summarizeRecords(timeline, heatmap.data.since).inWindow
      : null;

  return (
    <>
      <SummaryTiles
        summary={grid.summary}
        weeks={weeks}
        unit={unit}
        records={inWindow}
      />

      <div className="card">
        <h2>
          Activity{" "}
          <span className="dim" style={{ textTransform: "none", letterSpacing: 0 }}>
            · by sets logged
          </span>
        </h2>
        <Heatmap columns={grid.columns} />
      </div>

      <div className="card" data-testid="records-card">
        <h2>
          Records{" "}
          <span className="dim" style={{ textTransform: "none", letterSpacing: 0 }}>
            · your standing bests
          </span>
        </h2>

        {records.isPending ? <p className="muted small">Loading…</p> : null}

        {records.isError ? (
          <p className="muted small" data-testid="records-error">
            Could not load your records. This reading needs a connection.
          </p>
        ) : null}

        {records.isSuccess ? <RecordsTimeline records={timeline} unit={unit} /> : null}
      </div>
    </>
  );
}
