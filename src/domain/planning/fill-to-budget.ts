import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlannerProfile,
} from "./contract";
import { CARDIO_BLOCK_MINUTES, cardioReserveMinutes } from "./day-kind";
import { estimateDayMinutes } from "./estimate-duration";
import {
  isFussyLift,
  isLateralRaise,
  isShoulderPress,
  isShrug,
} from "./exercise-name-traits";
import {
  type CandidateLookup,
  classifyDay,
  type DayKind,
  groupsOf,
  type MuscleGroup,
  REQUIRED_GROUPS,
  unitToDrop,
} from "./muscle-coverage";
import { bucketFor, bucketForSlug } from "./pattern-slugs";
import { planExercise } from "./prescribe-exercise";

/**
 * Brings a short training day up to the time the user said they have.
 *
 * Gate 9 is a ceiling, and the planners only ever trimmed toward it, so a
 * 90-minute session came back as 55 to 65 minutes of work and the user filled
 * the rest themselves. A day now aims for a band — 80% to 90% of the budget,
 * which leaves the other tenth for the session to run long — and this is what
 * holds the floor: it runs after a model or the
 * template has written the day and before the gates judge it, so a short draft
 * is topped up rather than thrown away.
 *
 * It only ever adds, and only in ways the gates already accept: one more set
 * on a row, one more round on a superset or circuit (every member at once, so
 * sets still equal rounds), and a few more accessories from the same pool the
 * day was drawn from. It fills the way a trainer would: every row up to four
 * sets first, then more exercises, and only then a fifth set. The estimator is
 * the only ruler, the same one gate 9 uses, so nothing filled here can be
 * refused there for running long.
 *
 * A day it cannot bring into the band is left as it is with a warning. A
 * shortfall is the honest answer when the pool is thin; a gate error would
 * throw away a plan that is merely short.
 */

/** The share of the budget a training day aims for at the least. */
export const BUDGET_FLOOR_SHARE = 0.8;

/**
 * The share a fill stops at. Gate 9 refuses a day over the whole budget, but a
 * real session runs a little over its estimate, so a day planned to the minute
 * is a day that overruns.
 */
export const BUDGET_CEILING_SHARE = 0.9;

/** Sets a row or rounds a group grows to before the day gets another exercise. */
export const TRAINER_SETS = 4;

/** Sets a row or rounds a group may grow to. Past five, more of the same is not a better day. */
export const MAX_FILLED_SETS = 5;

/**
 * Accessories a short day may gain. A two-hour session on short rests is
 * eleven or more exercises, and three extra could not reach the band; past
 * five, the day is a different day.
 */
export const MAX_ADDED_ACCESSORIES = 5;

/**
 * The bottom of the band, in whole minutes: 72 for a 90-minute budget.
 *
 * The band is a share of the whole session. `reserveMinutes` is the part of it
 * the lifting does not use — the cardio block — taken off the band's ends so a
 * day with cardio lands in the same share of the session as one without.
 */
export function budgetFloorMinutes(
  maxWorkoutMinutes: number,
  reserveMinutes = 0,
): number {
  return Math.ceil(Math.ceil(maxWorkoutMinutes * BUDGET_FLOOR_SHARE) - reserveMinutes);
}

/** The top of the band, in whole minutes: 81 for a 90-minute budget. */
export function budgetCeilingMinutes(
  maxWorkoutMinutes: number,
  reserveMinutes = 0,
): number {
  return Math.max(
    budgetFloorMinutes(maxWorkoutMinutes, reserveMinutes),
    Math.floor(Math.floor(maxWorkoutMinutes * BUDGET_CEILING_SHARE) - reserveMinutes),
  );
}

/**
 * A day's rows and groups as the estimator reads them, with each row's
 * laterality and movement-pattern role.
 */
