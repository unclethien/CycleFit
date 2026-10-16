import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { TransactionRunner } from "@/server/db/client";
import {
  exerciseGroups,
  movementRestrictions,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userProfiles,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { readPercentOfMax } from "@/domain/progression/from-cyclefit";
import { cyclePlanSchema } from "@/lib/cycles/plan-input";
import { hashPayload } from "@/server/workouts/payload-hash";
import { localDate, resolveTimeZone } from "@/server/time/zone";
import { countsAsTrained } from "@/domain/workouts/trained-session";
import { completedSetCount } from "@/server/repositories/trained-sessions";

/**
 * The state a plan control is computed against, and its fingerprint.
 *
 * Preview and apply must derive this identically, or the hash a user approved
 * would never match the hash the server recomputes under the lock and every
 * apply would look stale. Hence one loader for both, differing only in whether
 * it takes the cycle's row lock.
 */

export type PlanControlContextFailure = "not_found" | "not_active" | "stale_revision";

export type PlanControlCycle = typeof trainingCycles.$inferSelect;
export type PlanControlDay = typeof workoutDays.$inferSelect;
export type PlanControlPlannedExercise = typeof plannedExercises.$inferSelect;
export type PlanControlGroup = typeof exerciseGroups.$inferSelect;
export type PlanControlProfile = {
  timezone: string | null;
  availableDays: number[] | null;
  workoutsPerWeek: number | null;
  maxWorkoutMinutes: number | null;
  primaryGoal: string | null;
  trainingExperience: string | null;
  recoveryPreference: string | null;
  unitSystem: string | null;
};

export type PlanControlContext = {
  cycle: PlanControlCycle;
  profile: PlanControlProfile | undefined;
  timeZone: string;
  today: string;
  days: PlanControlDay[];
  /** Every planned exercise of every day, in id order; read for the fingerprint, kept for the controls that copy the plan. */
  planned: PlanControlPlannedExercise[];
  groups: PlanControlGroup[];
  sessions: {
    id: string;
    workoutDayId: string | null;
    status: string;
    /** Part of the fingerprint: a set logged after a preview makes it stale. */
    completedSets: number;
  }[];
  /**
   * Everything the decision depended on, including the planner-relevant profile
   * fields. A narrower fingerprint would let a preference change between
   * preview and approval pass as the same approved context.
   */
  contextHash: string;
};

export async function loadPlanControlContext(
  tx: TransactionRunner,
  input: {
    userId: string;
    cycleId: string;
    kind:
      "reset" | "skip" | "edit" | "swap" | "reschedule" | "rewrite" | "end" | "extend";
    expectedRevision: number;
    now: Date;
    /** Apply takes the same row lock as session start; preview never does. */
    lock: boolean;
  },
): Promise<
  | { ok: true; context: PlanControlContext }
  | { ok: false; reason: PlanControlContextFailure }
> {
  const { userId, cycleId, kind, lock } = input;
  const owned = tx
    .select()
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)));
  const [cycle] = await (lock ? owned.for("update") : owned);
  if (!cycle) return { ok: false, reason: "not_found" };
  if (cycle.status !== "active") return { ok: false, reason: "not_active" };
  if (cycle.revision !== input.expectedRevision)
    return { ok: false, reason: "stale_revision" };

  const [profile] = await tx
    .select({
      timezone: userProfiles.timezone,
      availableDays: userProfiles.availableDays,
      workoutsPerWeek: userProfiles.workoutsPerWeek,
      maxWorkoutMinutes: userProfiles.maxWorkoutMinutes,
      primaryGoal: userProfiles.primaryGoal,
      trainingExperience: userProfiles.trainingExperience,
      recoveryPreference: userProfiles.recoveryPreference,
      unitSystem: userProfiles.unitSystem,
    })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  const timeZone = resolveTimeZone(profile?.timezone);
  const today = localDate(input.now, timeZone);

  const days = await tx
    .select()
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset));
  const sessions = await tx
    .select({
      id: workoutSessions.id,
      workoutDayId: workoutSessions.workoutDayId,
      status: workoutSessions.status,
      completedSets: completedSetCount(),
    })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.cycleId, cycleId), eq(workoutSessions.userId, userId)),
    )
    .orderBy(asc(workoutSessions.id));

  const dayIds = days.map((day) => day.id);
  const planned = dayIds.length
    ? await tx
        .select()
        .from(plannedExercises)
        .where(inArray(plannedExercises.workoutDayId, dayIds))
        .orderBy(asc(plannedExercises.id))
    : [];
  const groups = dayIds.length
    ? await tx
        .select()
        .from(exerciseGroups)
        .where(inArray(exerciseGroups.workoutDayId, dayIds))
        .orderBy(asc(exerciseGroups.id))
    : [];
  const equipment = await tx
    .select({ equipmentId: userEquipment.equipmentId })
    .from(userEquipment)
    .where(eq(userEquipment.userId, userId))
    .orderBy(asc(userEquipment.equipmentId));
  const restrictions = await tx
    .select({
      id: movementRestrictions.id,
      exerciseId: movementRestrictions.exerciseId,
      movementPatternId: movementRestrictions.movementPatternId,
      description: movementRestrictions.description,
    })
    .from(movementRestrictions)
    .where(
      and(
        eq(movementRestrictions.userId, userId),
        eq(movementRestrictions.active, true),
      ),
    )
    .orderBy(asc(movementRestrictions.id));

  const contextHash = hashPayload({
    kind,
    today,
    timeZone,
    cycleId,
    revision: cycle.revision,
    startsOn: cycle.startsOn,
    endsOn: cycle.endsOn,
    goal: cycle.goal,
    profile,
    days,
    planned,
    groups,
    equipment,
    restrictions,
    sessions,
  });

  return {
    ok: true,
    context: {
      cycle,
      profile,
      timeZone,
      today,
      days,
      planned,
      groups,
      sessions,
      contextHash,
    },
  };
}

