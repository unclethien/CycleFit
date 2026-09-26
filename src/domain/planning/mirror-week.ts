import { CYCLE_DAY_COUNT, WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";

import type {
  PlanDraftDay,
  PlanDraftPayload,
  PreviousCyclePromptData,
} from "./contract";
import { GATED_TARGETS, type PreviousCycleDay } from "./validate-next-cycle";

/**
 * One idea, written here and read here: offset `k` and offset `k + 7` are the
 * same session.
 *
 * A cycle is a week worth doing twice. The planner is asked for that week and
 * `mirrorWeek` writes the second one, so the draft, the gates, the diff, the
 * editor and the logger all keep seeing the fourteen days they have always
 * seen. `isSymmetricFortnight` asks the same question of a finished cycle,
 * which is how the app can tell the user that the weeks it is adapting from
 * were not a repeat of each other.
 *
 * `foldFortnight` is that idea backwards, and it exists because a planner asked
 * for one week has to be shown one week. The fortnight it adapts from is
 * rotated onto the new start, so a session somebody trained in only one of its
 * two weeks can sit on offsets 7 to 13; folded onto its own weekday it is in
 * front of the planner instead of behind a sentence asking it to look there.
 * The fold is code rather than an instruction because a model that skips it
 * answers a week with nothing in it, and nothing downstream would notice. Only
 * the prompt reads the folded week: the gates, the load carry and the diff go
 * on reading the true rotated fortnight.
 *
 * All three are pure and total: no ids are minted, no clock is read, nothing is
 * written. Offset `k + 7` falls on the same weekday as offset `k`, so neither
 * a mirrored nor a folded session can land on a weekday the user never
 * offered.
 */

/** The character a week's group id may not contain, so the suffix stays unique. */
export const WEEK_TWO_GROUP_MARKER = "~";

/** What the second week's copy of a group is keyed under. */
export const WEEK_TWO_GROUP_SUFFIX = `${WEEK_TWO_GROUP_MARKER}2`;

/**
 * The seven days again, seven offsets later.
 *
 * Everything is copied verbatim — name, rest flag, exercises, targets,
 * `plannedSets`, `sourceType`, `allowedActionId`, explanations — except the
 * group ids, which have to differ because a draft's ids are unique across all
 * fourteen days. Each day re-keys its own groups and re-points its own members,
 * so a group id repeated on two days of the week is still repaired per day.
 */
export function mirrorDays(days: readonly PlanDraftDay[]): PlanDraftDay[] {
  return [
    ...days,
    ...days.map((day) => repeatedDay(day, day.dayOffset + WEEK_DAY_COUNT, 1)),
  ];
}

/**
 * The model's week, as the cycle every caller below the gateway reads: the
 * fortnight, or a first cycle's `dayCount` dates laid out by weekday.
 *
 * A week that is not a whole week cannot be laid out and is mirrored as it
 * came, so the shape gate names the model's own mistake.
 */
export function mirrorWeek(
  week: PlanDraftPayload,
  dayCount: number = CYCLE_DAY_COUNT,
): PlanDraftPayload {
  if (dayCount !== CYCLE_DAY_COUNT && isWholeWeek(week.days)) {
    return { ...week, days: layWeekOntoCycle(week.days, dayCount) };
  }
  return { ...week, days: mirrorDays(week.days) };
}

/**
 * Whether `days` is one whole week: exactly the offsets 0 to 6, once each.
 *
 * `layWeekOntoCycle` needs one, and a model's answer is not always one. Such an
 * answer is left mirrored as it came, so the shape gate names the model's own
 * mistake rather than a hole the layout made.
 */
export function isWholeWeek(days: readonly PlanDraftDay[]): boolean {
  const offsets = new Set(days.map((day) => day.dayOffset));
  return (
    days.length === WEEK_DAY_COUNT &&
    offsets.size === WEEK_DAY_COUNT &&
    days.every((day) => day.dayOffset >= 0 && day.dayOffset < WEEK_DAY_COUNT)
  );
}

/**
 * The planned week laid onto a cycle of `dayCount` days, by weekday.
 *
 * The same idea as the mirror, for a cycle that is not two whole weeks: each
 * date of the cycle carries the week's day for its own weekday. `shift` is how
 * many weekdays the cycle's start sits ahead of the week's first day — zero
 * when the week was written from the cycle's own start, which is what both
 * first-cycle writers do — so offset `j` reads the week's day `(j + shift) % 7`.
 *
 * A weekday met for the n-th time is the n-th copy of that day, and every copy
 * after the first re-keys its groups (`~2`, `~3`) so a draft's group ids stay
 * unique across the whole cycle. With `dayCount` fourteen and no shift this is
 * exactly `mirrorDays`.
 *
 * `days` must be a whole week (`isWholeWeek`); callers check.
 */
export function layWeekOntoCycle(
  days: readonly PlanDraftDay[],
  dayCount: number,
  shift = 0,
): PlanDraftDay[] {
  const byOffset = new Map(days.map((day) => [day.dayOffset, day]));

  return Array.from({ length: dayCount }, (_unused, dayOffset) => {
    const source = byOffset.get((dayOffset + shift) % WEEK_DAY_COUNT);
    if (source === undefined) {
      throw new Error("layWeekOntoCycle needs a whole week");
    }
    return repeatedDay(source, dayOffset, Math.floor(dayOffset / WEEK_DAY_COUNT));
  });
}

/**
 * A copy of a week's day on `dayOffset`. The first time a weekday appears
 * (`copy` 0) it keeps its group ids; every later copy suffixes them with its
 * own number so they never collide with an earlier copy's.
 */
function repeatedDay(day: PlanDraftDay, dayOffset: number, copy: number): PlanDraftDay {
  if (copy === 0) return { ...day, dayOffset };

  const suffix =
    copy === 1 ? WEEK_TWO_GROUP_SUFFIX : `${WEEK_TWO_GROUP_MARKER}${String(copy + 1)}`;
  const groups = day.groups?.map((group) => ({
    ...group,
    id: `${group.id}${suffix}`,
  }));

  const mirrored = new Set((day.groups ?? []).map((group) => group.id));

  return {
    ...day,
    ...(groups === undefined ? {} : { groups }),
    dayOffset,
    exercises: day.exercises.map((exercise) => ({
      ...exercise,
      // A `groupId` naming no group on this day is left alone rather than
      // invented into one: it is already a plan the group gate refuses, and
      // renaming it would hide which row is wrong.
      ...(exercise.groupId != null && mirrored.has(exercise.groupId)
        ? { groupId: `${exercise.groupId}${suffix}` }
        : {}),
    })),
  };
}

/** One day of the reviewed cycle, as the planner is shown it. */
type PromptDay = PreviousCyclePromptData["days"][number];

/** What a folded day is called when neither week planned anything on it. */
const REST_DAY_NAME = "Rest";

/**
 * The rotated fortnight as the one week the planner is asked to write.
 *
 * Offsets `k` and `k + 7` are the same weekday, so they merge: the day rests
 * only if both rested, it is named after whichever of them trained, and it
 * carries the earlier day's rows followed by every row the later day added.
 * The lower offset wins a repeated exercise, which is the order
 * `previousExerciseFor` and the load carry already settle it in, so the targets
 * the planner is shown are the targets the gates will hold it to.
 *
 * Always seven days, even where the fortnight was short of one: a missing day
 * reads as rest with nothing on it, and a week with a hole in it would be a
 * week the planner has to guess about.
 */
export function foldFortnight(days: readonly PromptDay[]): PromptDay[] {
  const byOffset = new Map(days.map((day) => [day.dayOffset, day]));

  return Array.from({ length: WEEK_DAY_COUNT }, (_unused, dayOffset) =>
    foldedDay(
      dayOffset,
      byOffset.get(dayOffset),
      byOffset.get(dayOffset + WEEK_DAY_COUNT),
    ),
  );
}

function foldedDay(
  dayOffset: number,
  first: PromptDay | undefined,
  second: PromptDay | undefined,
): PromptDay {
  const carried = first?.exercises ?? [];
  const known = new Set(carried.map((exercise) => exercise.exerciseId));
  const added = (second?.exercises ?? []).filter(
    (exercise) => !known.has(exercise.exerciseId),
  );

  const groups = [...(first?.groups ?? [])];
  const groupIds = new Set(groups.map((group) => group.id));
  const survived = new Set(added);

  for (const group of second?.groups ?? []) {
    // A pairing only survives whole. Where one of its exercises is already on
    // this day, the rows that joined it would be a group missing a member,
    // which is added volume rather than the pairing the user trained.
    const members = (second?.exercises ?? []).filter(
      (exercise) => exercise.groupId === group.id,
    );
    const whole = members.length > 0 && members.every((row) => survived.has(row));

    if (whole && !groupIds.has(group.id)) {
      groups.push(group);
      groupIds.add(group.id);
    }
  }

  return {
    dayOffset,
    name: foldedName(first, second),
    isRest: (first?.isRest ?? true) && (second?.isRest ?? true),
    groups,
    // A row whose pairing did not survive keeps its work and loses its group,
    // for the reason the prompt builder nulls a dangling id: a plan that cites
    // a group the day does not carry fails the group gate.
    exercises: [...carried, ...added].map((exercise) =>
      exercise.groupId !== null && !groupIds.has(exercise.groupId)
        ? { ...exercise, groupId: null }
        : exercise,
    ),
  };
}

/** Whichever of the two days trained gets to name the folded one. */
function foldedName(
  first: PromptDay | undefined,
  second: PromptDay | undefined,
): string {
  if (first !== undefined && !first.isRest) return first.name;
  if (second !== undefined && !second.isRest) return second.name;
  return first?.name ?? second?.name ?? REST_DAY_NAME;
}

/**
 * Whether a finished fortnight's two weeks are the same week twice.
 *
 * Asked of the cycle the next one is adapted from, and only to choose the words
 * the user reads: a plan the gates refuse after an asymmetric fortnight is
 * named as such instead of being reported as the model's mistake. It never
 * decides whether the model is called.
 *
 * The comparison is the one the gates would make — the rest flag, which
 * exercises the day carries, and the four targets an action may move — because
 * those are the fields a mirrored row is held to. Order within a day is not
 * part of it: the same work in a different order is the same week.
 */
export function isSymmetricFortnight(days: readonly PreviousCycleDay[]): boolean {
  const byOffset = new Map(days.map((day) => [day.dayOffset, day]));

  for (let dayOffset = 0; dayOffset < WEEK_DAY_COUNT; dayOffset += 1) {
    const first = byOffset.get(dayOffset);
    const second = byOffset.get(dayOffset + WEEK_DAY_COUNT);

    // A fortnight missing one of the two days has nothing to compare, which is
    // not a repeat of anything.
    if (first === undefined || second === undefined) return false;
    if (first.isRest !== second.isRest) return false;
    if (!sameExercises(first, second)) return false;
  }

  return true;
}

function sameExercises(first: PreviousCycleDay, second: PreviousCycleDay): boolean {
  const earlier = rowKeys(first);
  const later = rowKeys(second);

  return (
    earlier.length === later.length &&
    earlier.every((key, index) => key === later[index])
  );
}

/**
 * Each row as one comparable string, sorted.
 *
 * Sorted rather than matched by id so a day that plans the same exercise twice
 * is compared row for row: two entries collapsed into one lookup would call a
 * day carrying A twice the same as a day carrying A and B.
 */
function rowKeys(day: PreviousCycleDay): string[] {
  return day.exercises
    .map((exercise) =>
      JSON.stringify([
        exercise.exerciseId,
        ...GATED_TARGETS.map((field) => exercise[field]),
      ]),
    )
    .sort();
}
