"use client";

import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

export type ChartPoint = {
  /** Milliseconds since the epoch. Points arrive sorted, oldest first. */
  t: number;
  y: number;
  /** Ringed on the line: this point beat everything before it. */
  record?: boolean;
  /** Extra text for this point's tooltip. */
  note?: string;
};

/** The width drawn at before the box has been measured, and under jsdom. */
const FALLBACK_WIDTH = 340;

/** A lone reading sits in the middle of four weeks, as in the Body comp. */
const LONE_SPAN_MS = 14 * 24 * 60 * 60 * 1000;

/** Past this many points a dot on each one turns the line into beads. */
const MAX_DOTS = 16;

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
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * The width of a chart's box, measured before paint and followed on resize,
 * so a chart draws at its real size and its labels at the size of the text
 * around them. Under jsdom, and before the first measurement, 340.
 */
export function useChartWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(FALLBACK_WIDTH);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const next = Math.round(node.clientWidth);
      if (next > 0) setWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [ref]);

  return width;
}

type Hover = { x: number; y: number; t: number; v: number; note?: string };
type Pad = { l: number; r: number; t: number; b: number };

/**
 * A line over time, in SVG, with no charting library behind it.
 *
 * Drawn at the width of its box, measured, rather than stretched from a fixed
 * canvas: the axis labels stay the size of the text around them on a phone
 * and on a desktop alike. Points are spaced by when they happened, so a
 * layoff reads as a gap; the value axis spans the data, not zero, because the
 * reading is the change.
 */
