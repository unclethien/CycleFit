import { z } from "zod";
import {
  exerciseTargetSnapshotSchema,
  previousPerformanceSummarySchema,
  frozenPreviousPerformanceSchema,
} from "@/domain/workouts/exercise-target-snapshot";
import { sessionStartContextSchema } from "@/domain/workouts/session-start-context";
import { readPlannedSets } from "@/domain/workouts/planned-set-prescription";
import { CYCLE_DAY_COUNT, STORED_CYCLE_MIN_DAYS } from "@/lib/cycles/plan-input";
import { MAX_PREPARATION_TOKEN_LENGTH } from "./workout-preparation";

import { POLICIES, PRESCRIPTION_KINDS } from "@/domain/progression/policies";

import { ENTRY_UNITS, EFFORT_SCALES, SET_SIDES } from "./operations";

/**
 * What `GET /api/workouts/snapshot` answers (docs/OFFLINE_SYNC.md §2).
 *
 * The offline read cache is the one thing an offline cold start renders from, so
 * it is also the one place where persisting a malformed response is unrecoverable
 * without a network: there is nothing to re-fetch from. Hence a schema at the
 * boundary rather than a cast — `unknown` + Zod at every untrusted boundary
 * (ARCHITECTURE.md), and a response is untrusted even when our own server sent
 * it, because the version that sent it may not be the version that reads it back.
 *
 * Browser-safe on purpose, for the same reason as `operations.ts`: free of
 * `server-only` and of any Drizzle import, so it can be bundled into the client
 * that writes Dexie. The server's own `WorkoutSnapshot` type is pinned against
 * this schema by unit test, so the two cannot drift apart silently.
 *
 * Unknown keys are stripped rather than rejected, matching §11's reasoning about
 * a client that outlives the deploy it was served by: a snapshot carrying one
 * field this build does not recognise is still a workout the user can perform.
 *
 * Numerics arrive as strings. Postgres `numeric` is text over the wire and the
 * repositories pass it through unparsed, which is deliberate — a load of `52.50`
 * must read back as the user typed it rather than as a float that prints `52.5`.
 */

/** A Postgres `numeric` as it arrives: text, not a float. */
const numericText = z.string().max(64);
const instant = z.iso.datetime({ offset: true });
const localDate = z.iso.date();

const previousPerformanceSet = z.object({
  setNumber: z.int(),
  side: z.enum(SET_SIDES),
  isWarmup: z.boolean(),
  loadKg: numericText.nullable(),
  addedLoadKg: numericText.nullable(),
  assistedLoadKg: numericText.nullable(),
  bodyweightKg: numericText.nullable(),
  reps: z.int().nullable(),
  durationSeconds: z.int().nullable(),
  distanceM: numericText.nullable(),
  speedKmh: numericText.nullable(),
  inclinePct: numericText.nullable(),
  rir: z.int().nullable(),
  rpe: numericText.nullable(),
  effortScale: z.enum(EFFORT_SCALES).nullable(),
  entryUnit: z.enum(ENTRY_UNITS).nullable(),
});

/**
 * What was performed last time, embedded per planned exercise rather than
 * fetched when the logger needs it — in an offline cold start there is nothing
 * to fetch it from (§2).
 */
const previousPerformance = z.object({
  exerciseId: z.uuid(),
  sessionId: z.uuid(),
  performedAt: instant,
  sets: z.array(previousPerformanceSet),
});

/**
 * The progression engine's next target for a planned exercise, computed on the
 * server from several sessions of history and shipped rather than derived here
 * (docs/PROGRESSION_ENGINE.md). Nullable AND defaulted: a snapshot cached before
 * prescriptions existed still reads, and reads as "no prescription".
 *
 * `weight` is a number, not `numeric` text: it is computed in the user's own
 * unit (`unit` says which) and never came from a column.
 */
