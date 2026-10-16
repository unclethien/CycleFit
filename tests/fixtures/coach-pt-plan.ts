import { editPermissionsFor } from "@/domain/planning/edit-permissions";
import type { HistorySession, HistorySetRow } from "@/domain/progression/from-cyclefit";
import { limitToEditWindow, remainingCycleDays } from "@/lib/coach/plan-window";
import type {
  CoachActionOffer,
  CoachContextDay,
  CoachEditLimit,
  CoachHistoryEntry,
  CoachReplyInput,
  CoachTurn,
} from "@/server/ai/gateway/types";
import { hashPayload } from "@/server/workouts/payload-hash";
import { coachContext, coachReplyInput } from "./coach-reply-input";

const id = (index: number): string =>
  `0192f2c2-9f3a-7000-8000-${String(index).padStart(12, "0")}`;

const PT_OWNER = id(0xff);
const PT_CYCLE_ID = id(0xfe);
/** A real profile fingerprint: 64 hex characters, as the option id binds it. */
const PT_PROFILE_HASH = hashPayload({
  goal: "Build strength",
  experience: "beginner",
  availableDays: [1, 3, 5],
});

/**
 * The plan that was refused outright: a personal-trainer-style second cycle on
 * its first day.
 *
 * Twelve training days of seven lifts and a cardio row is ninety-six planned
 * rows, and every exercise has a full look-back behind it. Day 0 is the worst
 * moment — nothing has passed, so there is no earlier day to leave out — which
 * is why what the coach is sent is decided by what the server does with the
 * plan (`remainingCycleDays`, `limitToEditWindow`), not by the fixture. Offers
 * come from the real `editPermissionsFor`, so the ids, summaries and reasons
 * are the ones production writes.
 */

/**
 * How many finished sessions per exercise the server reads
 * (`HISTORY_SESSIONS` in `workout-prescriptions.ts`, a server module that needs
 * a configured environment to import, which this project does not have).
 */
export const HISTORY_SESSIONS = 8;

const PT_TRAINING_OFFSETS = [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12];
export const PT_LIFT_NAMES = [
  ["Barbell Back Squat", "Romanian Deadlift", "Walking Lunge", "Leg Press"],
  ["Flat Barbell Bench Press", "Chest-Supported Row", "Standing Overhead Press"],
  ["Lat Pulldown", "Incline Dumbbell Press", "Cable Face Pull", "Hammer Curl"],
] as const;
const PT_CARDIO_NAMES = ["Easy Bike Intervals", "Incline Walk"];

export const ptDate = (offset: number): string =>
  new Date(Date.UTC(2026, 9, 5 + offset)).toISOString().slice(0, 10);

type PtRow = {
  plannedExerciseId: string;
  exerciseId: string;
  exerciseName: string;
  dayOffset: number;
  cardio: boolean;
};

/**
 * Seven lifts drawn from three templates, plus one of two cardio rows.
 *
 * With `rotating` the trainer gives every lift a new variation on every
 * training day, so no day's exercises, history or candidate pools are shared
 * with any other day: the shape that gives the coach the most to read.
 */
function ptDayRows(dayOffset: number, rotating: boolean): PtRow[] {
  const template = dayOffset % 3;
  const lifts = [
    ...PT_LIFT_NAMES[template]!,
    ...PT_LIFT_NAMES[(template + 1) % 3]!,
  ].slice(0, 7);
  const names = [...lifts, PT_CARDIO_NAMES[dayOffset % 2]!];
  return names.map((baseName, position) => ({
    plannedExerciseId: id(dayOffset * 100 + position),
    exerciseId: id(
      7000 +
        [...PT_LIFT_NAMES.flat(), ...PT_CARDIO_NAMES].indexOf(baseName) +
        (rotating ? dayOffset * 100 : 0),
    ),
    exerciseName: rotating
      ? `${baseName}, variation ${String(dayOffset + 1)}`
      : baseName,
    dayOffset,
    cardio: position === 7,
  }));
}

function ptSessions(row: PtRow): HistorySession[] {
  return Array.from({ length: HISTORY_SESSIONS }, (_unused, index) => {
    const sessionId = `${row.exerciseId}-s${String(index)}`;
    const startedAt = `2026-09-${String(10 + index).padStart(2, "0")}T10:00:00.000Z`;
    return {
      sessionId,
      performedAt: startedAt,
      painFlag: false,
      sets: Array.from(
        { length: row.cardio ? 1 : 4 },
        (_set, setIndex): HistorySetRow => ({
          exerciseId: row.exerciseId,
          sessionId,
          startedAt,
          setNumber: setIndex + 1,
          isWarmup: false,
          completed: true,
          loadKg: row.cardio ? null : (60 + index).toFixed(2),
          addedLoadKg: null,
          assistedLoadKg: null,
          reps: row.cardio ? null : 8,
          durationSeconds: row.cardio ? 1800 : null,
          painFlag: false,
        }),
      ),
    };
  });
}

