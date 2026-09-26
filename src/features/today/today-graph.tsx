"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import {
  buildHeatmapGrid,
  summarizeHeatmap,
  type HeatmapCell,
} from "@/lib/stats/heatmap-grid";
import { cycleDayCountOf } from "@/lib/workouts/snapshot";
import type { HeatmapDay } from "@/server/stats/repository";

type HeatmapResponse = { weeks: number; since: string; days: HeatmapDay[] };

/**
 * The window Stats' Overview reads. The same number makes the same query key,
 * so opening either screen fills the other's graph from one request.
 */
const GRAPH_WEEKS = 26;

/** Mon, Wed and Fri label their rows; the others stay blank, as on Stats. */
const DAY_LABELS = ["Mon", "", "Wed", "", "Fri", "", ""];

/** The grid's shape before the counts arrive: every day at level 0. */
const EMPTY_DAYS: HeatmapDay[] = [];

/**
 * Training days of the last half year, under the greeting: the contribution
 * graph the world is named for, with this cycle's days outlined and today
 * ringed.
 *
 * Only ever an addition. It needs the server, so offline and when it fails
 * it is simply not there, and nothing else on Today waits for it. While it
 * loads it holds its place, empty and invisible, so the check-in and the Start
 * button below it do not jump when the answer lands under a thumb. The
 * squares are hidden from assistive technology: the heading says what the
 * graph adds up to, and a screen reader reading out a hundred and eighty dates
 * is not a reading of anything.
 */
export function TodayGraph({ enabled }: { enabled: boolean }) {
  const { snapshot } = useWorkoutSnapshot();
  const todayPlan = snapshot?.todayPlan ?? null;
  const cycleStartsOn = todayPlan?.cycleStartsOn ?? null;
  const cycleDays = todayPlan === null ? 0 : cycleDayCountOf(todayPlan);

  const heatmap = useQuery({
    queryKey: statsKeys.heatmap(GRAPH_WEEKS),
    queryFn: () =>
      fetchJson<HeatmapResponse>(`/api/stats/heatmap?weeks=${String(GRAPH_WEEKS)}`),
    enabled,
    retry: false,
  });

  const pending = heatmap.isPending;
  const days = heatmap.data?.days ?? (pending ? EMPTY_DAYS : undefined);
  const grid = useMemo(() => {
    if (!Array.isArray(days)) return null;
    const today = new Date();
    return {
      columns: buildHeatmapGrid(days, GRAPH_WEEKS, today),
      workouts: summarizeHeatmap(days, today).sessions,
    };
  }, [days]);

  const cycle = useMemo(
    () => cycleDates(cycleStartsOn, cycleDays),
    [cycleStartsOn, cycleDays],
  );

  if (!enabled || heatmap.isError || grid === null) return null;

  return (
    <section
      className="nx-graph"
      data-pending={pending || undefined}
      aria-hidden={pending || undefined}
      data-testid="today-graph"
    >
      <h2 className="nx-graph-title">
        <b>{grid.workouts}</b> {grid.workouts === 1 ? "workout" : "workouts"}{" "}
        <span>in the last six months</span>
      </h2>
      <div className="nx-graph-box">
        <div className="nx-graph-grid" aria-hidden="true">
          <span />
          {DAY_LABELS.map((label, row) => (
            <span key={row} className="nx-graph-day">
              {label}
            </span>
          ))}
          {grid.columns.map((column) => [
            <span key={`m-${column.cells[0]?.date ?? ""}`} className="nx-graph-month">
              {column.monthLabel}
            </span>,
            ...column.cells.map((cell) => (
              <i key={cell.date} {...cellState(cell, cycle)} />
            )),
          ])}
        </div>
        <div className="nx-graph-foot">
          {cycle.size > 0 ? <span>Outlined: this cycle</span> : <span />}
          <span className="nx-graph-legend" aria-hidden="true">
            Less
            {[0, 1, 2, 3, 4].map((level) => (
              <i key={level} data-level={level} />
            ))}
            More
          </span>
        </div>
      </div>
    </section>
  );
}

function cellState(cell: HeatmapCell, cycle: ReadonlySet<string>) {
  return {
    "data-level": cell.level,
    "data-cycle": cycle.has(cell.date) || undefined,
    "data-today": cell.isToday || undefined,
    "data-future": cell.isFuture || undefined,
    "data-testid": `today-graph-day-${cell.date}`,
  };
}

/** The cycle's `YYYY-MM-DD` dates, read at noon UTC so no zone moves one. */
function cycleDates(startsOn: string | null, dayCount: number): ReadonlySet<string> {
  const dates = new Set<string>();
  if (startsOn === null) return dates;
  const day = new Date(`${startsOn}T12:00:00Z`);
  if (Number.isNaN(day.getTime())) return dates;
  for (let offset = 0; offset < dayCount; offset++) {
    dates.add(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return dates;
}