export function timedDay(
  day: Pick<PlanDraftDay, "exercises" | "groups">,
  pool: readonly PlanCandidate[],
) {
  return {
    exercises: day.exercises.map((exercise) => {
      const candidate = pool.find(
        (candidate) => candidate.exerciseId === exercise.exerciseId,
      );
      return {
        ...exercise,
        laterality: candidate?.laterality,
        patternBucket: bucketForSlug(candidate?.patternSlug),
      };
    }),
    groups: day.groups,
  };
}

function minutesOf(day: PlanDraftDay, pool: readonly PlanCandidate[]): number {
  return estimateDayMinutes(timedDay(day, pool));
}

/**
 * One more set on a row; a planned-set sequence repeats its last working set,
 * so a sequence that happens to end on a warm-up does not grow another one.
 */
function withExtraSet(exercise: PlanDraftExercise): PlanDraftExercise {
  const items = exercise.plannedSets?.items ?? [];
  const last = items.findLast((item) => item.role === "working") ?? items.at(-1);

  return {
    ...exercise,
    sets: exercise.sets + 1,
    ...(exercise.plannedSets && last
      ? {
          plannedSets: {
            ...exercise.plannedSets,
            items: [...items, { ...last, setNumber: items.length + 1 }],
          },
        }
      : {}),
  };
}

/**
 * What can grow, in the day's order: each ungrouped row on its own, and each
 * group as one unit. Day order is priority order — the main lifts open the day,
 * so they take the first extra set, and the cardio block trims from the end.
 */
export function growthUnits(
  day: PlanDraftDay,
): { groupId: string | null; index: number }[] {
  const groupIds = new Set((day.groups ?? []).map((group) => group.id));
  const seen = new Set<string>();
  const units: { groupId: string | null; index: number }[] = [];

  day.exercises.forEach((exercise, index) => {
    const groupId = exercise.groupId ?? null;
    if (groupId === null || !groupIds.has(groupId)) {
      units.push({ groupId: null, index });
    } else if (!seen.has(groupId)) {
      seen.add(groupId);
      units.push({ groupId, index });
    }
  });

  return units;
}

/** A lookup of the pool's candidates by exercise id. */
export function poolLookup(pool: readonly PlanCandidate[]): CandidateLookup {
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
  return (exerciseId) => byId.get(exerciseId);
}

/** The day without one unit, and without a group left empty by it. */
export function withoutUnit(
  day: PlanDraftDay,
  unit: { groupId: string | null; index: number },
): PlanDraftDay {
  if (unit.groupId === null) {
    return {
      ...day,
      exercises: day.exercises.filter((_, index) => index !== unit.index),
    };
  }

  return {
    ...day,
    groups: day.groups?.filter((group) => group.id !== unit.groupId),
    exercises: day.exercises.filter((row) => row.groupId !== unit.groupId),
  };
}

/** The day with one more set or round on a unit, or null when it is already at `cap`. */
function grow(
  day: PlanDraftDay,
  unit: { groupId: string | null; index: number },
  cap: number,
): PlanDraftDay | null {
  if (unit.groupId === null) {
    const exercise = day.exercises[unit.index] as PlanDraftExercise;
    if (exercise.sets >= cap) return null;

    return {
      ...day,
      exercises: day.exercises.map((row, index) =>
        index === unit.index ? withExtraSet(row) : row,
      ),
    };
  }

  const group = day.groups?.find((candidate) => candidate.id === unit.groupId);
  if (!group || group.rounds >= cap) return null;

  return {
    ...day,
    groups: day.groups?.map((candidate) =>
      candidate.id === group.id
        ? { ...candidate, rounds: candidate.rounds + 1 }
        : candidate,
    ),
    exercises: day.exercises.map((row) =>
      row.groupId === group.id ? withExtraSet(row) : row,
    ),
  };
}

/**
 * Adds sets and rounds one at a time, a pass over the day at a time, until the
 * day reaches the floor or nothing more fits under the top of the band.
 *
 * A pass gives every unit one more before any gets a second, so the extra time
 * spreads across the day instead of piling five sets onto the opening lift.
 */