const snapshotPrescription = z.object({
  policy: z.enum(POLICIES),
  kind: z.enum(PRESCRIPTION_KINDS),
  unit: z.enum(ENTRY_UNITS),
  weight: z.number().nullable(),
  reps: z.int().nullable(),
  sets: z.int().nullable(),
  seconds: z.int().nullable(),
  /** A template and its arguments, rendered by `src/lib/progression/why-copy.ts`. */
  why: z
    .tuple([z.string()])
    .rest(z.union([z.string(), z.number()]))
    .nullable(),
});

const snapshotSetLog = z.object({
  id: z.uuid(),
  exerciseLogId: z.uuid(),
  setNumber: z.int(),
  isWarmup: z.boolean(),
  completed: z.boolean(),
  side: z.enum(SET_SIDES),
  loadKg: numericText.nullable(),
  addedLoadKg: numericText.nullable(),
  assistedLoadKg: numericText.nullable(),
  bodyweightKg: numericText.nullable(),
  reps: z.int().nullable(),
  durationSeconds: z.int().nullable(),
  distanceM: numericText.nullable(),
  speedKmh: numericText.nullable(),
  inclinePct: numericText.nullable(),
  rir: z.int().nullable(),
  rpe: numericText.nullable(),
  effortScale: z.enum(EFFORT_SCALES).nullable(),
  entryUnit: z.enum(ENTRY_UNITS).nullable(),
  completedAt: instant.nullable(),
});

const snapshotExerciseLog = z.object({
  targetSnapshot: exerciseTargetSnapshotSchema.nullable().optional(),
  id: z.uuid(),
  plannedExerciseId: z.uuid().nullable(),
  exerciseId: z.uuid(),
  position: z.int(),
  substituted: z.boolean(),
  substitutionReason: z.string().nullable(),
  /**
   * When the latest swap was made, so a set ticked before it carries no weight
   * onto the substitute. Optional, per §2's rule for adding a field: a snapshot
   * cached by an earlier build has none, and a substituted log without one is
   * read as swapped before every tick, which carries nothing it should not.
   */
  substitutedAt: instant.nullable().optional(),
  painFlag: z.boolean(),
  notes: z.string().nullable(),
  setLogs: z.array(snapshotSetLog),
});

const snapshotActiveSession = z.object({
  startContext: sessionStartContextSchema.nullable().optional(),
  id: z.uuid(),
  cycleId: z.uuid().nullable(),
  workoutDayId: z.uuid().nullable(),
  startedAt: instant,
  timezone: z.string().nullable(),
  energy: z.int().nullable(),
  soreness: z.int().nullable(),
  notes: z.string().nullable(),
  exerciseLogs: z.array(snapshotExerciseLog),
});

/** Supersets and circuits, so a group's rest can fire with no network. */
const snapshotExerciseGroup = z.object({
  id: z.uuid(),
  kind: z.enum(["normal", "superset", "circuit"]),
  label: z.string().nullable(),
  rounds: z.int().nullable(),
  restSecondsAfter: z.int().nullable(),
  position: z.int(),
});

const snapshotPlannedExercise = z.object({
  previousPerformanceSummary: previousPerformanceSummarySchema.optional(),
  previousSetLookup: frozenPreviousPerformanceSchema.optional(),
  sourceType: z
    .enum(["established", "progression", "inspiration", "refresh"])
    .optional(),
  plannedSets: z.unknown().transform(readPlannedSets).optional(),
  id: z.uuid(),
  exerciseId: z.uuid(),
  position: z.int(),
  groupId: z.uuid().nullable(),
  groupPosition: z.int().nullable(),
  sets: z.int().nullable(),
  repMin: z.int().nullable(),
  repMax: z.int().nullable(),
  targetLoadKg: numericText.nullable(),
  targetRir: z.int().nullable(),
  targetRpe: numericText.nullable(),
  targetDurationSeconds: z.int().nullable(),
  targetDistanceM: numericText.nullable(),
  targetAssistedLoadKg: numericText.nullable(),
  restSeconds: z.int().nullable(),
  progressionStrategy: z.string(),
  note: z.string().nullable(),
  previousPerformance: previousPerformance.nullable(),
  prescription: snapshotPrescription.nullable().default(null),
});

