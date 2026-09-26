import { uuidv7 } from "uuidv7";

import { cycleEndDate, WEEK_DAY_COUNT, type CyclePlanInput } from "./plan-input";

type PlanDay = CyclePlanInput["days"][number];

/** The Sunday-based weekday of the date `dayOffset` days after `startsOn`. */
function weekdayAt(startsOn: string, dayOffset: number): number {
  return new Date(`${cycleEndDate(startsOn, dayOffset + 1)}T00:00:00Z`).getUTCDay();
}

/** A copy of a day under fresh ids, its exercises still pointing at their own groups. */
function freshCopy(day: PlanDay, dayOffset: number, mintId: () => string): PlanDay {
  const groupIds = new Map((day.groups ?? []).map((group) => [group.id, mintId()]));

  return {
    ...day,
    dayOffset,
    groups: (day.groups ?? []).map((group) => ({
      ...group,
      id: groupIds.get(group.id) ?? mintId(),
    })),
    exercises: (day.exercises ?? []).map((exercise) => ({
      ...exercise,
      id: mintId(),
      groupId:
        exercise.groupId == null
          ? exercise.groupId
          : (groupIds.get(exercise.groupId) ?? exercise.groupId),
    })),
  };
}

/**
 * A first-cycle plan's days laid again for a new start date and length.
 *
 * The template is the plan's last full week, which every first cycle ends on,
 * keyed by the weekday each day falls on; every new date takes its weekday's
 * day. The first date a template day lands on keeps its ids and each later one
 * gets fresh ones, because group and planned-exercise ids are row keys and must
 * not repeat across days. The lead-in days before that week are dropped.
 */
export function relayWeekByWeekday(
  days: readonly PlanDay[],
  previousStartsOn: string,
  startsOn: string,
  dayCount: number,
  mintId: () => string = uuidv7,
): PlanDay[] {
  const ordered = [...days].sort((a, b) => a.dayOffset - b.dayOffset);
  const week = ordered.slice(-WEEK_DAY_COUNT);
  const byWeekday = new Map(
    week.map((day) => [weekdayAt(previousStartsOn, day.dayOffset), day]),
  );
  const used = new Set<PlanDay>();

  return Array.from({ length: dayCount }, (_unused, dayOffset) => {
    const source = byWeekday.get(weekdayAt(startsOn, dayOffset));
    if (source === undefined) {
      throw new Error("relayWeekByWeekday needs a whole week");
    }
    if (used.has(source)) return freshCopy(source, dayOffset, mintId);
    used.add(source);
    return { ...source, dayOffset };
  });
}
