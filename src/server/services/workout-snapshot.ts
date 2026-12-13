import type { SessionStartContext } from "@/domain/workouts/session-start-context";
import { readExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";
import "server-only";
import { and, asc, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";

import { db, type Database, type TransactionRunner } from "@/server/db/client";
import {
  bodyweightEntries,
  equipment,
  exerciseEquipment,
  exerciseMuscles,
  exercises,
  muscles,
  userProfiles,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { missedDaysFor } from "@/domain/planning/catch-up-missed-day";
import { countsAsTrained } from "@/domain/workouts/trained-session";
import { findCycleSessionStates } from "@/server/repositories/trained-sessions";
import {
  findActiveCycle,
  findLatestDraftCycle,
  hasEarlierCycle,
  findExerciseGroups,
  findPlannedExercises,
  findWorkoutDay,
  type ExerciseGroupRow,
  type PlannedExerciseRow,
} from "@/server/repositories/cycles";
import {
  countCompletedSessions,
  findActiveSession,
  findCompletedSessionStarts,
  findSessionExerciseLogs,
  findSessionSetLogs,
  type SessionExerciseLogRow,
  type SessionSetLogRow,
} from "@/server/repositories/session-reads";
import {
  getPreviousPerformance,
  type PreviousPerformance,
} from "@/server/services/previous-performance";
import {
  visibleExercisesFor,
  visibleExerciseSql,
} from "@/server/repositories/exercises";
import { findPatternSlugs } from "@/server/repositories/movement-patterns";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import { findFreestyleExerciseIds } from "@/server/repositories/user-exercise-preferences";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import { bucketFor, bucketForSlug } from "@/domain/planning/pattern-slugs";
import {
  DURATION_ESTIMATOR_VERSION,
  PROTECTION_POLICY_VERSION,
  TIME_BUDGET_SELECTOR_VERSION,
} from "@/domain/workouts/time-budget-variant";
import { dayCountOf } from "@/lib/cycles/cycle-length";
import { WORKOUT_PREPARATION_VERSION } from "@/lib/workouts/workout-preparation";
import { preparationProofFor } from "@/server/workouts/preparation-token";
import {
  getPrescriptions,
  type SnapshotPrescription,
} from "@/server/services/workout-prescriptions";
import { isUsableTimeZone, localDate, resolveTimeZone } from "@/server/time/zone";
import { weekStreak } from "@/lib/workouts/streak";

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

export type SnapshotExerciseLog = Omit<SessionExerciseLogRow, "substitutedAt"> & {
  substitutedAt: string | null;
  setLogs: SnapshotSetLog[];
};

export type SnapshotActiveSession = {
  startContext?: SessionStartContext | null | undefined;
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
  /** The engine's next target; null only in a snapshot cached before it existed. */
  prescription: SnapshotPrescription | null;
};

/** Finished sessions in the cycle and the run of weeks with a workout. */
export type SnapshotCycleProgress = {
  sessionsDone: number;
  streakWeeks: number;
};

export type SnapshotTodayPlan = {
  cycleId: string;
  planRevision: number;
  cycleStartsOn: string;
  /** Days the cycle runs, from its own dates: fourteen, or 11-19 for a first cycle. */
  cycleDayCount: number;
  /** The user's local date, which is what decides "today" (§2). */
  date: string;
  dayOffset: number;
  workoutDayId: string;
  /**
   * A workout finished for another date remains completed when its day moves
   * here. A finish for this very date is `completedToday`, edited plan or not.
   */
  completedSessionId?: string | null | undefined;
  /**
   * The newest finished session on this very plan day, whatever revision it
   * ran under, so Today can say "Done today" after a finish on the current
   * plan. Null when the day has not been trained; absent only in a snapshot
   * cached before it existed.
   */
  completedToday?: { sessionId: string; endedAt: string } | null | undefined;
  /**
   * Skipped workouts a catch-up could bring to today, most recent first; null
   * when there are none or something holds the offer. See the schema in
   * `snapshot.ts`.
   */
  catchUp?: { missed: { date: string; name: string | null }[] } | null | undefined;
  /** Signed slot/group/pattern facts a shorter version may be chosen from. */
  preparation?: string | null | undefined;
  name: string | null;
  isRest: boolean;
  estimatedMinutes: number | null;
  notes: string | null;
  groups: ExerciseGroupRow[];
  plannedExercises: SnapshotPlannedExercise[];
  progress: SnapshotCycleProgress;
};

export type SnapshotExerciseName = {
  id: string;
  name: string;
  modality: string;
  /** Nullable in the column; absence reads as bilateral. */
  laterality: string | null;
  /** A set of it records assistance, never a load; see `exercises.assisted`. */
  assisted: boolean;
  /** The exercises this one is offered as a substitute for; see §2 of snapshot.ts. */
  substitutionFor: string[];
  /** `exercise_media.storage_path` for the animation, null where there is none. */
  mediaGifPath: string | null;
  /** The still frame a paused animation falls back to. */
  mediaImagePath: string | null;
  /** The catalog address, for the preview's link to `/library/[slug]`. */
  slug: string;
  /** The catalog's YouTube demonstrations, links only; see snapshot.ts. */
  demoVideos: { url: string; position: number }[];
  /** Present, and true, only for an exercise the library has retired. */
  retired?: true;
  /** Moved against an external load, from its equipment; see `LOADED_EQUIPMENT`. */
  takesLoad: boolean;
  /** The catalogue's words about it, for the exercises the workout references only. */
  details?: SnapshotExerciseDetails;
};

/** Text only; see `details` in snapshot.ts. */
export type SnapshotExerciseDetails = {
  description: string | null;
  primaryMuscles: string[];
  secondaryMuscles: string[];
  equipment: string[];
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
  bodyweightKg: string | null;
  /** The local date that bodyweight was measured on, so the logger can tell today's from an old one. */
  bodyweightRecordedOn: string | null;
  /** How long the logger rests the user after a set, absent a per-exercise value. */
  restTimerDefaultSeconds: number;
  /** Whether the logger asks to hold the screen awake (PWA.md §3). */
  wakeLockEnabled: boolean;
  /**
   * The zone that decided `todayPlan.date`: the profile's, resolved, with the
   * configured default and then UTC behind it.
   *
   * The resolved value rather than the stored one, because the device compares
   * its saved date against today in this zone — handed the raw column it would
   * either read no zone at all (no profile row) or a zone the server never
   * used, and would then be unable to tell a copy for today from a copy for
   * yesterday. Nullable only as the type's own default; every snapshot this
   * service builds states a zone.
   */
  timezone: string | null;
  /**
   * The day an active cycle begins, when that day is still ahead. Null
   * whenever there is a plan for today, so the logger only sees it in the one
   * case it changes what to say: a cycle written for a later start, where
   * "nothing planned today" would read as a fault and offer to plan again.
   */
  upcomingCycleStartsOn: string | null;
  /**
   * Whether the user has an earlier plan behind the one that is waiting, so the
   * card can say "your new plan" rather than "your first cycle". False whenever
   * `upcomingCycleStartsOn` is null.
   */
  upcomingCycleHasEarlierPlan: boolean;
  /**
   * The last day of an active cycle whose days are all behind the user, when
   * nobody has reviewed it yet. Offline there is no cycle list to ask, so this
   * is what lets Today say the cycle ended instead of "nothing planned".
   * Null whenever there is a plan for today or no such cycle.
   */
  endedCycleEndsOn: string | null;
  /**
   * The user's newest saved-but-unstarted plan, when they have no live cycle
   * and nothing is planned today. Offline there is no plan list to ask, so this
   * is what lets Today summarise the draft and link to it instead of saying
   * "nothing planned". Null whenever a live cycle exists or there is no draft.
   */
  draftCycle: SnapshotDraftCycle | null;
  /**
   * The exercises the user is likeliest to pick for a workout outside the plan:
   * favourites first, then the most recently trained, at most
   * `FREESTYLE_EXERCISES_IN_SNAPSHOT`. Always computed, whatever today holds, so
   * a copy cached on a training day still serves an offline rest day. Every id
   * is also in `exerciseNames`, which is where its name and modality come from.
   * The order is the order the picker shows.
   */
  freestyleExerciseIds: string[];
};

export type SnapshotDraftCycle = {
  id: string;
  startsOn: string;
  endsOn: string;
  goal: string | null;
  dayCount: number;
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
  bodyweightKg: null,
  bodyweightRecordedOn: null,
  restTimerDefaultSeconds: 120,
  wakeLockEnabled: true,
  // Overwritten with the resolved zone wherever these defaults are used: the
  // column has no default zone, but the day was still decided in one.
  timezone: null,
  upcomingCycleStartsOn: null,
  upcomingCycleHasEarlierPlan: false,
  endedCycleEndsOn: null,
  draftCycle: null,
  freestyleExerciseIds: [],
};

/**
 * How many exercises the offline "Log a workout" list holds.
 *
 * The list is part of the payload the phone re-downloads on every refresh, and
 * thirty rows is a list a thumb can scan. Search online covers the rest of the
 * library. Raise it only with that payload in mind.
 */
const FREESTYLE_EXERCISES_IN_SNAPSHOT = 30;

/** How far back the week streak looks: a year of weeks is as long as it shows. */
const STREAK_LOOKBACK_DAYS = 53 * 7;

type SnapshotReader = TransactionRunner & Pick<Database, "execute">;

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
  // A single MVCC view includes profile, plan revision, prescriptions and logs.
  // Concurrent plan/session changes may commit without making this cache torn.
  return db.transaction((tx) => buildWorkoutSnapshot(userId, now, tx), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}

async function buildWorkoutSnapshot(
  userId: string,
  now: Date,
  tx: SnapshotReader,
): Promise<WorkoutSnapshot> {
  // A transaction owns one connection; issue its queries serially.
  const settings = await findProfileSnapshotSettings(userId, tx);
  const bodyweight = await findLatestBodyweight(userId, tx);
  const timezone = resolveTimeZone(settings?.timezone);
  const today = localDate(now, timezone);

  const activeSession = await buildActiveSession(userId, tx);
  const todayPlan = await buildTodayPlan(
    userId,
    today,
    now,
    timezone,
    settings?.unitSystem ?? DEFAULT_PREFERENCES.unitSystem,
    tx,
  );

  /**
   * Asked only when today has no plan: with one, the cycle has plainly started.
   */
  const upcoming = todayPlan === null ? await findActiveCycle(userId, tx) : null;
  const upcomingCycleStartsOn =
    upcoming && upcoming.startsOn > today ? upcoming.startsOn : null;
  const endedCycleEndsOn = upcoming && upcoming.endsOn < today ? upcoming.endsOn : null;
  const upcomingCycleHasEarlierPlan =
    upcoming && upcomingCycleStartsOn !== null
      ? await hasEarlierCycle(userId, upcoming.id, tx)
      : false;

  // Only with no live cycle at all: a cycle that is waiting or has run out is
  // already what Today says, and the draft is then one of several plans.
  const draftCycle =
    todayPlan === null && upcoming === undefined
      ? ((await findLatestDraftCycle(userId, tx)) ?? null)
      : null;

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

  const freestyleExerciseIds = await findFreestyleExerciseIds(
    userId,
    FREESTYLE_EXERCISES_IN_SNAPSHOT,
    tx,
  );

  // The plan's and the session's exercises anchor the substitution shortlists.
  // The freestyle list needs names too but is no anchor, so it joins the names
  // query and stays out of the shortlist query below.
  const anchors = await findExerciseNames(
    [...new Set([...referenced, ...freestyleExerciseIds])],
    userId,
    tx,
  );

  const details = await findExerciseDetails([...referenced], userId, tx);

  return {
    activeSession,
    todayPlan: withoutAssistedLoadTargets(todayPlan, anchors),
    exerciseNames: withSubstitutionCandidates(
      anchors.map((row) => {
        const text = details.get(row.id);
        return text === undefined ? row : { ...row, details: text };
      }),
      await findSubstitutionCandidates(userId, [...referenced], tx),
    ),
    preferences: settings
      ? {
          unitSystem: settings.unitSystem,
          effortScale: settings.effortScale,
          bodyweightKg: bodyweight?.weightKg ?? null,
          bodyweightRecordedOn: bodyweight?.measuredOn ?? null,
          restTimerDefaultSeconds: settings.restTimerDefaultSeconds,
          wakeLockEnabled: settings.wakeLockEnabled,
          timezone,
          upcomingCycleStartsOn,
          upcomingCycleHasEarlierPlan,
          endedCycleEndsOn,
          draftCycle,
          freestyleExerciseIds,
        }
      : {
          ...DEFAULT_PREFERENCES,
          bodyweightKg: bodyweight?.weightKg ?? null,
          bodyweightRecordedOn: bodyweight?.measuredOn ?? null,
          timezone,
          upcomingCycleStartsOn,
          upcomingCycleHasEarlierPlan,
          endedCycleEndsOn,
          draftCycle,
          freestyleExerciseIds,
        },
  };
}

/**
 * The newest measurement and the day it was taken. The date rides along so
 * the logger can ask for a fresh weigh-in on a day that has none without a
 * network round trip — the check-in that would answer it is queued offline.
 */
async function findLatestBodyweight(
  userId: string,
  tx: SnapshotReader,
): Promise<{ weightKg: string; measuredOn: string } | null> {
  const [row] = await tx
    .select({
      weightKg: bodyweightEntries.weightKg,
      measuredOn: bodyweightEntries.measuredOn,
    })
    .from(bodyweightEntries)
    .where(eq(bodyweightEntries.userId, userId))
    .orderBy(desc(bodyweightEntries.measuredOn), desc(bodyweightEntries.createdAt))
    .limit(1);

  return row ?? null;
}

async function buildActiveSession(
  userId: string,
  tx: SnapshotReader,
): Promise<SnapshotActiveSession | null> {
  const session = await findActiveSession(userId, tx);
  if (!session) return null;

  const logs = await findSessionExerciseLogs(session.id, tx);
  const sets = await findSessionSetLogs(session.id, tx);

  const setsByLog = new Map<string, SnapshotSetLog[]>();
  for (const set of sets) {
    const bucket = setsByLog.get(set.exerciseLogId) ?? [];
    bucket.push({ ...set, completedAt: set.completedAt?.toISOString() ?? null });
    setsByLog.set(set.exerciseLogId, bucket);
  }

  return {
    id: session.id,
    startContext: session.startContext,
    cycleId: session.cycleId,
    workoutDayId: session.workoutDayId,
    startedAt: session.startedAt.toISOString(),
    timezone: session.timezone,
    energy: session.energy,
    soreness: session.soreness,
    notes: session.notes,
    exerciseLogs: logs.map((log) => ({
      ...log,
      targetSnapshot: readExerciseTargetSnapshot(log.targetSnapshot),
      substitutedAt: log.substitutedAt?.toISOString() ?? null,
      setLogs: setsByLog.get(log.id) ?? [],
    })),
  };
}

async function buildTodayPlan(
  userId: string,
  today: string,
  now: Date,
  timeZone: string,
  unitSystem: SnapshotPreferences["unitSystem"],
  tx: SnapshotReader,
): Promise<SnapshotTodayPlan | null> {
  const cycle = await findActiveCycle(userId, tx);
  if (!cycle) return null;

  const dayOffset = daysBetween(cycle.startsOn, today);
  // Before it starts or after it ends there is no "today" in this cycle. The
  // offset is not clamped: clamping would show the last day's workout every day
  // for as long as nobody built the next cycle. The end is the cycle's own —
  // a stored cycle runs eleven to nineteen days when first made and may grow
  // to twenty-eight through an extension (DATA_MODEL.md).
  if (dayOffset < 0 || dayOffset >= dayCountOf(cycle.startsOn, cycle.endsOn))
    return null;

  const day = await findWorkoutDay(cycle.id, dayOffset, tx);
  if (!day) return null;

  const planned = await findPlannedExercises(day.id, tx);
  const groups = await findExerciseGroups(day.id, tx);
  const progress = await buildCycleProgress(userId, cycle.id, now, timeZone, tx);
  const previous = await getPreviousPerformance(
    userId,
    planned.map((row) => row.exerciseId),
    tx,
  );
  const prescriptions = await getPrescriptions(
    userId,
    planned,
    unitSystem,
    { dayName: day.name, now },
    tx,
  );
  const [completed] = await tx
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.cycleId, cycle.id),
        eq(workoutSessions.workoutDayId, day.id),
        eq(workoutSessions.status, "completed"),
        ne(workoutSessions.originalPlanRevision, cycle.revision),
        // Only a finish for another date is a moved workout. One for this date
        // under an older revision is today's own, done before a plan edit.
        sql`${workoutSessions.originalPlannedFor} is distinct from ${today}::date`,
      ),
    )
    .orderBy(desc(workoutSessions.completedAt), desc(workoutSessions.id))
    .limit(1);
  // The same match without the revision filter: a finish on the plan as it
  // stands is "done today", which the moved-workout lookup above cannot say.
  const [finishedToday] = await tx
    .select({
      id: workoutSessions.id,
      completedAt: workoutSessions.completedAt,
      startedAt: workoutSessions.startedAt,
    })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.cycleId, cycle.id),
        eq(workoutSessions.workoutDayId, day.id),
        eq(workoutSessions.status, "completed"),
      ),
    )
    .orderBy(desc(workoutSessions.completedAt), desc(workoutSessions.id))
    .limit(1);

  const exerciseIds = [...new Set(planned.map((row) => row.exerciseId))];
  const slugs = await findPatternSlugs(exerciseIds, tx);
  const cardioExerciseIds = await findCardioExerciseIds(exerciseIds, userId, tx);

  return {
    cycleId: cycle.id,
    planRevision: cycle.revision,
    cycleStartsOn: cycle.startsOn,
    cycleDayCount: dayCountOf(cycle.startsOn, cycle.endsOn),
    date: today,
    dayOffset,
    workoutDayId: day.id,
    ...(completed ? { completedSessionId: completed.id } : {}),
    catchUp: await buildCatchUp(userId, cycle, today, tx),
    completedToday: finishedToday
      ? {
          sessionId: finishedToday.id,
          endedAt: (finishedToday.completedAt ?? finishedToday.startedAt).toISOString(),
        }
      : null,
    preparation: buildPreparationProof({
      userId,
      cycle,
      dayId: day.id,
      isRest: day.isRest,
      today,
      planned,
      groups,
      slugs,
      cardioExerciseIds,
    }),
    name: day.name,
    isRest: day.isRest,
    estimatedMinutes: await liveEstimatedMinutes(
      userId,
      day,
      planned,
      groups,
      slugs,
      tx,
    ),
    notes: day.notes,
    groups,
    // The load's source has done its work in the prescription; the snapshot, and
    // the start context frozen from it, stay as they were.
    plannedExercises: planned.map(({ targetLoadSource: _source, ...row }) => ({
      ...row,
      previousPerformance: previous.get(row.exerciseId) ?? null,
      prescription: prescriptions.get(row.id) ?? null,
    })),
    progress,
  };
}