/**
 * How far the cycle has come: finished sessions in it and the run of weeks
 * with at least one workout. Defaulted so a snapshot cached before it existed
 * still reads; the server always sends it.
 */
const snapshotCycleProgress = z.object({
  sessionsDone: z.int().min(0),
  streakWeeks: z.int().min(0),
});

const snapshotTodayPlan = z.object({
  cycleId: z.uuid(),
  /** Missing on old cached snapshots means unknown, never baseline zero. */
  planRevision: z.int().min(0).optional(),
  cycleStartsOn: localDate,
  /**
   * How many days the cycle runs. The server decides the length, so only the
   * lower bound is checked here: a longer plan must never fail a parse and pin
   * a stale cache. Optional so a snapshot cached before it existed still
   * reads; `cycleDayCountOf` reads that as fourteen, which every cycle such a
   * snapshot describes was.
   */
  cycleDayCount: z.int().min(STORED_CYCLE_MIN_DAYS).optional(),
  /** The user's local date, which is what decides "today" (§2). */
  date: localDate,
  dayOffset: z.int(),
  workoutDayId: z.uuid(),
  /** Absent on old caches; a recovered moved workout must not be offered twice. */
  completedSessionId: z.uuid().nullable().optional(),
  /**
   * The newest finished session on this plan day under any revision: what
   * Today needs to say "Done today" after a finish on the plan as it stands.
   * Absent on old caches, which read as "not known", never as "not done".
   */
  completedToday: z
    .object({ sessionId: z.uuid(), endedAt: instant })
    .nullable()
    .optional(),
  /**
   * Workouts of this plan that were skipped and could be brought to today, most
   * recent first, from the server's own rule for a catch-up. Null when there is
   * none, or when something holds one (today trained, a workout left open);
   * absent on old caches, which offer nothing. Only an offer: moving the plan
   * needs a connection and the server decides again when it is asked.
   */
  catchUp: z
    .object({
      missed: z
        .array(z.object({ date: localDate, name: z.string().nullable() }))
        .min(1),
    })
    .nullable()
    .optional(),
  /**
   * The server's signed statement of this day's slots, groups and movement
   * patterns, so a shorter version of the workout can be chosen with no network
   * (`workout-preparation.ts`).
   *
   * Optional, which is what makes adding it free: a snapshot cached by an
   * earlier build still parses and reads back absent, and the duration chooser
   * says one online refresh is needed rather than the whole cached workout
   * becoming unreadable. Null on a rest day and on a day with nothing planned.
   */
  preparation: z.string().max(MAX_PREPARATION_TOKEN_LENGTH).nullable().optional(),
  name: z.string().nullable(),
  isRest: z.boolean(),
  estimatedMinutes: z.int().nullable(),
  notes: z.string().nullable(),
  groups: z.array(snapshotExerciseGroup),
  plannedExercises: z.array(snapshotPlannedExercise),
  progress: snapshotCycleProgress.default({ sessionsDone: 0, streakWeeks: 0 }),
});

/**
 * The exercises today's plan and session reference, plus a bounded shortlist of
 * substitutes for each — never the library.
 *
 * PRODUCT_SPEC §14 is explicit that this is not a replica, and a substitution
 * picker is the one screen that wants to browse. The reconciliation is that the
 * server decides the shortlist and says so per row; see `substitutionFor`.
 */
