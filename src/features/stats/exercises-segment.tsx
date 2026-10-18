"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { RecordCategory } from "@/domain/records/prs";
import {
  recordDaysOf,
  type RecordEntry,
  type RecordHistoryPoint,
} from "@/domain/stats/records";
import { LineChart, type ChartPoint } from "@/features/stats/line-chart";
import { formatRecordValue } from "@/features/stats/records-timeline";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import type { ExerciseSeries } from "@/lib/stats/e1rm-series";
import { fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import type { LoggedExercises } from "@/server/stats/repository";

type ExercisesResponse = LoggedExercises;
type RecordsResponse = { limit: number; records: RecordEntry[] };
type SeriesResponse = ExerciseSeries & {
  exerciseId: string;
  /** Every stored estimate for this lift, which is where the markers come from. */
  records: RecordHistoryPoint[];
};

/** The Overview's records read, under its key, so one request serves both. */
const RECORD_LIMIT = 50;

/** What each curve is measuring, said in the reader's own units. */
const METRIC_TITLES = {
  e1rm: "Estimated 1RM per workout",
  duration: "Longest hold per workout",
  reps: "Best set per workout",
} as const;

/**
 * Which standing best a lift's Best column shows: the estimate first, since
 * that is what the chart draws, then whatever the lift is measured by.
 */
const BEST_ORDER: readonly RecordCategory[] = [
  "highest_e1rm",
  "highest_load",
  "most_reps_at_load",
  "least_assistance",
  "longest_duration",
  "longest_distance",
  "fastest_pace",
];

/**
 * Exercises: one lift's progress over the table of lifts it was picked from.
 *
 * The table lists only lifts this user has trained, most recent first, so the
 * handful with a line is not lost among the library. Picking a row swaps the
 * chart above it in place.
 */
export function ExercisesSegment({ unit }: { unit: EntryUnit }) {
  const [chosen, setChosen] = useState<string | null>(null);

  const exercises = useQuery({
    queryKey: statsKeys.exercises(),
    queryFn: () => fetchJson<ExercisesResponse>("/api/stats/exercises"),
    retry: false,
  });

  // Only for the Best column; when it fails the column says "—" and nothing
  // else waits on it.
  const records = useQuery({
    queryKey: statsKeys.records(RECORD_LIMIT),
    queryFn: () =>
      fetchJson<RecordsResponse>(`/api/stats/records?limit=${String(RECORD_LIMIT)}`),
    retry: false,
  });

  const logged = exercises.data?.exercises ?? [];
  // Falls back to the most recently trained: what the reader most likely came
  // here to look at.
  const current =
    chosen !== null && logged.some((row) => row.id === chosen)
      ? chosen
      : (logged[0]?.id ?? null);

  const series = useQuery({
    queryKey: statsKeys.series(current ?? "none"),
    queryFn: () =>
      fetchJson<SeriesResponse>(`/api/stats/exercise/${String(current)}/e1rm`),
    enabled: current !== null,
    retry: false,
  });

  if (exercises.isPending) {
    return <p className="nx-note">Loading…</p>;
  }

  if (exercises.isError) {
    return (
      <p className="nx-note" data-testid="exercises-error">
        Could not load your training. This reading needs a connection.
      </p>
    );
  }

  if (logged.length === 0 || current === null) {
    return (
      <section className="nx-box" data-testid="exercises-empty">
        <h2 className="nx-box-head">Exercise progress</h2>
        <p className="nx-box-text">
          Finish your first workout to see progress curves here.
        </p>
      </section>
    );
  }

  const name = logged.find((row) => row.id === current)?.name ?? "";
  const bests = bestByLift(records.data?.records ?? []);

  return (
    <div className="grid gap-4" data-testid="exercises-segment">
      <section className="nx-box">
        <h2 className="nx-box-head">{name}</h2>
        {series.isPending ? <p className="nx-box-text">Loading…</p> : null}
        {series.isError ? (
          <p className="nx-box-text" data-testid="series-error">
            Could not load this exercise.
          </p>
        ) : null}
        {series.isSuccess ? <SeriesView series={series.data} unit={unit} /> : null}
      </section>

      <section className="nx-box">
        <h2 className="nx-box-head">Lifts</h2>
        <div className="nx-table nx-lifts" data-testid="stats-exercise">
          <div className="nx-tcols" aria-hidden="true">
            <span>Lift</span>
            <span className="nx-tnum">Workouts</span>
            <span className="nx-tnum">Best</span>
          </div>
          {logged.map((row) => {
            const best = bests.get(row.id);
            return (
              <button
                key={row.id}
                type="button"
                className="nx-trow"
                aria-pressed={row.id === current}
                data-testid={`pick-stats-exercise-${row.id}`}
                onClick={() => {
                  setChosen(row.id);
                }}
              >
                <span className="nx-tmain">
                  <b>{row.name}</b>
                </span>
                <span className="nx-tnum">
                  {row.sessions}
                  <span className="sr-only">
                    {row.sessions === 1 ? " workout" : " workouts"}
                  </span>
                </span>
                <span className="nx-tnum">
                  {best === undefined ? "—" : formatRecordValue(best, unit)}
                </span>
              </button>
            );
          })}
        </div>
        {exercises.data?.truncated === true ? (
          <p className="nx-chart-note" data-testid="exercises-truncated">
            Showing your {String(logged.length)} most recently trained lifts. Older
            lifts are left out of this list.
          </p>
        ) : null}
      </section>
    </div>
  );
}

function SeriesView({ series, unit }: { series: SeriesResponse; unit: EntryUnit }) {
  // Kilograms come off the wire: the estimator is linear in the load and the
  // endpoint holds no display preference. The conversion is made here.
  const scale = (value: number) =>
    series.metric === "e1rm" ? fromKilograms(value, unit) : value;
  const suffix =
    series.metric === "e1rm" ? unit : series.metric === "duration" ? "s" : "";

  /*
   * Records come off the stored estimates, not the plotted series. The curve
   * is capped at the recent workouts, so a running maximum over it would mark
   * its oldest point whenever the real record came before the cap. Metrics
   * other than an estimate have no stored records, so the series' own flag
   * stands for a rep count or a hold.
   */
  const recordDays = recordDaysOf(series.records ?? []);
  const isRecord = (point: { performedAt: string; record: boolean }) =>
    series.metric === "e1rm"
      ? recordDays.has(point.performedAt.slice(0, 10))
      : point.record;

  const points: ChartPoint[] = series.points.map((point) => {
    const record = isRecord(point);
    const set =
      point.weightKg !== undefined && point.reps !== undefined
        ? `${String(Math.round(fromKilograms(point.weightKg, unit) * 10) / 10)} ${unit} × ${String(point.reps)}`
        : null;
    // Labelled as well as ringed: the ring says look here, the tooltip says
    // what it is.
    const note = [set, record ? "Record" : null].filter((part) => part !== null);

    return {
      t: Date.parse(point.performedAt),
      y: scale(point.value),
      ...(record ? { record: true } : {}),
      ...(note.length === 0 ? {} : { note: note.join(" · ") }),
    };
  });

  return (
    <>
      <p className="nx-chart-note nx-chart-lead" data-testid="series-caption">
        {METRIC_TITLES[series.metric]}
        {series.best ? (
          <>
            {" · Best "}
            <b data-testid="series-best">
              {String(Math.round(scale(series.best.value) * 10) / 10)}
              {suffix ? ` ${suffix}` : ""}
            </b>
          </>
        ) : null}
      </p>
      <LineChart points={points} height={150} unit={suffix} testId="e1rm-chart" />
      {series.metric === "e1rm" && series.best?.weightKg !== undefined ? (
        <p className="nx-chart-note">
          Estimated from{" "}
          {String(Math.round(fromKilograms(series.best.weightKg, unit) * 10) / 10)}{" "}
          {unit} × {String(series.best.reps)}. An estimate, not a tested max.
        </p>
      ) : null}
    </>
  );
}

/** Each lift's headline best, by the order the Best column prefers. */
function bestByLift(records: readonly RecordEntry[]): Map<string, RecordEntry> {
  const best = new Map<string, RecordEntry>();
  for (const record of records) {
    const held = best.get(record.exerciseId);
    if (
      held === undefined ||
      BEST_ORDER.indexOf(record.category) < BEST_ORDER.indexOf(held.category)
    ) {
      best.set(record.exerciseId, record);
    }
  }
  return best;
}
