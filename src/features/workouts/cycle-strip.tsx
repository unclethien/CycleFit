import { planWeeks } from "@/lib/cycles/cycle-length";

/**
 * The cycle as a row of days, one group per plan week: behind, today ringed,
 * and ahead. Today fills up the ramp only where a `level` is given; the workout
 * leaves it at its ring, so the screen's one progress counter stays the header's.
 * Days behind are one neutral tone
 * because the snapshot says where the cycle is, not what happened on each day
 * of it, and a green square for a day nobody trained would be a lie. A first
 * cycle's short lead-in week is a group of its own, so every later group is a
 * Monday-to-Sunday week.
 */
export function CycleStrip({
  dayOffset,
  dayCount,
  level,
  testId = "workout-cycle-strip",
  decorative = false,
}: {
  dayOffset: number;
  dayCount: number;
  level?: number;
  testId?: string;
  /** Hidden from assistive tech where a line beside it already says the day. */
  decorative?: boolean;
}) {
  if (dayOffset < 0 || dayOffset >= dayCount) return null;
  const weekEnds = new Set(planWeeks(dayCount).map((week) => week.last));

  return (
    <span
      className="nx-days"
      {...(decorative
        ? { "aria-hidden": true }
        : {
            role: "img",
            "aria-label": `Cycle day ${String(dayOffset + 1)} of ${String(dayCount)}`,
          })}
      data-testid={testId}
    >
      {Array.from({ length: dayCount }, (_, day) => (
        <i
          key={day}
          data-day={day < dayOffset ? "past" : day === dayOffset ? "now" : "next"}
          data-level={day === dayOffset ? level : undefined}
          data-week-end={(weekEnds.has(day) && day < dayCount - 1) || undefined}
        />
      ))}
    </span>
  );
}
