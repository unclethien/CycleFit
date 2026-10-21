import {
  loggedWeightKg,
  prescribe,
  type ExerciseFacts,
  type HistorySession,
} from "@/domain/progression/from-cyclefit";
import type { Unit } from "@/domain/progression/policies";
import { REFERENCE_MAX_STRATEGIES } from "@/domain/progression/strategy-map";
import {
  engineTargetsOf,
  performedSessionCount,
  type PlannedRowTargets,
} from "@/domain/progression/starting-load";
import { planWeekOf } from "@/lib/cycles/cycle-length";
import { fromKilograms } from "@/lib/workouts/load-units";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";
import {
  needsManualSetProgression,
  readPlannedSets,
} from "@/domain/workouts/planned-set-prescription";

/**
 * What Kai may set on a future day, and how far, decided without the model.
 *
 * The coach may add an exercise, remove one, or set a row's sets, reps and
 * weight, and every number it writes is held to the limits below. They are
 * printed once in the coach legend, enforced when a proposal is drafted and
 * enforced again under the plan's lock when it is approved, so they live here,
 * in one place, rather than in any of those three.
 *
 * Volume limits judge the change, not the plan: an edit is refused when it
 * pushes a day or a muscle past its limit and adds to what was already there,
 * so a plan that was over a limit before (the user built it) can still be
 * trimmed or have an unrelated row edited.
 *
 * The weight is held to a band around the progression engine's own next target,
 * never around the row's current weight, so repeated edits cannot walk a load
 * away from what the lifter has actually done.
 *
 * Pain holds a row as a whole: when the newest finished session of an exercise
 * flagged it, its sets and reps may stay or go down but not up, as its weight may
 * not, and Kai may not add the exercise to a day.
 *
 * Pure and browser-safe: no Drizzle, no `server-only`.
 */

export const COACH_EDIT_LIMITS = {
  sets: { min: 1, max: 6 },
  reps: { min: 1, max: 30 },
  /** Working sets in one day. */
  setsPerDay: 30,
  /** Working sets for one target muscle in one plan week. */
  setsPerMusclePerWeek: 25,
  /** How far a weight may sit from the engine's target, as a fraction of it. */
  loadBand: 0.2,
} as const;

export type CoachEditRefusal =
  | "sets_range"
  | "reps_range"
  | "reps_not_applicable"
  | "set_sequence"
  | "grouped_row"
  | "empty_day"
  | "day_sets"
  | "weekly_muscle_sets"
  | "load_range"
  | "pain_hold"
  | "pain_volume"
  | "pain_exercise"
  | "load_without_history"
  | "load_not_applicable"
  | "no_change"
  | "minutes";

export type CoachEditRefusalResult = { reason: CoachEditRefusal; message: string };

const refusal = (
  reason: CoachEditRefusal,
  message: string,
): CoachEditRefusalResult => ({
  reason,
  message,
});

const { sets: SETS, reps: REPS } = COACH_EDIT_LIMITS;

/** The exact reasons, in the words a coach can relay. */
export const COACH_EDIT_MESSAGES = {
  sets_range: `An exercise takes ${String(SETS.min)} to ${String(SETS.max)} sets.`,
  reps_range: `Reps run from ${String(REPS.min)} to ${String(REPS.max)}, and the lower number may not be above the higher.`,
  reps_not_applicable:
    "That exercise is timed, so it has no reps to set; only its sets can change.",
  set_sequence:
    "That exercise has individually written sets, so its sets and reps are edited by hand.",
  grouped_row:
    "That exercise is part of a superset or circuit, so its sets stay as they are and it cannot be removed here.",
  empty_day: "A training day keeps at least one exercise.",
  day_sets: `A day holds at most ${String(COACH_EDIT_LIMITS.setsPerDay)} working sets.`,
  load_without_history:
    "There is no logged history for that exercise yet, so its first working weight is the user's to choose.",
  load_not_applicable:
    "That exercise has no weight the app can anchor an edit to, so its weight is set by hand.",
  no_change: "That leaves the exercise exactly as it is.",
  pain_volume:
    "Pain was flagged on that exercise last time, so its sets and reps stay where they are or go down.",
} as const;