function addSets(
  day: PlanDraftDay,
  ceiling: number,
  floor: number,
  pool: readonly PlanCandidate[],
  cap: number,
): PlanDraftDay {
  let current = day;
  let minutes = minutesOf(current, pool);
  let grew = true;

  while (minutes < floor && grew) {
    grew = false;

    for (const unit of growthUnits(current)) {
      const next = grow(current, unit, cap);
      if (next === null) continue;

      const nextMinutes = minutesOf(next, pool);
      if (nextMinutes > ceiling) continue;

      current = next;
      minutes = nextMinutes;
      grew = true;
      if (minutes >= floor) break;
    }
  }

  return current;
}

/**
 * The buckets a day's own lifts come from, most-used first, earliest first on
 * a tie: a push day leans on push, a full-body day on squat, press, hinge and
 * row in the order it trains them.
 */
function bucketsOf(day: PlanDraftDay, pool: readonly PlanCandidate[]): string[] {
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
  const counts = new Map<string, number>();

  for (const exercise of day.exercises.filter((row) => ungrouped(day, row))) {
    const candidate = byId.get(exercise.exerciseId);
    if (!candidate) continue;
    const bucket = bucketFor(candidate.patternSlug);
    if (bucket === "other") continue;
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }

  return [...counts.entries()].sort(([, a], [, b]) => b - a).map(([bucket]) => bucket);
}

function ungrouped(day: PlanDraftDay, exercise: PlanDraftExercise): boolean {
  return (
    exercise.groupId == null ||
    !(day.groups ?? []).some((group) => group.id === exercise.groupId)
  );
}

/** Where an accessory goes: after the last ungrouped row, ahead of the superset and the circuit. */
function withAccessory(day: PlanDraftDay, planned: PlanDraftExercise): PlanDraftDay {
  const firstGrouped = day.exercises.findIndex((exercise) => !ungrouped(day, exercise));
  const at = firstGrouped === -1 ? day.exercises.length : firstGrouped;
  return {
    ...day,
    exercises: [
      ...day.exercises.slice(0, at),
      { ...planned, groupId: null },
      ...day.exercises.slice(at),
    ],
  };
}

/**
 * The groups an extra accessory on a push, pull or leg day may add to. A leg
 * day adds legs only: its abs work is the closing circuit, and a day of more
 * core is not a better leg day.
 */
const FILL_GROUPS: Readonly<Record<DayKind, readonly MuscleGroup[]>> = {
  push: REQUIRED_GROUPS.push,
  pull: REQUIRED_GROUPS.pull,
  legs: ["legs"],
};

/**
 * Whether a candidate is the kind of lift a day adds for a group. The shoulder
 * pattern holds pull-aparts and battle-rope claps next to the lateral raises,
 * and a day does not grow by one of those.
 */
function fitsGroup(candidate: PlanCandidate, group: MuscleGroup): boolean {
  if (!groupsOf(candidate).has(group)) return false;
  if (group === "shoulders") {
    return isShoulderPress(candidate.name) || isLateralRaise(candidate.name);
  }
  if (group === "traps") return isShrug(candidate.name);
  return true;
}

/**
 * One more accessory for the muscle group a push, pull or leg day trains the
 * least, so extra time goes to the group with the fewest lifts rather than to
 * whichever bucket the day leans on. A plain lift is chosen before a fussy one.
 */
function addAccessoryForGroup(
  day: PlanDraftDay,
  kind: DayKind,
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
): PlanDraftDay | null {
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
  const used = new Set(day.exercises.map((exercise) => exercise.exerciseId));
  const lifts = day.exercises.flatMap((exercise) => {
    const candidate = byId.get(exercise.exerciseId);
    return candidate && candidate.modality !== "cardio" ? [candidate] : [];
  });

  const counts = (group: MuscleGroup) =>
    lifts.filter((candidate) => groupsOf(candidate).has(group)).length;
  const order = [...FILL_GROUPS[kind]].sort((a, b) => counts(a) - counts(b));

  for (const group of order) {
    const options = pool
      .filter(
        (candidate) =>
          candidate.modality !== "cardio" &&
          !used.has(candidate.exerciseId) &&
          fitsGroup(candidate, group),
      )
      .sort((a, b) => Number(isFussyLift(a.name)) - Number(isFussyLift(b.name)));

    for (const candidate of options) {
      const planned = planExercise(candidate, profile, "accessory");
      if (planned) return withAccessory(day, planned);
    }
  }

  return null;
}