export function LineChart({
  points,
  height = 150,
  unit = "",
  color = "var(--nx-ok-fg)",
  axes = true,
  fill = true,
  label,
  testId,
}: {
  points: readonly ChartPoint[];
  height?: number;
  unit?: string;
  color?: string;
  axes?: boolean;
  /** A wash under the line. Off where the reading is the line alone. */
  fill?: boolean;
  /**
   * The chart's accessible name. Defaults to sessions, which is what the lift
   * curve plots; a series of measurements says so instead.
   */
  label?: string;
  testId?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const width = useChartWidth(wrapRef);
  const [hover, setHover] = useState<Hover | null>(null);
  const gradientId = `lc${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

  /*
   * The tooltip is placed from its own measured size, after layout: a fixed
   * offset hangs it off the box on the first and last point. Written to the
   * node's style so a pointer move does not re-render for it.
   */
  useLayoutEffect(() => {
    const tip = tipRef.current;
    const wrap = wrapRef.current;
    if (!hover || !tip || !wrap) return;
    const margin = 4;
    const tipWidth = tip.offsetWidth;
    const tipHeight = tip.offsetHeight;
    const left = Math.max(
      margin,
      Math.min(wrap.clientWidth - tipWidth - margin, hover.x - tipWidth / 2),
    );
    tip.style.left = `${String(left)}px`;
    // Parked at the top, and dropped under the point when the point sits high
    // enough that the tip would cover the value it reports.
    tip.style.top = `${String(hover.y < tipHeight + 14 ? hover.y + 14 : margin)}px`;
  });

  if (points.length === 0) {
    return (
      <div className="nx-chart-empty" data-testid={testId}>
        No data yet
      </div>
    );
  }

  // One point has no line, so it is doubled: a dot, not an empty box.
  const drawn = points.length === 1 ? [points[0]!, points[0]!] : points;
  const pad: Pad = { l: axes ? 36 : 8, r: 12, t: 12, b: axes ? 22 : 8 };

  const values = drawn.map((point) => point.y);
  let low = Math.min(...values);
  let high = Math.max(...values);
  if (low === high) {
    low -= 1;
    high += 1;
  }
  // With axes, the range is rounded out to the value lines, so the first and
  // last lines enclose every point; without them, a little headroom.
  const step = gridStep(high - low);
  if (axes) {
    low = Math.floor(low / step) * step;
    high = Math.ceil(high / step) * step;
  } else {
    const headroom = (high - low) * 0.12;
    low -= headroom;
    high += headroom;
  }

  let first = drawn[0]!.t;
  let last = drawn.at(-1)!.t;
  if (last === first) {
    first -= LONE_SPAN_MS;
    last += LONE_SPAN_MS;
  }

  const xOf = (t: number) =>
    pad.l + ((t - first) / (last - first)) * (width - pad.l - pad.r);
  const yOf = (y: number) =>
    pad.t + (1 - (y - low) / (high - low)) * (height - pad.t - pad.b);

  const poly = drawn
    .map((point) => `${xOf(point.t).toFixed(1)},${yOf(point.y).toFixed(1)}`)
    .join(" ");
  const newest = points.at(-1)!;
  const floor = height - pad.b;

  const targets: Hover[] = points.map((point) => ({
    x: xOf(point.t),
    y: yOf(point.y),
    t: point.t,
    v: point.y,
    ...(point.note === undefined ? {} : { note: point.note }),
  }));

  const onMove = (clientX: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const at = clientX - svg.getBoundingClientRect().left;
    let best = targets[0]!;
    for (const point of targets)
      if (Math.abs(point.x - at) < Math.abs(best.x - at)) best = point;
    setHover(best);
  };

  return (
    <div
      className="nx-chart"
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
        width={width}
        height={height}
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        role="img"
        aria-label={
          label ??
          `${String(points.length)} sessions plotted${unit ? ` in ${unit}` : ""}`
        }
      >
        {fill ? (
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity=".16" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
        ) : null}
        {axes ? (
          <Gridlines
            {...{ low, high, step, first, last, width, height, pad, xOf, yOf }}
          />
        ) : null}
        {fill && points.length > 1 ? (
          <polygon
            points={`${xOf(drawn[0]!.t).toFixed(1)},${String(floor)} ${poly} ${xOf(newest.t).toFixed(1)},${String(floor)}`}
            fill={`url(#${gradientId})`}
          />
        ) : null}
        <polyline
          points={poly}
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {points.length <= MAX_DOTS
          ? points.map((point, index) =>
              point.record || index === points.length - 1 ? null : (
                <circle
                  key={`d${String(index)}`}
                  cx={xOf(point.t)}
                  cy={yOf(point.y)}
                  r="3"
                  fill={color}
                  stroke="var(--nx-bg)"
                  strokeWidth="1.5"
                />
              ),
            )
          : null}
        {/* A record is ringed rather than filled: the eye is looking for
            where the line stepped up, and rings survive a run of them. */}
        {points.map((point, index) =>
          point.record ? (
            <circle
              key={`r${String(index)}`}
              cx={xOf(point.t)}
              cy={yOf(point.y)}
              r="4"
              fill="var(--nx-bg)"
              stroke={color}
              strokeWidth="2"
              data-testid="chart-record"
            />
          ) : null,
        )}
        {/* The newest point, ringed in the world's "now". */}
        <circle
          cx={xOf(newest.t)}
          cy={yOf(newest.y)}
          r="7"
          fill="none"
          stroke="var(--nx-now)"
          strokeWidth="2"
        />
        <circle
          cx={xOf(newest.t)}
          cy={yOf(newest.y)}
          r="4"
          fill={color}
          stroke="var(--nx-bg)"
          strokeWidth="1.5"
        />
        {hover ? (
          <g>
            <line
              x1={hover.x}
              y1={pad.t}
              x2={hover.x}
              y2={floor}
              stroke="var(--nx-muted)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <circle
              cx={hover.x}
              cy={hover.y}
              r="5"
              fill={color}
              stroke="var(--nx-bg)"
              strokeWidth="2"
            />
          </g>
        ) : null}
      </svg>
      {hover ? (
        <div className="nx-chart-tip" ref={tipRef} data-testid="chart-tip">
          {fmtDay(hover.t)} · {fmtNum(hover.v)}
          {unit ? ` ${unit}` : ""}
          {hover.note ? ` · ${hover.note}` : ""}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The roundest step giving about four gaps over a range: 1, 2, 2.5, 5 or 10
 * times a power of ten, so the labels read as numbers a person would choose.
 */
function gridStep(range: number): number {
  const raw = range / 4;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const multiple of [1, 2, 2.5, 5, 10]) {
    if (raw <= multiple * power) return multiple * power;
  }
  return 10 * power;
}

/**
 * Value lines on round steps and month ticks along the floor. The lowest
 * line is solid: it is the chart's floor.
 */
function Gridlines({
  low,
  high,
  step,
  first,
  last,
  width,
  height,
  pad,
  xOf,
  yOf,
}: {
  low: number;
  high: number;
  step: number;
  first: number;
  last: number;
  width: number;
  height: number;
  pad: Pad;
  xOf: (t: number) => number;
  yOf: (y: number) => number;
}) {
  const marks: ReactNode[] = [];

  let lowest = true;
  // Counted rather than stepped, so float drift never drops the top line.
  const lines = Math.round((high - low) / step);
  for (let index = 0; index <= lines; index++) {
    const value = low + index * step;
    const y = yOf(value);
    marks.push(
      <g key={`y${String(value)}`}>
        <line
          x1={pad.l}
          y1={y}
          x2={width - pad.r}
          y2={y}
          stroke="var(--nx-border)"
          strokeWidth="1"
          strokeDasharray={lowest ? undefined : "2 3"}
        />
        <text x={pad.l - 6} y={y + 3.5} textAnchor="end">
          {fmtNum(value)}
        </text>
      </g>,
    );
    lowest = false;
  }

  const ticks: { t: number; text: string; anchor?: "start" | "middle" | "end" }[] = [];
  const to = new Date(last);
  const start = new Date(first);
  let month = new Date(start.getFullYear(), start.getMonth() + 1, 1);
  while (month <= to) {
    ticks.push({ t: month.getTime(), text: MONTHS[month.getMonth()] ?? "" });
    month = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  }
  // The month the line starts in, under its first point, when the next
  // month's label leaves it room.
  const firstTick = ticks[0];
  if (firstTick !== undefined && xOf(firstTick.t) - xOf(first) >= 44) {
    ticks.unshift({ t: first, text: MONTHS[start.getMonth()] ?? "", anchor: "start" });
  }
  // A span inside one month crosses no boundary: three dated ticks instead.
  if (ticks.length === 0) {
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

  // Room for a label every 44px or so; the rest are skipped evenly.
  const room = Math.max(1, Math.floor((width - pad.l - pad.r) / 44));
  const every = Math.max(1, Math.ceil(ticks.length / room));
  ticks.forEach((tick, index) => {
    if (index % every) return;
    marks.push(
      <text
        key={`x${String(index)}`}
        x={xOf(tick.t)}
        y={height - 6}
        textAnchor={tick.anchor ?? "middle"}
      >
        {tick.text}
      </text>,
    );
  });

  return <>{marks}</>;
}
