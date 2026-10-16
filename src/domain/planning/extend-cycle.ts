import {
  cycleEndDate,
  STORED_CYCLE_MAX_DAYS,
  WEEK_DAY_COUNT,
  type CyclePlan,
  type CyclePlanDay,
} from "@/lib/cycles/plan-input";

import {
  revalidateStoredCycle,
  type GateContext,
  type GateError,
} from "./validate-first-cycle";

/**
 * Adding whole weeks to the end of a plan that is already running.
 *
 * One idea, the mirror's again: offset `k + 7` is the same session as offset
 * `k`. Every day added copies the day a week before it, so the weekday it falls
 * on is the weekday it already trained, and a second added week copies the first.
 *
 * Whole weeks only, and that is what keeps the plan honest. Plan weeks are
 * counted back from the last day (`planWeeks`), so an extension of any other
 * length would regroup the weeks the lifter has already trained and the weekly
 * frequency gate would judge them again. Seven or fourteen days leave the
 * lead-in and every existing week exactly where they are, and the next plan
 * starts on the weekday it would have started on.
 *
 * Pure and total: ids are minted by the caller's `newId`, no clock is read, and
 * nothing is written.
 */

/** How many weeks one extension may add. */
export const EXTEND_WEEKS = [1, 2] as const;
export type ExtendWeeks = (typeof EXTEND_WEEKS)[number];

export type ExtendContext = {
  /** The plan as stored: its own start date and every day it has. */
  plan: Pick<CyclePlan, "startsOn" | "goal" | "days">;
  /** The owner's local date. A plan whose last day is behind it has run out. */
  today: string;
  /**
   * Everything the gates read about the user. Absent where only the copy is in
   * question; the service always passes it, so a change of schedule, equipment
   * or session length since the plan was written is refused rather than copied.
   */
  gates?: Omit<GateContext, "startsOn" | "dayCount">;
  /** Mints the ids the copied groups and exercises are stored under. */
  newId: () => string;
};

export type ExtendPreview =
  | {
      ok: true;
      weeks: ExtendWeeks;
      /** Only the days this adds, on the offsets after the last one. */
      days: CyclePlanDay[];
      /** The plan's last day once they are added, matching `training_cycles.ends_on`. */
      endsOn: string;
      /** How many days the plan then runs. */
      dayCount: number;
    }
  | { ok: false; reason: "too_long" | "ended" | "schedule_changed" };

/** The day count an extension would reach. */
function extendedDayCount(dayCount: number, weeks: ExtendWeeks): number {
  return dayCount + weeks * WEEK_DAY_COUNT;
}

export function previewExtend(
  context: ExtendContext,
  weeks: ExtendWeeks,
): ExtendPreview {
  const { plan, today, newId } = context;
  const dayCount = plan.days.length;
  const currentEndsOn = cycleEndDate(plan.startsOn, dayCount);
  if (today > currentEndsOn) return { ok: false, reason: "ended" };

  const total = extendedDayCount(dayCount, weeks);
  if (total > STORED_CYCLE_MAX_DAYS) return { ok: false, reason: "too_long" };

  // Offset `o` reads offset `o - 7`, which for a second week is a day this
  // call has just written, so the copy of a copy is the same session again.
  const byOffset = new Map(plan.days.map((day) => [day.dayOffset, day]));
  const added: CyclePlanDay[] = [];
  for (let dayOffset = dayCount; dayOffset < total; dayOffset += 1) {
    const source = byOffset.get(dayOffset - WEEK_DAY_COUNT);
    // A stored plan has a day for every offset, so a hole means the caller
    // handed over something that is not one.
    if (source === undefined) throw new Error("previewExtend needs a gapless plan");
    const copy = copiedDay(source, dayOffset, newId);
    byOffset.set(dayOffset, copy);
    added.push(copy);
  }

  if (context.gates !== undefined) {
    const extended = { ...plan, days: [...plan.days, ...added] };
    if (introducedIssues(plan, extended, context.gates).length > 0)
      return { ok: false, reason: "schedule_changed" };
  }

  return {
    ok: true,
    weeks,
    days: added,
    endsOn: cycleEndDate(plan.startsOn, total),
    dayCount: total,
  };
}