const snapshotExerciseName = z.object({
  id: z.uuid(),
  name: z.string(),
  modality: z.string(),
  /**
   * Which side a set is performed on, which decides whether the logger writes
   * one row per set or two (DATA_MODEL.md: unilateral logging is two `set_logs`
   * sharing a set number, never reps-doubled into one).
   *
   * Defaulted rather than required so that a snapshot cached by an earlier build
   * still parses — §2's rule for adding a field to an existing key. Null is the
   * column's own absence and reads as bilateral, which is what an exercise that
   * never said otherwise is.
   */
  laterality: z.string().nullable().default(null),
  /**
   * A set of this exercise records assistance and never a load (a band or a
   * machine takes weight off), which is what `setVariantFor` turns into the
   * Assist row. The exercise's own flag, so it holds on a day whose plan carries
   * no assisted target.
   *
   * Optional rather than required, per §2's rule for adding a field to an
   * existing key: a snapshot cached by an earlier build has none and reads as
   * not assisted, which is the row it always drew. (Left optional rather than
   * defaulted so a reader that builds a name by hand need not spell it out.)
   */
  assisted: z.boolean().optional(),
  /**
   * The exercises this row is offered as a substitute FOR, by id.
   *
   * Said by the server rather than re-derived on the device, and that is a
   * correctness point rather than a convenience. Matching candidacy client-side
   * on modality and laterality would merge every anchor's shortlist: with a
   * bench press and a squat in the same session, squat variations would be
   * offered as substitutes for the bench. Adding the movement pattern fixes
   * that case and breaks on the 62 exercises that have no ranked pattern, where
   * `null === null` matches every other pattern-less row. The server already
   * knows which exercise it picked each candidate for.
   *
   * Empty on the exercises the plan and session actually reference. A row can be
   * both — an exercise in today's plan that is also a good substitute for
   * another — in which case it appears once, carrying the anchors it serves.
   *
   * Defaulted, so §2's rule makes this free: a snapshot cached by an earlier
   * build parses and reads back `[]` on every row, which is correct rather than
   * merely tolerable, because such a snapshot carries no candidate rows either.
   * The picker is empty until one online refresh, and nothing else degrades.
   */
  substitutionFor: z.array(z.uuid()).default([]),
  /**
   * The library has retired this exercise. A plan day may still carry one, and a
   * workout starts with it regardless; the logger says so on its card and the
   * menu can substitute it. Present, and true, only for a retired exercise, so a
   * snapshot cached before the field existed reads as not retired, which is all
   * it could have said.
   */
  retired: z.literal(true).optional(),
  /**
   * The exercise animation and its still frame, as `exercise_media` storage
   * paths (docs/DATA_SOURCES.md). Null on the great majority of exercises,
   * which have no media at all.
   *
   * Two short strings per exercise rather than the bytes: the files are served
   * by `/media/`, which the service worker caches itself, so the snapshot
   * carries the address and the cache carries the weight. Defaulted, per §2's
   * rule for adding a field — a snapshot cached by an earlier build parses and
   * reads back null, which shows the placeholder glyph rather than nothing.
   */
  mediaGifPath: z.string().nullable().default(null),
  mediaImagePath: z.string().nullable().default(null),
  /**
   * The catalog address, so a preview can link to `/library/[slug]` and the
   * demonstrations listed there. Optional rather than defaulted: a snapshot
   * cached by an earlier build has none, and the only thing it costs is that
   * link, which the preview then leaves out.
   */
  slug: z.string().optional(),
  /**
   * The catalog's YouTube demonstrations (`exercise_media` rows of kind
   * `external_demo_url`), as links only — docs/DATA_SOURCES.md forbids
   * rehosting them. `position` says which is which: 1 the short demo, 2 the
   * in-depth explanation. Optional for the same reason as `slug`: a snapshot
   * cached before it existed simply offers no video button until it refreshes.
   */
  demoVideos: z.array(z.object({ url: z.string(), position: z.int() })).optional(),
  /**
   * The exercise is moved against an external load (a barbell, a dumbbell, a
   * cable…), so a set of it saved with reps and no weight is worth a question.
   * Decided on the server from the exercise's equipment through one closed list
   * (`workout-snapshot.ts`), never from its name or its modality alone: the
   * catalogue files many bench, box and band moves as strength.
   *
   * Optional, per §2's rule for adding a field: a snapshot cached by an earlier
   * build has none, and absence means "do not ask", which is what it always did.
   */
  takesLoad: z.boolean().optional(),
  /**
   * What the catalogue says about the exercise in words, so a details sheet can
   * open with no network. Text only, never media: the animation and the videos
   * are carried above as addresses. `description` is empty for imported rows,
   * which is why the muscles and equipment ride along.
   *
   * Sent only for the exercises the workout references, not for the
   * substitution shortlist. Optional for the usual reason: absence on an older
   * cache means "no details", and the sheet then says nothing it cannot back.
   *
   * `instructions` are the catalogue's steps, one per line, plain text. Added
   * after the rest, so a copy cached before it reads as "no steps".
   */
  details: z
    .object({
      description: z.string().nullable(),
      instructions: z.string().nullable().optional(),
      primaryMuscles: z.array(z.string()),
      secondaryMuscles: z.array(z.string()),
      equipment: z.array(z.string()),
    })
    .optional(),
});