// --- one row ----------------------------------------------------------------

/** The row a target edit changes, as the bounds read it. */
export type EditableRow = {
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  /** The row carries an individually written set sequence. */
  hasSetSequence: boolean;
  /** The row belongs to a superset or circuit. */
  grouped: boolean;
  /** The exercise records reps; a held position or an interval does not. */
  repBased: boolean;
  /** The exercise's newest finished session flagged pain (`painFlaggedExerciseIds`). */
  painHold: boolean;
};

/** The values a target edit names; a field it leaves out is left alone. */
export type TargetsChange = {
  sets?: number | undefined;
  repMin?: number | undefined;
  repMax?: number | undefined;
  targetLoad?: number | undefined;
};

/** The working sets a row holds: its written sequence's working sets, else its count. */
export function workingSetsOf(row: {
  sets: number | null;
  plannedSets?: unknown;
}): number {
  const sequence = readPlannedSets(row.plannedSets);
  if (sequence) return sequence.items.filter((item) => item.role === "working").length;
  return row.sets ?? 0;
}

/**
 * Whether pain was flagged on the newest finished session of an exercise, read
 * from its history oldest first. This is the weight anchor's hold; it reads the
 * sessions the anchor itself reads. The sets and reps hold and the exercises
 * Kai may add come from `painFlaggedExerciseIds`, which also sees a flagged
 * session with no set ticked off.
 */
export function painFlaggedLast(sessions: readonly HistorySession[]): boolean {
  return sessions.at(-1)?.painFlag === true;
}

/** One exercise log of a finished session: which exercise, which session, and its pain flag. */
export type PainFlagLog = {
  exerciseId: string;
  sessionId: string;
  startedAt: Date;
  painFlag: boolean;
};

/**
 * The exercises whose newest finished session flagged pain, from the logs of
 * every finished session in the window. A session counts whether or not it
 * performed anything: pain flagged on a lift the user then stopped is exactly
 * the flag that must hold. Newest is by start time with the session id as the
 * tiebreak, the order every history read uses; an exercise logged twice in the
 * newest session is flagged when either log is.
 */
export function painFlaggedExerciseIds(logs: readonly PainFlagLog[]): Set<string> {
  const newest = new Map<string, { at: number; sessionId: string; flagged: boolean }>();
  for (const log of logs) {
    const at = log.startedAt.getTime();
    const held = newest.get(log.exerciseId);
    if (held && (at < held.at || (at === held.at && log.sessionId < held.sessionId)))
      continue;
    if (held && at === held.at && log.sessionId === held.sessionId) {
      held.flagged ||= log.painFlag;
      continue;
    }
    newest.set(log.exerciseId, { at, sessionId: log.sessionId, flagged: log.painFlag });
  }
  return new Set(
    [...newest].filter(([, entry]) => entry.flagged).map(([exerciseId]) => exerciseId),
  );
}

function checkSets(sets: number): CoachEditRefusalResult | null {
  return Number.isInteger(sets) && sets >= SETS.min && sets <= SETS.max
    ? null
    : refusal("sets_range", COACH_EDIT_MESSAGES.sets_range);
}

function checkReps(
  repMin: number | null,
  repMax: number | null,
): CoachEditRefusalResult | null {
  const inRange = (value: number | null) =>
    value === null ||
    (Number.isInteger(value) && value >= REPS.min && value <= REPS.max);
  const ordered = repMin === null || repMax === null || repMin <= repMax;
  return inRange(repMin) && inRange(repMax) && ordered
    ? null
    : refusal("reps_range", COACH_EDIT_MESSAGES.reps_range);
}

/**
 * Whether the numbers an edit names are inside the per-row limits, judged
 * without the row: the check a proposal gets before any plan is read. A rep
 * bound left out is not judged here; the row it lands on decides.
 */
