import "server-only";
import { inArray } from "drizzle-orm";

import { db } from "@/server/db/client";
import { exercises } from "@/server/db/schema";
import { env } from "@/server/env";
import {
  findActiveCycle,
  findExerciseGroups,
  findPlannedExercises,
  findWorkoutDay,
  type ExerciseGroupRow,
  type PlannedExerciseRow,
} from "@/server/repositories/cycles";
import {
  findActiveSession,
  findSessionExerciseLogs,
  findSessionSetLogs,
  type SessionExerciseLogRow,
  type SessionSetLogRow,
} from "@/server/repositories/sessions";
import {
  getPreviousPerformance,
  type PreviousPerformance,
} from "@/server/services/previous-performance";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";

/**
 * The offline read cache, assembled in one pass (docs/OFFLINE_SYNC.md §2).
 *
 * Exactly the keys §2 names, from one request. Separate endpoints would let
 * the client persist a snapshot stitched together from different instants — a
 * plan from before a substitution beside a session from after it — and the
 * snapshot is overwritten wholesale on refresh, so that torn state would then
 * be what an offline cold start renders.
 *
 * Previous performance is embedded per planned exercise rather than fetched
 * when the logger needs it. In an offline cold start there is nothing to fetch
 * it from, and a prefill that requires a connection is no use in a gym with no
 * internet.
 */

export type SnapshotSetLog = Omit<SessionSetLogRow, "completedAt"> & {
  completedAt: string | null;
};

export type SnapshotExerciseLog = SessionExerciseLogRow & {
  setLogs: SnapshotSetLog[];
};

export type SnapshotActiveSession = {
  id: string;
  cycleId: string | null;
  workoutDayId: string | null;
  startedAt: string;
  timezone: string | null;
  energy: number | null;
  soreness: number | null;
  notes: string | null;
  exerciseLogs: SnapshotExerciseLog[];
};

export type SnapshotPlannedExercise = PlannedExerciseRow & {
  /** Null when this exercise has never been performed in a finished session. */
  previousPerformance: PreviousPerformance | null;
};

export type SnapshotTodayPlan = {
  cycleId: string;
  cycleStartsOn: string;
  /** The user's local date, which is what decides "today" (§2). */
  date: string;
  dayOffset: number;
  workoutDayId: string;
  name: string | null;
  isRest: boolean;
  estimatedMinutes: number | null;
  notes: string | null;
  groups: ExerciseGroupRow[];
  plannedExercises: SnapshotPlannedExercise[];
};

export type SnapshotExerciseName = {
  id: string;
  name: string;
  modality: string;
  /** Nullable in the column; absence reads as bilateral. */
  laterality: string | null;
};

/**
 * The profile settings the logger needs with no network (§2).
 *
 * Not nullable: both columns are `NOT NULL` with defaults, and a user with no
 * profile row reads back the same defaults the database would have given them,
 * so the logger never has to decide what to show in their absence.
 */
export type SnapshotPreferences = {
  unitSystem: "imperial" | "metric";
  effortScale: "rir" | "rpe";
  /** How long the logger rests the user after a set, absent a per-exercise value. */
  restTimerDefaultSeconds: number;
  /** Whether the logger asks to hold the screen awake (PWA.md §3). */
  wakeLockEnabled: boolean;
};

export type WorkoutSnapshot = {
  activeSession: SnapshotActiveSession | null;
  todayPlan: SnapshotTodayPlan | null;
  exerciseNames: SnapshotExerciseName[];
  preferences: SnapshotPreferences;
};

/** Mirrors the column defaults in `user_profiles`, for a missing profile row. */
const DEFAULT_PREFERENCES: SnapshotPreferences = {
  unitSystem: "imperial",
  effortScale: "rir",
  restTimerDefaultSeconds: 120,
  wakeLockEnabled: true,
};

/** Cycles are fourteen days, inclusive of both ends (DATA_MODEL.md). */
const CYCLE_LENGTH_DAYS = 14;

/**
 * `now` is a parameter rather than an ambient read because which day this
 * returns is a function of the instant AND the user's zone. Leaving the clock
 * implicit makes every boundary case — the hour before local midnight, a DST
 * shift, the last day of a cycle — untestable except by waiting for it.
 */
export async function getWorkoutSnapshot(
  userId: string,
  now: Date = new Date(),
): Promise<WorkoutSnapshot> {
  const settings = await findProfileSnapshotSettings(userId);
  const timezone = resolveTimeZone(settings?.timezone);
  const today = localDate(now, timezone);

  const [activeSession, todayPlan] = await Promise.all([
    buildActiveSession(userId),
    buildTodayPlan(userId, today),
  ]);

  const referenced = new Set<string>();
  for (const planned of todayPlan?.plannedExercises ?? []) {
    referenced.add(planned.exerciseId);
  }
  // The active session's exercises too, not only the plan's. A substitution
  // puts an exercise in the workout that today's plan never mentioned, and
  // offline the logger still has to be able to name it.
  for (const log of activeSession?.exerciseLogs ?? []) {
    referenced.add(log.exerciseId);
  }

  return {
    activeSession,
    todayPlan,
    exerciseNames: await findExerciseNames([...referenced]),
    preferences: settings
      ? {
          unitSystem: settings.unitSystem,
          effortScale: settings.effortScale,
          restTimerDefaultSeconds: settings.restTimerDefaultSeconds,
          wakeLockEnabled: settings.wakeLockEnabled,
        }
      : DEFAULT_PREFERENCES,
  };
}