/**
 * The skipped workouts the server would let the user bring to today.
 *
 * The same rule the catch-up preview applies, through the same domain function,
 * so Today never offers a day the preview then refuses: a day trained today, a
 * workout left open anywhere on the plan, a plan with no available days, and a
 * missed day already trained all empty it. Two small reads beside the plan's own
 * days; the plan's exercises are not touched.
 */
async function buildCatchUp(
  userId: string,
  cycle: { id: string; startsOn: string },
  today: string,
  tx: SnapshotReader,
): Promise<SnapshotTodayPlan["catchUp"]> {
  if (daysBetween(cycle.startsOn, today) < 1) return null;

  const [profile] = await tx
    .select({ availableDays: userProfiles.availableDays })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId));
  if (!profile?.availableDays?.length) return null;

  const sessions = await findCycleSessionStates(tx, userId, cycle.id);
  if (sessions.some((session) => session.status === "active")) return null;

  const days = await tx
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycle.id));
  const missed = missedDaysFor({
    startsOn: cycle.startsOn,
    today,
    days,
    trainedDayIds: sessions.flatMap((session) =>
      session.workoutDayId && countsAsTrained(session) ? [session.workoutDayId] : [],
    ),
  });
  return missed.length === 0
    ? null
    : { missed: missed.map(({ date, name }) => ({ date, name })) };
}