export function numbersWithinLimits(numbers: {
  sets?: number | undefined;
  repMin?: number | undefined;
  repMax?: number | undefined;
}): CoachEditRefusalResult | null {
  if (numbers.sets !== undefined) {
    const bad = checkSets(numbers.sets);
    if (bad) return bad;
  }
  return checkReps(numbers.repMin ?? null, numbers.repMax ?? null);
}

/**
 * The structure and numbers of a target edit on an existing row, without its
 * weight (`checkLoad`). Null when the row may take it.
 */
export function checkTargets(
  row: EditableRow,
  change: TargetsChange,
): CoachEditRefusalResult | null {
  const touchesReps = change.repMin !== undefined || change.repMax !== undefined;

  if (change.sets !== undefined) {
    if (row.grouped) return refusal("grouped_row", COACH_EDIT_MESSAGES.grouped_row);
    if (row.hasSetSequence)
      return refusal("set_sequence", COACH_EDIT_MESSAGES.set_sequence);
    const bad = checkSets(change.sets);
    if (bad) return bad;
  }
  if (touchesReps) {
    if (row.hasSetSequence)
      return refusal("set_sequence", COACH_EDIT_MESSAGES.set_sequence);
    if (!row.repBased)
      return refusal("reps_not_applicable", COACH_EDIT_MESSAGES.reps_not_applicable);
    const bad = checkReps(change.repMin ?? row.repMin, change.repMax ?? row.repMax);
    if (bad) return bad;
  }
  if (row.painHold && raisesVolume(row, change))
    return refusal("pain_volume", COACH_EDIT_MESSAGES.pain_volume);
  return null;
}

/** Whether an edit asks for more sets, or more reps at either end of the range, than the row holds. */
function raisesVolume(row: EditableRow, change: TargetsChange): boolean {
  const above = (next: number | undefined, current: number | null) =>
    next !== undefined && next > (current ?? 0);
  return (
    above(change.sets, row.sets) ||
    above(change.repMin, row.repMin) ||
    above(change.repMax, row.repMax)
  );
}

/**
 * Whether an exercise may come onto a day, as an addition or as another
 * exercise's replacement: not one pain was flagged on last time.
 */
export function checkAddedExercise(
  exercise: { name: string; painFlagged: boolean },
  use: "add" | "replace" = "add",
): CoachEditRefusalResult | null {
  return exercise.painFlagged
    ? refusal(
        "pain_exercise",
        `Pain was flagged on ${exercise.name} last time, so it is not ${
          use === "add" ? "added back to a day" : "swapped back in"
        }.`,
      )
    : null;
}

/** The numbers of a new row. Reps are required for a rep-based exercise and refused for a timed one. */
export function checkNewRow(row: {
  sets: number;
  repMin: number | null;
  repMax: number | null;
  repBased: boolean;
}): CoachEditRefusalResult | null {
  const badSets = checkSets(row.sets);
  if (badSets) return badSets;
  if (!row.repBased) {
    return row.repMin === null && row.repMax === null
      ? null
      : refusal("reps_not_applicable", COACH_EDIT_MESSAGES.reps_not_applicable);
  }
  if (row.repMin === null || row.repMax === null)
    return refusal("reps_range", COACH_EDIT_MESSAGES.reps_range);
  return checkReps(row.repMin, row.repMax);
}

/** Whether a row may be taken off its day, given how many exercises the day holds. */
export function checkRemoval(row: {
  grouped: boolean;
  dayExerciseCount: number;
}): CoachEditRefusalResult | null {
  if (row.grouped) return refusal("grouped_row", COACH_EDIT_MESSAGES.grouped_row);
  if (row.dayExerciseCount <= 1)
    return refusal("empty_day", COACH_EDIT_MESSAGES.empty_day);
  return null;
}

// --- volume -----------------------------------------------------------------

/** One planned row as the volume limits count it. */
export type VolumeRow = {
  dayOffset: number;
  workingSets: number;
  /** The exercise's primary target muscle groups. */
  muscles: readonly string[];
};