async function buildActiveSession(
  userId: string,
): Promise<SnapshotActiveSession | null> {
  const session = await findActiveSession(userId);
  if (!session) return null;

  const [logs, sets] = await Promise.all([
    findSessionExerciseLogs(session.id),
    findSessionSetLogs(session.id),
  ]);

  const setsByLog = new Map<string, SnapshotSetLog[]>();
  for (const set of sets) {
    const bucket = setsByLog.get(set.exerciseLogId) ?? [];
    bucket.push({ ...set, completedAt: set.completedAt?.toISOString() ?? null });
    setsByLog.set(set.exerciseLogId, bucket);
  }

  return {
    id: session.id,
    cycleId: session.cycleId,
    workoutDayId: session.workoutDayId,
    startedAt: session.startedAt.toISOString(),
    timezone: session.timezone,
    energy: session.energy,
    soreness: session.soreness,
    notes: session.notes,
    exerciseLogs: logs.map((log) => ({
      ...log,
      setLogs: setsByLog.get(log.id) ?? [],
    })),
  };
}

async function buildTodayPlan(
  userId: string,
  today: string,
): Promise<SnapshotTodayPlan | null> {
  const cycle = await findActiveCycle(userId);
  if (!cycle) return null;

  const dayOffset = daysBetween(cycle.startsOn, today);
  // Before it starts or after it ends there is no "today" in this cycle. The
  // offset is not clamped: clamping would show day 13's workout every day for
  // as long as nobody built the next cycle.
  if (dayOffset < 0 || dayOffset >= CYCLE_LENGTH_DAYS) return null;

  const day = await findWorkoutDay(cycle.id, dayOffset);
  if (!day) return null;

  const [planned, groups] = await Promise.all([
    findPlannedExercises(day.id),
    findExerciseGroups(day.id),
  ]);

  const previous = await getPreviousPerformance(
    userId,
    planned.map((row) => row.exerciseId),
  );

  return {
    cycleId: cycle.id,
    cycleStartsOn: cycle.startsOn,
    date: today,
    dayOffset,
    workoutDayId: day.id,
    name: day.name,
    isRest: day.isRest,
    estimatedMinutes: day.estimatedMinutes,
    notes: day.notes,
    groups,
    plannedExercises: planned.map((row) => ({
      ...row,
      previousPerformance: previous.get(row.exerciseId) ?? null,
    })),
  };
}

/**
 * Names for the exercises today's plan and session reference — not the catalog.
 * The snapshot lives in IndexedDB on a phone; 3,240 rows of it would be a
 * replica, which PRODUCT_SPEC §14 explicitly says this is not.
 */
async function findExerciseNames(ids: string[]): Promise<SnapshotExerciseName[]> {
  if (ids.length === 0) return [];

  return db
    .select({
      id: exercises.id,
      name: exercises.name,
      modality: exercises.modality,
      laterality: exercises.laterality,
    })
    .from(exercises)
    .where(inArray(exercises.id, ids))
    .orderBy(exercises.name);
}

/**
 * Picks a zone that `Intl` will actually accept.
 *
 * `user_profiles.timezone` is plain unconstrained text and
 * `DEFAULT_TIMEZONE` is validated only as non-empty, so either can hold a
 * string that is not a real IANA zone — and `Intl.DateTimeFormat` throws
 * `RangeError` on one rather than degrading. Unguarded, one bad row turns this
 * endpoint into a 500, and this endpoint is the entire offline cache: the user
 * would be left unable to load a workout at all, on the one screen that is
 * supposed to work with no network.
 *
 * Falling back changes which calendar day the user is shown, which is wrong but
 * recoverable; failing the request is not. Both fallbacks are logged, because a
 * silently wrong day is its own bug report.
 */
function resolveTimeZone(profileTimeZone: string | undefined): string {
  if (profileTimeZone !== undefined && isUsableTimeZone(profileTimeZone)) {
    return profileTimeZone;
  }

  if (profileTimeZone !== undefined) {
    console.warn(
      `Profile timezone "${profileTimeZone}" is not a zone Intl recognises; ` +
        "falling back to the configured default.",
    );
  }

  if (isUsableTimeZone(env.DEFAULT_TIMEZONE)) return env.DEFAULT_TIMEZONE;

  console.warn(
    `DEFAULT_TIMEZONE "${env.DEFAULT_TIMEZONE}" is not a zone Intl recognises; ` +
      "falling back to UTC.",
  );

  // Always accepted, so this cannot itself throw.
  return "UTC";
}

function isUsableTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The calendar date in a given zone.
 *
 * `en-CA` formats as `YYYY-MM-DD`, which is the same shape as the `date`
 * columns. Doing this with UTC arithmetic instead would put a user in Chicago
 * on tomorrow's workout from six in the evening. The zone has already been
 * checked by `resolveTimeZone`, so this cannot throw.
 */
function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/** Whole days from one `YYYY-MM-DD` to another, both read as UTC midnight. */
function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
}
