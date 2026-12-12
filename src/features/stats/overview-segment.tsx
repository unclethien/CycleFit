"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { Heatmap } from "@/features/stats/heatmap";
import { RecordsTimeline } from "@/features/stats/records-timeline";
import { recordsQueryOptions } from "@/features/stats/records-query";
import { SummaryTiles } from "@/features/stats/summary-tiles";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import { buildHeatmapGrid, summarizeHeatmap } from "@/lib/stats/heatmap-grid";
import type { EntryUnit } from "@/lib/workouts/load-units";
import type { HeatmapDay } from "@/server/stats/repository";

type HeatmapResponse = { weeks: number; since: string; days: HeatmapDay[] };

/**
 * Overview: how much training there has been, when, and the bests it left.
 *
 * The graph is built in the browser because its calendar is the reader's
 * own: the endpoint keys days by the local date each workout was recorded
 * in, and which week column a day falls in depends on where the reader is
 * now.
 */
export function OverviewSegment({ weeks, unit }: { weeks: number; unit: EntryUnit }) {
  const heatmap = useQuery({
    queryKey: statsKeys.heatmap(weeks),
    queryFn: () =>
      fetchJson<HeatmapResponse>(`/api/stats/heatmap?weeks=${String(weeks)}`),
    retry: false,
  });

  /*
   * A second read, kept apart from the heatmap: that one aggregates days and
   * this one lists rows, and folding them together would make the cheap
   * question wait on the long one. Failing here costs the Records figure and
   * the table, not the graph. The Exercises tab makes the same read.
   */
  const records = useQuery(recordsQueryOptions(weeks));

  const days = heatmap.data?.days;

  // One `Date` per payload, so a re-render for any other reason cannot shift
  // the graph under the reader.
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
      <p className="nx-note" data-testid="stats-overview-loading">
        Loading…
      </p>
    );
  }

  if (!grid) {
    return (
      <p className="nx-note" data-testid="stats-overview-error">
        Could not load your training. History needs a connection.
      </p>
    );
  }

  // Counted by the server over every record, not over the capped timeline,
  // and over the window the graph draws. Both reads resolve that window the
  // same way; if they ever answer for different days (a request on each side
  // of midnight), the figure says it does not know rather than counting a
  // period the squares beside it do not show.
  const timeline = records.data?.records ?? [];
  const inWindow =
    records.isSuccess && records.data.since === heatmap.data?.since
      ? records.data.inWindow
      : null;

  return (
    <>
      <SummaryTiles
        summary={grid.summary}
        weeks={weeks}
        unit={unit}
        records={inWindow}
      />

      <section className="nx-box">
        <h2 className="nx-box-head">
          Activity <span className="nx-head-aside">· by sets logged</span>
        </h2>
        <Heatmap columns={grid.columns} />
      </section>

      <section className="nx-box" data-testid="records-card">
        <h2 className="nx-box-head">
          Records <span className="nx-head-aside">· your standing bests</span>
        </h2>

        {records.isPending ? <p className="nx-box-text">Loading…</p> : null}

        {records.isError ? (
          <p className="nx-box-text" data-testid="records-error">
            Could not load your records. This reading needs a connection.
          </p>
        ) : null}

        {records.isSuccess ? <RecordsTimeline records={timeline} unit={unit} /> : null}
      </section>
    </>
  );
}