/**
 * A day a week later: the same name, rest flag, exercises, sets, reps and notes.
 *
 * What is not copied is what only the lifter's training can state. A target load
 * is left empty, with no owner, so seeding gives each exercise the weight the
 * logger would show for it on the day, and whether the day was trained or
 * skipped is not a property of the plan at all, so a skipped day copies its
 * planned workout.
 *
 * Groups are given ids of their own, because a group id is unique across the
 * whole cycle and a pairing repeated a week later is a second pairing. Each
 * copied exercise points at its own copy of its group.
 */
function copiedDay(
  source: CyclePlanDay,
  dayOffset: number,
  newId: () => string,
): CyclePlanDay {
  const groupIds = new Map(source.groups.map((group) => [group.id, newId()]));
  return {
    dayOffset,
    name: source.name,
    isRest: source.isRest,
    estimatedMinutes: source.estimatedMinutes,
    ...(source.notes === undefined ? {} : { notes: source.notes }),
    groups: source.groups.map((group) => ({ ...group, id: groupIds.get(group.id)! })),
    exercises: source.exercises.map((exercise) => ({
      ...exercise,
      id: newId(),
      // A `groupId` naming no group on this day is left to the group check on
      // the stored plan rather than invented into one.
      groupId:
        exercise.groupId === null
          ? null
          : (groupIds.get(exercise.groupId) ?? exercise.groupId),
      targetLoadKg: null,
      targetLoadSource: null,
    })),
  };
}

/**
 * The gate problems the longer plan has that the plan as it stands does not.
 *
 * A fact about the days already lived is not the extension's to refuse over:
 * the plan was approved as it was, and nothing added can fix it. A problem the
 * copy would repeat is another matter, and so is a week that no longer fits the
 * schedule. Both read as a path, a gate and a sentence that the plan did not
 * have before, because the paths of the days it already had do not move.
 *
 * An edit that adds or removes an exercise does move the paths of the rows
 * after it, so there `identity: "exercise"` names a problem by its gate, its
 * sentence and the exercise it is about, and counts how many of each there are:
 * a row that slid one place is the same problem, a second copy of it is not.
 */
export function introducedIssues(
  current: Pick<CyclePlan, "startsOn" | "goal" | "days">,
  extended: Pick<CyclePlan, "startsOn" | "goal" | "days">,
  gates: NonNullable<ExtendContext["gates"]>,
  identity: "path" | "exercise" = "path",
): GateError[] {
  if (identity === "path") {
    const known = new Set(revalidateStoredCycle(current, gates).map(pathKey));
    return revalidateStoredCycle(extended, gates).filter(
      (issue) => !known.has(pathKey(issue)),
    );
  }
  const known = new Map<string, number>();
  for (const issue of revalidateStoredCycle(current, gates)) {
    const key = exerciseKey(current, issue);
    known.set(key, (known.get(key) ?? 0) + 1);
  }
  return revalidateStoredCycle(extended, gates).filter((issue) => {
    const key = exerciseKey(extended, issue);
    const left = known.get(key) ?? 0;
    known.set(key, left - 1);
    return left <= 0;
  });
}

const pathKey = (issue: GateError): string =>
  `${String(issue.gate)}|${issue.path}|${issue.message}`;

const exerciseKey = (plan: Pick<CyclePlan, "days">, issue: GateError): string => {
  const row = /^days\[(\d+)\]\.exercises\[(\d+)\]/.exec(issue.path);
  const exerciseId = row
    ? plan.days[Number(row[1])]?.exercises[Number(row[2])]?.exerciseId
    : undefined;
  return `${String(issue.gate)}|${exerciseId ?? issue.path}|${issue.message}`;
};
