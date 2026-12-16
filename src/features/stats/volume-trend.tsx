"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type CSSProperties } from "react";

import { Button, Segmented } from "@/components/nx";
import { REGION_NAMES, type BodyRegion } from "@/domain/muscles/body-regions";
import { VOLUME_WINDOWS, type WeeklyVolumeRow } from "@/domain/stats/weekly-volume";
import { useChartWidth } from "@/features/stats/line-chart";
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

/** Drawn at the width of its box; the height is fixed. */
const VIEW_HEIGHT = 170;
const PAD = { l: 36, r: 8, t: 10, b: 20 };

/**
 * Stack colours: the world's series hues, not the green ramp. The ramp means
 * "more work" and a body region is not an amount. Regions take them in legend
 * order, heaviest first, so a reading keeps its colours across windows, and
 * the hidden table carries every number for anyone the hues do not separate.
 */
const STACK_COLORS = [
  "var(--nx-s1)",
  "var(--nx-s2)",
  "var(--nx-s3)",
  "var(--nx-s4)",
  "var(--nx-s5)",
  "var(--nx-s6)",
  "var(--nx-s7)",
  "var(--nx-s8)",
  "var(--nx-s9)",
];

/**
 * Volume trend: how much work went in, week by week, and where it went.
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
    <section className="nx-box" data-testid="volume-trend">
      <h2 className="nx-box-head">
        Volume trend{" "}
        <span className="nx-head-aside" data-testid="volume-span">
          · load × reps per week, last {weeks} weeks
        </span>
      </h2>

      <Segmented
        className="nx-range"
        options={WINDOWS}
        value={weeks}
        onChange={setWeeks}
        aria-label="Volume trend window"
        testId="volume-window"
      />

      {volume.isPending ? <p className="nx-box-text">Loading…</p> : null}

      {volume.isError ? (
        <p className="nx-box-text" data-testid="volume-error">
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
    </section>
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
  const wrapRef = useRef<HTMLDivElement>(null);
  const width = useChartWidth(wrapRef);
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
      <p className="nx-box-text" data-testid="volume-empty">
        No finished workouts in this window yet.
      </p>
    );
  }

  const ranked = [...totals.entries()].sort(
    (a, b) => b[1].volumeKg - a[1].volumeKg || a[0].localeCompare(b[0]),
  );

  /*
   * Regions with sets but no volume are left out of the stacks and the legend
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
    .map(([region, total]) => ({ region, ...total, color: "var(--nx-raised)" }));

  const weekTotals = data.weekStarts.map((week) =>
    [...(byWeek.get(week)?.values() ?? [])].reduce((sum, row) => sum + row.volumeKg, 0),
  );
  const peak = Math.max(...weekTotals, 1);

  const slot = (width - PAD.l - PAD.r) / data.weekStarts.length;
  const barWidth = Math.min(26, slot * 0.66);
  const plotHeight = VIEW_HEIGHT - PAD.t - PAD.b;
  const baseline = VIEW_HEIGHT - PAD.b;
  const xOf = (index: number) => PAD.l + slot * (index + 0.5);
  const heightOf = (volumeKg: number) => (volumeKg / peak) * plotHeight;

  const peakWeek = data.weekStarts[weekTotals.indexOf(peak)];
  const shown = showZero ? [...loaded, ...setsOnly] : loaded;

  return (
    <>
      <div className="nx-chart" ref={wrapRef}>
        <svg
          width={width}
          height={VIEW_HEIGHT}
          viewBox={`0 0 ${String(width)} ${String(VIEW_HEIGHT)}`}
          role="img"
          aria-label={summarize(data, weekTotals, peakWeek, unit)}
          data-testid="volume-chart"
        >
          {[1, 0.5].map((fraction) => (
            <g key={fraction}>
              <line
                x1={PAD.l}
                y1={baseline - plotHeight * fraction}
                x2={width - PAD.r}
                y2={baseline - plotHeight * fraction}
                stroke="var(--nx-border)"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              <text
                x={PAD.l - 6}
                y={baseline - plotHeight * fraction + 3.5}
                textAnchor="end"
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
                      // A hairline of ground between stacked regions, so two
                      // neighbouring hues never read as one block.
                      stroke="var(--nx-bg)"
                      strokeWidth="1"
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
            x2={width - PAD.r}
            y2={baseline}
            stroke="var(--nx-border)"
            strokeWidth="1"
          />

          {data.weekStarts.map((week, index) =>
            // One label per fortnight at most, so twelve columns do not collide.
            index % Math.ceil(data.weekStarts.length / 6) === 0 ? (
              <text key={week} x={xOf(index)} y={VIEW_HEIGHT - 6} textAnchor="middle">
                {fmtWeek(week)}
              </text>
            ) : null,
          )}
        </svg>
      </div>

      {/* The same numbers as the bars, for a reader the bars are no use to.
          Hidden by its wrapper: a table keeps its own width even when clipped,
          and twelve columns of it widened the page past a phone screen. */}
      <div className="sr-only">
        <table data-testid="volume-table">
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
      </div>

      <div className="nx-series-legend" data-testid="volume-legend">
        {shown.map((stack) => (
          <span
            className="nx-label"
            key={stack.region}
            style={{ "--nx-dot": stack.color } as CSSProperties}
            data-testid={`volume-legend-${stack.region}`}
          >
            <i aria-hidden="true" />
            {REGION_NAMES[stack.region]} ·{" "}
            {stack.volumeKg > 0
              ? `${fmtVolume(fromKilograms(stack.volumeKg, unit))} ${unit}`
              : setsLabel(stack.sets)}
          </span>
        ))}
      </div>

      {setsOnly.length > 0 ? (
        <div className="nx-box-acts">
          <Button
            variant="plain"
            size="sm"
            onClick={onToggleZero}
            data-testid="volume-show-zero"
          >
            {showZero
              ? "Hide regions with no volume"
              : `Show ${String(setsOnly.length)} region${setsOnly.length === 1 ? "" : "s"} with no volume`}
          </Button>
        </div>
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
  return sets === 1 ? "1 set, no volume" : `${String(sets)} sets, no volume`;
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
