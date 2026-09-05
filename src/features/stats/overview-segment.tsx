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

import { Heatmap } from "@/features/stats/heatmap";
import { SummaryTiles } from "@/features/stats/summary-tiles";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import { buildHeatmapGrid, summarizeHeatmap } from "@/lib/stats/heatmap-grid";
import type { EntryUnit } from "@/lib/workouts/load-units";
import type { HeatmapDay } from "@/server/stats/repository";

type HeatmapResponse = { weeks: number; since: string; days: HeatmapDay[] };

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

  return (
    <>
      <SummaryTiles summary={grid.summary} weeks={weeks} unit={unit} />

      <div className="card">
        <h2>
          Activity{" "}
          <span className="dim" style={{ textTransform: "none", letterSpacing: 0 }}>
            · by sets logged
          </span>
        </h2>
        <Heatmap columns={grid.columns} />
      </div>
    </>
  );
}
