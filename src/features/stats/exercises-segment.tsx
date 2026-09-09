/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Stats.jsx, the "Exercise progress" card — a SelectRow over
 * the exercises with history, a chart, and a line under it naming the best),
 * licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: the curve and its records
 * are computed on the server from CycleFit's own estimator, and the metric
 * comes back with the data rather than being read off a mode flag here.
 */
"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { SelectRow } from "@/components/controls";
import { Icon } from "@/components/icon";
import { recordDaysOf, type RecordHistoryPoint } from "@/domain/stats/records";
import { LineChart, type ChartPoint } from "@/features/stats/line-chart";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import type { ExerciseSeries } from "@/lib/stats/e1rm-series";
import { fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import type { LoggedExercise } from "@/server/stats/repository";

type ExercisesResponse = { exercises: LoggedExercise[] };
type SeriesResponse = ExerciseSeries & {
  exerciseId: string;
  /** Every stored estimate for this lift, which is where the markers come from. */
  records: RecordHistoryPoint[];
};

/** What each curve is measuring, said in the reader's own units. */
const METRIC_TITLES = {
  e1rm: "Estimated 1RM per workout",
  duration: "Longest hold per workout",
  reps: "Best set per workout",
} as const;

/**
 * Exercises — one lift's progress, session by session.
 *
 * The picker lists only exercises this user has actually trained. A curve for
 * an exercise never performed is an empty chart, and finding the handful with a
 * line among three thousand library rows is not a picker.
 */
export function ExercisesSegment({ unit }: { unit: EntryUnit }) {
  const [chosen, setChosen] = useState<string | null>(null);

  const exercises = useQuery({
    queryKey: statsKeys.exercises(),
    queryFn: () => fetchJson<ExercisesResponse>("/api/stats/exercises"),
    retry: false,
  });

  const logged = exercises.data?.exercises ?? [];
  // Falls back to the most recently trained, which is what the reader most
  // likely came here to look at.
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
    return <p className="muted small">Loading…</p>;
  }

  if (exercises.isError) {
    return (
      <p className="muted small" data-testid="exercises-error">
        Could not load your training. This reading needs a connection.
      </p>
    );
  }

  if (logged.length === 0 || current === null) {
    return (
      <div className="empty" data-testid="exercises-empty">
        <div className="ico">
          <Icon name="chartLine" />
        </div>
        Finish your first workout to see progress curves here.
      </div>
    );
  }

  return (
    <div className="card" data-testid="exercises-segment">
      <h2>Exercise progress</h2>

      <div className="sect-b">
        <SelectRow
          icon="dumbbell"
          title="Exercise"
          sheetTitle="Exercise progress"
          value={current}
          onChange={setChosen}
          options={logged.map((row) => ({
            value: row.id,
            label: row.name,
            subtitle: sessionsLabel(row.sessions),
          }))}
          testId="stats-exercise"
        />
      </div>

      {series.isPending ? <p className="muted small">Loading…</p> : null}
      {series.isError ? (
        <p className="muted small" data-testid="series-error">
          Could not load this exercise.
        </p>
      ) : null}
      {series.isSuccess ? <SeriesCard series={series.data} unit={unit} /> : null}
    </div>
  );
}

function SeriesCard({ series, unit }: { series: SeriesResponse; unit: EntryUnit }) {
  // Kilograms come off the wire because the estimator is linear in the load and
  // the endpoint has no business holding a display preference. The conversion
  // belongs here, where the preference already is.
  const scale = (value: number) =>
    series.metric === "e1rm" ? fromKilograms(value, unit) : value;
  const suffix =
    series.metric === "e1rm" ? unit : series.metric === "duration" ? "s" : "";

  /*
   * Records come off the STORED estimates rather than off the plotted series.
   * The curve is capped at the most recent sessions, so a running maximum over
   * it would mark its oldest point as a record whenever the real one was set
   * before the cap — and for a metric other than an estimate there are no
   * stored records at all, which is why the series' own flag still stands for
   * a rep count or a hold.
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
    // Labelled as well as ringed: a ring says "look here" and the tooltip is
    // where the reader finds out what it means.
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
      <div className="chart">
        <LineChart
          points={points}
          height={150}
          unit={suffix}
          color="var(--acc)"
          testId="e1rm-chart"
        />
      </div>

      <p className="small dim" style={{ marginTop: 8 }} data-testid="series-caption">
        {METRIC_TITLES[series.metric]}
        {series.best ? (
          <>
            {" · Best: "}
            <b className="accent" data-testid="series-best">
              {String(Math.round(scale(series.best.value) * 10) / 10)}
              {suffix ? ` ${suffix}` : ""}
            </b>
          </>
        ) : null}
      </p>

      {series.metric === "e1rm" && series.best?.weightKg !== undefined ? (
        <p className="small dim" style={{ marginTop: 4 }}>
          Estimated from{" "}
          {String(Math.round(fromKilograms(series.best.weightKg, unit) * 10) / 10)}{" "}
          {unit} × {String(series.best.reps)}. An estimate, not a tested max.
        </p>
      ) : null}
    </>
  );
}

function sessionsLabel(sessions: number): string {
  return sessions === 1 ? "1 workout" : `${String(sessions)} workouts`;
}
