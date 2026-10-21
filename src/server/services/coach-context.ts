import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";

import { dayNameKey } from "@/domain/planning/start-with-day";
import { groupHistory, loggedWeightKg } from "@/domain/progression/from-cyclefit";
import { countsAsTrained } from "@/domain/workouts/trained-session";
import { addDays, remainingCycleDays } from "@/lib/coach/plan-window";
import {
  entryUnitFor,
  fromKilograms,
  type UnitSystem,
} from "@/lib/workouts/load-units";
import type {
  CoachContext,
  CoachContextCheckin,
  CoachContextCycle,
  CoachContextProfile,
  CoachHistoryEntry,
} from "@/server/ai/gateway/types";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  bodyweightEntries,
  dailyCheckins,
  equipment,
  exercises,
  movementPatterns,
  movementRestrictions,
  plannedExercises,
  trainingCycles,
  userEquipment,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { findPlannerProfile } from "@/server/repositories/profile";
import { completedSetCount } from "@/server/repositories/trained-sessions";
import { findExerciseHistory } from "@/server/repositories/session-reads";
import { HISTORY_SESSIONS } from "@/server/services/workout-prescriptions";
import { localDate, resolveTimeZone } from "@/server/time/zone";

/**
 * What the coach is told, assembled field by field (docs/AI_SAFETY.md
 * "Privacy"). Every value here is a named column or a number derived from the
 * log; nothing is a row spread into JSON, so adding a column to a table cannot
 * widen the prompt.
 *
 * That includes today's four check-in numbers — energy, soreness, sleep
 * quality and bodyweight in kilograms — which the coach is now told, because a
 * coach that cannot see the user slept badly gives advice for someone else.
 * The check-in's free-text note is not among the columns selected, so it has no
 * path in; neither do credentials or any other user's records.
 *
 * The log is handed over as computed facts — sessions completed, the last
 * working sets — so the model explains rather than derives, and an exercise
 * with no history is listed as having none rather than left out, which a model
 * could read as "unknown" and fill in.
 */

export type CoachContextRead = {
  context: CoachContext;
  /** The cycle the context was read from, for offers and proposals. */
  cycle: { id: string; revision: number; status: string } | null;
  /**
   * The distinct names of the whole cycle's training days, trimmed, in the order
   * they first appear: the days already behind the context's window included,
   * because a fresh plan may open with a session the plan trained last week.
   */
  trainingDayNames: string[];
  timeZone: string;
};

function trainingDayNames(
  days: readonly { name: string | null; isRest: boolean }[],
): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const day of days) {
    const name = day.isRest ? "" : (day.name ?? "").trim();
    if (name === "" || seen.has(dayNameKey(name))) continue;
    seen.add(dayNameKey(name));
    names.push(name);
  }
  return names;
}