/**
 * The day ids the user has trained, which a swap, rotation, edit or reset must
 * refuse to move. A session abandoned with nothing logged does not pin its day.
 */
export function trainedDayIds(context: PlanControlContext): string[] {
  return context.sessions.flatMap((session) =>
    session.workoutDayId && countsAsTrained(session) ? [session.workoutDayId] : [],
  );
}

/** Whether any session on the plan counts as training, for reset. */
export function hasTrainedSession(context: PlanControlContext): boolean {
  return context.sessions.some(countsAsTrained);
}

/** Whether a workout on the plan is open right now, which no plan control may replace under it. */
export function hasActiveSession(context: PlanControlContext): boolean {
  return context.sessions.some((session) => session.status === "active");
}

/** The plan as the stored schema reads it, from rows the context already holds. */
export function storedPlanOf(context: PlanControlContext) {
  const byPosition = <T extends { position: number; id: string }>(a: T, b: T) =>
    a.position - b.position || a.id.localeCompare(b.id);
  const numeric = (value: string | null) => (value === null ? null : Number(value));

  return cyclePlanSchema.safeParse({
    startsOn: context.cycle.startsOn,
    goal: context.cycle.goal,
    days: context.days.map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: day.estimatedMinutes,
      notes: day.notes ?? undefined,
      groups: context.groups
        .filter((group) => group.workoutDayId === day.id)
        .sort(byPosition)
        .map((group) => ({
          id: group.id,
          kind: group.kind,
          label: group.label,
          rounds: group.rounds,
          restSecondsAfter: group.restSecondsAfter,
        })),
      exercises: context.planned
        .filter((row) => row.workoutDayId === day.id)
        .sort(byPosition)
        .map((row) => ({
          id: row.id,
          exerciseId: row.exerciseId,
          groupId: row.groupId,
          sets: row.sets,
          plannedSets: row.plannedSets,
          repMin: row.repMin,
          repMax: row.repMax,
          targetLoadKg: numeric(row.targetLoadKg),
          targetLoadSource: row.targetLoadSource,
          targetAssistedLoadKg: numeric(row.targetAssistedLoadKg),
          targetRir: row.targetRir,
          targetRpe: numeric(row.targetRpe),
          targetDurationSeconds: row.targetDurationSeconds,
          targetDistanceM: numeric(row.targetDistanceM),
          restSeconds: row.restSeconds,
          progressionStrategy: row.progressionStrategy,
          trainingMaxKg: numeric(row.trainingMaxKg),
          percentOfMax: readPercentOfMax(row.progressionConfig) ?? null,
          sourceType: row.sourceType,
          note: row.note ?? undefined,
        })),
    })),
  });
}
