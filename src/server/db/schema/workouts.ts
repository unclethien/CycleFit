import type { ExerciseTargetSnapshot } from "../../../domain/workouts/exercise-target-snapshot.ts";
import type { SessionStartContext } from "../../../domain/workouts/session-start-context.ts";
import { relations, sql } from "drizzle-orm";
import type { PlannedSets } from "../../../domain/workouts/planned-set-prescription.ts";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  equipment,
  exerciseLaterality,
  exerciseModality,
  exercises,
  movementPatterns,
} from "./exercises.ts";
import { createdAt, primaryKeyId, timestampTz, updatedAt } from "./columns.ts";
import { importRuns } from "./imports.ts";
import { effortScale } from "./profile.ts";
import { planDrafts } from "./ai.ts";
import { users } from "./auth.ts";

/**
 * Training cycles, planning and workout logs (DATA_MODEL.md domains "training
 * cycles & planning", "workout sessions & logs", plus the two profile tables
 * onboarding writes).
 *
 * Three things about this schema are load-bearing and easy to undo by accident.
 *
 * The session tree — `workout_sessions`, `exercise_logs`, `set_logs` — carries
 * CLIENT-generated ids (DATA_MODEL.md "Conventions"). A workout begun in
 * airplane mode mints its own ids on the phone and refers to them for the rest
 * of the session, so the server can never hand ids back and must insert the
 * ones it is given.
 *
 * Target and measurement columns are wide-nullable on purpose: one set row has
 * to describe a barbell squat, a plank and a treadmill interval. Which columns
 * are required for which modality is domain validation, not a table
 * constraint — DATA_MODEL.md fixes that division deliberately.
 *
 * The two partial unique indexes are the only thing preventing a second active
 * cycle or a second active session per user. Application checks race under READ
 * COMMITTED; these do not.
 */

export const trainingCycleStatus = pgEnum("training_cycle_status", [
  "draft",
  "active",
  "completed",
  "archived",
]);

/** Where the plan came from — a person, a template, or a model. */
export const trainingCycleSource = pgEnum("training_cycle_source", [
  "manual",
  "deterministic",
  "ai",
]);

export const exerciseGroupKind = pgEnum("exercise_group_kind", [
  "normal",
  "superset",
  "circuit",
]);

/**
 * How the next cycle's targets are derived. Stored per planned exercise now and
 * read by the progression work later; `progression_config` holds the increments
 * so no strategy ever hardcodes a step size.
 */
export const progressionStrategy = pgEnum("progression_strategy", [
  "manual",
  "linear",
  "double_progression",
  "amrap_based",
  "time_progression",
  "bodyweight_progression",
  "repetition_progression",
  "percentage_based",
  "training_max",
  "volume_progression",
  "wave_531",
]);

export const plannedExerciseSource = pgEnum("planned_exercise_source", [
  "established",
  "progression",
  "inspiration",
  /** Swapped in for variety at the cycle review, not because a target moved. */
  "refresh",
]);

export const workoutSessionStatus = pgEnum("workout_session_status", [
  "active",
  "completed",
  "abandoned",
]);

/**
 * Unilateral work is two rows sharing a set number, one per side
 * (DATA_MODEL.md) — never one row with the reps doubled, which would make every
 * per-side comparison and every e1RM wrong.
 */
export const setLogSide = pgEnum("set_log_side", ["both", "left", "right"]);

/** What the user typed, preserved so their own numbers read back unchanged. */
export const setLogEntryUnit = pgEnum("set_log_entry_unit", ["lb", "kg"]);

/** Equipment the user actually has; gates planning and substitution. */
export const userEquipment = pgTable(
  "user_equipment",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    equipmentId: uuid("equipment_id")
      .notNull()
      .references(() => equipment.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.equipmentId] }),
    index("user_equipment_equipment_id_idx").on(table.equipmentId),
  ],
);

/**
 * Movements the user must not be given. Either a whole pattern or a single
 * exercise; `active` false keeps a resolved restriction as history rather than
 * deleting the reason it existed.
 */