/**
 * The volume limits for a change, judged on the days it touches.
 *
 * A day or a muscle-week is refused only when it ends over its limit and ended
 * higher than it began: an edit that leaves a number alone or lowers it is never
 * the reason a limit is broken.
 */
export function checkVolume(input: {
  before: readonly VolumeRow[];
  after: readonly VolumeRow[];
  touchedDays: readonly number[];
  dayCount: number;
}): CoachEditRefusalResult | null {
  const { before, after, dayCount } = input;
  const touched = new Set(input.touchedDays);

  const perDay = (rows: readonly VolumeRow[], dayOffset: number) =>
    rows
      .filter((row) => row.dayOffset === dayOffset)
      .reduce((sum, row) => sum + row.workingSets, 0);
  for (const dayOffset of touched) {
    const now = perDay(after, dayOffset);
    if (now > COACH_EDIT_LIMITS.setsPerDay && now > perDay(before, dayOffset))
      return refusal("day_sets", COACH_EDIT_MESSAGES.day_sets);
  }

  const weeks = new Map<string, { first: number; last: number }>();
  for (const dayOffset of touched) {
    const week = planWeekOf(dayOffset, dayCount);
    if (week) weeks.set(`${String(week.first)}-${String(week.last)}`, week);
  }
  const perMuscle = (
    rows: readonly VolumeRow[],
    week: { first: number; last: number },
  ) => {
    const totals = new Map<string, number>();
    for (const row of rows) {
      if (row.dayOffset < week.first || row.dayOffset > week.last) continue;
      for (const muscle of new Set(row.muscles))
        totals.set(muscle, (totals.get(muscle) ?? 0) + row.workingSets);
    }
    return totals;
  };
  for (const week of weeks.values()) {
    const was = perMuscle(before, week);
    for (const [muscle, now] of perMuscle(after, week)) {
      if (now > COACH_EDIT_LIMITS.setsPerMusclePerWeek && now > (was.get(muscle) ?? 0))
        return refusal(
          "weekly_muscle_sets",
          `${muscle} would go from ${String(was.get(muscle) ?? 0)} to ${String(now)} working sets this week, and Kai keeps a week at ${String(COACH_EDIT_LIMITS.setsPerMusclePerWeek)} or fewer.`,
        );
    }
  }
  return null;
}

// --- weight -----------------------------------------------------------------

/** The engine's number a weight edit is measured from, in the user's unit. */
export type LoadAnchor = {
  weight: number;
  /** The engine is holding the row for pain, so the weight may not go up. */
  painHold: boolean;
  /**
   * Under a pain hold, a weight the lifter or Kai chose that sits below the
   * anchor. The hold never raises a target, so it is the ceiling then.
   */
  chosenLoad?: number;
};

export type LoadAnchorResult =
  | { ok: true; anchor: LoadAnchor }
  | { ok: false; reason: "load_without_history" | "load_not_applicable" };

/**
 * The newest finished session's heaviest working set, in the user's unit. The
 * fallback when the engine states no number of its own: a hold with nothing
 * before it, or a row whose progression is off.
 */
function lastWorkingLoad(
  sessions: readonly HistorySession[],
  unit: Unit,
): number | null {
  for (let index = sessions.length - 1; index >= 0; index -= 1) {
    const session = sessions[index]!;
    if (performedSessionCount([session]) === 0) continue;
    const weights = session.sets
      .filter((row) => !row.isWarmup && row.completed)
      .map((row) => fromKilograms(loggedWeightKg(row), unit))
      .filter((weight) => weight > 0);
    return weights.length > 0 ? Math.max(...weights) : null;
  }
  return null;
}

/**
 * The anchor for a row: the engine's full prescription for it, through the same
 * history Today reads, with the pain hold and how the last workout felt already
 * applied. It is never read from the row's own target, so it moves only when the
 * lifter trains. The one use of the row's own weight is under a pain hold, where
 * a weight the lifter or Kai chose below the anchor lowers the ceiling to it
 * (`chosenLoad`); that can only restrict Kai, never widen the band.
 *
 * No anchor, and no weight for Kai to set, when the exercise carries no weight,
 * when its rule reads a maximum or its sets follow their own sequence (the
 * engine states no next weight for those), and when nothing has been logged.
 */
