"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Segmented } from "@/components/controls";
import { REGION_NAMES, type BodyRegion } from "@/domain/muscles/body-regions";
import { VOLUME_WINDOWS, type WeeklyVolumeRow } from "@/domain/stats/weekly-volume";
import { fetchJson } from "@/lib/query/fetch-json";
import { statsKeys } from "@/lib/query/keys";
import { fromKilograms, type EntryUnit } from "@/lib/workouts/load-units";

type VolumeResponse = {
  weeks: number;
  since: string;
  /** Every week the window covers, oldest first — including the empty ones. */
  weekStarts: string[];
  rows: WeeklyVolumeRow[];
};

const WINDOWS = VOLUME_WINDOWS.map((weeks) => ({
  value: String(weeks),
  label: `${String(weeks)}w`,
}));

/** The default: two months is long enough to see a trend and still legible. */
const DEFAULT_WINDOW = "8";

/** viewBox width; the svg stretches to its container. */
const VIEW_WIDTH = 340;
const VIEW_HEIGHT = 170;
const PAD = { l: 36, r: 8, t: 10, b: 20 };

/**
 * Stack colours, accent first so the chart reads as part of the app.
 *
 * The system palette from DESIGN_SYSTEM §1.1 rather than the five-step effort
 * scale: that ramp means "harder" and a body region is not an effort. Regions
 * are assigned in legend order — heaviest first — so the same reading gets the
 * same colours across windows, and the hidden table carries every number for
 * anyone the hues do not separate.
 */
const STACK_COLORS = [
  "var(--acc)",
  "var(--blue)",
  "var(--orange)",
  "var(--purple)",
  "var(--teal)",
  "var(--pink)",
  "var(--indigo)",
  "var(--yellow)",
  "var(--mint)",
  "var(--brown)",
  "var(--grey)",
];

/**
 * Volume trend — how much work went in, week by week, and where it went.
 *
 * The bar for a week is its whole tonnage, split into the regions that carried
 * it. Each exercise's volume lands in exactly one region for that reason
 * (`bucketWeeklyVolume`): a stack is read as a total, and a bench press counted
 * under chest, shoulders and triceps would treble the week.
 *
 * It sits beside the muscle balance because the two are complementary and
 * neither replaces the other — the balance says how the work was distributed in
 * one window, and this says whether there is more or less of it than there was.
 */
export function VolumeTrend({ unit }: { unit: EntryUnit }) {
  const [weeks, setWeeks] = useState(DEFAULT_WINDOW);
  const [showZero, setShowZero] = useState(false);

  const volume = useQuery({
    queryKey: statsKeys.volume(Number(weeks)),
    queryFn: () => fetchJson<VolumeResponse>(`/api/stats/volume?weeks=${weeks}`),
    retry: false,
  });

  return (
    <div className="card" data-testid="volume-trend">
      <h2>
        Volume trend{" "}
        <span className="dim" style={{ textTransform: "none", letterSpacing: 0 }}>
          · load × reps per week
        </span>
      </h2>

      <Segmented
        className="seg-range"
        options={WINDOWS}
        value={weeks}
        onChange={setWeeks}
        aria-label="Volume trend window"
        testId="volume-window"
      />

      {volume.isPending ? <p className="muted small">Loading…</p> : null}

      {volume.isError ? (
        <p className="muted small" data-testid="volume-error">
          Could not load your volume. This reading needs a connection.
        </p>
      ) : null}

      {volume.isSuccess ? (
        <TrendChart
          data={volume.data}
          unit={unit}
          showZero={showZero}
          onToggleZero={() => {
            setShowZero((shown) => !shown);
          }}
        />
      ) : null}
    </div>
  );
}

type Stack = { region: BodyRegion; volumeKg: number; sets: number; color: string };