export const movementRestrictions = pgTable(
  "movement_restrictions",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    movementPatternId: uuid("movement_pattern_id").references(
      () => movementPatterns.id,
      { onDelete: "set null" },
    ),
    exerciseId: uuid("exercise_id").references(() => exercises.id, {
      onDelete: "set null",
    }),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [
    index("movement_restrictions_user_id_idx").on(table.userId),
    index("movement_restrictions_pattern_id_idx").on(table.movementPatternId),
    index("movement_restrictions_exercise_id_idx").on(table.exerciseId),
  ],
);

export const trainingCycles = pgTable(
  "training_cycles",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: trainingCycleStatus("status").notNull().default("draft"),
    revision: integer("revision").notNull().default(0),
    startsOn: date("starts_on").notNull(),
    /**
     * Inclusive: `starts_on + 13` for a fortnight. A first cycle runs +10 to +18
     * as stored (+12 to +18 for new ones, through the first Sunday 13+ days out).
     */
    endsOn: date("ends_on").notNull(),
    goal: text("goal"),
    previousCycleId: uuid("previous_cycle_id").references(
      (): AnyPgColumn => trainingCycles.id,
      { onDelete: "set null" },
    ),
    source: trainingCycleSource("source").notNull().default("manual"),
    planDraftId: uuid("plan_draft_id").references(() => planDrafts.id, {
      onDelete: "set null",
    }),
    approvedAt: timestampTz("approved_at"),
    createdAt: createdAt(),
  },
  (table) => [
    check("training_cycles_revision_nonnegative", sql`${table.revision} >= 0`),
    index("training_cycles_user_id_idx").on(table.userId),
    index("training_cycles_previous_cycle_id_idx").on(table.previousCycleId),
    index("training_cycles_plan_draft_id_idx").on(table.planDraftId),
    /**
     * One active cycle per user. Partial, so any number of draft, completed and
     * archived cycles coexist — only the single live one is constrained.
     */
    uniqueIndex("training_cycles_one_active_per_user_idx")
      .on(table.userId)
      .where(sql`status = 'active'`),
  ],
);

export const workoutDays = pgTable(
  "workout_days",
  {
    id: primaryKeyId(),
    cycleId: uuid("cycle_id")
      .notNull()
      .references(() => trainingCycles.id, { onDelete: "cascade" }),
    /** 0-13 within the cycle; a first cycle runs up to 0-18. */
    dayOffset: integer("day_offset").notNull(),
    name: text("name"),
    isRest: boolean("is_rest").notNull().default(false),
    estimatedMinutes: integer("estimated_minutes"),
    notes: text("notes"),
  },
  (table) => [
    unique("workout_days_cycle_day_offset_key").on(table.cycleId, table.dayOffset),
  ],
);

/** Supersets and circuits: the rows a day's exercises are performed in. */
export const exerciseGroups = pgTable(
  "exercise_groups",
  {
    id: primaryKeyId(),
    workoutDayId: uuid("workout_day_id")
      .notNull()
      .references(() => workoutDays.id, { onDelete: "cascade" }),
    kind: exerciseGroupKind("kind").notNull().default("normal"),
    /** The letter the user sees, e.g. "A" for an A1/A2 superset. */
    label: text("label"),
    rounds: integer("rounds"),
    restSecondsAfter: integer("rest_seconds_after"),
    position: integer("position").notNull(),
  },
  (table) => [index("exercise_groups_workout_day_id_idx").on(table.workoutDayId)],
);

/**
 * Where a planned exercise's target load came from, when it was not the
 * engine's own prescription: a start taken from the user's recent same-named
 * days, from any day that included the exercise, or a load the user or the
 * coach set explicitly. Null is every row the engine prescribes for.
 */
export const TARGET_LOAD_SOURCES = [
  "seeded_same_day",
  "seeded_any_day",
  "user",
  "coach",
] as const;