/**
 * One more accessory. A push, pull or leg day gains one for its least-trained
 * muscle group; any other day gains one from a bucket it already trains. `kind`
 * is what the day was before the fill began: an added knee lift must not turn a
 * mixed day into a leg day halfway through.
 *
 * `turn` rotates through the day's buckets, so a full-body day gains a squat,
 * then a press, then a hinge, rather than three squats. Cardio is never added:
 * it is placed as its own block, not drawn as a lift.
 */
function addAccessory(
  day: PlanDraftDay,
  kind: DayKind | null,
  buckets: readonly string[],
  turn: number,
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
): PlanDraftDay | null {
  if (kind) return addAccessoryForGroup(day, kind, profile, pool);

  const used = new Set(day.exercises.map((exercise) => exercise.exerciseId));

  for (let step = 0; step < buckets.length; step += 1) {
    const bucket = buckets[(turn + step) % buckets.length];

    for (const candidate of pool) {
      if (candidate.modality === "cardio") continue;
      if (used.has(candidate.exerciseId)) continue;
      if (bucketFor(candidate.patternSlug) !== bucket) continue;

      const planned = planExercise(candidate, profile, "accessory");
      if (planned) return withAccessory(day, planned);
    }
  }

  return null;
}

/**
 * The day brought as close to the band as the pool allows, never past the top
 * of it. `budget` is the whole session; with cardio on, the lifting's band is
 * the session's band less the cardio block. A rest day, an empty day, or one
 * already in the band is returned as it came.
 */
export function fillDayToBudget(
  day: PlanDraftDay,
  budget: number,
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
): PlanDraftDay {
  if (day.isRest || day.exercises.length === 0) return day;

  const reserve = cardioReserveMinutes(profile);
  const floor = budgetFloorMinutes(budget, reserve);
  const ceiling = budgetCeilingMinutes(budget, reserve);
  if (minutesOf(day, pool) >= floor) return day;

  let current = addSets(day, ceiling, floor, pool, TRAINER_SETS);
  const buckets = bucketsOf(day, pool);
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
  const kind = classifyDay(
    day.exercises,
    (exerciseId) => byId.get(exerciseId),
    day.name,
  );

  for (
    let turn = 0;
    turn < MAX_ADDED_ACCESSORIES && minutesOf(current, pool) < floor;
    turn += 1
  ) {
    const widened = addAccessory(current, kind, buckets, turn, profile, pool);
    if (widened === null || minutesOf(widened, pool) > ceiling) break;
    current = addSets(widened, ceiling, floor, pool, TRAINER_SETS);
  }

  return addSets(current, ceiling, floor, pool, MAX_FILLED_SETS);
}

const SHORTFALL =
  / plans about \d+ of (?:your|the) \d+ minutes(?: left for lifting)?; add an exercise of your own to use the rest\.$/;

/** Whether a warning is one `shortfallWarning` wrote, so a re-fill can replace it. */
export function isShortfallWarning(warning: string): boolean {
  return SHORTFALL.test(warning);
}

/**
 * What a day that is still short says to the user, or null when it is in the
 * band. A `reserveMinutes` above zero names the budget as what the cardio
 * leaves, so a user with a 90-minute session is not told their day has 60.
 *
 * It does not say why: a thin pool and the caps on sets and added exercises
 * stop a fill alike, and either way the answer is the user's own exercise.
 */