export async function assembleCoachContext(
  userId: string,
  requestedCycleId: string | null,
  now: Date,
  tx: TransactionRunner = db,
): Promise<CoachContextRead> {
  const stored = await findPlannerProfile(userId, tx);
  const timeZone = resolveTimeZone(stored?.timezone);
  const today = localDate(now, timeZone);
  const unitSystem: UnitSystem =
    stored?.unitSystem === "imperial" ? "imperial" : "metric";
  const unit = entryUnitFor(unitSystem);

  // One connection serves a transaction, so its queries run one after another.
  const equipmentRows = await tx
    .select({ slug: equipment.slug })
    .from(userEquipment)
    .innerJoin(equipment, eq(equipment.id, userEquipment.equipmentId))
    .where(eq(userEquipment.userId, userId))
    .orderBy(asc(equipment.slug));
  const restrictionRows = await tx
    .select({
      description: movementRestrictions.description,
      patternSlug: movementPatterns.slug,
    })
    .from(movementRestrictions)
    .leftJoin(
      movementPatterns,
      eq(movementPatterns.id, movementRestrictions.movementPatternId),
    )
    .where(
      and(
        eq(movementRestrictions.userId, userId),
        eq(movementRestrictions.active, true),
      ),
    )
    .orderBy(asc(movementRestrictions.id));
  const checkin = await readCheckin(tx, userId, today);

  const profile: CoachContextProfile | null =
    stored &&
    stored.goal !== null &&
    stored.experience !== null &&
    stored.availableDays !== null &&
    stored.maxWorkoutMinutes !== null
      ? {
          goal: stored.goal,
          experience: stored.experience,
          availableDays: stored.availableDays,
          workoutsPerWeek: stored.workoutsPerWeek ?? null,
          maxWorkoutMinutes: stored.maxWorkoutMinutes,
          effortScale: stored.effortScale,
          unitSystem,
          restrictions: restrictionRows.map((row) => ({
            description: row.description,
            movementPatternSlug: row.patternSlug,
          })),
        }
      : null;

  const cycleRow = await selectCycle(tx, userId, requestedCycleId);
  const wholeCycle = cycleRow ? await readCycle(tx, userId, cycleRow, unit) : null;

  // The log is read for every exercise the cycle names, the days that are over
  // included: those days reach the coach as history, not as plan.
  const exerciseIds = [
    ...new Set(
      wholeCycle?.days.flatMap((day) =>
        day.exercises.map((exercise) => exercise.exerciseId),
      ) ?? [],
    ),
  ];
  const namesById = new Map(
    wholeCycle?.days.flatMap((day) =>
      day.exercises.map((exercise) => [exercise.exerciseId, exercise.name] as const),
    ) ?? [],
  );
  const history = await readHistory(tx, userId, exerciseIds, namesById, unit, timeZone);

  const cycle =
    wholeCycle && cycleRow
      ? {
          ...wholeCycle,
          days: remainingCycleDays(wholeCycle.days, cycleRow, today),
        }
      : null;

  return {
    context: {
      today,
      unit,
      cycle,
      profile,
      equipmentSlugs: equipmentRows.map((row) => row.slug),
      history,
      checkin,
    },
    cycle: cycleRow
      ? { id: cycleRow.id, revision: cycleRow.revision, status: cycleRow.status }
      : null,
    trainingDayNames: trainingDayNames(wholeCycle?.days ?? []),
    timeZone,
  };
}

/**
 * Today's check-in numbers, from the two tables that record them.
 *
 * Named columns, never the row: `notes` is not selected, so the sentence a user
 * typed into the check-in cannot reach a prompt even if a later edit here
 * spreads what comes back. Null when today has no number at all; with one
 * table present the other's numbers are simply absent, which the prompt's
 * "fields with no value are left out" rule already covers.
 */
async function readCheckin(
  tx: TransactionRunner,
  userId: string,
  today: string,
): Promise<CoachContextCheckin | null> {
  // One connection serves a transaction, so its queries run one after another.
  const [recorded] = await tx
    .select({
      energy: dailyCheckins.energy,
      soreness: dailyCheckins.soreness,
      sleepQuality: dailyCheckins.sleepQuality,
    })
    .from(dailyCheckins)
    .where(and(eq(dailyCheckins.userId, userId), eq(dailyCheckins.date, today)))
    .limit(1);
  const [weighIn] = await tx
    .select({ weightKg: bodyweightEntries.weightKg })
    .from(bodyweightEntries)
    .where(
      and(
        eq(bodyweightEntries.userId, userId),
        eq(bodyweightEntries.measuredOn, today),
      ),
    )
    .limit(1);

  const checkin: CoachContextCheckin = {
    energy: recorded?.energy ?? null,
    soreness: recorded?.soreness ?? null,
    sleepQuality: recorded?.sleepQuality ?? null,
    // A `numeric` column comes back as a string, as the applier writes it.
    bodyweightKg: weighIn === undefined ? null : Number(weighIn.weightKg),
  };

  // A row can exist with nothing in it worth telling the model: the form lets
  // a user save a note alone, and the note never comes here. Four nulls would
  // still spend a sentence of scale instructions on an empty block, so an
  // empty day reads as no check-in at all.
  return Object.values(checkin).every((value) => value === null) ? null : checkin;
}

type CycleRow = typeof trainingCycles.$inferSelect;

/** The thread's cycle when it has one, else the user's active plan. */
async function selectCycle(
  tx: TransactionRunner,
  userId: string,
  requestedCycleId: string | null,
): Promise<CycleRow | undefined> {
  if (requestedCycleId !== null) {
    const [row] = await tx
      .select()
      .from(trainingCycles)
      .where(
        and(eq(trainingCycles.id, requestedCycleId), eq(trainingCycles.userId, userId)),
      )
      .limit(1);
    return row;
  }
  const [row] = await tx
    .select()
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "active")))
    .orderBy(desc(trainingCycles.startsOn), desc(trainingCycles.id))
    .limit(1);
  return row;
}