export const plannedExercises = pgTable(
  "planned_exercises",
  {
    id: primaryKeyId(),
    workoutDayId: uuid("workout_day_id")
      .notNull()
      .references(() => workoutDays.id, { onDelete: "cascade" }),
    groupId: uuid("group_id").references(() => exerciseGroups.id, {
      onDelete: "set null",
    }),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "no action" }),
    position: integer("position").notNull(),
    /** Place within a group — the 2 of A2. */
    groupPosition: integer("group_position"),
    sets: integer("sets"),
    plannedSets: jsonb("planned_sets").$type<PlannedSets>(),
    repMin: integer("rep_min"),
    repMax: integer("rep_max"),
    targetLoadKg: numeric("target_load_kg", { precision: 6, scale: 2 }),
    targetRir: integer("target_rir"),
    targetRpe: numeric("target_rpe", { precision: 3, scale: 1 }),
    targetDurationSeconds: integer("target_duration_seconds"),
    targetDistanceM: numeric("target_distance_m", { precision: 8, scale: 2 }),
    /** Assisted work is a target load, not a modality (DATA_MODEL.md). */
    targetAssistedLoadKg: numeric("target_assisted_load_kg", {
      precision: 6,
      scale: 2,
    }),
    restSeconds: integer("rest_seconds"),
    progressionStrategy: progressionStrategy("progression_strategy")
      .notNull()
      .default("manual"),
    /** Increments and thresholds — so no strategy ever hardcodes "+5". */
    progressionConfig: jsonb("progression_config"),
    /**
     * The reference a percentage-based strategy prescribes from, when the user
     * fixes one. Null means the engine reads the exercise's stored best
     * estimate instead — a training max is an override, not a requirement.
     */
    trainingMaxKg: numeric("training_max_kg", { precision: 6, scale: 2 }),
    sourceType: plannedExerciseSource("source_type").notNull().default("established"),
    /** See `TARGET_LOAD_SOURCES`. */
    targetLoadSource: text("target_load_source", { enum: TARGET_LOAD_SOURCES }),
    note: text("note"),
  },
  (table) => [
    index("planned_exercises_workout_day_id_idx").on(table.workoutDayId),
    index("planned_exercises_group_id_idx").on(table.groupId),
    index("planned_exercises_exercise_id_idx").on(table.exerciseId),
    check(
      "planned_exercises_target_load_source_check",
      sql`${table.targetLoadSource} is null or ${table.targetLoadSource} in ('seeded_same_day','seeded_any_day','user','coach')`,
    ),
  ],
);

export const workoutSessions = pgTable(
  "workout_sessions",
  {
    /** Client-minted: a session can begin with no network at all. */
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cycleId: uuid("cycle_id").references(() => trainingCycles.id, {
      onDelete: "set null",
    }),
    /** Null marks an ad-hoc workout that no planned day describes. */
    workoutDayId: uuid("workout_day_id").references(() => workoutDays.id, {
      onDelete: "set null",
    }),
    /**
     * The run that created this session, for a workout read out of an exported
     * history file rather than logged here. Set null on delete, so discarding
     * an import's bookkeeping is a decision separate from discarding the
     * sessions it produced.
     */
    importRunId: uuid("import_run_id").references(() => importRuns.id, {
      onDelete: "set null",
    }),
    status: workoutSessionStatus("status").notNull().default("active"),
    /** Original client provenance; absence remains unknown on legacy starts. */
    originalPlanRevision: integer("original_plan_revision"),
    startContext: jsonb("start_context").$type<SessionStartContext>(),
    originalPlannedFor: date("original_planned_for"),
    startedAt: timestampTz("started_at").notNull().defaultNow(),
    completedAt: timestampTz("completed_at"),
    /** Snapshot of the zone the workout happened in, not the current setting. */
    timezone: text("timezone"),
    energy: integer("energy"),
    soreness: integer("soreness"),
    notes: text("notes"),
    /** Performed-history label; null for ad-hoc and legacy transition rows. */
    dayNameSnapshot: text("day_name_snapshot"),
    /** Distinguishes an intentionally snapshotted null from a legacy null. */
    dayNameSnapshotCaptured: boolean("day_name_snapshot_captured")
      .notNull()
      .default(false),
  },
  (table) => [
    check(
      "workout_sessions_original_plan_revision_nonnegative",
      sql`${table.originalPlanRevision} >= 0`,
    ),
    /** Serves the history list, newest first. */
    index("workout_sessions_user_started_at_idx").on(
      table.userId,
      table.startedAt.desc(),
    ),
    index("workout_sessions_cycle_id_idx").on(table.cycleId),
    index("workout_sessions_workout_day_id_idx").on(table.workoutDayId),
    index("workout_sessions_import_run_id_idx").on(table.importRunId),
    /** One active session per user; see the note on the cycle equivalent. */
    uniqueIndex("workout_sessions_one_active_per_user_idx")
      .on(table.userId)
      .where(sql`status = 'active'`),
  ],
);