/**
 * The day's length as today's estimator reads it, rather than the number stored
 * when the plan was written.
 *
 * The stored value was computed by whichever estimator was current then, and a
 * plan outlives several: showing it would put one number on Today and another
 * in the shorter-workout chooser, which always scores the plan afresh. A rest
 * day or a day with nothing planned keeps what is stored.
 */
async function liveEstimatedMinutes(
  userId: string,
  day: { estimatedMinutes: number | null },
  planned: PlannedExerciseRow[],
  groups: ExerciseGroupRow[],
  slugs: ReadonlyMap<string, string | null>,
  tx: SnapshotReader,
): Promise<number | null> {
  if (planned.length === 0) return day.estimatedMinutes;

  const lateralities = new Map(
    (
      await tx
        .select({ id: exercises.id, laterality: exercises.laterality })
        .from(exercises)
        .where(
          and(
            inArray(exercises.id, [...new Set(planned.map((row) => row.exerciseId))]),
            visibleExercisesFor(userId),
          ),
        )
    ).map((row) => [row.id, row.laterality]),
  );

  return estimateDayMinutes({
    groups: groups.map((group) => ({
      id: group.id,
      kind: group.kind,
      restSecondsAfter: group.restSecondsAfter,
    })),
    exercises: planned.map((row) => ({
      ...row,
      laterality: lateralities.get(row.exerciseId),
      patternBucket: bucketForSlug(slugs.get(row.exerciseId)),
    })),
  });
}