export function shortfallWarning(
  day: PlanDraftDay,
  budget: number,
  pool: readonly PlanCandidate[],
  reserveMinutes = 0,
): string | null {
  if (day.isRest || day.exercises.length === 0) return null;

  const minutes = minutesOf(day, pool);
  if (minutes >= budgetFloorMinutes(budget, reserveMinutes)) return null;

  const of =
    reserveMinutes > 0
      ? `the ${String(budget - CARDIO_BLOCK_MINUTES)} minutes left for lifting`
      : `your ${String(budget)} minutes`;
  return `${day.name} plans about ${String(minutes)} of ${of}; add an exercise of your own to use the rest.`;
}

/**
 * Every training day filled to the band, with a warning for each one still
 * short. The band is the session's, less the cardio block's estimated cost when
 * cardio is on, so the whole day with its cardio lands in the same share of the
 * session.
 *
 * The days are expected without the cardio block: it is placed after the
 * fill, into the time the band left for it.
 *
 * Warnings are deduplicated by their words, so a week repeated across the
 * cycle says each short day once.
 */
export function fillDaysToBudget(
  days: readonly PlanDraftDay[],
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
): { days: PlanDraftDay[]; warnings: string[] } {
  const warnings = new Set<string>();
  const budget = profile.maxWorkoutMinutes;
  const reserve = cardioReserveMinutes(profile);

  const filled = days.map((day) => {
    const result = fillDayToBudget(day, budget, profile, pool);
    const warning = shortfallWarning(result, budget, pool, reserve);
    if (warning) warnings.add(warning);
    return result;
  });

  return { days: filled, warnings: [...warnings] };
}

/**
 * A day brought under the whole session by losing lifting, a row or a group at
 * a time: an extra for a muscle group another unit covers first, then the last
 * unit, as `unitToDrop` orders them. Cardio stays: it is what the user asked
 * to finish on, and a day is never trimmed below one lifting unit, so a session
 * too short for even that is left for the gates to refuse.
 */
export function trimDayToBudget(
  day: PlanDraftDay,
  budget: number,
  pool: readonly PlanCandidate[],
): PlanDraftDay {
  if (day.isRest) return day;

  const cardioIds = new Set(
    pool
      .filter((candidate) => candidate.modality === "cardio")
      .map((candidate) => candidate.exerciseId),
  );

  const lookup = poolLookup(pool);
  const kind = classifyDay(day.exercises, lookup, day.name);

  let current = day;
  while (minutesOf(current, pool) > budget) {
    const lifting = growthUnits(current).filter(
      (unit) => !cardioIds.has(current.exercises[unit.index]?.exerciseId ?? ""),
    );
    // A day that was mixed may become plainly one kind as it loses rows.
    const next = unitToDrop(
      current,
      lifting,
      kind ?? classifyDay(current.exercises, lookup, day.name),
      lookup,
    );
    if (lifting.length <= 1 || !next) break;
    current = withoutUnit(current, next);
  }
  return current;
}

/**
 * Every training day trimmed to the session, with a warning for each one that
 * lost something.
 *
 * For a plan carried over from earlier days rather than written for this
 * estimator: the review's actions fix each row's sets, so the one way left to
 * fit a day that now estimates long is to end it sooner. The estimate it is
 * held to is the one gate 9 refuses on, so a trimmed day is a day the gates
 * accept. Warnings are deduplicated by their words, like the fill's.
 */
export function trimDaysToBudget(
  days: readonly PlanDraftDay[],
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
): { days: PlanDraftDay[]; warnings: string[] } {
  const warnings = new Set<string>();

  const trimmed = days.map((day) => {
    const result = trimDayToBudget(day, profile.maxWorkoutMinutes, pool);
    const dropped = day.exercises.length - result.exercises.length;
    if (dropped > 0) {
      const what = dropped === 1 ? "exercise" : `${String(dropped)} exercises`;
      warnings.add(
        `${day.name} drops its last ${what} to fit your ${String(profile.maxWorkoutMinutes)} minutes.`,
      );
    }
    return result;
  });

  return { days: trimmed, warnings: [...warnings] };
}