export const exerciseLogs = pgTable(
  "exercise_logs",
  {
    /** Client-minted alongside its session. */
    id: primaryKeyId(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => workoutSessions.id, { onDelete: "cascade" }),
    /** Null for an exercise the user added mid-workout. */
    plannedExerciseId: uuid("planned_exercise_id").references(
      () => plannedExercises.id,
      { onDelete: "set null" },
    ),
    /** What was actually performed, which a substitution changes. */
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "no action" }),
    position: integer("position").notNull(),
    targetSnapshot: jsonb("target_snapshot").$type<ExerciseTargetSnapshot>(),
    substituted: boolean("substituted").notNull().default(false),
    substitutionReason: text("substitution_reason"),
    painFlag: boolean("pain_flag").notNull().default(false),
    notes: text("notes"),
    exerciseNameSnapshot: text("exercise_name_snapshot").notNull(),
    exerciseSlugSnapshot: text("exercise_slug_snapshot").notNull(),
    exerciseModalitySnapshot: exerciseModality("exercise_modality_snapshot").notNull(),
    exerciseLateralitySnapshot: exerciseLaterality(
      "exercise_laterality_snapshot",
    ).notNull(),
  },
  (table) => [
    index("exercise_logs_session_id_idx").on(table.sessionId),
    /**
     * Previous performance: the most recent completed sets for one exercise.
     * Leading with the exercise is what makes that lookup an index scan rather
     * than a walk of the user's whole history.
     */
    index("exercise_logs_exercise_id_session_id_idx").on(
      table.exerciseId,
      table.sessionId,
    ),
    index("exercise_logs_planned_exercise_id_idx").on(table.plannedExerciseId),
  ],
);

export const setLogs = pgTable(
  "set_logs",
  {
    /** Client-minted: sets are logged offline and referenced by later ops. */
    id: primaryKeyId(),
    exerciseLogId: uuid("exercise_log_id")
      .notNull()
      .references(() => exerciseLogs.id, { onDelete: "cascade" }),
    setNumber: integer("set_number").notNull(),
    isWarmup: boolean("is_warmup").notNull().default(false),
    completed: boolean("completed").notNull().default(false),
    side: setLogSide("side").notNull().default("both"),
    loadKg: numeric("load_kg", { precision: 6, scale: 2 }),
    addedLoadKg: numeric("added_load_kg", { precision: 6, scale: 2 }),
    assistedLoadKg: numeric("assisted_load_kg", { precision: 6, scale: 2 }),
    /** Snapshot, because bodyweight movements are scored against it. */
    bodyweightKg: numeric("bodyweight_kg", { precision: 5, scale: 2 }),
    reps: integer("reps"),
    durationSeconds: integer("duration_seconds"),
    distanceM: numeric("distance_m", { precision: 8, scale: 2 }),
    speedKmh: numeric("speed_kmh", { precision: 5, scale: 2 }),
    inclinePct: numeric("incline_pct", { precision: 4, scale: 1 }),
    rir: integer("rir"),
    rpe: numeric("rpe", { precision: 3, scale: 1 }),
    /** Which scale the user recorded — RIR and RPE are never conflated. */
    effortScale: effortScale("effort_scale"),
    entryUnit: setLogEntryUnit("entry_unit"),
    completedAt: timestampTz("completed_at"),
  },
  (table) => [
    /**
     * One row per set number and side within an exercise. A unilateral set is
     * two rows sharing a number, one per side, so the side belongs to the key.
     * Leading with the exercise log keeps it the index the set listing reads.
     */
    uniqueIndex("set_logs_exercise_log_id_set_number_side_idx").on(
      table.exerciseLogId,
      table.setNumber,
      table.side,
    ),
  ],
);

export const dailyCheckins = pgTable(
  "daily_checkins",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The user's local date, not a timestamp — one check-in per calendar day. */
    date: date("date").notNull(),
    energy: integer("energy"),
    soreness: integer("soreness"),
    sleepQuality: integer("sleep_quality"),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [unique("daily_checkins_user_date_key").on(table.userId, table.date)],
);