/** What the server computes for this plan on `today`, before it narrows anything. */
export function ptPlan(today: string, rotating = false) {
  const rows = PT_TRAINING_OFFSETS.flatMap((offset) => ptDayRows(offset, rotating));
  const days: CoachContextDay[] = Array.from({ length: 14 }, (_unused, offset) => {
    const training = PT_TRAINING_OFFSETS.includes(offset);
    return {
      dayOffset: offset,
      date: ptDate(offset),
      name: training ? `Training day ${String(offset + 1)}` : "Rest",
      isRest: !training,
      trained: false,
      exercises: rows
        .filter((row) => row.dayOffset === offset)
        .map((row) => ({
          plannedExerciseId: row.plannedExerciseId,
          exerciseId: row.exerciseId,
          name: row.exerciseName,
          sets: row.cardio ? 1 : 3,
          repMin: row.cardio ? null : 8,
          repMax: row.cardio ? null : 12,
          targetLoad: row.cardio ? null : 60,
          targetDurationSeconds: row.cardio ? 1800 : null,
          restSeconds: row.cardio ? null : 120,
          progressionStrategy: "double_progression",
          note: row.cardio ? "Stay at a pace where you can hold a conversation." : null,
        })),
    };
  });

  const offers: CoachActionOffer[] = [
    { kind: "rest_today", available: true, reason: null },
    { kind: "reset_plan", available: true, reason: null },
    {
      kind: "swap_days",
      available: true,
      reason: null,
      eligibleDates: days.map((day) => ({
        date: day.date,
        name: day.name ?? "Rest",
        isRest: day.isRest,
      })),
      trainedDates: [],
    },
  ];
  const editLimits: CoachEditLimit[] = [];
  const pools = new Map<string, { exerciseId: string; name: string }[]>();
  for (const row of rows) {
    const permission = editPermissionsFor({
      ownerId: PT_OWNER,
      cycleId: PT_CYCLE_ID,
      baseRevision: 1,
      dayOffset: row.dayOffset,
      dayDate: ptDate(row.dayOffset),
      today,
      dayStarted: false,
      planned: {
        id: row.plannedExerciseId,
        exerciseId: row.exerciseId,
        exerciseName: row.exerciseName,
        sets: row.cardio ? 1 : 3,
        repMin: row.cardio ? null : 8,
        repMax: row.cardio ? null : 12,
        targetLoad: row.cardio ? null : 60,
        targetDurationSeconds: row.cardio ? 1800 : null,
        progressionStrategy: "double_progression",
        progressionConfig: null,
        plannedSets: null,
      },
      facts: {
        modality: row.cardio ? "cardio" : "strength",
        targetMuscleSlugs: ["legs"],
      },
      sessions: ptSessions(row),
      unit: "kg",
      restricted: false,
      profileHash: PT_PROFILE_HASH,
      hash: hashPayload,
    });
    const at = {
      plannedExerciseId: row.plannedExerciseId,
      exerciseName: row.exerciseName,
      dayOffset: row.dayOffset,
    };
    if (!permission.ok) {
      editLimits.push({ ...at, reason: permission.explanation });
      continue;
    }
    if (permission.missingEvidence)
      editLimits.push({ ...at, reason: permission.missingEvidence });
    for (const option of permission.options)
      offers.push({
        kind: "target_option",
        ...at,
        optionId: option.optionId,
        mode: option.mode,
        summary: option.summary,
      });
    const pool =
      pools.get(row.exerciseId) ??
      Array.from({ length: 6 }, (_unused, index) => ({
        exerciseId: id(60_000 + (pools.size + 1) * 10 + index),
        name: `${row.exerciseName} Variation ${String(index)}`,
      }));
    pools.set(row.exerciseId, pool);
    offers.push({ kind: "substitute", ...at, candidates: pool });
  }

  const history: CoachHistoryEntry[] = [
    ...new Map(rows.map((row) => [row.exerciseId, row] as const)).values(),
  ].map((row) => ({
    exerciseId: row.exerciseId,
    name: row.exerciseName,
    completedSessions: HISTORY_SESSIONS,
    lastPerformedOn: "2026-09-17",
    lastWorkingSets: ptSessions(row)
      .at(-1)!
      .sets.map((set) => ({
        weight: set.loadKg === null ? null : Number(set.loadKg),
        reps: set.reps,
        seconds: set.durationSeconds,
      })),
    painFlagged: false,
  }));

  return { rows, days, offers, editLimits, history };
}

export const PT_CYCLE = { status: "active", startsOn: ptDate(0), endsOn: ptDate(13) };

/**
 * The coach input a turn builds on `today`.
 *
 * Narrowed the way the server narrows it (today and the days left, edits a week
 * ahead) unless `narrowed` is false, which is the whole plan and every offer —
 * what the coach was sent before.
 */
export function ptInput(
  today: string,
  history: CoachTurn[] = [],
  narrowed = true,
  rotating = false,
): CoachReplyInput {
  const plan = ptPlan(today, rotating);
  const edits = narrowed
    ? limitToEditWindow(plan.offers, plan.editLimits, PT_CYCLE, today)
    : { offers: plan.offers, limits: plan.editLimits };
  return coachReplyInput({
    context: {
      ...coachContext,
      today,
      cycle: {
        ...coachContext.cycle!,
        startsOn: PT_CYCLE.startsOn,
        endsOn: PT_CYCLE.endsOn,
        days: narrowed ? remainingCycleDays(plan.days, PT_CYCLE, today) : plan.days,
      },
      history: plan.history,
    },
    offers: edits.offers,
    editLimits: edits.limits,
    history,
  });
}

export function ptConversation(): CoachTurn[] {
  return Array.from({ length: 4 }, (_unused, index): CoachTurn => ({
    role: index % 2 === 0 ? "user" : "assistant",
    text: `Turn ${String(index)}: ${"talking about how this week should feel. ".repeat(6)}`,
  }));
}