export function coachLoadAnchor(input: {
  row: PlannedRowTargets;
  facts: ExerciseFacts;
  sessions: readonly HistorySession[];
  unit: Unit;
  /** The row's weight when the lifter or Kai chose it, in `unit`; otherwise null. */
  chosenLoad?: number | null;
}): LoadAnchorResult {
  const { row, facts, sessions, unit } = input;
  if (
    !variantHasField(
      setVariantFor({ modality: facts.modality, assisted: facts.assisted }),
      "load",
    )
  )
    return { ok: false, reason: "load_not_applicable" };
  const strategy = row.progressionStrategy ?? "manual";
  if (
    REFERENCE_MAX_STRATEGIES.some((value) => value === strategy) ||
    needsManualSetProgression(readPlannedSets(row.plannedSets))
  )
    return { ok: false, reason: "load_not_applicable" };
  if (performedSessionCount(sessions) === 0)
    return { ok: false, reason: "load_without_history" };

  const prescription = prescribe({
    planned: engineTargetsOf(row),
    facts,
    sessions,
    unit,
  });
  const stated =
    prescription.kind === "off" || prescription.kind === "first"
      ? undefined
      : prescription.weight;
  const weight =
    stated !== undefined && stated > 0 ? stated : lastWorkingLoad(sessions, unit);
  if (weight === null || !(weight > 0))
    return { ok: false, reason: "load_without_history" };
  const painHold = painFlaggedLast(sessions);
  const chosen = input.chosenLoad ?? null;
  return {
    ok: true,
    anchor: {
      weight,
      painHold,
      ...(painHold && chosen !== null && chosen > 0 && chosen < weight
        ? { chosenLoad: chosen }
        : {}),
    },
  };
}

/*
 * The band's edges are rounded inward to the cent, with a hair of tolerance so
 * 0.8 × 185 (148.00000000000003 in floating point) is 148, not 148.01. What the
 * legend prints is exactly what is enforced.
 */
const ceilToCent = (value: number) => Math.ceil(value * 100 - 1e-6) / 100;
const floorToCent = (value: number) => Math.floor(value * 100 + 1e-6) / 100;

/**
 * The weights Kai may set: the band around the anchor, capped at the anchor under
 * a pain hold, or at a lower weight the lifter or Kai chose. A cap below the
 * band's floor pulls the floor down to it, so the cap itself is always allowed.
 */
export function loadRange(anchor: LoadAnchor): { min: number; max: number } {
  const min = ceilToCent(anchor.weight * (1 - COACH_EDIT_LIMITS.loadBand));
  if (!anchor.painHold)
    return { min, max: floorToCent(anchor.weight * (1 + COACH_EDIT_LIMITS.loadBand)) };
  const max = anchor.chosenLoad ?? anchor.weight;
  return { min: Math.min(min, max), max };
}

/** Whether a weight is one Kai may set for this anchor, or why not. */
export function checkLoad(
  load: number,
  anchor: LoadAnchorResult,
  unit: Unit,
): CoachEditRefusalResult | null {
  if (!anchor.ok) return refusal(anchor.reason, COACH_EDIT_MESSAGES[anchor.reason]);
  const range = loadRange(anchor.anchor);
  if (load >= range.min && load <= range.max) return null;
  if (anchor.anchor.painHold && load > range.max)
    return refusal(
      "pain_hold",
      `Pain was flagged last time, so the weight is held at ${String(range.max)} ${unit} and cannot go higher.`,
    );
  return refusal(
    "load_range",
    `The weight stays within ${String(COACH_EDIT_LIMITS.loadBand * 100)}% of ${String(anchor.anchor.weight)} ${unit}, the app's own target for it: ${String(range.min)} to ${String(range.max)} ${unit}.`,
  );
}