async function readCycle(
  tx: TransactionRunner,
  userId: string,
  cycle: CycleRow,
  unit: "kg" | "lb",
): Promise<CoachContextCycle> {
  const days = await tx
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycle.id))
    .orderBy(asc(workoutDays.dayOffset));
  const dayIds = days.map((day) => day.id);

  // One connection serves a transaction, so its queries run one after another.
  const planned = dayIds.length
    ? await tx
        .select({
          id: plannedExercises.id,
          workoutDayId: plannedExercises.workoutDayId,
          exerciseId: plannedExercises.exerciseId,
          name: exercises.name,
          position: plannedExercises.position,
          sets: plannedExercises.sets,
          repMin: plannedExercises.repMin,
          repMax: plannedExercises.repMax,
          targetLoadKg: plannedExercises.targetLoadKg,
          targetDurationSeconds: plannedExercises.targetDurationSeconds,
          restSeconds: plannedExercises.restSeconds,
          progressionStrategy: plannedExercises.progressionStrategy,
          note: plannedExercises.note,
        })
        .from(plannedExercises)
        .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
        .where(inArray(plannedExercises.workoutDayId, dayIds))
        .orderBy(asc(plannedExercises.position), asc(plannedExercises.id))
    : [];
  const sessions = await tx
    .select({
      workoutDayId: workoutSessions.workoutDayId,
      status: workoutSessions.status,
      completedSets: completedSetCount(),
    })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.cycleId, cycle.id), eq(workoutSessions.userId, userId)),
    );
  const trainedDayIds = new Set(
    sessions.flatMap((session) =>
      session.workoutDayId && countsAsTrained(session) ? [session.workoutDayId] : [],
    ),
  );

  return {
    id: cycle.id,
    revision: cycle.revision,
    startsOn: cycle.startsOn,
    endsOn: cycle.endsOn,
    goal: cycle.goal,
    source: cycle.source,
    days: days.map((day) => ({
      dayOffset: day.dayOffset,
      date: addDays(cycle.startsOn, day.dayOffset),
      name: day.name,
      isRest: day.isRest,
      trained: trainedDayIds.has(day.id),
      exercises: planned
        .filter((exercise) => exercise.workoutDayId === day.id)
        .map((exercise) => ({
          plannedExerciseId: exercise.id,
          exerciseId: exercise.exerciseId,
          name: exercise.name,
          sets: exercise.sets,
          repMin: exercise.repMin,
          repMax: exercise.repMax,
          targetLoad:
            exercise.targetLoadKg === null
              ? null
              : fromKilograms(Number(exercise.targetLoadKg), unit),
          targetDurationSeconds: exercise.targetDurationSeconds,
          restSeconds: exercise.restSeconds,
          progressionStrategy: exercise.progressionStrategy,
          note: exercise.note,
        })),
    })),
  };
}

/**
 * One entry per planned exercise, including the ones with nothing logged: an
 * absent entry could be read as unknown, and "no sessions" is the fact.
 */
async function readHistory(
  tx: TransactionRunner,
  userId: string,
  exerciseIds: string[],
  namesById: Map<string, string>,
  unit: "kg" | "lb",
  timeZone: string,
): Promise<CoachHistoryEntry[]> {
  const rows = await findExerciseHistory(userId, exerciseIds, HISTORY_SESSIONS, tx);
  const sessions = groupHistory(rows);

  return exerciseIds.map((exerciseId) => {
    const finished = sessions.get(exerciseId) ?? [];
    const last = finished.at(-1);
    return {
      exerciseId,
      name: namesById.get(exerciseId) ?? "Unknown exercise",
      completedSessions: finished.length,
      lastPerformedOn: last ? localDate(new Date(last.performedAt), timeZone) : null,
      lastWorkingSets: last
        ? last.sets
            .filter((row) => !row.isWarmup && row.completed)
            .map((row) => ({
              weight: fromKilograms(loggedWeightKg(row), unit),
              reps: row.reps,
              seconds: row.durationSeconds,
            }))
        : [],
      painFlagged: last?.painFlag ?? false,
    };
  });
}
