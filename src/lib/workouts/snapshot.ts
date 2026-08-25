import { z } from "zod";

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
  id: z.uuid(),
  plannedExerciseId: z.uuid().nullable(),
  exerciseId: z.uuid(),
  position: z.int(),
  substituted: z.boolean(),
  substitutionReason: z.string().nullable(),
  painFlag: z.boolean(),
  notes: z.string().nullable(),
  setLogs: z.array(snapshotSetLog),
});

const snapshotActiveSession = z.object({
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
});

const snapshotTodayPlan = z.object({
  cycleId: z.uuid(),
  cycleStartsOn: localDate,
  /** The user's local date, which is what decides "today" (§2). */
  date: localDate,
  dayOffset: z.int(),
  workoutDayId: z.uuid(),
  name: z.string().nullable(),
  isRest: z.boolean(),
  estimatedMinutes: z.int().nullable(),
  notes: z.string().nullable(),
  groups: z.array(snapshotExerciseGroup),
  plannedExercises: z.array(snapshotPlannedExercise),
});

/** Only the exercises today's plan and session reference — never the library. */
const snapshotExerciseName = z.object({
  id: z.uuid(),
  name: z.string(),
  modality: z.string(),
});

export const workoutSnapshotSchema = z.object({
  activeSession: snapshotActiveSession.nullable(),
  todayPlan: snapshotTodayPlan.nullable(),
  exerciseNames: z.array(snapshotExerciseName),
});

export type WorkoutSnapshotPayload = z.infer<typeof workoutSnapshotSchema>;
export type SnapshotActiveSessionPayload = z.infer<typeof snapshotActiveSession>;
export type SnapshotTodayPlanPayload = z.infer<typeof snapshotTodayPlan>;
export type SnapshotExerciseNamePayload = z.infer<typeof snapshotExerciseName>;

/**
 * The three keys §2 names, as a tuple.
 *
 * The snapshot table is overwritten wholesale on every refresh, and this is the
 * list that "wholesale" means — a key added here without a corresponding write
 * would leave a stale row behind for an offline cold start to render.
 */
export const SNAPSHOT_KEYS = ["activeSession", "todayPlan", "exerciseNames"] as const;

export type SnapshotKey = (typeof SNAPSHOT_KEYS)[number];
