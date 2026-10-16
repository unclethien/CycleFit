import { WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";

import type { PlanDraftDay } from "./contract";
import { isWholeWeek, layWeekOntoCycle } from "./mirror-week";

/**
 * A fresh plan that opens on the session the lifter named.
 *
 * Every cycle is one week laid across its dates (`layWeekOntoCycle`), so the
 * order of the sessions is the order of that week's training days. Naming the
 * first one rotates those sessions around the days that train: the named
 * session takes the first training day, and the rest follow in the order they
 * had, wrapping round. Rest days stay where they were, which is what keeps the
 * weekdays the lifter offered, and the week is laid onto the cycle again so
 * every week repeats the same sessions.
 *
 * Pure and total: nothing is read but the days, and a request nothing can
 * honour is answered with the day the plan does open on instead of a throw.
 */

/** How two day names are compared: trimmed, and without regard to case. */
export function dayNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export type StartWithOutcome =
  /** `days` is the input itself when the named session already opens the plan. */
  | { ok: true; days: PlanDraftDay[] }
  /** The first training day's name, or null when no day trains. */
  | { ok: false; firstDayName: string | null };

/** The name of the first training day, by offset; null when the plan has none. */
export function firstTrainingDayName(days: readonly PlanDraftDay[]): string | null {
  const first = days
    .filter((day) => !day.isRest)
    .reduce<PlanDraftDay | null>(
      (earliest, day) =>
        earliest === null || day.dayOffset < earliest.dayOffset ? day : earliest,
      null,
    );
  return first?.name ?? null;
}

export function startWithDay(days: PlanDraftDay[], name: string): StartWithOutcome {
  const firstDayName = firstTrainingDayName(days);
  const week = days
    .filter((day) => day.dayOffset < WEEK_DAY_COUNT)
    .sort((a, b) => a.dayOffset - b.dayOffset);
  if (!isWholeWeek(week)) return { ok: false, firstDayName };

  const training = week.filter((day) => !day.isRest);
  const wanted = dayNameKey(name);
  const shift = training.findIndex((day) => dayNameKey(day.name) === wanted);
  if (shift < 0) return { ok: false, firstDayName };
  if (shift === 0) return { ok: true, days };

  let slot = 0;
  const rotated = week.map((day) => {
    if (day.isRest) return day;
    const content = training[(slot + shift) % training.length] as PlanDraftDay;
    slot += 1;
    return { ...content, dayOffset: day.dayOffset };
  });
  return { ok: true, days: layWeekOntoCycle(rotated, days.length) };
}