/**
 * The signed facts today's plan may be shortened from, or null when there is
 * nothing to shorten.
 *
 * Issued alongside the ordinary refresh rather than from a table of its own:
 * the facts are already in the rows this function just read, and persisting a
 * second copy would need a revision bump and a rewrite of history to stay true.
 * Nothing is written — the token is a pure function of the plan state above, so
 * two refreshes of the same revision of the same day produce the same bytes and
 * a focus refetch cannot invalidate a preview the user is looking at.
 */
function buildPreparationProof(input: {
  userId: string;
  cycle: { id: string; revision: number };
  dayId: string;
  isRest: boolean;
  today: string;
  planned: PlannedExerciseRow[];
  groups: ExerciseGroupRow[];
  slugs: ReadonlyMap<string, string | null>;
  cardioExerciseIds: ReadonlySet<string>;
}): string | null {
  if (input.isRest || input.planned.length === 0) return null;

  const { slugs } = input;

  return preparationProofFor({
    version: WORKOUT_PREPARATION_VERSION,
    userId: input.userId,
    cycleId: input.cycle.id,
    workoutDayId: input.dayId,
    planRevision: input.cycle.revision,
    plannedFor: input.today,
    selectorVersion: TIME_BUDGET_SELECTOR_VERSION,
    protectionPolicyVersion: PROTECTION_POLICY_VERSION,
    durationEstimatorVersion: DURATION_ESTIMATOR_VERSION,
    groups: input.groups.map((group) => ({
      id: group.id,
      kind: group.kind,
      restSecondsAfter: group.restSecondsAfter,
      position: group.position,
    })),
    slots: input.planned.map((row) => {
      const slug = slugs.get(row.exerciseId);
      return {
        id: row.id,
        exerciseId: row.exerciseId,
        position: row.position,
        groupId: row.groupId,
        // An exercise the catalog never ranked has no bucket at all, which the
        // selector reads as a reason to keep the work rather than as licence to
        // drop it. Guessing from today's live taxonomy would be worse: the
        // answer would change under a queued start.
        patternBucket: typeof slug === "string" ? bucketFor(slug) : null,
        // The exercise's own modality, the identity a plan rewrite protects
        // cardio by. A loaded carry is not cardio, whatever bucket it shares.
        cardio: input.cardioExerciseIds.has(row.exerciseId),
      };
    }),
  });
}

