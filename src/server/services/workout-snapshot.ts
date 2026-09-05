import "server-only";
import { desc, eq, inArray, sql, type SQL } from "drizzle-orm";

import { db } from "@/server/db/client";
import { bodyweightEntries, exercises } from "@/server/db/schema";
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
  countCompletedSessions,
  findActiveSession,
  findCompletedSessionStarts,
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
import {
  getPrescriptions,
  type SnapshotPrescription,
} from "@/server/services/workout-prescriptions";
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
  progress: SnapshotCycleProgress;
};

export type SnapshotExerciseName = {
  id: string;
  name: string;
  modality: string;
  /** Nullable in the column; absence reads as bilateral. */
  laterality: string | null;
  /** The exercises this one is offered as a substitute for; see §2 of snapshot.ts. */
  substitutionFor: string[];
  /** `exercise_media.storage_path` for the animation, null where there is none. */
  mediaGifPath: string | null;
  /** The still frame a paused animation falls back to. */
  mediaImagePath: string | null;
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
};

/** Cycles are fourteen days, inclusive of both ends (DATA_MODEL.md). */
const CYCLE_LENGTH_DAYS = 14;

/** How far back the week streak looks: a year of weeks is as long as it shows. */
const STREAK_LOOKBACK_DAYS = 53 * 7;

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
  const [settings, bodyweight] = await Promise.all([
    findProfileSnapshotSettings(userId),
    findLatestBodyweight(userId),
  ]);
  const timezone = resolveTimeZone(settings?.timezone);
  const today = localDate(now, timezone);

  const [activeSession, todayPlan] = await Promise.all([
    buildActiveSession(userId),
    buildTodayPlan(
      userId,
      today,
      now,
      timezone,
      settings?.unitSystem ?? DEFAULT_PREFERENCES.unitSystem,
    ),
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

  const anchors = await findExerciseNames([...referenced]);

  return {
    activeSession,
    todayPlan,
    exerciseNames: withSubstitutionCandidates(
      anchors,
      await findSubstitutionCandidates(userId, [...referenced]),
    ),
    preferences: settings
      ? {
          unitSystem: settings.unitSystem,
          effortScale: settings.effortScale,
          bodyweightKg: bodyweight?.weightKg ?? null,
          bodyweightRecordedOn: bodyweight?.measuredOn ?? null,
          restTimerDefaultSeconds: settings.restTimerDefaultSeconds,
          wakeLockEnabled: settings.wakeLockEnabled,
        }
      : {
          ...DEFAULT_PREFERENCES,
          bodyweightKg: bodyweight?.weightKg ?? null,
          bodyweightRecordedOn: bodyweight?.measuredOn ?? null,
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
): Promise<{ weightKg: string; measuredOn: string } | null> {
  const [row] = await db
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
  now: Date,
  timeZone: string,
  unitSystem: SnapshotPreferences["unitSystem"],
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

  const [planned, groups, progress] = await Promise.all([
    findPlannedExercises(day.id),
    findExerciseGroups(day.id),
    buildCycleProgress(userId, cycle.id, now, timeZone),
  ]);

  const [previous, prescriptions] = await Promise.all([
    getPreviousPerformance(
      userId,
      planned.map((row) => row.exerciseId),
    ),
    getPrescriptions(userId, planned, unitSystem),
  ]);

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
      prescription: prescriptions.get(row.id) ?? null,
    })),
    progress,
  };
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
): Promise<SnapshotCycleProgress> {
  const since = new Date(now.getTime() - STREAK_LOOKBACK_DAYS * 86_400_000);
  const [sessionsDone, starts] = await Promise.all([
    countCompletedSessions(cycleId),
    findCompletedSessionStarts(userId, since),
  ]);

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

async function findExerciseNames(ids: string[]): Promise<SnapshotExerciseName[]> {
  if (ids.length === 0) return [];

  const rows = await db
    .select({
      id: exercises.id,
      name: exercises.name,
      modality: exercises.modality,
      laterality: exercises.laterality,
      // Correlated subqueries rather than two joins: `exercise_media` holds
      // several rows per exercise (the workbook's demo links among them), and
      // joining would multiply the name rows this query exists to produce.
      mediaGifPath: mediaPath("gif"),
      mediaImagePath: mediaPath("image"),
    })
    .from(exercises)
    .where(inArray(exercises.id, ids))
    .orderBy(exercises.name);

  return rows.map((row) => ({ ...row, substitutionFor: [] }));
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
 * - **Same modality and laterality.** This is what lets the logger keep drawing
 *   the same controls under a set someone is part-way through: `setVariantFor`
 *   reads modality and `sidesFor` reads laterality, so a substitute matching
 *   both cannot change the shape of the row mid-exercise.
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
async function findSubstitutionCandidates(
  userId: string,
  anchorIds: string[],
): Promise<{ anchorId: string; candidate: SnapshotExerciseName }[]> {
  if (anchorIds.length === 0) return [];

  const rows = await db.execute<{
    anchor_id: string;
    id: string;
    name: string;
    modality: string;
    laterality: string | null;
    media_gif_path: string | null;
    media_image_path: string | null;
  }>(sql`
    with anchor as (
      select
        e.id,
        e.modality,
        e.laterality,
        (
          select mp.movement_pattern_id
          from exercise_movement_patterns mp
          where mp.exercise_id = e.id and mp.rank = 1
          limit 1
        ) as pattern_id
      from exercises e
      where e.id in ${sql`(${sql.join(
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
       and c.id <> a.id
       and c.modality = a.modality
       and c.laterality is not distinct from a.laterality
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
      ) as media_image_path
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
      substitutionFor: [],
      mediaGifPath: row.media_gif_path,
      mediaImagePath: row.media_image_path,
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