function TrendChart({
  data,
  unit,
  showZero,
  onToggleZero,
}: {
  data: VolumeResponse;
  unit: EntryUnit;
  showZero: boolean;
  onToggleZero: () => void;
}) {
  const byWeek = new Map<string, Map<BodyRegion, WeeklyVolumeRow>>();
  const totals = new Map<BodyRegion, { volumeKg: number; sets: number }>();

  for (const row of data.rows) {
    const week = byWeek.get(row.weekStart) ?? new Map<BodyRegion, WeeklyVolumeRow>();
    byWeek.set(row.weekStart, week);
    week.set(row.region, row);

    const total = totals.get(row.region) ?? { volumeKg: 0, sets: 0 };
    total.volumeKg += row.volumeKg;
    total.sets += row.sets;
    totals.set(row.region, total);
  }

  if (totals.size === 0) {
    return (
      <p className="muted small" data-testid="volume-empty">
        No finished workouts in this window yet.
      </p>
    );
  }

  const ranked = [...totals.entries()].sort(
    (a, b) => b[1].volumeKg - a[1].volumeKg || a[0].localeCompare(b[0]),
  );

  /*
   * Regions with sets but no load are left out of the stacks and the legend
   * until they are asked for. A hold or a run has no tonnage, so its stack has
   * no height and its legend entry would be a colour standing for a bar nobody
   * can see — but the sets are real training, so the row stays reachable rather
   * than being dropped.
   */
  const loaded: Stack[] = ranked
    .filter(([, total]) => total.volumeKg > 0)
    .map(([region, total], index) => ({
      region,
      ...total,
      color: STACK_COLORS[index % STACK_COLORS.length]!,
    }));
  const setsOnly: Stack[] = ranked
    .filter(([, total]) => total.volumeKg <= 0)
    .map(([region, total]) => ({ region, ...total, color: "var(--surface-3)" }));

  const weekTotals = data.weekStarts.map((week) =>
    [...(byWeek.get(week)?.values() ?? [])].reduce((sum, row) => sum + row.volumeKg, 0),
  );
  const peak = Math.max(...weekTotals, 1);

  const slot = (VIEW_WIDTH - PAD.l - PAD.r) / data.weekStarts.length;
  const barWidth = Math.min(26, slot * 0.66);
  const plotHeight = VIEW_HEIGHT - PAD.t - PAD.b;
  const baseline = VIEW_HEIGHT - PAD.b;
  const xOf = (index: number) => PAD.l + slot * (index + 0.5);
  const heightOf = (volumeKg: number) => (volumeKg / peak) * plotHeight;

  const peakWeek = data.weekStarts[weekTotals.indexOf(peak)];
  const shown = showZero ? [...loaded, ...setsOnly] : loaded;

  return (
    <>
      <div className="chart">
        <svg
          viewBox={`0 0 ${String(VIEW_WIDTH)} ${String(VIEW_HEIGHT)}`}
          preserveAspectRatio="none"
          style={{ aspectRatio: `${String(VIEW_WIDTH)}/${String(VIEW_HEIGHT)}` }}
          role="img"
          aria-label={summarize(data, weekTotals, peakWeek, unit)}
          data-testid="volume-chart"
        >
          {[1, 0.5].map((fraction) => (
            <g key={fraction}>
              <line
                x1={PAD.l}
                y1={baseline - plotHeight * fraction}
                x2={VIEW_WIDTH - PAD.r}
                y2={baseline - plotHeight * fraction}
                stroke="var(--sep-op)"
                strokeWidth="1"
                strokeDasharray="2 4"
              />
              <text
                x={PAD.l - 5}
                y={baseline - plotHeight * fraction + 3.5}
                textAnchor="end"
                fontSize="9.5"
                fill="var(--label-2)"
              >
                {fmtVolume(fromKilograms(peak * fraction, unit))}
              </text>
            </g>
          ))}

          {data.weekStarts.map((week, index) => {
            let top = baseline;

            return (
              <g key={week} data-testid={`volume-week-${week}`}>
                {loaded.map((stack) => {
                  const row = byWeek.get(week)?.get(stack.region);
                  if (!row || row.volumeKg <= 0) return null;
                  const height = heightOf(row.volumeKg);
                  top -= height;

                  return (
                    <rect
                      key={stack.region}
                      x={xOf(index) - barWidth / 2}
                      y={top}
                      width={barWidth}
                      height={height}
                      fill={stack.color}
                      data-testid={`volume-bar-${week}-${stack.region}`}
                    />
                  );
                })}
              </g>
            );
          })}

          <line
            x1={PAD.l}
            y1={baseline}
            x2={VIEW_WIDTH - PAD.r}
            y2={baseline}
            stroke="var(--sep)"
            strokeWidth="1"
          />

          {data.weekStarts.map((week, index) =>
            // One label per fortnight at most, so twelve columns do not collide.
            index % Math.ceil(data.weekStarts.length / 6) === 0 ? (
              <text
                key={week}
                x={xOf(index)}
                y={VIEW_HEIGHT - 6}
                textAnchor="middle"
                fontSize="9.5"
                fill="var(--label-2)"
              >
                {fmtWeek(week)}
              </text>
            ) : null,
          )}
        </svg>
      </div>

      {/* The same numbers as the bars, for a reader the bars are no use to. */}
      <table className="sr-only" data-testid="volume-table">
        <caption>Training volume per week and body region, in {unit}</caption>
        <thead>
          <tr>
            <th scope="col">Week of</th>
            {shown.map((stack) => (
              <th scope="col" key={stack.region}>
                {REGION_NAMES[stack.region]}
              </th>
            ))}
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {data.weekStarts.map((week, index) => (
            <tr key={week}>
              <th scope="row">{fmtWeek(week)}</th>
              {shown.map((stack) => (
                <td key={stack.region}>
                  {fmtVolume(
                    fromKilograms(
                      byWeek.get(week)?.get(stack.region)?.volumeKg ?? 0,
                      unit,
                    ),
                  )}
                </td>
              ))}
              <td>{fmtVolume(fromKilograms(weekTotals[index] ?? 0, unit))}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mchips" data-testid="volume-legend">
        {shown.map((stack) => (
          <span
            className="mchip"
            key={stack.region}
            data-testid={`volume-legend-${stack.region}`}
          >
            <i
              aria-hidden="true"
              style={{
                display: "inline-block",
                width: 8,
                height: 8,
                borderRadius: 99,
                background: stack.color,
                marginRight: 5,
              }}
            />
            {REGION_NAMES[stack.region]} ·{" "}
            {stack.volumeKg > 0
              ? `${fmtVolume(fromKilograms(stack.volumeKg, unit))} ${unit}`
              : setsLabel(stack.sets)}
          </span>
        ))}
      </div>

      {setsOnly.length > 0 ? (
        <button
          type="button"
          className="btn ghost sm"
          onClick={onToggleZero}
          data-testid="volume-show-zero"
        >
          {showZero
            ? "Hide regions with no load"
            : `Show ${String(setsOnly.length)} region${setsOnly.length === 1 ? "" : "s"} trained without load`}
        </button>
      ) : null}
    </>
  );
}

/** Tonnage, short enough for a 30px axis gutter. */
function fmtVolume(value: number): string {
  const rounded = Math.round(value);
  if (rounded < 1000) return String(rounded);
  const thousands = rounded / 1000;
  return `${String(thousands < 10 ? Math.round(thousands * 10) / 10 : Math.round(thousands))}k`;
}

/** A week start as a day and month — the column is a week, not a date. */
function fmtWeek(weekStart: string): string {
  return new Date(`${weekStart}T00:00:00.000Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

function setsLabel(sets: number): string {
  return sets === 1 ? "1 set, no load" : `${String(sets)} sets, no load`;
}

/**
 * What the chart says, in a sentence.
 *
 * The peak and the total are the two things the bars are read for, so they are
 * what the accessible name carries; the per-week numbers are in the table
 * beside it rather than in a paragraph nobody can skim.
 */
function summarize(
  data: VolumeResponse,
  weekTotals: readonly number[],
  peakWeek: string | undefined,
  unit: EntryUnit,
): string {
  const total = weekTotals.reduce((sum, value) => sum + value, 0);
  const trained = weekTotals.filter((value) => value > 0).length;

  return [
    `Training volume over ${String(data.weeks)} weeks`,
    `${fmtVolume(fromKilograms(total, unit))} ${unit} in total`,
    `${String(trained)} of ${String(data.weekStarts.length)} weeks with load`,
    peakWeek === undefined
      ? null
      : `heaviest week of ${fmtWeek(peakWeek)} at ${fmtVolume(fromKilograms(Math.max(...weekTotals), unit))} ${unit}`,
  ]
    .filter((part) => part !== null)
    .join(", ");
}