/**
 * Each session is placed on the calendar of the zone it was logged in, falling
 * back to the profile's: a workout finished at 23:30 in Chicago belongs to that
 * day, whatever UTC says.
 */
async function buildCycleProgress(
  userId: string,
  cycleId: string,
  now: Date,
  timeZone: string,
  tx: SnapshotReader,
): Promise<SnapshotCycleProgress> {
  const since = new Date(now.getTime() - STREAK_LOOKBACK_DAYS * 86_400_000);
  const sessionsDone = await countCompletedSessions(cycleId, tx);
  const starts = await findCompletedSessionStarts(userId, since, tx);

  const dates = starts.map((session) =>
    localDate(
      session.startedAt,
      session.timezone !== null && isUsableTimeZone(session.timezone)
        ? session.timezone
        : timeZone,
    ),
  );

  return { sessionsDone, streakWeeks: weekStreak(dates, localDate(now, timeZone)) };
}

/**
 * Names for the exercises today's plan and session reference — not the catalog.
 * The snapshot lives in IndexedDB on a phone; 3,240 rows of it would be a
 * replica, which PRODUCT_SPEC §14 explicitly says this is not.
 */
function mediaPath(kind: "gif" | "image"): SQL<string | null> {
  return sql<string | null>`(
    select em.storage_path
    from exercise_media em
    where em.exercise_id = exercises.id
      and em.kind = ${kind}
      and em.storage_path is not null
    order by em.position, em.id
    limit 1
  )`;
}

/**
 * An exercise's YouTube demonstrations as a JSON array, `[]` when it has none.
 * Only https rows are sent: the column is importer-filled text, and the client
 * checks the host again before drawing a link.
 *
 * `exerciseId` is raw SQL naming the outer row, as in `mediaPath`: an
 * interpolated Drizzle column renders unqualified here, and inside this
 * subquery a bare `"id"` would bind to `exercise_media.id` and match nothing.
 */
function demoVideos(exerciseId: SQL): SQL<{ url: string; position: number }[]> {
  return sql<{ url: string; position: number }[]>`coalesce((
    select json_agg(
      json_build_object('url', em.external_url, 'position', em.position)
      order by em.position, em.id
    )
    from exercise_media em
    where em.exercise_id = ${exerciseId}
      and em.kind = 'external_demo_url'
      and em.external_url like 'https://%'
  ), '[]'::json)`;
}

/**
 * The equipment that puts an external load on a movement, by catalogue slug.
 *
 * One closed list, because nothing else on the device can say whether a set
 * with reps and no weight is a slip: the catalogue files many bench, box, band
 * and bar moves as strength, and an exercise's name is no evidence. A value not
 * listed here (bodyweight, bands, benches, boxes, bars, rings, sliders, balls to
 * lean on, cardio machines, and anything the catalogue adds later) means "not
 * loaded", so the logger asks nothing rather than asking wrongly. An exercise
 * takes a load when any of its equipment, primary or secondary, is listed: a
 * slider lunge holding a kettlebell is loaded by the kettlebell.
 *
 * Doubtful values are left out on purpose: a tyre, a sledgehammer and an
 * Indian club have a fixed weight the lifter rarely knows, and battle ropes
 * carry none.
 */
export const LOADED_EQUIPMENT: readonly string[] = [
  "barbell",
  "bulgarian-bag",
  "cable",
  "clubbell",
  "dumbbell",
  "ez-bar",
  "heavy-sandbag",
  "kettlebell",
  "landmine",
  "macebell",
  "medicine-ball",
  "sandbag",
  "slam-ball",
  "sled",
  "trap-bar",
  "wall-ball",
  "weight-plate",
];

/**
 * Whether the exercise named by `exerciseId` takes a load. Raw SQL naming the
 * outer row, for the reason `demoVideos` gives.
 */
function takesLoad(exerciseId: SQL): SQL<boolean> {
  return sql<boolean>`exists (
    select 1
    from exercise_equipment xe
    join equipment q on q.id = xe.equipment_id
    where xe.exercise_id = ${exerciseId}
      and q.slug in (${sql.join(
        LOADED_EQUIPMENT.map((slug) => sql`${slug}`),
        sql`, `,
      )})
  )`;
}

/**
 * The text details of the exercises the workout references, so a details sheet
 * can open offline, keyed by exercise id. Muscles are named in the catalogue's
 * order of importance: the broad group and the specific muscle first, then the
 * secondary and tertiary ones. Equipment is primary first, then by name.
 */
async function findExerciseDetails(
  ids: string[],
  userId: string,
  tx: SnapshotReader,
): Promise<Map<string, SnapshotExerciseDetails>> {
  if (ids.length === 0) return new Map();

  // One transaction, one connection: the three reads go one after another.
  const rows = await tx
    .select({ id: exercises.id, description: exercises.description })
    .from(exercises)
    .where(and(inArray(exercises.id, ids), visibleExercisesFor(userId)));
  const muscleRows = await tx
    .select({
      exerciseId: exerciseMuscles.exerciseId,
      name: muscles.name,
      role: exerciseMuscles.role,
    })
    .from(exerciseMuscles)
    .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId))
    .where(inArray(exerciseMuscles.exerciseId, ids))
    .orderBy(
      sql`case ${exerciseMuscles.role}
        when 'target' then 0 when 'primary' then 1
        when 'secondary' then 2 else 3 end`,
      asc(muscles.name),
    );
  const equipmentRows = await tx
    .select({ exerciseId: exerciseEquipment.exerciseId, name: equipment.name })
    .from(exerciseEquipment)
    .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId))
    .where(inArray(exerciseEquipment.exerciseId, ids))
    .orderBy(asc(exerciseEquipment.role), asc(equipment.name));

  const details = new Map<string, SnapshotExerciseDetails>(
    rows.map((row) => [
      row.id,
      {
        description: row.description?.trim() ? row.description.trim() : null,
        primaryMuscles: [],
        secondaryMuscles: [],
        equipment: [],
      },
    ]),
  );
  const addOnce = (list: string[], name: string) => {
    if (!list.includes(name)) list.push(name);
  };
  for (const row of muscleRows) {
    const entry = details.get(row.exerciseId);
    if (entry === undefined) continue;
    addOnce(
      row.role === "target" || row.role === "primary"
        ? entry.primaryMuscles
        : entry.secondaryMuscles,
      row.name,
    );
  }
  for (const row of equipmentRows) {
    const entry = details.get(row.exerciseId);
    if (entry !== undefined) addOnce(entry.equipment, row.name);
  }

  return details;
}

