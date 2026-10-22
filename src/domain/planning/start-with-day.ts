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
 * A rewrite of the days still ahead opens part way through the plan, so the
 * order may start from a later offset (`fromOffset`): the named session takes
 * the first training day at or after that weekday and the rest follow in their
 * order from there, wrapping round. Since the week is what is rotated, an
 * offset a week later reads the same weekday.
 *
 * Pure and total: nothing is read but the days, and a request nothing can
 * honour is answered with the day the plan does open on instead of a throw.
 */

/** How two day names are compared: trimmed, and without regard to case. */
export function dayNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** Words that say a name is a session without saying which one. */
const FILLER_WORDS = new Set(["day", "workout", "session"]);

/**
 * The words of a day name, for matching a session the planner named its own
 * way: "Legs A: Sumo Deadlift & Squat" and "Leg Day" both carry "leg". A final
 * "s" is dropped from words longer than three letters, on both sides, so
 * "Legs" and "Leg" meet while "Abs" stays itself. A hyphen or apostrophe stays
 * inside its word, so "Push-ups" is never "Push", and filler such as "Day" is
 * left out so "Leg Day" still finds "Legs A".
 */
function nameWords(name: string): string[] {
  return dayNameKey(name)
    .normalize("NFC")
    .split(/[^\p{L}\p{M}\p{N}'-]+/u)
    .filter((word) => word !== "")
    .map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word))
    .filter((word) => !FILLER_WORDS.has(word));
}

/**
 * How closely a day's name answers the one asked for, lower being closer: 0 is
 * the same name, 1 a name that opens with those words, 2 one that carries them
 * further in. Null when the words are not there in that order at all.
 *
 * A best guess rather than a proof: "Push/Pull Upper" answers "Push". It is
 * only reached when no day carries the name itself, and a guess that opens the
 * plan on a session holding the asked words beats a review that says the plan
 * could not start with the day it does start with.
 */
function nameCloseness(dayName: string, wanted: string): 0 | 1 | 2 | null {
  if (dayNameKey(dayName) === dayNameKey(wanted)) return 0;
  const words = nameWords(dayName);
  const asked = nameWords(wanted);
  if (asked.length === 0) return null;
  for (let at = 0; at + asked.length <= words.length; at += 1) {
    if (asked.every((word, index) => words[at + index] === word))
      return at === 0 ? 1 : 2;
  }
  return null;
}

export type StartWithOutcome =
  /** `days` is the input itself when the named session already opens the plan. */
  | { ok: true; days: PlanDraftDay[] }
  /** The first training day's name, or null when no day trains. */
  | { ok: false; firstDayName: string | null };

/**
 * The name of the first training day at or after `fromOffset` (the plan's first
 * day by default), by offset; null when there is none.
 */
export function firstTrainingDayName(
  days: readonly PlanDraftDay[],
  fromOffset = 0,
): string | null {
  const first = days
    .filter((day) => !day.isRest && day.dayOffset >= fromOffset)
    .reduce<PlanDraftDay | null>(
      (earliest, day) =>
        earliest === null || day.dayOffset < earliest.dayOffset ? day : earliest,
      null,
    );
  return first?.name ?? null;
}

/**
 * `days` with the first training day at or after `fromOffset` carrying the
 * session closest to `name`, the other sessions following in their own order.
 * `fromOffset` is a plan offset, read as its weekday in the week that is laid
 * across the plan; it is the plan's first day by default.
 */
export function startWithDay(
  days: PlanDraftDay[],
  name: string,
  fromOffset = 0,
): StartWithOutcome {
  const firstDayName = firstTrainingDayName(days, fromOffset);
  const week = days
    .filter((day) => day.dayOffset < WEEK_DAY_COUNT)
    .sort((a, b) => a.dayOffset - b.dayOffset);
  if (!isWholeWeek(week)) return { ok: false, firstDayName };

  const training = week.filter((day) => !day.isRest);
  // The training day the order opens on, as a place in the week's training
  // days: the first at or after the weekday of `fromOffset`, wrapping to the
  // week's first.
  const weekday = fromOffset % WEEK_DAY_COUNT;
  const found = training.findIndex((day) => day.dayOffset >= weekday);
  const opening = found < 0 ? 0 : found;

  // The planner names its own days, so "Legs" may come back as "Legs A: Sumo
  // Deadlift & Squat". The closest name wins, and among equally close ones the
  // first from the opening day on, so a day that already opens the order is
  // never moved for another that is no closer.
  let shift = -1;
  let best = Number.POSITIVE_INFINITY;
  for (let step = 0; step < training.length; step += 1) {
    const index = (opening + step) % training.length;
    const closeness = nameCloseness((training[index] as PlanDraftDay).name, name);
    if (closeness !== null && closeness < best) {
      best = closeness;
      shift = index;
    }
  }
  if (shift < 0) return { ok: false, firstDayName };
  if (shift === opening) return { ok: true, days };

  const rotated = week.map((day) => {
    if (day.isRest) return day;
    const place = training.findIndex(
      (candidate) => candidate.dayOffset === day.dayOffset,
    );
    const turn = (place - opening + training.length) % training.length;
    const content = training[(shift + turn) % training.length] as PlanDraftDay;
    return { ...content, dayOffset: day.dayOffset };
  });
  return { ok: true, days: layWeekOntoCycle(rotated, days.length) };
}