/**
 * The profile settings the logger cannot work without, offline.
 *
 * Which unit a load is typed in and which effort scale is recorded are the
 * user's own preferences, and a cold start in a gym basement has to render both
 * correctly. The only other client path to them is `/api/onboarding/status`,
 * and §7 keeps `/api/*` out of the service-worker cache by design — so an
 * imperial user would be shown kilograms at the moment they are least able to
 * work out why.
 *
 * Carried here rather than derived from `previousPerformance[].entryUnit`,
 * which is absent for an exercise never performed and stale the moment the
 * preference changes, and rather than in a second client-readable cookie, which
 * would be profile state maintained by different code from the profile — the
 * drift that already ruled localStorage out for identity (§2).
 *
 * Both columns are `NOT NULL` with defaults, so this is required rather than
 * nullable; a user with no profile row reads back the same defaults the
 * database would have given them.
 *
 * The timer and Wake Lock settings carry `.default()` rather than being
 * required, and the difference is not stylistic. `readSnapshot` demands a row
 * for every key in `SNAPSHOT_KEYS` and then parses the lot, so a required field
 * added here makes every snapshot cached by an earlier build fail the parse and
 * read back as "no cached workout" — a user who force-quits into airplane mode
 * before their next online refresh opens the app to nothing. That cost was paid
 * once when this key was introduced. A default absorbs it instead: an older
 * cached `preferences` object parses, and the two fields land on the same
 * values `user_profiles` would have given them.
 */
