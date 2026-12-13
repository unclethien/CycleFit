"use client";

import { useEffect, useState } from "react";
import { useWatch, type Control } from "react-hook-form";

import { Icon } from "@/components/icon";
import { openSheet } from "@/features/ui/sheet-store";
import { dayDate } from "@/lib/cycles/describe";
import type { CyclePlanInput } from "@/lib/cycles/plan-input";

/**
 * A way to any day of a long plan without scrolling past the others.
 *
 * On a phone, a "Jump to day" bar that stays at the top while the plan
 * scrolls; it opens a sheet listing every day. With room beside the column
 * (1000 px and wider), a day index stands to the left of it instead, marking
 * the day in view and today. Choosing a day scrolls its heading into view and
 * puts focus on it, without animation when the person asked for less motion.
 */

export type NavDay = { dayIndex: number; name: string | null; isRest: boolean };

/** The id of a day's heading, which the editor and the record both draw. */
export function dayHeadingId(dayIndex: number): string {
  return `plan-day-${String(dayIndex)}`;
}

const DAY_MS = 86_400_000;

/** Which day of the plan today is, or null when today is outside it. */
export function todayIndex(
  startsOn: string,
  dayCount: number,
  today: string | null,
): number | null {
  if (today === null) return null;
  const start = Date.parse(`${startsOn}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(now)) return null;
  const index = Math.round((now - start) / DAY_MS);
  return index >= 0 && index < dayCount ? index : null;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Scrolls a day's heading to the top and focuses it. */
export function goToDay(dayIndex: number): void {
  const heading = document.getElementById(dayHeadingId(dayIndex));
  if (heading === null) return;
  heading.scrollIntoView?.({
    block: "start",
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
  heading.focus({ preventScroll: true });
}

function workoutName(day: NavDay): string {
  if (day.isRest) return "Rest day";
  return day.name?.trim() ? day.name.trim() : "Workout";
}

/**
 * The day whose heading is nearest the top of the screen, as the plan
 * scrolls. Null until the first reading, and where nothing can observe it.
 */
function useDayInView(dayCount: number): number | null {
  const [inView, setInView] = useState<number | null>(null);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const visible = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset["planDay"]);
          if (entry.isIntersecting) visible.add(index);
          else visible.delete(index);
        }
        if (visible.size > 0) setInView(Math.min(...visible));
      },
      // A heading counts while it sits in the top part of the screen, below
      // the bar that stays there.
      { rootMargin: "-72px 0px -55% 0px" },
    );
    for (let index = 0; index < dayCount; index += 1) {
      const heading = document.getElementById(dayHeadingId(index));
      if (heading !== null) observer.observe(heading);
    }
    return () => observer.disconnect();
  }, [dayCount]);

  return inView;
}

function DayPicker({
  startsOn,
  days,
  today,
  current,
  onPick,
}: {
  startsOn: string;
  days: readonly NavDay[];
  today: number | null;
  current: number | null;
  onPick: (dayIndex: number) => void;
}) {
  return (
    <div className="grid gap-3" data-testid="day-picker">
      <h3>Jump to day</h3>
      <ol className="nx-daypick">
        {days.map((day) => (
          <li key={day.dayIndex}>
            <button
              type="button"
              className="nx-daypick-day"
              data-rest={day.isRest || undefined}
              aria-current={current === day.dayIndex ? "location" : undefined}
              data-testid={`day-pick-${String(day.dayIndex)}`}
              onClick={() => onPick(day.dayIndex)}
            >
              <span className="nx-daypick-date">
                Day {day.dayIndex + 1} · {dayDate(startsOn, day.dayIndex)}
              </span>
              <span className="nx-daypick-name">{workoutName(day)}</span>
              {today === day.dayIndex ? (
                <span className="nx-label" data-tone="now">
                  Today
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function DayNavigation({
  startsOn,
  days,
  today,
}: {
  startsOn: string;
  days: readonly NavDay[];
  /** Today's date in the lifter's zone, or null when it is not known. */
  today: string | null;
}) {
  const inView = useDayInView(days.length);
  const todayAt = todayIndex(startsOn, days.length, today);

  function openPicker(): void {
    openSheet((close) => (
      <DayPicker
        startsOn={startsOn}
        days={days}
        today={todayAt}
        current={inView}
        onPick={(dayIndex) => {
          close();
          // After the sheet has handed focus back to this bar, so the day
          // heading is where focus ends up.
          window.setTimeout(() => goToDay(dayIndex), 0);
        }}
      />
    ));
  }

  if (days.length === 0) return null;
  const shown = days.find((day) => day.dayIndex === inView);

  return (
    <>
      <div className="nx-dayjump" data-testid="day-jump">
        <button
          type="button"
          className="nx-dayjump-btn"
          aria-haspopup="dialog"
          onClick={openPicker}
          data-testid="day-jump-open"
        >
          <Icon name="calendar" />
          <span className="nx-dayjump-label">Jump to day</span>
          {shown === undefined ? null : (
            <span className="nx-dayjump-now">
              Day {shown.dayIndex + 1} · {workoutName(shown)}
            </span>
          )}
          <Icon name="chevronDown" />
        </button>
      </div>

      <nav className="nx-daynav" aria-label="Days of this plan" data-testid="day-index">
        <ol>
          {days.map((day) => (
            <li key={day.dayIndex}>
              <a
                href={`#${dayHeadingId(day.dayIndex)}`}
                className="nx-daynav-day"
                data-rest={day.isRest || undefined}
                data-today={todayAt === day.dayIndex || undefined}
                aria-current={inView === day.dayIndex ? "location" : undefined}
                data-testid={`day-index-${String(day.dayIndex)}`}
                onClick={(event) => {
                  event.preventDefault();
                  goToDay(day.dayIndex);
                }}
              >
                <span className="nx-daynav-date">
                  {dayDate(startsOn, day.dayIndex)}
                </span>
                <span className="nx-daynav-name">
                  {workoutName(day)}
                  {todayAt === day.dayIndex ? (
                    <span className="nx-daynav-today"> · Today</span>
                  ) : null}
                </span>
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </>
  );
}

/**
 * The editor's day navigation, reading names and rest days from the form as
 * they are typed. Its own subscription, so typing a day's name redraws this
 * and not the whole editor.
 */
export function EditorDayNavigation({
  control,
  startsOn,
  today,
}: {
  control: Control<CyclePlanInput>;
  startsOn: string;
  today: string | null;
}) {
  const days = useWatch({ control, name: "days" }) ?? [];
  return (
    <DayNavigation
      startsOn={startsOn}
      today={today}
      days={days.map((day, dayIndex) => ({
        dayIndex,
        name: day.name ?? null,
        isRest: day.isRest === true,
      }))}
    />
  );
}
