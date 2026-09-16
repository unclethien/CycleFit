/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/LineChart.jsx — the viewBox scaling, the gridline
 * step search, the month ticks, the gradient fill under the curve and the
 * measured tooltip placement), licensed AGPL-3.0-or-later; see NOTICE.md.
 *
 * Adapted: typed; openGym's `goal` line and inverted axis are dropped because
 * nothing in CycleFit plots a target or a countdown scale; and the per-point
 * effort dot becomes a record marker, which is what this screen has to show.
 */
"use client";

import { useLayoutEffect, useRef, useState } from "react";

/** viewBox width. The svg stretches to its container; height is given. */
const VIEW_WIDTH = 340;

export type ChartPoint = {
  /** Milliseconds since the epoch. Points arrive sorted, oldest first. */
  t: number;
  y: number;
  /** Ringed on the curve: this point beat everything before it. */
  record?: boolean;
  /** Extra text for this point's tooltip. */
  note?: string;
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

/** At most one decimal, and no trailing `.0`. */
function fmtNum(value: number): string {
  return String(Math.round(value * 10) / 10);
}

function fmtDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
}

type Hover = { x: number; y: number; t: number; v: number; note?: string };

/**
 * An SVG line chart, no charting dependency.
 *
 * The curve is drawn in a fixed 340-wide viewBox and stretched to whatever
 * width it lands in, so one implementation serves a phone card and a desktop
 * column without measuring anything. Only the tooltip is measured, and only
 * after layout — see below.
 */