const snapshotPreferences = z.object({
  unitSystem: z.enum(["imperial", "metric"]),
  effortScale: z.enum(EFFORT_SCALES),
  /** Latest measured bodyweight; default keeps older cached snapshots valid. */
  bodyweightKg: numericText.nullable().default(null),
  /** The local date `bodyweightKg` was measured on; null with no measurement. */
  bodyweightRecordedOn: localDate.nullable().default(null),
  /** Mirrors `user_profiles.rest_timer_default_seconds`. */
  restTimerDefaultSeconds: z.int().positive().max(3600).default(120),
  /** Mirrors `user_profiles.wake_lock_enabled`. */
  wakeLockEnabled: z.boolean().default(true),
  /**
   * The zone that decided `todayPlan.date`: the profile's `user_profiles.timezone`
   * as the server resolved it, which is the configured default when the profile
   * has none and UTC when neither is usable.
   *
   * Carried so the device can tell whether the cached copy is still for today
   * without asking the server. The device's own zone is not a substitute: a
   * user training away from home would have their saved copy read as stale, or
   * worse as current, for the hours the two zones disagree.
   *
   * Nullable AND optional, per §2's rule for adding a field: a snapshot cached
   * before this existed still parses, and its absence reads as "this copy
   * cannot say which day it is for" rather than as any particular zone.
   * Optional rather than defaulted for the reason `planRevision` is — a default
   * would state a zone the cached copy never carried, and the whole point of
   * the field is to decide whether a date claim can be made at all. Nothing
   * about logging depends on it either way.
   */
  timezone: z.string().nullable().optional(),
  /**
   * The day an active cycle begins when that day is still ahead, so the logger
   * can say so instead of showing an empty day.
   *
   * Nullable AND optional for the same reason `timezone` is: a snapshot cached
   * before this existed still parses, and reads as "no cycle is waiting",
   * which is what every cached copy written before the field meant.
   */
  upcomingCycleStartsOn: z.string().nullable().optional(),
  /**
   * Whether an earlier plan sits behind the waiting cycle, so the card can call
   * it a new plan. Optional, never defaulted, for the same reason: a copy cached
   * before it existed reads as the first cycle's wording it always showed.
   */
  upcomingCycleHasEarlierPlan: z.boolean().optional(),
  /**
   * The last day of an active cycle that has run out and not been reviewed, so
   * Today can say so with no connection to read the cycle list from. Optional
   * for the usual reason: a copy cached before it existed names no ended cycle.
   */
  endedCycleEndsOn: localDate.nullable().optional(),
  /**
   * The newest plan that was saved but never started, present only when the user
   * has no live cycle, so Today can summarise it and link to its editor rather
   * than say nothing is planned. Optional for the usual reason: a copy cached
   * before it existed names no draft, which is what it always showed.
   */
  draftCycle: z
    .object({
      id: z.uuid(),
      startsOn: localDate,
      endsOn: localDate,
      goal: z.string().nullable(),
      dayCount: z.int().nonnegative(),
    })
    .nullable()
    .optional(),
  /**
   * The exercises offered when the user logs a workout outside the plan,
   * favourites first and then the most recently trained; each id is also in
   * `exerciseNames`, which carries its name and modality. The order is
   * meaningful, so keep it.
   *
   * Optional for the usual reason: a copy cached before it existed reads as
   * absent, which the picker treats as an empty list. No `.max()`, so a later
   * server that raises the bound can never fail an installed client's parse
   * and pin a stale cache.
   */
  freestyleExerciseIds: z.array(z.uuid()).optional(),
});

export const workoutSnapshotSchema = z.object({
  activeSession: snapshotActiveSession.nullable(),
  todayPlan: snapshotTodayPlan.nullable(),
  exerciseNames: z.array(snapshotExerciseName),
  preferences: snapshotPreferences,
});

export type WorkoutSnapshotPayload = z.infer<typeof workoutSnapshotSchema>;
export type SnapshotActiveSessionPayload = z.infer<typeof snapshotActiveSession>;
export type SnapshotTodayPlanPayload = z.infer<typeof snapshotTodayPlan>;

/** Days today's cycle runs, fourteen when the snapshot predates the field. */
export function cycleDayCountOf(
  plan: Pick<SnapshotTodayPlanPayload, "cycleDayCount">,
): number {
  return plan.cycleDayCount ?? CYCLE_DAY_COUNT;
}
export type SnapshotCycleProgressPayload = z.infer<typeof snapshotCycleProgress>;
export type SnapshotExerciseNamePayload = z.infer<typeof snapshotExerciseName>;
export type SnapshotPreferencesPayload = z.infer<typeof snapshotPreferences>;

/**
 * The keys §2 names, as a tuple.
 *
 * The snapshot table is overwritten wholesale on every refresh, and this is the
 * list that "wholesale" means — a key added here without a corresponding write
 * would leave a stale row behind for an offline cold start to render.
 *
 * `readSnapshot` requires every one of these to be present, so adding a key
 * makes a snapshot cached by an earlier build read back as "no cached workout"
 * until one online refresh rewrites it. That is the cost of a key, and the
 * reason to add one deliberately rather than incidentally.
 */
export const SNAPSHOT_KEYS = [
  "activeSession",
  "todayPlan",
  "exerciseNames",
  "preferences",
] as const;

export type SnapshotKey = (typeof SNAPSHOT_KEYS)[number];