/**
 * Today's plan with the load target of every assisted exercise left out.
 *
 * A set of an assisted exercise records assistance and never a load, so the
 * logger has no Load control for it and a load target would be a number nothing
 * reads. A plan can still hold one (a starting weight seeded before the
 * exercise was flagged, an editor save), and the plan validators allow it, so
 * it is withheld here rather than shown on the Today card and the set row. The
 * stored plan row keeps it; an assistance target is untouched.
 */
function withoutAssistedLoadTargets(
  plan: SnapshotTodayPlan | null,
  names: readonly { id: string; assisted: boolean }[],
): SnapshotTodayPlan | null {
  const assisted = new Set(
    names.filter((name) => name.assisted).map((name) => name.id),
  );
  if (plan === null || assisted.size === 0) return plan;

  return {
    ...plan,
    plannedExercises: plan.plannedExercises.map((row) =>
      assisted.has(row.exerciseId) && row.targetLoadKg !== null
        ? { ...row, targetLoadKg: null }
        : row,
    ),
  };
}

/** Which of these exercises the user would log as cardio. */
async function findCardioExerciseIds(
  ids: string[],
  userId: string,
  tx: SnapshotReader,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();

  const rows = await tx
    .select({ id: exercises.id })
    .from(exercises)
    .where(
      and(
        inArray(exercises.id, ids),
        eq(exercises.modality, "cardio"),
        visibleExercisesFor(userId),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

async function findExerciseNames(
  ids: string[],
  userId: string,
  tx: SnapshotReader,
): Promise<SnapshotExerciseName[]> {
  if (ids.length === 0) return [];

  const rows = await tx
    .select({
      id: exercises.id,
      name: exercises.name,
      slug: exercises.slug,
      active: exercises.active,
      modality: exercises.modality,
      laterality: exercises.laterality,
      assisted: exercises.assisted,
      // Correlated subqueries rather than two joins: `exercise_media` holds
      // several rows per exercise (the workbook's demo links among them), and
      // joining would multiply the name rows this query exists to produce.
      mediaGifPath: mediaPath("gif"),
      mediaImagePath: mediaPath("image"),
      demoVideos: demoVideos(sql`exercises.id`),
      takesLoad: takesLoad(sql`exercises.id`),
    })
    .from(exercises)
    .where(and(inArray(exercises.id, ids), visibleExercisesFor(userId)))
    .orderBy(exercises.name);

  return rows.map(({ active, ...row }) => ({
    ...row,
    substitutionFor: [],
    ...(active ? {} : { retired: true as const }),
  }));
}

/**
 * How many substitutes each exercise in the workout may offer.
 *
 * The number is the whole reason a picker can work offline at all. §14 says the
 * snapshot is not a replica, and "every exercise sharing this one's modality and
 * laterality" is 1,534 rows for the commonest bucket — a replica by any reading.
 * Twelve is a list a thumb can scan, and six exercises in a day is at most 72
 * extra rows of four small fields against a 3,240-row catalog.
 *
 * Raise it only with the phone in mind: this is the payload re-downloaded on
 * every refresh.
 */
const SUBSTITUTION_CANDIDATES_PER_EXERCISE = 12;

/**
 * How long a computed shortlist is reused, and how many are kept.
 *
 * Ten minutes bounds how stale one can be for the things the version stamp does
 * not see (the catalog's own muscles, equipment, patterns and media, which change
 * only when the catalog is imported); the entry cap keeps a long-running process
 * from collecting one per exercise per user forever.
 */
const SHORTLIST_TTL_MS = 10 * 60_000;
const SHORTLIST_MAX_ENTRIES = 2_000;

type ShortlistEntry = { expiresAt: number; candidates: SnapshotExerciseName[] };

/**
 * Process-local, keyed `user | version | anchor`. The version is part of the key,
 * so a change in what the shortlist depends on simply stops matching: nothing
 * has to be invalidated, and an entry for an old version ages out.
 */
const shortlistCache = new Map<string, ShortlistEntry>();

/** Empties the cache. For tests, which change the catalog underneath it. */
export function resetSubstitutionCache(): void {
  shortlistCache.clear();
}

/**
 * What a user's shortlists depend on that can change without the plan changing,
 * as one short string.
 *
 * Two parts, both read in one statement. The equipment the user owns, as a hash
 * of its ids: the "every equipment is owned" filter is the shortlist's main
 * input, and it is the thing the user edits. And the library they can see (the
 * catalog plus their own exercises) summarised as how many rows, how many of
 * them are active, and the newest `updated_at`: a custom exercise created, edited
 * or retired, or a catalog exercise retired, shows up as a different string.
 */
async function shortlistVersion(userId: string, tx: SnapshotReader): Promise<string> {
  const { rows } = await tx.execute<{ equipment: string; library: string }>(sql`
    select
      coalesce((
        select md5(string_agg(ue.equipment_id::text, ',' order by ue.equipment_id))
        from user_equipment ue
        where ue.user_id = ${userId}::uuid
      ), '') as equipment,
      (
        select count(*)::text
          || '/' || (count(*) filter (where e.active))::text
          || '/' || coalesce(max(e.updated_at)::text, '')
        from exercises e
        where ${visibleExerciseSql("e", userId)}
      ) as library
  `);

  const [row] = rows;
  return row === undefined ? "none" : `${row.equipment}|${row.library}`;
}

/**
 * The shortlist of each anchor, from the cache where it is current and from
 * `queryShortlists` for the rest.
 *
 * Shortlists are independent per anchor (the ranking partitions by anchor), so
 * they are cached per anchor: a workout that gains one substituted exercise
 * asks the database about that one. Today's plan changes every day and the
 * shortlist's inputs almost never do, so what each refresh used to recompute from
 * scratch (the heaviest statement in the snapshot) is now a lookup.
 *
 * Anchors are walked in id order, which is the order `queryShortlists` returns
 * them in, so a cached answer and a fresh one fold into the same snapshot bytes
 * (the snapshot's validator depends on that).
 */
async function findSubstitutionCandidates(
  userId: string,
  anchorIds: string[],
  tx: SnapshotReader,
  nowMs: number = Date.now(),
): Promise<{ anchorId: string; candidate: SnapshotExerciseName }[]> {
  if (anchorIds.length === 0) return [];

  const anchors = [...new Set(anchorIds)].sort();
  const prefix = `${userId}|${await shortlistVersion(userId, tx)}|`;

  const found = new Map<string, SnapshotExerciseName[]>();
  const missing: string[] = [];
  for (const anchorId of anchors) {
    const entry = shortlistCache.get(`${prefix}${anchorId}`);
    if (entry !== undefined && entry.expiresAt > nowMs) {
      found.set(anchorId, entry.candidates);
    } else {
      missing.push(anchorId);
    }
  }

  if (missing.length > 0) {
    const fresh = new Map<string, SnapshotExerciseName[]>(
      missing.map((anchorId) => [anchorId, []]),
    );
    for (const { anchorId, candidate } of await queryShortlists(userId, missing, tx)) {
      fresh.get(anchorId)?.push(candidate);
    }

    for (const [anchorId, candidates] of fresh) {
      const key = `${prefix}${anchorId}`;
      // Re-inserted so the entry is the newest in iteration order, which is the
      // order the cap evicts in.
      shortlistCache.delete(key);
      shortlistCache.set(key, { expiresAt: nowMs + SHORTLIST_TTL_MS, candidates });
      found.set(anchorId, candidates);
    }
    for (const key of shortlistCache.keys()) {
      if (shortlistCache.size <= SHORTLIST_MAX_ENTRIES) break;
      shortlistCache.delete(key);
    }
  }

  return anchors.flatMap((anchorId) =>
    (found.get(anchorId) ?? []).map((candidate) => ({ anchorId, candidate })),
  );
}

/**
 * A bounded, ranked shortlist of what each exercise in the workout could be
 * swapped for, resolved with no network once it is in the snapshot.
 *
 * One statement, capped in SQL by a window function rather than in application
 * code, because the pre-cap pool is what would otherwise cross the wire from
 * Postgres: a Knee Dominant unilateral anchor reaches 259 performable rows even
 * after the equipment filter, and 792 without it.
 *
 * Three narrowings, and each earns its place:
 *
 * - **Same modality, laterality and assisted flag.** This is what lets the
 *   logger keep drawing the same controls under a set someone is part-way
 *   through: `setVariantFor` reads modality and the flag and `sidesFor` reads
 *   laterality, so a substitute matching all three cannot change the shape of the
 *   row mid-exercise (a Load box appearing under assistance already typed).
 * - **Same ranked movement pattern**, falling back to a shared primary muscle
 *   for the 62 active exercises that have no rank-1 pattern. Without the
 *   fallback those exercises would offer a control that opens an empty list.
 * - **Every equipment the exercise needs is owned.** Not "at least one": with a
 *   barbell and no rack, an exercise needing both is not something the user can
 *   perform, and offering it is the same lie the equipment list exists to
 *   prevent. `exercise_equipment.role` is `primary`/`secondary`, not
 *   required/optional, so both count.
 *
 * **The cap is spread across equipment families, and ordered within each by how
 * much muscle it shares with the anchor.** Ordering the whole pool by name looks
 * neutral and is not, because a name begins with its equipment: measured on the
 * real catalog, a bench press then offers twelve barbell permutations differing
 * only by grip and bench angle, while the first dumbbell alternative ranks 27th
 * and every ring variant ranks past 30 — all cut. Somebody substitutes because
 * the barbell is taken, so that shortlist answers a question nobody asked, and
 * the picker's filter box makes it worse by searching only the twelve.
 *
 * Muscle overlap is the tiebreak WITHIN a family, because a wide movement
 * pattern is a coarse match on its own: the worst bucket offered ballistic
 * thrusters and snatches as substitutes for a split squat, all sharing "Knee
 * Dominant" and little else.
 *
 * It is deliberately NOT a filter, and the temptation to promote it to one is
 * worth heading off. The muscle taxonomy is coarser than it looks: measured
 * against a barbell bench press, "EZ Bar Close Grip Bench Press" shares ZERO
 * primary muscles with it while "Battle Rope Power Slam to Burpee" shares one.
 * A `shared >= 1` predicate would therefore drop an obviously good substitute
 * and keep an obviously poor one. As a tiebreak the signal is free; as a gate it
 * would be actively wrong until the taxonomy improves.
 *
 * So each family contributes its closest match before any family contributes a
 * second. Fully deterministic — the id breaks every tie, and an unstable ranking
 * would hand back a different shortlist on every refresh and rewrite the
 * snapshot for no reason.
 *
 * The display order is unaffected: `withSubstitutionCandidates` sorts the merged
 * list by name, so this decides WHICH twelve are carried, not how they read.
 *
 * A user who owns no equipment gets no candidates, because every exercise in the
 * catalog carries at least one equipment row. That is the honest answer and it
 * only arises before onboarding has run.
 */
async function queryShortlists(
  userId: string,
  anchorIds: string[],
  tx: SnapshotReader,
): Promise<{ anchorId: string; candidate: SnapshotExerciseName }[]> {
  const rows = await tx.execute<{
    anchor_id: string;
    id: string;
    name: string;
    modality: string;
    laterality: string | null;
    assisted: boolean;
    media_gif_path: string | null;
    media_image_path: string | null;
    slug: string;
    demo_videos: { url: string; position: number }[];
    takes_load: boolean;
  }>(sql`
    with anchor as (
      select
        e.id,
        e.modality,
        e.laterality,
        e.assisted,
        (
          select mp.movement_pattern_id
          from exercise_movement_patterns mp
          where mp.exercise_id = e.id and mp.rank = 1
          limit 1
        ) as pattern_id
      from exercises e
      where ${visibleExerciseSql("e", userId)}
        and e.id in ${sql`(${sql.join(
          anchorIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`}
    ),
    owned as (
      select ue.equipment_id
      from user_equipment ue
      where ue.user_id = ${userId}::uuid
    ),
    by_family as (
      select
        a.id as anchor_id,
        c.id,
        c.name,
        c.modality,
        c.laterality,
        c.assisted,
        /*
         * Rank inside this candidate's own equipment family, closest match
         * first. The id breaks the tie so two exercises sharing a name and a
         * muscle count cannot swap places between refreshes.
         */
        row_number() over (
          partition by a.id, kit.equipment_id
          order by shared.muscles desc, c.name, c.id
        ) as within_family
      from anchor a
      join exercises c
        on c.active
       and ${visibleExerciseSql("c", userId)}
       and c.id <> a.id
       and c.modality = a.modality
       and c.laterality is not distinct from a.laterality
       and c.assisted = a.assisted
       and case
             when a.pattern_id is not null then exists (
               select 1
               from exercise_movement_patterns mp
               where mp.exercise_id = c.id
                 and mp.rank = 1
                 and mp.movement_pattern_id = a.pattern_id
             )
             else exists (
               select 1
               from exercise_muscles cm
               join exercise_muscles am
                 on am.muscle_id = cm.muscle_id
                and am.exercise_id = a.id
                and am.role = 'primary'
               where cm.exercise_id = c.id and cm.role = 'primary'
             )
           end
       and not exists (
             select 1
             from exercise_equipment xe
             where xe.exercise_id = c.id
               and xe.equipment_id not in (select equipment_id from owned)
           )
      /*
       * Left-joined, both of them: every catalog row carries a primary equipment
       * and at least one primary muscle today, and an inner join would silently
       * drop any that stopped doing so rather than ranking it last.
       */
      left join lateral (
        select xe.equipment_id
        from exercise_equipment xe
        where xe.exercise_id = c.id and xe.role = 'primary'
        /*
         * Ordered, not merely limited, and this is load-bearing rather than
         * tidy. The imported catalog gives every exercise exactly one primary
         * equipment row, so an unordered LIMIT 1 looks deterministic — but
         * insertCustomExercise writes EVERY equipment the user picked with
         * role 'primary', so any custom exercise with two of them makes the
         * partition key a choice between rows that Postgres is free to make
         * differently across plans, vacuums and parallel workers. That would
         * hand back a different shortlist on refreshes that changed nothing,
         * which is the one property this ranking exists to guarantee.
         */
        order by xe.equipment_id
        limit 1
      ) kit on true
      left join lateral (
        select count(*) as muscles
        from exercise_muscles cm
        join exercise_muscles am
          on am.muscle_id = cm.muscle_id
         and am.exercise_id = a.id
         and am.role = 'primary'
        where cm.exercise_id = c.id and cm.role = 'primary'
      ) shared on true
    ),
    ranked as (
      select
        anchor_id,
        id,
        name,
        modality,
        laterality,
        assisted,
        row_number() over (
          partition by anchor_id
          order by within_family, name, id
        ) as rn
      from by_family
    )
    /*
     * The media paths are read here rather than carried through by_family and
     * ranked: at this point the set is already capped at twelve rows per
     * anchor, so the lookup runs a few dozen times instead of over the whole
     * pre-cap pool.
     */
    select
      anchor_id,
      id,
      name,
      modality,
      laterality,
      assisted,
      (
        select em.storage_path
        from exercise_media em
        where em.exercise_id = ranked.id
          and em.kind = 'gif'
          and em.storage_path is not null
        order by em.position, em.id
        limit 1
      ) as media_gif_path,
      (
        select em.storage_path
        from exercise_media em
        where em.exercise_id = ranked.id
          and em.kind = 'image'
          and em.storage_path is not null
        order by em.position, em.id
        limit 1
      ) as media_image_path,
      (
        select x.slug from exercises x
        where x.id = ranked.id and ${visibleExerciseSql("x", userId)}
      ) as slug,
      ${demoVideos(sql`ranked.id`)} as demo_videos,
      ${takesLoad(sql`ranked.id`)} as takes_load
    from ranked
    where rn <= ${SUBSTITUTION_CANDIDATES_PER_EXERCISE}
    order by anchor_id, rn
  `);

  return rows.rows.map((row) => ({
    anchorId: row.anchor_id,
    candidate: {
      id: row.id,
      name: row.name,
      modality: row.modality,
      laterality: row.laterality,
      assisted: row.assisted,
      substitutionFor: [],
      mediaGifPath: row.media_gif_path,
      mediaImagePath: row.media_image_path,
      slug: row.slug,
      demoVideos: row.demo_videos,
      takesLoad: row.takes_load,
    },
  }));
}

/**
 * Folds the shortlists into the one list the snapshot carries.
 *
 * Merged on `id` rather than appended, because an exercise can be both in
 * today's plan and a sensible substitute for another one in it. Emitting it
 * twice would have the logger's own name lookup — a `Map` built by id — silently
 * pick whichever came last.
 */
function withSubstitutionCandidates(
  anchors: SnapshotExerciseName[],
  candidates: { anchorId: string; candidate: SnapshotExerciseName }[],
): SnapshotExerciseName[] {
  const byId = new Map(anchors.map((row) => [row.id, { ...row }]));

  for (const { anchorId, candidate } of candidates) {
    const existing = byId.get(candidate.id);

    if (existing === undefined) {
      byId.set(candidate.id, { ...candidate, substitutionFor: [anchorId] });
      continue;
    }

    if (!existing.substitutionFor.includes(anchorId)) {
      existing.substitutionFor.push(anchorId);
    }
  }

  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Whole days from one `YYYY-MM-DD` to another, both read as UTC midnight. */
function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
}