export const bodyweightEntries = pgTable(
  "bodyweight_entries",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    measuredOn: date("measured_on").notNull(),
    weightKg: numeric("weight_kg", { precision: 5, scale: 2 }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("bodyweight_entries_user_measured_on_key").on(
      table.userId,
      table.measuredOn,
    ),
  ],
);

export const trainingCyclesRelations = relations(trainingCycles, ({ one, many }) => ({
  user: one(users, { fields: [trainingCycles.userId], references: [users.id] }),
  planDraft: one(planDrafts, {
    fields: [trainingCycles.planDraftId],
    references: [planDrafts.id],
  }),
  days: many(workoutDays),
  sessions: many(workoutSessions),
}));

export const workoutDaysRelations = relations(workoutDays, ({ one, many }) => ({
  cycle: one(trainingCycles, {
    fields: [workoutDays.cycleId],
    references: [trainingCycles.id],
  }),
  groups: many(exerciseGroups),
  plannedExercises: many(plannedExercises),
}));

export const exerciseGroupsRelations = relations(exerciseGroups, ({ one, many }) => ({
  workoutDay: one(workoutDays, {
    fields: [exerciseGroups.workoutDayId],
    references: [workoutDays.id],
  }),
  plannedExercises: many(plannedExercises),
}));

export const plannedExercisesRelations = relations(plannedExercises, ({ one }) => ({
  workoutDay: one(workoutDays, {
    fields: [plannedExercises.workoutDayId],
    references: [workoutDays.id],
  }),
  group: one(exerciseGroups, {
    fields: [plannedExercises.groupId],
    references: [exerciseGroups.id],
  }),
  exercise: one(exercises, {
    fields: [plannedExercises.exerciseId],
    references: [exercises.id],
  }),
}));

export const workoutSessionsRelations = relations(workoutSessions, ({ one, many }) => ({
  user: one(users, { fields: [workoutSessions.userId], references: [users.id] }),
  cycle: one(trainingCycles, {
    fields: [workoutSessions.cycleId],
    references: [trainingCycles.id],
  }),
  workoutDay: one(workoutDays, {
    fields: [workoutSessions.workoutDayId],
    references: [workoutDays.id],
  }),
  importRun: one(importRuns, {
    fields: [workoutSessions.importRunId],
    references: [importRuns.id],
  }),
  exerciseLogs: many(exerciseLogs),
}));

export const exerciseLogsRelations = relations(exerciseLogs, ({ one, many }) => ({
  session: one(workoutSessions, {
    fields: [exerciseLogs.sessionId],
    references: [workoutSessions.id],
  }),
  plannedExercise: one(plannedExercises, {
    fields: [exerciseLogs.plannedExerciseId],
    references: [plannedExercises.id],
  }),
  exercise: one(exercises, {
    fields: [exerciseLogs.exerciseId],
    references: [exercises.id],
  }),
  setLogs: many(setLogs),
}));

export const setLogsRelations = relations(setLogs, ({ one }) => ({
  exerciseLog: one(exerciseLogs, {
    fields: [setLogs.exerciseLogId],
    references: [exerciseLogs.id],
  }),
}));

export const userEquipmentRelations = relations(userEquipment, ({ one }) => ({
  user: one(users, { fields: [userEquipment.userId], references: [users.id] }),
  equipment: one(equipment, {
    fields: [userEquipment.equipmentId],
    references: [equipment.id],
  }),
}));

export const movementRestrictionsRelations = relations(
  movementRestrictions,
  ({ one }) => ({
    user: one(users, { fields: [movementRestrictions.userId], references: [users.id] }),
    movementPattern: one(movementPatterns, {
      fields: [movementRestrictions.movementPatternId],
      references: [movementPatterns.id],
    }),
    exercise: one(exercises, {
      fields: [movementRestrictions.exerciseId],
      references: [exercises.id],
    }),
  }),
);

export const dailyCheckinsRelations = relations(dailyCheckins, ({ one }) => ({
  user: one(users, { fields: [dailyCheckins.userId], references: [users.id] }),
}));

export const bodyweightEntriesRelations = relations(bodyweightEntries, ({ one }) => ({
  user: one(users, { fields: [bodyweightEntries.userId], references: [users.id] }),
}));
