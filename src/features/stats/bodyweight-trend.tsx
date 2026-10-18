"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { Button } from "@/components/nx";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { LineChart, type ChartPoint } from "@/features/stats/line-chart";
import { openSheet } from "@/features/ui/sheet-store";
import { BodyweightSheet } from "@/features/workouts/bodyweight-sheet";
import { useCachedSnapshot } from "@/features/workouts/use-workout-snapshot";
import { dayDate } from "@/lib/cycles/describe";
import { profileToday } from "@/lib/dates/profile-today";
import { readProfileTimeZone } from "@/lib/offline/workout-readiness";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import { formatLoad, fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";

type BodyweightEntry = { measuredOn: string; weightKg: number };

type BodyweightResponse = {
  /** Oldest first, as the route sends them. */
  entries: BodyweightEntry[];
  latest: BodyweightEntry | null;
};

/** How many readings the list under the chart names. */
const RECENT_ROWS = 8;

/**
 * Body weight — what the scale says, and which way it has been going.
 *
 * It sits above the muscle balance because it is the fastest reading on the tab
 * and the only one that holds an action. That action writes nothing of its own:
 * "Log weight" opens the same weigh-in sheet the logger opens, which queues the
 * same `checkin` operation, so there is one writer for body weight and one
 * table behind every reading of it.
 *
 * Which is also why the card refreshes on the queue rather than on the tap. The
 * row only exists once the applier has written it, so the card waits for the
 * queue to shrink — an operation has left the phone — and re-reads then.
 */
export function BodyweightTrend({ unit }: { unit: EntryUnit }) {
  const { engine, db } = useSyncEngine();
  const zone = readProfileTimeZone(useCachedSnapshot());
  const queryClient = useQueryClient();

  const series = useQuery({
    queryKey: statsKeys.bodyweight(),
    queryFn: () => fetchJson<BodyweightResponse>("/api/stats/bodyweight"),
    retry: false,
  });

  /*
   * The pending count as of the last notification. The engine notifies on
   * reconnect, focus and mount as well as on a queue change, so a shrinking
   * queue is the signal rather than the count itself: invalidating on every
   * quiet notification would re-read an unchanged series all day, and
   * invalidating when the count grows would read one the applier has not
   * written yet.
   *
   * A drop, not a drain to zero: the count is every queued row, and a failed
   * operation parked for the user to retry keeps it above zero indefinitely.
   * Waiting for zero would leave the card stale after a weigh-in until the tab
   * was left and revisited. A row that has left the queue was applied or
   * discarded; the one refetch a discard costs is harmless.
   */
  const pendingRef = useRef(0);

  useEffect(() => {
    if (engine === null) return;

    // Seeded from the engine rather than from zero: the weigh-in may have been
    // queued on Today and this card mounted while it was still in flight.
    pendingRef.current = engine.getState().pendingCount;

    return engine.subscribe((state) => {
      const applied = state.pendingCount < pendingRef.current;
      pendingRef.current = state.pendingCount;
      if (!applied) return;

      void queryClient.invalidateQueries({ queryKey: statsKeys.bodyweight() });
    });
  }, [engine, queryClient]);

  const entries = series.data?.entries ?? [];
  const latest = series.data?.latest ?? null;

  const openWeighIn = (): void => {
    openSheet(
      (close) => (
        <BodyweightSheet
          knownKg={latest?.weightKg ?? null}
          unit={unit}
          // The profile's calendar date, as the logger's weigh-in and Today's
          // check-in key it: a different zone here would let one person write
          // two rows for one day.
          date={profileToday(zone)}
          engine={engine}
          db={db}
          subtitle="Record what you weigh today."
          skipLabel="Cancel"
          close={close}
        />
      ),
      { kind: "center" },
    );
  };

  return (
    <section className="nx-box" data-testid="bodyweight-trend">
      <div className="nx-box-head nx-headbar">
        <h2>
          Body weight <span className="nx-head-aside">· day by day</span>
        </h2>
        <Button
          size="sm"
          icon="plus"
          onClick={openWeighIn}
          data-testid="bodyweight-log"
        >
          Log weight
        </Button>
      </div>

      {series.isPending ? <p className="nx-box-text">Loading…</p> : null}

      {series.isError ? (
        <p className="nx-box-text" data-testid="bodyweight-trend-error">
          Could not load your weigh-ins. This reading needs a connection.
        </p>
      ) : null}

      {series.isSuccess ? (
        <Series entries={entries} latest={latest} unit={unit} />
      ) : null}
    </section>
  );
}

/** The readout, the line and the rows — or the sentence that replaces them. */
function Series({
  entries,
  latest,
  unit,
}: {
  entries: readonly BodyweightEntry[];
  latest: BodyweightEntry | null;
  unit: EntryUnit;
}) {
  if (latest === null || entries.length === 0) {
    return (
      <p className="nx-box-text" data-testid="bodyweight-empty">
        No weigh-ins yet.
      </p>
    );
  }

  const oldest = entries[0]!;
  const current = fromKilograms(latest.weightKg, unit);
  const since = fromKilograms(oldest.weightKg, unit);
  const points: ChartPoint[] = entries.map((entry) => ({
    t: localMidnight(entry.measuredOn),
    y: fromKilograms(entry.weightKg, unit),
  }));
  // Newest first, each with the step from the reading before it.
  const recent = entries
    .map((entry, index) => ({ entry, before: index > 0 ? entries[index - 1]! : null }))
    .slice(-RECENT_ROWS)
    .reverse();

  return (
    <>
      <p className="nx-bw-now" data-testid="bodyweight-current">
        <b>{weightLabel(current)}</b>
        <span> {unit}</span>
      </p>

      <p className="nx-bw-since" data-testid="bodyweight-since">
        {dayDate(latest.measuredOn, 0)}
        {entries.length > 1
          ? ` · ${changeLine(current - since, unit, oldest.measuredOn)}`
          : ""}
      </p>

      {/* Drawn from the first reading: the lone point sits where the line
          will start, so the second weigh-in extends it rather than making it
          appear. */}
      <LineChart
        points={points}
        height={150}
        unit={unit}
        fill={false}
        label={`${String(points.length)} ${points.length === 1 ? "weigh-in" : "weigh-ins"} plotted in ${unit}`}
        testId="bodyweight-chart"
      />

      {entries.length === 1 ? (
        <p className="nx-bw-first" data-testid="bodyweight-single">
          One reading so far. The line joins it at your second weigh-in.
        </p>
      ) : null}

      <div className="nx-bw-rows">
        {recent.map(({ entry, before }) => (
          <div
            className="nx-bw-row"
            key={entry.measuredOn}
            data-testid={`bodyweight-entry-${entry.measuredOn}`}
          >
            <span>{dayDate(entry.measuredOn, 0)}</span>
            <span>
              {before === null
                ? ""
                : stepLabel(
                    fromKilograms(entry.weightKg, unit) -
                      fromKilograms(before.weightKg, unit),
                  )}
            </span>
            <b>
              {weightLabel(fromKilograms(entry.weightKg, unit))} {unit}
            </b>
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * A weight for display: the tenth a scale reads.
 *
 * The pound crossing snaps to 0.05 lb, which is finer than any scale and would
 * print 80 kg as `176.35`. A body weight is read to the tenth, so it is rounded
 * there — for display only; the arithmetic above works on the converted value.
 */
function weightLabel(value: number): string {
  return formatLoad(Math.round(value * 10) / 10);
}

/** The step from one reading to the next, signed; blank when it did not move. */
function stepLabel(change: number): string {
  const rounded = Math.round(change * 10) / 10;
  if (rounded === 0) return "";
  return `${rounded > 0 ? "+" : "−"}${String(Math.abs(rounded))}`;
}

/** `−1.8 kg since Thu, 12 Mar`, in the reader's own unit. */
function changeLine(change: number, unit: EntryUnit, since: string): string {
  const rounded = Math.round(change * 10) / 10;
  const when = dayDate(since, 0);
  if (rounded === 0) return `no change since ${when}`;

  return `${rounded > 0 ? "+" : "−"}${String(Math.abs(rounded))} ${unit} since ${when}`;
}

/**
 * A plain calendar date as local midnight.
 *
 * `LineChart` reads its ticks and tooltips off the device's own date getters,
 * which is right for the exercise curve — those points are instants. A weigh-in
 * is a calendar day, so parsing it as UTC would draw every reading a day early
 * for anyone west of Greenwich.
 */
function localMidnight(measuredOn: string): number {
  const [year, month, day] = measuredOn.split("-");
  return new Date(Number(year), Number(month) - 1, Number(day)).getTime();
}
