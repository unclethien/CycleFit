"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { Icon } from "@/components/icon";
import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import {
  buildHeatmapGrid,
  summarizeHeatmap,
  type HeatmapCell,
} from "@/lib/stats/heatmap-grid";
import {
  cycleDayCountOf,
  type SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import type { HeatmapDay } from "@/server/stats/repository";

type HeatmapResponse = { weeks: number; since: string; days: HeatmapDay[] };

/**
 * The window Stats' Overview reads. The same number makes the same query key,
 * so opening either screen fills the other's graph from one request.
 */
const GRAPH_WEEKS = 26;

/** Mon, Wed and Fri label their rows; the others stay blank, as on Stats. */
const DAY_LABELS = ["Mon", "", "Wed", "", "Fri", "", ""];

/**
 * A month label is wider than its column and reads on into the next ones. In
 * the last two columns there is no room left for that: run outward it crosses
 * the box's border, and run inward it reaches back over the label four or five
 * columns before it on a narrow phone. A month that opens there goes
 * unlabelled until it has moved far enough left to read on; today's square is
 * ringed meanwhile.
 */
const UNLABELLED_END_COLUMNS = 2;

/** The grid's shape before the counts arrive: every day at level 0. */
const EMPTY_DAYS: HeatmapDay[] = [];

/**
 * Training days of the last half year, under today's workout: the contribution
 * graph the world is named for, with this cycle's days outlined and today
 * ringed, and where the day falls in the cycle as its heading.
 *
 * The squares are only ever an addition. They need the server, so offline and
 * when it fails they are simply not there, and nothing else on Today waits for
 * them; the heading is read from this device's own copy of the plan, so it
 * stays and stands alone. While the history loads the graph holds its place,
 * empty and invisible, so nothing below it jumps when the answer lands under a
 * thumb. The squares are hidden from assistive technology: the caption says
 * what the graph adds up to, and a screen reader reading out a hundred and
 * eighty dates is not a reading of anything.
 */
export function TodayGraph({ enabled }: { enabled: boolean }) {
  const { snapshot } = useWorkoutSnapshot();
  const todayPlan = snapshot?.todayPlan ?? null;
  const cycleStartsOn = todayPlan?.cycleStartsOn ?? null;
  const cycleDays = todayPlan === null ? 0 : cycleDayCountOf(todayPlan);
  const position = cyclePosition(todayPlan);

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

  if (!enabled || heatmap.isError || grid === null) {
    if (position === null) return null;
    return (
      <section className="nx-graph" data-testid="today-cycle-position">
        <CycleHeading position={position} />
      </section>
    );
  }

  return (
    <section
      className="nx-graph"
      data-pending={pending || undefined}
      aria-hidden={pending || undefined}
      data-testid="today-graph"
    >
      {position === null ? (
        <h2 className="nx-graph-title">Last six months</h2>
      ) : (
        <CycleHeading position={position} />
      )}
      <div className="nx-graph-box">
        <div className="nx-graph-grid" aria-hidden="true">
          <span />
          {DAY_LABELS.map((label, row) => (
            <span key={row} className="nx-graph-day">
              {label}
            </span>
          ))}
          {grid.columns.map((column, index) => [
            <span key={`m-${column.cells[0]?.date ?? ""}`} className="nx-graph-month">
              {index >= grid.columns.length - UNLABELLED_END_COLUMNS
                ? ""
                : column.monthLabel}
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
      <p className="nx-graph-note">
        {grid.workouts === 0
          ? "Each workout fills a square"
          : `${String(grid.workouts)} ${grid.workouts === 1 ? "workout" : "workouts"} in the last six months`}
      </p>
    </section>
  );
}

type CyclePosition = { day: number; days: number; sessions: number; streak: number };

/** Where today sits in its cycle, or null on a day the cycle does not cover. */
function cyclePosition(plan: SnapshotTodayPlanPayload | null): CyclePosition | null {
  if (plan === null) return null;
  const days = cycleDayCountOf(plan);
  if (plan.dayOffset < 0 || plan.dayOffset >= days) return null;
  return {
    day: plan.dayOffset + 1,
    days,
    sessions: plan.progress.sessionsDone,
    streak: plan.progress.streakWeeks,
  };
}

/**
 * The one place Today says how far into the cycle it is: the day, the sessions
 * done and a streak, the last two only once there is something to count so the
 * first day does not open on zeros.
 */
function CycleHeading({ position }: { position: CyclePosition }) {
  const { day, days, sessions, streak } = position;
  return (
    <h2 className="nx-graph-title" data-testid="cycle-progress">
      Day{" "}
      <span data-testid="cycle-day">
        {day} of {days}
      </span>
      {/*
        Each trailing item is one unbreakable unit with its dot, its icon and
        its words; the space before it is the only place a line may break.
      */}
      {sessions > 0 ? (
        <>
          {" "}
          <span className="nx-graph-title-more">
            <span aria-hidden="true">· </span>
            <span data-testid="cycle-sessions">
              {sessions} {sessions === 1 ? "session" : "sessions"}
            </span>
          </span>
        </>
      ) : null}
      {streak > 0 ? (
        <>
          {" "}
          <span className="nx-graph-title-more">
            <span aria-hidden="true">· </span>
            <span data-testid="cycle-streak">
              <Icon name="flame" />
              {streak}-week streak
            </span>
          </span>
        </>
      ) : null}
    </h2>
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
