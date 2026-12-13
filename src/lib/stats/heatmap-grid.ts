/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/Heatmap.jsx — the week-column grid, the quartile
 * shading and the Monday-aligned calendar walk — and frontend/src/lib/history.js
 * `streakWeeks`), licensed AGPL-3.0-or-later; see NOTICE.md.
 *
 * Adapted: the grid is computed here rather than inside the component, so the
 * calendar arithmetic can be tested against a fixed date instead of whatever
 * day the suite happens to run on; days arrive already aggregated from the
 * server; and the shading counts SETS rather than minutes, because CycleFit
 * scores a session by the work in it and an open session left running would
 * otherwise read as the hardest day of the year.
 */

import type { HeatmapDay } from "@/server/stats/repository";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Days per column, Monday first — the grid is a calendar, not a list. */
export const DAYS_PER_WEEK = 7;

export type HeatmapCell = {
  /** `YYYY-MM-DD`. */
  date: string;
  /** 0-4; 0 is a day with no training. */
  level: number;
  sets: number;
  sessions: number;
  volumeKg: number;
  isToday: boolean;
  /** Later than today: drawn faint, because it has not happened. */
  isFuture: boolean;
};

export type HeatmapColumn = {
  /** Set on the column that opens a month, blank on the rest. */
  monthLabel: string;
  /**
   * The label sits in one of the last two columns, where there is no room for
   * it to read on to the right: it ends at its column instead (`data-end`).
   * The newest month keeps its label from its first week this way; when it
   * then crowds the label before it, that earlier one gives way
   * (`fitMonthLabels`).
   */
  labelEnds: boolean;
  cells: HeatmapCell[];
};

/** The last columns, where a month label ends at its column. */
const END_LABEL_COLUMNS = 2;

export type HeatmapSummary = {
  sessions: number;
  sets: number;
  volumeKg: number;
  /** Consecutive weeks with training, counting back from this one. */
  streakWeeks: number;
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** `YYYY-MM-DD` for a date, read in the local zone the grid is drawn in. */
export function isoDay(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** The Monday of a date's week, at noon so no daylight shift can move it. */
function mondayOf(date: Date): Date {
  const monday = new Date(date);
  monday.setHours(12, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

/**
 * Shade thresholds from the quartiles of the days that HAVE training.
 *
 * Relative rather than fixed: five sets is a full day for one person and a
 * warm-up for another, and a fixed scale would draw one of them a flat grid.
 * Days with nothing in them are excluded from the quartiles — including them
 * would drag every threshold to zero for anyone training three days a week.
 */
function thresholdsOf(days: readonly HeatmapDay[]): [number, number, number] {
  const counts = days
    .map((day) => day.sets)
    .filter((sets) => sets > 0)
    .sort((a, b) => a - b);
  if (counts.length === 0) return [0, 0, 0];
  const at = (fraction: number): number =>
    counts[Math.min(counts.length - 1, Math.floor(fraction * counts.length))] ?? 0;
  return [at(0.25), at(0.5), at(0.75)];
}

/**
 * The first date the grid draws: the Monday that opens its oldest column.
 *
 * The server asks for exactly this window, so the tiles above the grid and the
 * squares in it are the same days. Without it the two disagree at the edge —
 * a window measured as an instant `weeks × 7` days back starts mid-day, part
 * way through a day the grid has no square for, and that day's sets land in
 * the totals with nowhere to be seen.
 *
 * Dates rather than instants throughout: read at noon UTC, so no zone offset
 * and no daylight shift can move a `YYYY-MM-DD` onto its neighbour.
 */
export function gridStartDay(today: string, weeks: number): string {
  const anchor = new Date(`${today}T12:00:00Z`);
  anchor.setUTCDate(anchor.getUTCDate() - ((anchor.getUTCDay() + 6) % 7));
  anchor.setUTCDate(anchor.getUTCDate() - (weeks - 1) * DAYS_PER_WEEK);

  return anchor.toISOString().slice(0, 10);
}

/**
 * The grid, oldest column first, ending in the week that contains `today`.
 *
 * Columns are whole Monday-to-Sunday weeks, so the rows line up as weekdays and
 * the last column runs into the future — those cells are drawn faint rather
 * than left out, because a week with a hole in it stops reading as a week.
 */
export function buildHeatmapGrid(
  days: readonly HeatmapDay[],
  weeks: number,
  today: Date,
): HeatmapColumn[] {
  const byDate = new Map(days.map((day) => [day.date, day]));
  const [first, second, third] = thresholdsOf(days);
  const levelOf = (sets: number): number => {
    if (sets <= 0) return 0;
    if (sets >= third) return 4;
    if (sets >= second) return 3;
    if (sets >= first) return 2;
    return 1;
  };

  const todayIso = isoDay(today);
  const lastMonday = mondayOf(today);
  const columns: HeatmapColumn[] = [];
  let lastMonth = -1;

  for (let week = weeks - 1; week >= 0; week--) {
    const columnStart = new Date(lastMonday.getTime() - week * DAYS_PER_WEEK * DAY_MS);
    const month = columnStart.getMonth();
    // A label only where a month actually starts inside the column, so the
    // strip reads as month boundaries rather than as a repeated ruler.
    const opensMonth = month !== lastMonth && columnStart.getDate() <= DAYS_PER_WEEK;
    if (opensMonth) lastMonth = month;

    const cells: HeatmapCell[] = [];
    for (let offset = 0; offset < DAYS_PER_WEEK; offset++) {
      const date = new Date(columnStart.getTime() + offset * DAY_MS);
      const iso = isoDay(date);
      const day = byDate.get(iso);
      cells.push({
        date: iso,
        level: levelOf(day?.sets ?? 0),
        sets: day?.sets ?? 0,
        sessions: day?.sessions ?? 0,
        volumeKg: day?.volumeKg ?? 0,
        isToday: iso === todayIso,
        isFuture: iso > todayIso,
      });
    }

    columns.push({
      monthLabel: opensMonth ? (MONTHS[month] ?? "") : "",
      labelEnds: opensMonth && week < END_LABEL_COLUMNS,
      cells,
    });
  }

  return columns;
}

/**
 * The tiles above the grid, derived from the same payload so the numbers and
 * the squares can never disagree.
 */
export function summarizeHeatmap(
  days: readonly HeatmapDay[],
  today: Date,
): HeatmapSummary {
  const totals = days.reduce(
    (sum, day) => ({
      sessions: sum.sessions + day.sessions,
      sets: sum.sets + day.sets,
      volumeKg: sum.volumeKg + day.volumeKg,
    }),
    { sessions: 0, sets: 0, volumeKg: 0 },
  );

  return { ...totals, streakWeeks: streakWeeks(days, today) };
}

/**
 * Consecutive weeks with training, counting back from the current one.
 *
 * A quiet current week does not break the streak — it has not finished yet —
 * so the count starts at the most recent week that has training in it. Anything
 * else would show a Monday-morning zero to someone who trained all last week.
 */
function streakWeeks(days: readonly HeatmapDay[], today: Date): number {
  if (days.length === 0) return 0;
  const trained = new Set(
    days.map((day) => isoDay(mondayOf(new Date(`${day.date}T12:00:00`)))),
  );

  let streak = 0;
  const cursor = mondayOf(today);
  // One week per step; the bound is the widest grid this screen ever asks for.
  for (let step = 0; step < 520; step++) {
    if (trained.has(isoDay(cursor))) streak += 1;
    else if (step > 0) break;
    cursor.setDate(cursor.getDate() - DAYS_PER_WEEK);
  }
  return streak;
}