export function LineChart({
  points,
  height = 150,
  unit = "",
  color = "var(--acc)",
  axes = true,
  label,
  testId,
}: {
  points: readonly ChartPoint[];
  height?: number;
  unit?: string;
  color?: string;
  axes?: boolean;
  /**
   * The chart's accessible name. Defaults to sessions, which is what the
   * exercise curve plots; a series of measurements says so instead.
   */
  label?: string;
  testId?: string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Hover | null>(null);

  /*
   * The tooltip is placed after layout, from its measured size, because the
   * chart lives in an overflow-clipped box: a fixed half-width offset hangs the
   * label off the edge on the first and last point and the clip then eats it.
   * Writing straight to the node's style keeps this off the render path —
   * hover fires on every mouse move.
   */
  useLayoutEffect(() => {
    const tip = tipRef.current;
    const wrap = wrapRef.current;
    if (!hover || !tip || !wrap) return;

    const clipWidth = wrap.clientWidth;
    const clipHeight = wrap.clientHeight;
    const tipWidth = tip.offsetWidth;
    const tipHeight = tip.offsetHeight;
    const margin = 4;
    const cx = (hover.x / VIEW_WIDTH) * clipWidth;
    const cy = (hover.y / height) * clipHeight;

    tip.style.left = `${String(Math.max(margin, Math.min(clipWidth - tipWidth - margin, cx - tipWidth / 2)))}px`;
    // Parked at the top, but dropped below the point when the point sits high
    // enough that the label would cover the very value it is reporting.
    tip.style.top = `${String(
      cy < tipHeight + 14 ? Math.min(clipHeight - tipHeight - margin, cy + 14) : margin,
    )}px`;
  });

  if (points.length === 0) {
    return (
      <div className="empty small" data-testid={testId}>
        No data yet
      </div>
    );
  }

  // A single point has no line to draw, so it is doubled and the x scale
  // collapses to the middle — one dot in the centre rather than an empty box.
  const drawn = points.length === 1 ? [points[0]!, points[0]!] : points;
  const pad = { l: axes ? 34 : 8, r: 12, t: 10, b: axes ? 22 : 8 };

  const values = drawn.map((point) => point.y);
  let low = Math.min(...values);
  let high = Math.max(...values);
  if (low === high) {
    low -= 1;
    high += 1;
  }
  const headroom = (high - low) * 0.12;
  low -= headroom;
  high += headroom;

  const first = drawn[0]!.t;
  const last = drawn.at(-1)!.t || first + 1;

  const xOf = (t: number): number =>
    last === first
      ? (pad.l + VIEW_WIDTH - pad.r) / 2
      : pad.l + ((t - first) / (last - first)) * (VIEW_WIDTH - pad.l - pad.r);
  const yOf = (y: number): number =>
    pad.t + (1 - (y - low) / (high - low)) * (height - pad.t - pad.b);

  const gridlines = axes
    ? buildGridlines({ low, high, first, last, height, pad, xOf, yOf })
    : [];

  const poly = drawn
    .map((point) => `${xOf(point.t).toFixed(1)},${yOf(point.y).toFixed(1)}`)
    .join(" ");
  const lastPoint = drawn.at(-1)!;
  // Scoped to this chart's own time span and height, so two charts on one
  // screen cannot share a gradient id.
  const gradientId = `lc${String(Math.round(first % 1e7))}_${String(height)}`;

  const hoverPoints: Hover[] = (points.length === 1 ? [points[0]!] : points).map(
    (point) => ({
      x: xOf(point.t),
      y: yOf(point.y),
      t: point.t,
      v: point.y,
      ...(point.note === undefined ? {} : { note: point.note }),
    }),
  );

  const onMove = (clientX: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const box = svg.getBoundingClientRect();
    const vx = ((clientX - box.left) / (box.width || VIEW_WIDTH)) * VIEW_WIDTH;
    let best = hoverPoints[0]!;
    for (const point of hoverPoints) {
      if (Math.abs(point.x - vx) < Math.abs(best.x - vx)) best = point;
    }
    setHover(best);
  };

  return (
    <div
      className="chart-i"
      ref={wrapRef}
      data-testid={testId}
      onMouseMove={(event) => {
        onMove(event.clientX);
      }}
      onMouseLeave={() => {
        setHover(null);
      }}
      onTouchStart={(event) => {
        const touch = event.touches[0];
        if (touch) onMove(touch.clientX);
      }}
      onTouchMove={(event) => {
        const touch = event.touches[0];
        if (touch) onMove(touch.clientX);
      }}
    >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${String(VIEW_WIDTH)} ${String(height)}`}
        preserveAspectRatio="none"
        style={{ aspectRatio: `${String(VIEW_WIDTH)}/${String(height)}` }}
        role="img"
        aria-label={
          label ??
          `${String(points.length)} sessions plotted${unit ? ` in ${unit}` : ""}`
        }
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity=".28" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {gridlines}
        <polygon
          points={`${String(pad.l)},${String(height - pad.b)} ${poly} ${xOf(lastPoint.t).toFixed(1)},${String(height - pad.b)}`}
          fill={`url(#${gradientId})`}
        />
        <polyline
          points={poly}
          fill="none"
          stroke={color}
          strokeWidth="2.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {/* Records are ringed rather than filled: the reader is looking for
            where the line stepped up, and a ring survives a run of them
            without the curve turning into a string of beads. */}
        {points.map((point, index) =>
          point.record ? (
            <circle
              key={`pr${String(index)}`}
              cx={xOf(point.t)}
              cy={yOf(point.y)}
              r="4"
              fill="var(--bg)"
              stroke={color}
              strokeWidth="2"
              data-testid="chart-record"
            />
          ) : null,
        )}
        <circle cx={xOf(lastPoint.t)} cy={yOf(lastPoint.y)} r="4" fill={color} />
        {hover ? (
          <g>
            <line
              x1={hover.x}
              y1={pad.t}
              x2={hover.x}
              y2={height - pad.b}
              stroke="var(--label-3)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <circle
              cx={hover.x}
              cy={hover.y}
              r="5"
              fill={color}
              stroke="var(--bg)"
              strokeWidth="2"
            />
          </g>
        ) : null}
      </svg>
      {hover ? (
        <div className="ctip" ref={tipRef} data-testid="chart-tip">
          {fmtDay(hover.t)} · {fmtNum(hover.v)}
          {unit ? ` ${unit}` : ""}
          {hover.note ? ` · ${hover.note}` : ""}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Horizontal value lines and vertical month lines.
 *
 * The value step is the roundest number that gives roughly three lines over the
 * range — 1, 2, 2.5, 5 or 10 times a power of ten — so the labels read as
 * numbers a person would choose rather than as thirds of whatever the data
 * happened to span.
 */
function buildGridlines({
  low,
  high,
  first,
  last,
  height,
  pad,
  xOf,
  yOf,
}: {
  low: number;
  high: number;
  first: number;
  last: number;
  height: number;
  pad: { l: number; r: number; t: number; b: number };
  xOf: (t: number) => number;
  yOf: (y: number) => number;
}) {
  const lines = [];
  const raw = (high - low) / 3;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  let step = 10 * power;
  for (const multiple of [1, 2, 2.5, 5, 10]) {
    if (raw <= multiple * power) {
      step = multiple * power;
      break;
    }
  }

  for (let value = Math.ceil(low / step) * step; value <= high + 1e-9; value += step) {
    const y = yOf(value);
    lines.push(
      <g key={`y${String(value)}`}>
        <line
          x1={pad.l}
          y1={y}
          x2={VIEW_WIDTH - pad.r}
          y2={y}
          stroke="var(--sep-op)"
          strokeWidth="1"
          strokeDasharray="2 4"
        />
        <text
          x={pad.l - 5}
          y={y + 3.5}
          textAnchor="end"
          fontSize="9.5"
          fill="var(--label-2)"
        >
          {fmtNum(value)}
        </text>
      </g>,
    );
  }

  const ticks: { t: number; text: string; anchor?: "start" | "middle" | "end" }[] = [];
  const from = new Date(first);
  const to = new Date(last);
  let month = new Date(from.getFullYear(), from.getMonth() + 1, 1);
  while (month <= to) {
    ticks.push({ t: month.getTime(), text: MONTHS[month.getMonth()] ?? "" });
    month = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  }
  // A span shorter than a month crosses no boundary, so it gets three dated
  // ticks instead of none.
  if (ticks.length === 0 && last > first) {
    for (let i = 0; i <= 2; i++) {
      const at = first + ((last - first) * i) / 2;
      const day = new Date(at);
      ticks.push({
        t: at,
        text: `${String(day.getDate())} ${MONTHS[day.getMonth()] ?? ""}`,
        anchor: i === 0 ? "start" : i === 2 ? "end" : "middle",
      });
    }
  }

  const every = Math.max(1, Math.ceil(ticks.length / 7));
  ticks.forEach((tick, index) => {
    if (index % every) return;
    const x = xOf(tick.t);
    lines.push(
      <g key={`x${String(index)}`}>
        <line
          x1={x}
          y1={pad.t}
          x2={x}
          y2={height - pad.b}
          stroke="var(--sep-op)"
          strokeWidth="1"
          strokeDasharray="2 4"
        />
        <text
          x={x}
          y={height - 7}
          textAnchor={tick.anchor ?? "middle"}
          fontSize="9.5"
          fill="var(--label-2)"
        >
          {tick.text}
        </text>
      </g>,
    );
  });

  return lines;
}
