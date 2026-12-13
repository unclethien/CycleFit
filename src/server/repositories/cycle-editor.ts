import "server-only";
import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import {
  cycleEndDate,
  cyclePlanSchema,
  estimatedMinutesSchema,
  type CyclePlan,
  type CyclePlanExercise,
  type ExerciseGroupKind,
  type TrainingCycleStatus,
} from "@/lib/cycles/plan-input";
import { cycleDayCount, dayCountOf } from "@/lib/cycles/cycle-length";
import { planDiffSchema, type PlanDiff } from "@/lib/cycles/plan-diff";
import { valueByKey } from "@/server/db/batch-update";
import { db, type TransactionRunner } from "@/server/db/client";
import { visibleExercisesFor } from "@/server/repositories/exercises";
import { findPatternSlugs } from "@/server/repositories/movement-patterns";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";
import {
  describePlanProblem,
  plannedTargetProblem,
  type PlanProblem,
} from "@/domain/workouts/planned-targets";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import { bucketForSlug } from "@/domain/planning/pattern-slugs";
import { readPercentOfMax } from "@/domain/progression/from-cyclefit";
import { needsLoadedReps } from "@/domain/progression/strategy-map";
import {
  startingLoadKey,
  type StartingLoadRecord,
} from "@/domain/progression/starting-load";
import { startingLoadCopy } from "@/lib/progression/why-copy";
import {
  captureCycleRevision,
  advanceCycleRevision,
} from "@/server/repositories/cycle-revisions";
import {
  exerciseGroups,
  exercises,
  planDrafts,
  plannedExercises,
  trainingCycles,
  workoutDays,
} from "@/server/db/schema";
import { parseNumeric } from "@/lib/numeric";
import {
  markDecided,
  readDraftDigest,
  readStartingLoads,
  type PlanDraftDigest,
} from "@/server/repositories/plan-drafts";

/**
 * Writes and whole-tree reads of the manual plan builder.
 *
 * Kept apart from `cycles.ts`, which holds the narrow per-day reads the offline
 * snapshot is assembled from. Those are on the logging path and their column
 * lists are a wire contract; these load and replace an entire cycle and are on
 * the editing path. Mixing them would make one file answer to two very
 * different rates of change.
 */

export type CycleSummary = {
  id: string;
  status: TrainingCycleStatus;
  startsOn: string;
  endsOn: string;
  goal: string | null;
  source: "manual" | "deterministic" | "ai";
  approvedAt: Date | null;
  workoutDayCount: number;
  plannedExerciseCount: number;
  /**
   * The generated plan's own words about itself — what it set out to do and
   * what it could not honour. Null for a cycle a person wrote, which has no
   * draft behind it and needs no banner.
   */
  draft: PlanDraftDigest | null;
};

export type EditableExercise = {
  plannedSets?: PlannedSets | null | undefined;
  laterality?: string | null | undefined;
  /**
   * The catalog's modality, carried so the builder can offer only the rules
   * this exercise can actually carry — a percentage of a maximum needs a set
   * row with both a weight and reps on it.
   */
  modality?: string | null | undefined;
  /**
   * The catalog's assisted flag: a set of it records assistance, never a load,
   * so the editor offers no load field. Absent reads as not assisted.
   */
  assisted?: boolean | undefined;
  /** The rank-1 movement pattern, for the editor's own duration estimate. */
  primaryPatternSlug?: string | null | undefined;
  id: string;
  exerciseId: string;
  exerciseName: string;
  /** The catalog page's address, so a read-only view can link to the exercise. */
  exerciseSlug?: string | undefined;
  groupId: string | null;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetLoadKg: number | null;
  /** Whose number the load is; see `PLANNED_LOAD_SOURCES`. Carried so a save keeps it. */
  targetLoadSource?: CyclePlanExercise["targetLoadSource"];
  /**
   * Where a seeded load came from, in words, with the load it describes so the
   * editor can drop the line the moment the number is changed. Null for every
   * row whose load nobody seeded.
   */
  loadSourceNote?: { text: string; loadKg: number } | null;
  /**
   * The reference a training-max scheme works from, and the share of it the
   * working sets are taken at. The share lives in `progression_config`
   * alongside the increments the engine reads, so it comes back as a number
   * rather than as a column.
   */
  trainingMaxKg: number | null;
  percentOfMax: number | null;
  targetAssistedLoadKg: number | null;
  targetRir: number | null;
  targetRpe: number | null;
  targetDurationSeconds: number | null;
  targetDistanceM: number | null;
  restSeconds: number | null;
  progressionStrategy: string;
  sourceType: string;
  note: string | null;
};

export type EditableGroup = {
  id: string;
  kind: ExerciseGroupKind;
  label: string | null;
  rounds: number | null;
  restSecondsAfter: number | null;
};

export type EditableDay = {
  dayOffset: number;
  name: string | null;
  isRest: boolean;
  estimatedMinutes: number | null;
  notes: string | null;
  groups: EditableGroup[];
  exercises: EditableExercise[];
};

export type EditableCycle = {
  id: string;
  status: TrainingCycleStatus;
  /** What a plan-change preview must name; stale after any plan mutation. */
  revision: number;
  startsOn: string;
  endsOn: string;
  goal: string | null;
  source: "manual" | "deterministic" | "ai";
  draft: PlanDraftDigest | null;
  /** The cycle this one follows, when it was planned from that cycle's review. */
  previousCycleId: string | null;
  /**
   * Whether this cycle is sized as a first cycle — through the first Sunday at
   * least thirteen days out rather than fourteen days (`isFirstCycle`). The
   * editor sizes a start-date change by it; the server checks the same rule on
   * every write.
   */
  firstCycle: boolean;
  /**
   * What this plan changes about that cycle, as it was computed when the draft
   * was written. Null for a plan that follows nothing, and null for a stored
   * comparison this build cannot read — the panel is hidden rather than half
   * rendered, and nothing about the plan itself is derived from it.
   */
  diff: PlanDiff | null;
  days: EditableDay[];
};

/**
 * The stored comparison, read back leniently.
 *
 * `plan_drafts.diff` is jsonb written by whichever build created the draft, so
 * a shape this one does not recognise reads as "no comparison to show" rather
 * than throwing on a page whose real job is the editor below the panel.
 */
function readPlanDiff(value: unknown): PlanDiff | null {
  if (value === null || value === undefined) return null;
  const parsed = planDiffSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * How many of the most recent cycles `listCycles` returns besides the ones still
 * in flight: a year of fortnights. `listOlderCycles` pages the rest, this many at
 * a time.
 */
export const RECENT_CYCLE_COUNT = 26;

/** The cycle's place in the list, newest first: its start, then its id. */
const olderCursorSchema = z.strictObject({
  d: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  i: z.uuid(),
});

type CyclePosition = z.infer<typeof olderCursorSchema>;

function writeOlderCursor(position: CyclePosition): string {
  return Buffer.from(JSON.stringify(position)).toString("base64url");
}

/** The position a cursor names, or null for one the server could not have issued. */
function readOlderCursor(cursor: string): CyclePosition | null {
  if (cursor.length > 128 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  const parsed = olderCursorSchema.safeParse(decoded);
  if (!parsed.success) return null;

  // Rebuilt as a calendar date, which `date` would refuse with a driver error
  // otherwise (the 30th of February), and re-encoded so the cursor is one the
  // server wrote.
  const day = new Date(`${parsed.data.d}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== parsed.data.d) {
    return null;
  }
  return writeOlderCursor(parsed.data) === cursor ? parsed.data : null;
}

/**
 * The cycles the plan list shows: every draft and active one, plus the most
 * recent `RECENT_CYCLE_COUNT` of any status, oldest first.
 *
 * A plan in flight is always listed however old, because it is the thing the
 * screen exists to reach; the recent window keeps a user who has been through
 * years of cycles from loading all of them (and each one's stored draft) to draw
 * a list read from the top. Older finished cycles are reached with
 * `findOlderCyclesCursor` and `listOlderCycles`, and `cycleBelongsTo` is how a
 * page asks about one that may be outside the list.
 */
export async function listCycles(userId: string): Promise<CycleSummary[]> {
  return readCycleSummaries(
    and(
      eq(trainingCycles.userId, userId),
      or(
        inArray(trainingCycles.status, ["draft", "active"]),
        inArray(
          trainingCycles.id,
          db
            .select({ id: trainingCycles.id })
            .from(trainingCycles)
            .where(eq(trainingCycles.userId, userId))
            .orderBy(desc(trainingCycles.startsOn), desc(trainingCycles.id))
            .limit(RECENT_CYCLE_COUNT),
        ),
      ),
    ),
    [asc(trainingCycles.startsOn), asc(trainingCycles.id)],
  );
}

/**
 * Where the list's older plans begin, or null when `listCycles` already shows
 * every cycle there is.
 *
 * The cursor names the oldest cycle of the recent window, so the page it opens
 * starts with the cycle just before it. It is null unless such a cycle exists
 * that the list does not already carry as a draft or active plan.
 */
export async function findOlderCyclesCursor(userId: string): Promise<string | null> {
  const [edge] = await db
    .select({ startsOn: trainingCycles.startsOn, id: trainingCycles.id })
    .from(trainingCycles)
    .where(eq(trainingCycles.userId, userId))
    .orderBy(desc(trainingCycles.startsOn), desc(trainingCycles.id))
    .offset(RECENT_CYCLE_COUNT - 1)
    .limit(1);
  if (edge === undefined) return null;

  const position = { d: edge.startsOn, i: edge.id };
  const [older] = await db
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(olderThan(userId, position))
    .limit(1);

  return older === undefined ? null : writeOlderCursor(position);
}

/** The finished cycles strictly before `position`: what the list does not carry. */
function olderThan(userId: string, position: CyclePosition) {
  return and(
    eq(trainingCycles.userId, userId),
    inArray(trainingCycles.status, ["completed", "archived"]),
    sql`(${trainingCycles.startsOn}, ${trainingCycles.id}) <
      (${position.d}::date, ${position.i}::uuid)`,
  );
}

/**
 * One page of the cycles before the plan list's window, newest first, with the
 * cursor for the page after it (null on the last).
 *
 * Finished cycles only: a draft or active plan is always in `listCycles`, so
 * none is offered twice. `invalid_cursor` is a cursor the server could not have
 * issued, refused rather than handed to SQL.
 */
export async function listOlderCycles(
  userId: string,
  cursor: string,
): Promise<
  | { ok: true; cycles: CycleSummary[]; nextCursor: string | null }
  | { ok: false; reason: "invalid_cursor" }
> {
  const after = readOlderCursor(cursor);
  if (after === null) return { ok: false, reason: "invalid_cursor" };

  // One past the page says whether there is another, without a count.
  const rows = await readCycleSummaries(
    olderThan(userId, after),
    [desc(trainingCycles.startsOn), desc(trainingCycles.id)],
    RECENT_CYCLE_COUNT + 1,
  );

  const cycles = rows.slice(0, RECENT_CYCLE_COUNT);
  const last = cycles.at(-1);

  return {
    ok: true,
    cycles,
    nextCursor:
      rows.length > RECENT_CYCLE_COUNT && last !== undefined
        ? writeOlderCursor({ d: last.startsOn, i: last.id })
        : null,
  };
}

/**
 * The cycles a where clause picks, in the order given, each with its counts and
 * its draft digest.
 *
 * The draft is read as a digest assembled in SQL from the five keys it is made
 * of, not as the whole stored payload: a payload carries the plan itself, which
 * runs to tens of kilobytes per cycle, and the list needs a sentence and a few
 * warnings. `readDraftDigest` still does the validation, on the small object.
 * A key the payload lacks is dropped from it, so the object reads exactly as the
 * stored payload's own keys would.
 */
async function readCycleSummaries(
  where: SQL | undefined,
  order: SQL[],
  limit?: number,
): Promise<CycleSummary[]> {
  const query = db
    .select({
      id: trainingCycles.id,
      status: trainingCycles.status,
      startsOn: trainingCycles.startsOn,
      endsOn: trainingCycles.endsOn,
      goal: trainingCycles.goal,
      source: trainingCycles.source,
      approvedAt: trainingCycles.approvedAt,
      /**
       * Table names are spelled out rather than interpolated from the schema
       * objects: Drizzle renders a column reference bare inside a raw
       * subquery, so `${trainingCycles.id}` becomes `"id"` and Postgres calls
       * it ambiguous against the subquery's own tables.
       */
      workoutDayCount: sql<number>`(
        select count(*)::int from "workout_days" wd
        where wd."cycle_id" = "training_cycles"."id"
      )`,
      plannedExerciseCount: sql<number>`(
        select count(*)::int from "planned_exercises" pe
        join "workout_days" wd on wd."id" = pe."workout_day_id"
        where wd."cycle_id" = "training_cycles"."id"
      )`,
      draftPayload: sql<unknown>`case
        when "plan_drafts"."payload" is null then null
        else jsonb_strip_nulls(jsonb_build_object(
          'summary', "plan_drafts"."payload" -> 'summary',
          'warnings', "plan_drafts"."payload" -> 'warnings',
          'fallbackReason', "plan_drafts"."payload" -> 'fallbackReason',
          'startWithUnmet', "plan_drafts"."payload" -> 'startWithUnmet',
          'startWithRequested', "plan_drafts"."payload" -> 'startWithRequested',
          'startWithActual', "plan_drafts"."payload" -> 'startWithActual'
        ))
      end`,
    })
    .from(trainingCycles)
    .leftJoin(planDrafts, eq(planDrafts.id, trainingCycles.planDraftId))
    .where(where)
    .orderBy(...order);

  const rows = await (limit === undefined ? query : query.limit(limit));

  return rows.map(({ draftPayload, ...cycle }) => ({
    ...cycle,
    draft: readDraftDigest(draftPayload),
  }));
}

/**
 * Whether the cycle exists and is this user's, answered by the row itself rather
 * than by looking for it in a list that is windowed.
 */
export async function cycleBelongsTo(
  userId: string,
  cycleId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .limit(1);
  return row !== undefined;
}

/** A cycle's dates, or null when it is not this user's. */
export async function findCycleWindow(
  userId: string,
  cycleId: string,
): Promise<{ startsOn: string; endsOn: string } | null> {
  const [row] = await db
    .select({ startsOn: trainingCycles.startsOn, endsOn: trainingCycles.endsOn })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .limit(1);
  return row ?? null;
}

/**
 * One cycle as the editor holds it: days, each with its groups and exercises.
 *
 * Scoped by `userId` in the WHERE clause rather than by reading the row and
 * comparing afterwards — the read-then-check shape is the TOCTOU the custom
 * exercise create had to be fixed for.
 */
export async function findEditableCycle(
  userId: string,
  cycleId: string,
): Promise<EditableCycle | undefined> {
  const [cycle] = await db
    .select({
      id: trainingCycles.id,
      status: trainingCycles.status,
      revision: trainingCycles.revision,
      startsOn: trainingCycles.startsOn,
      endsOn: trainingCycles.endsOn,
      goal: trainingCycles.goal,
      source: trainingCycles.source,
      previousCycleId: trainingCycles.previousCycleId,
      draftPayload: planDrafts.payload,
      draftDiff: planDrafts.diff,
    })
    .from(trainingCycles)
    .leftJoin(planDrafts, eq(planDrafts.id, trainingCycles.planDraftId))
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .limit(1);

  if (!cycle) return undefined;

  const { draftPayload, draftDiff, ...cycleRow } = cycle;

  const days = await db
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
      estimatedMinutes: workoutDays.estimatedMinutes,
      notes: workoutDays.notes,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset));

  const dayIds = days.map((day) => day.id);

  const [groupRows, exerciseRows] =
    dayIds.length === 0
      ? [[], []]
      : await Promise.all([
          db
            .select({
              id: exerciseGroups.id,
              workoutDayId: exerciseGroups.workoutDayId,
              kind: exerciseGroups.kind,
              label: exerciseGroups.label,
              rounds: exerciseGroups.rounds,
              restSecondsAfter: exerciseGroups.restSecondsAfter,
            })
            .from(exerciseGroups)
            .where(inArray(exerciseGroups.workoutDayId, dayIds))
            .orderBy(asc(exerciseGroups.position), asc(exerciseGroups.id)),
          db
            .select({
              id: plannedExercises.id,
              workoutDayId: plannedExercises.workoutDayId,
              exerciseId: plannedExercises.exerciseId,
              exerciseName: exercises.name,
              exerciseSlug: exercises.slug,
              laterality: exercises.laterality,
              modality: exercises.modality,
              assisted: exercises.assisted,
              plannedSets: plannedExercises.plannedSets,
              groupId: plannedExercises.groupId,
              sets: plannedExercises.sets,
              repMin: plannedExercises.repMin,
              repMax: plannedExercises.repMax,
              targetLoadKg: plannedExercises.targetLoadKg,
              targetLoadSource: plannedExercises.targetLoadSource,
              trainingMaxKg: plannedExercises.trainingMaxKg,
              progressionConfig: plannedExercises.progressionConfig,
              targetAssistedLoadKg: plannedExercises.targetAssistedLoadKg,
              targetRir: plannedExercises.targetRir,
              targetRpe: plannedExercises.targetRpe,
              targetDurationSeconds: plannedExercises.targetDurationSeconds,
              targetDistanceM: plannedExercises.targetDistanceM,
              restSeconds: plannedExercises.restSeconds,
              progressionStrategy: plannedExercises.progressionStrategy,
              sourceType: plannedExercises.sourceType,
              note: plannedExercises.note,
            })
            .from(plannedExercises)
            .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
            .where(inArray(plannedExercises.workoutDayId, dayIds))
            .orderBy(asc(plannedExercises.position), asc(plannedExercises.id)),
        ]);

  const patternSlugs = await findPatternSlugs([
    ...new Set(exerciseRows.map((row) => row.exerciseId)),
  ]);

  const firstCycle = await isFirstCycle(db, userId, {
    previousCycleId: cycleRow.previousCycleId,
  });
  const seeded = new Map(
    readStartingLoads(draftPayload).map((load) => [
      startingLoadKey(load.dayOffset, load.exerciseId),
      load,
    ]),
  );

  return {
    ...cycleRow,
    firstCycle,
    draft: readDraftDigest(draftPayload),
    diff: readPlanDiff(draftDiff),
    days: days.map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: day.estimatedMinutes,
      notes: day.notes,
      groups: groupRows
        .filter((group) => group.workoutDayId === day.id)
        .map(({ workoutDayId: _ignored, ...group }) => group),
      exercises: exerciseRows
        .filter((exercise) => exercise.workoutDayId === day.id)
        .map(
          ({ workoutDayId: _ignored, progressionConfig, assisted, ...exercise }) => ({
            ...exercise,
            assisted,
            primaryPatternSlug: patternSlugs.get(exercise.exerciseId) ?? null,
            // An assisted exercise records assistance, never a load: any load a
            // plan still holds for it is carried in the row but not shown, and an
            // editor save writes it back empty.
            targetLoadKg: assisted ? null : parseNumeric(exercise.targetLoadKg),
            loadSourceNote: assisted
              ? null
              : loadSourceNoteOf(
                  exercise.targetLoadSource,
                  seeded.get(startingLoadKey(day.dayOffset, exercise.exerciseId)),
                  parseNumeric(exercise.targetLoadKg),
                  day.name,
                  exercise.exerciseName,
                ),
            trainingMaxKg: parseNumeric(exercise.trainingMaxKg),
            percentOfMax: readPercentOfMax(progressionConfig) ?? null,
            targetAssistedLoadKg: parseNumeric(exercise.targetAssistedLoadKg),
            targetRpe: parseNumeric(exercise.targetRpe),
            targetDistanceM: parseNumeric(exercise.targetDistanceM),
          }),
        ),
    })),
  };
}

/**
 * The line under a seeded exercise, or null when the row is not marked as seeded
 * or its load is no longer the one that was seeded: a number edited since is
 * nobody's recorded history.
 */
function loadSourceNoteOf(
  rowSource: string | null,
  record: StartingLoadRecord | undefined,
  loadKg: number | null,
  dayName: string | null,
  exerciseName: string,
): { text: string; loadKg: number } | null {
  if (rowSource !== "seeded_same_day" && rowSource !== "seeded_any_day") return null;
  if (record === undefined || loadKg === null || record.loadKg !== loadKg) return null;
  return {
    text: startingLoadCopy(
      { kind: record.source, sessions: record.sessions },
      { dayName: dayName ?? "", exerciseName },
    ),
    loadKg,
  };
}

/** An exercise the plan refers to that is missing or retired from the catalog. */
export class UnknownExerciseError extends Error {
  constructor(readonly exerciseIds: string[]) {
    super(`Unknown or inactive exercise(s): ${exerciseIds.join(", ")}`);
    this.name = "UnknownExerciseError";
  }
}

/**
 * A hand-written plan gives an assisted exercise a rule that takes a share of a
 * maximum. A set of it records assistance and no load, so the rule would state a
 * weight the logger has no field for.
 */
export class IncompatibleRuleError extends Error {
  constructor(
    readonly exerciseIds: string[],
    names: string[],
  ) {
    super(
      `${names.join(", ")} records assistance, not a weight, so it cannot use a percentage, training-max, volume or wave rule. Pick another rule.`,
    );
    this.name = "IncompatibleRuleError";
  }
}

/**
 * A hand-written plan gives an exercise a target its set row cannot record: a
 * time on a plank logged by reps, a weight on a bodyweight move. Activation
 * would refuse the plan, so the save does first, row by row.
 */
export class PlanTargetsError extends Error {
  constructor(readonly problems: PlanProblem[]) {
    super(
      problems[0] === undefined
        ? "Check the plan's targets."
        : describePlanProblem(problems[0]),
    );
    this.name = "PlanTargetsError";
  }
}

export class InvalidPlanEstimateError extends Error {
  constructor() {
    super(
      "The calculated day duration exceeds the supported limit. Reduce set targets or rest before saving.",
    );
    this.name = "InvalidPlanEstimateError";
  }
}

/** The plan tried to change a cycle that is no longer editable. */
export class CycleNotEditableError extends Error {
  constructor(readonly status: TrainingCycleStatus) {
    super(`A ${status} cycle cannot be edited.`);
    this.name = "CycleNotEditableError";
  }
}

/** The plan's day count is not the one its start date and history call for. */
export class WrongCycleLengthError extends Error {
  constructor(
    readonly expectedDays: number,
    readonly actualDays: number,
  ) {
    super(
      `A cycle starting on this date is ${String(expectedDays)} days; this plan has ${String(actualDays)}.`,
    );
    this.name = "WrongCycleLengthError";
  }
}

/**
 * Whether a cycle is a first cycle, and so ends on the first Sunday at least
 * thirteen days out instead of after fourteen days (`@/lib/cycles/cycle-length`).
 *
 * A first cycle follows nothing — no `previous_cycle_id` — for a user who has
 * never finished one. That covers the onboarding draft, a hand-built first
 * plan and the replacement after resetting an untouched first cycle, which is
 * created with no previous cycle and only stamped with the old one's id at
 * approval. A cycle planned from a review always names the one it follows.
 * Nothing but `completed` counts as finished: an archived cycle was reset
 * before anything was trained on it.
 */
export async function isFirstCycle(
  runner: TransactionRunner | typeof db,
  userId: string,
  cycle: { previousCycleId: string | null },
): Promise<boolean> {
  if (cycle.previousCycleId !== null) return false;

  const [completed] = await runner
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(
      and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "completed")),
    )
    .limit(1);

  return completed === undefined;
}

/**
 * The one write-side check on a cycle's length: fourteen days, or a first
 * cycle's days through the first Sunday at least thirteen days out. Every
 * writer comes through here — the builder, both generators and the next-cycle
 * planner — so a stale client cannot store a length the rule does not give.
 *
 * `stored` is the draft being rewritten, when there is one. A draft written
 * before this rule shipped (a Wednesday's twelve days or a Thursday's eleven
 * from onboarding, or a hand-built draft of either length) keeps its own length
 * while its start date is unchanged, so saving an edit to it is not refused for
 * a length it was given legitimately. Moving the start date asks for the
 * current rule. It says nothing about a live cycle: only drafts are rewritten.
 *
 * `sizedAsFirst` is the generator's word that the plan was sized as a first
 * cycle whatever the user's history — the reset of a live cycle plans through
 * the first Sunday out even for a user who has finished one.
 */
async function assertCycleLength(
  runner: TransactionRunner,
  userId: string,
  plan: CyclePlan,
  previousCycleId: string | null,
  stored: { startsOn: string; endsOn: string } | null = null,
  sizedAsFirst = false,
): Promise<void> {
  if (
    stored !== null &&
    plan.startsOn === stored.startsOn &&
    plan.days.length === dayCountOf(stored.startsOn, stored.endsOn)
  ) {
    return;
  }
  const first =
    sizedAsFirst || (await isFirstCycle(runner, userId, { previousCycleId }));
  const expected = cycleDayCount(plan.startsOn, { first });
  if (plan.days.length !== expected)
    throw new WrongCycleLengthError(expected, plan.days.length);
}

/**
 * Where a cycle came from.
 *
 * Defaulted rather than required so the manual builder — which has no draft and
 * never will — stays a two-argument call, and so no existing caller can acquire
 * a `plan_draft_id` by forgetting an argument.
 */
export type CycleOrigin = {
  source: "manual" | "deterministic" | "ai";
  planDraftId: string | null;
  /** The cycle this one follows, when it was planned from that cycle's review. */
  previousCycleId?: string | null;
  /**
   * The plan is sized as a first cycle even though the user has finished one.
   * Only the generator's replacement path sets this; the length check then
   * expects the first-cycle rule instead of looking the history up.
   */
  sizedAsFirstCycle?: boolean;
};

const MANUAL: CycleOrigin = { source: "manual", planDraftId: null };

/**
 * Create a draft cycle from a plan tree.
 *
 * `numeric` targets are normalized to the column's scale on the way in, so the
 * value written and the value read back are the same string. node-postgres
 * would serialize the number acceptably on its own — this is about the stored
 * form being unambiguous, not about avoiding a lost digit.
 *
 * A caller's runner may be passed so the cycle lands in a commit that also
 * writes its draft, or that throws away the draft cycle this one replaces.
 * Without one it opens its own transaction, which is what every hand-written
 * plan needs.
 */
export async function createCycle(
  userId: string,
  plan: CyclePlan,
  origin: CycleOrigin = MANUAL,
  runner?: TransactionRunner,
): Promise<string> {
  const cycleId = uuidv7();

  const write = async (tx: TransactionRunner): Promise<void> => {
    await assertCycleLength(
      tx,
      userId,
      plan,
      origin.previousCycleId ?? null,
      null,
      origin.sizedAsFirstCycle === true,
    );
    await assertExercisesExist(tx, userId, plan);
    // Only what a person writes by hand is refused here. A generated plan has
    // been through the planning gates, which ask the same question of the same
    // flag and say why in the words a rewrite or a retry can act on.
    if (origin.source === "manual") {
      await assertRulesFit(tx, userId, plan);
      await assertTargetsFit(tx, userId, plan);
    }

    await tx.insert(trainingCycles).values({
      id: cycleId,
      userId,
      status: "draft",
      startsOn: plan.startsOn,
      endsOn: cycleEndDate(plan.startsOn, plan.days.length),
      goal: plan.goal,
      source: origin.source,
      planDraftId: origin.planDraftId,
      previousCycleId: origin.previousCycleId ?? null,
    });

    await writePlanTree(tx, userId, cycleId, plan);
    await captureCycleRevision(tx, userId, cycleId);
  };

  if (runner) await write(runner);
  else await db.transaction(write);

  return cycleId;
}

/**
 * Replace a draft cycle's plan wholesale.
 *
 * Replacement rather than a diff because the editor submits the whole tree: an
 * incremental update would have to infer deletions from absence, and getting
 * that wrong silently drops a day's work rather than failing loudly. The days
 * cascade to their groups and exercises, so deleting them is enough.
 *
 * Only a draft is editable. An active cycle has sessions logged against its
 * `planned_exercises` rows, and replacing them would orphan real training
 * history — which DATA_MODEL's immutability convention forbids outright.
 */
export async function replaceCyclePlan(
  userId: string,
  cycleId: string,
  plan: CyclePlan,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [cycle] = await tx
      .select({
        status: trainingCycles.status,
        previousCycleId: trainingCycles.previousCycleId,
        startsOn: trainingCycles.startsOn,
        endsOn: trainingCycles.endsOn,
      })
      .from(trainingCycles)
      .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
      // Holds the row for the length of the transaction so a concurrent
      // activation cannot slip between this check and the delete below.
      .for("update")
      .limit(1);

    if (!cycle) return false;
    if (cycle.status !== "draft") throw new CycleNotEditableError(cycle.status);

    const stored = await tx
      .select({
        id: plannedExercises.id,
        exerciseId: plannedExercises.exerciseId,
        plannedSets: plannedExercises.plannedSets,
      })
      .from(plannedExercises)
      .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
      .where(eq(workoutDays.cycleId, cycleId));
    const byId = new Map(stored.map((row) => [row.id, row]));
    const merged = cyclePlanSchema.safeParse({
      ...plan,
      days: plan.days.map((day) => ({
        ...day,
        exercises: day.exercises.map((exercise) => {
          const old = byId.get(exercise.id);
          return exercise.plannedSets === undefined &&
            old?.exerciseId === exercise.exerciseId
            ? { ...exercise, plannedSets: old.plannedSets }
            : exercise;
        }),
      })),
    });
    if (!merged.success) throw new IncompatiblePrescriptionError();
    plan = merged.data;

    await assertCycleLength(tx, userId, plan, cycle.previousCycleId, cycle);
    await assertExercisesExist(tx, userId, plan);
    await assertRulesFit(tx, userId, plan);
    await assertTargetsFit(tx, userId, plan);

    await captureCycleRevision(tx, userId, cycleId);
    // Ownership is repeated in the statement rather than left to the read
    // above. The read does gate this — a cycle that is not this user's returns
    // early — but the convention here is that a write carries its own scope, so
    // that broadening it later cannot silently reach another user's rows.
    await tx
      .update(trainingCycles)
      .set({
        startsOn: plan.startsOn,
        endsOn: cycleEndDate(plan.startsOn, plan.days.length),
        goal: plan.goal,
      })
      .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)));

    await tx.delete(workoutDays).where(eq(workoutDays.cycleId, cycleId));

    await writePlanTree(tx, userId, cycleId, plan);

    await advanceCycleRevision(tx, userId, cycleId);
    return true;
  });
}

/**
 * Deletes a draft. Anything else is history and stays.
 *
 * Throwing away a generated cycle is the user rejecting the plan, so the draft
 * behind it is marked as such in the same transaction. The row itself survives
 * the cycle — the foreign key is ON DELETE SET NULL — because what was proposed
 * and turned down is exactly what the run history is for.
 */
export async function deleteDraftCycle(
  userId: string,
  cycleId: string,
): Promise<boolean> {
  return db.transaction((tx) => deleteDraftCycleWithin(tx, userId, cycleId));
}

/** `deleteDraftCycle` inside a transaction the caller already holds. */
export async function deleteDraftCycleWithin(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<boolean> {
  const [deleted] = await tx
    .delete(trainingCycles)
    .where(
      and(
        eq(trainingCycles.id, cycleId),
        eq(trainingCycles.userId, userId),
        eq(trainingCycles.status, "draft"),
      ),
    )
    .returning({ planDraftId: trainingCycles.planDraftId });

  if (!deleted) return false;

  if (deleted.planDraftId !== null) {
    await markDecided(tx, userId, deleted.planDraftId, "rejected");
  }

  return true;
}

/**
 * Every exercise the plan names must exist, still be active, and be one this
 * user may see.
 *
 * Checked before the insert rather than relying on the FK, because the FK
 * cannot see `active` or whose an exercise is — a retired exercise would insert
 * cleanly and then be unplannable, and another person's private exercise would
 * be saved into this plan. Both are reported as unknown, so a plan cannot be
 * used to learn whether somebody else's exercise exists.
 */
async function assertExercisesExist(
  tx: TransactionRunner,
  userId: string,
  plan: Pick<CyclePlan, "days">,
): Promise<void> {
  const ids = [
    ...new Set(plan.days.flatMap((day) => day.exercises.map((e) => e.exerciseId))),
  ];

  if (ids.length === 0) return;

  const found = await tx
    .select({ id: exercises.id })
    .from(exercises)
    .where(
      and(
        inArray(exercises.id, ids),
        eq(exercises.active, true),
        visibleExercisesFor(userId),
      ),
    );

  const known = new Set(found.map((row) => row.id));
  const missing = ids.filter((id) => !known.has(id));

  if (missing.length > 0) throw new UnknownExerciseError(missing);
}

/**
 * Refuses a rule that takes a share of a maximum on an assisted exercise.
 *
 * The editor sheet withholds those rules, so this is the server saying the same
 * thing to a client that did not listen. Only the assisted flag is asked about:
 * the other modality mismatches are the planning gates' question, as before.
 */
async function assertRulesFit(
  tx: TransactionRunner,
  userId: string,
  plan: Pick<CyclePlan, "days">,
): Promise<void> {
  const rules = plan.days.flatMap((day) =>
    day.exercises
      .filter((exercise) => needsLoadedReps(exercise.progressionStrategy))
      .map((exercise) => exercise.exerciseId),
  );
  if (rules.length === 0) return;

  const assisted = await tx
    .select({ id: exercises.id, name: exercises.name })
    .from(exercises)
    .where(
      and(
        inArray(exercises.id, [...new Set(rules)]),
        eq(exercises.assisted, true),
        visibleExercisesFor(userId),
      ),
    );
  if (assisted.length > 0)
    throw new IncompatibleRuleError(
      assisted.map((row) => row.id),
      assisted.map((row) => row.name),
    );
}

/**
 * Refuses a target an exercise's set row cannot record, by the rule activation
 * applies (`@/domain/workouts/planned-targets`), so a plan that saves can start.
 * Every row is judged, and all of them are reported.
 */
async function assertTargetsFit(
  tx: TransactionRunner,
  userId: string,
  plan: Pick<CyclePlan, "days">,
): Promise<void> {
  const ids = [
    ...new Set(plan.days.flatMap((day) => day.exercises.map((e) => e.exerciseId))),
  ];
  if (ids.length === 0) return;

  const canonical = await tx
    .select({
      id: exercises.id,
      name: exercises.name,
      modality: exercises.modality,
      laterality: exercises.laterality,
      assisted: exercises.assisted,
    })
    .from(exercises)
    .where(and(inArray(exercises.id, ids), visibleExercisesFor(userId)));
  const byId = new Map(canonical.map((row) => [row.id, row]));

  const problems = plan.days.flatMap((day, dayIndex) =>
    day.exercises.flatMap((exercise): PlanProblem[] => {
      const known = byId.get(exercise.exerciseId);
      // An exercise this user cannot see was refused as unknown before this.
      if (!known) return [];
      const problem = plannedTargetProblem(known, {
        plannedSets: exercise.plannedSets,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetLoadKg: exercise.targetLoadKg,
        targetAssistedLoadKg: exercise.targetAssistedLoadKg,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe,
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetDistanceM: exercise.targetDistanceM,
      });
      return problem
        ? [
            {
              dayIndex,
              dayName: day.name ?? null,
              plannedExerciseId: exercise.id,
              exerciseName: known.name,
              reason: problem.reason,
            },
          ]
        : [];
    }),
  );
  if (problems.length > 0) throw new PlanTargetsError(problems);
}

/**
 * A rewrite may keep a retired exercise a day already carries, so this checks
 * only that every named exercise is one the user may see.
 */
async function assertExercisesVisible(
  tx: TransactionRunner,
  userId: string,
  days: CyclePlan["days"],
): Promise<void> {
  const ids = [
    ...new Set(days.flatMap((day) => day.exercises.map((e) => e.exerciseId))),
  ];
  if (ids.length === 0) return;

  const found = await tx
    .select({ id: exercises.id })
    .from(exercises)
    .where(and(inArray(exercises.id, ids), visibleExercisesFor(userId)));

  const known = new Set(found.map((row) => row.id));
  const missing = ids.filter((id) => !known.has(id));

  if (missing.length > 0) throw new UnknownExerciseError(missing);
}

/**
 * The stored estimate for each day of a plan, by day offset.
 *
 * Prices each exercise by its laterality, since a unilateral one counts both
 * sides. The pattern bucket is read from the planner's rank-1 pattern and passed
 * along because the estimator's input carries it; only the frozen earlier
 * estimator reads it. Throws when a day's estimate is past what the column
 * holds, before anything is written.
 */
async function estimateDays(
  tx: TransactionRunner,
  userId: string,
  days: CyclePlan["days"],
): Promise<Map<number, number | null>> {
  const canonicalIds = [
    ...new Set(
      days.flatMap((day) => day.exercises.map((exercise) => exercise.exerciseId)),
    ),
  ];
  const canonical = canonicalIds.length
    ? await tx
        .select({ id: exercises.id, laterality: exercises.laterality })
        .from(exercises)
        .where(and(inArray(exercises.id, canonicalIds), visibleExercisesFor(userId)))
    : [];
  const laterality = new Map(
    canonical.map((exercise) => [exercise.id, exercise.laterality]),
  );
  const patternSlugs = await findPatternSlugs(canonicalIds, tx);

  const estimates = new Map<number, number | null>();
  for (const day of days) {
    const minutes = estimateDayMinutes({
      ...day,
      exercises: day.exercises.map((exercise) => ({
        ...exercise,
        laterality: laterality.get(exercise.exerciseId),
        patternBucket: bucketForSlug(patternSlugs.get(exercise.exerciseId)),
      })),
    });
    if (!estimatedMinutesSchema.safeParse(minutes).success)
      throw new InvalidPlanEstimateError();
    estimates.set(day.dayOffset, minutes);
  }
  return estimates;
}

/**
 * Flattens the day/group/exercise tree into its three tables.
 *
 * Position is assigned from array order here rather than being carried on the
 * wire: it is a property of where a thing sits in the tree, and a client-sent
 * position could disagree with the order the client itself displayed.
 */
async function writePlanTree(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  plan: CyclePlan,
): Promise<void> {
  await insertDays(tx, userId, cycleId, plan.days);
}

/** The day rows of `days`, then their groups and planned exercises. */
async function insertDays(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  days: CyclePlan["days"],
): Promise<void> {
  const estimates = await estimateDays(tx, userId, days);
  const dayIdByOffset = new Map<number, string>();

  const dayRows = days.map((day) => {
    const id = uuidv7();
    dayIdByOffset.set(day.dayOffset, id);

    return {
      id,
      cycleId,
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: estimates.get(day.dayOffset) ?? null,
      notes: day.notes ?? null,
    };
  });

  await tx.insert(workoutDays).values(dayRows);
  await writeDayChildren(tx, days, dayIdByOffset);
}

/**
 * Adds days to the end of a stored cycle and moves the cycle's last day to
 * match, keeping every day it already has exactly as it is.
 *
 * The caller holds the cycle's lock and has captured the revision it replaces;
 * it decides that the days continue the cycle without a gap, and which of them
 * the user may be given. The exercises are checked here for the same reason a
 * whole plan's are: a retired one would insert cleanly and then be unplannable.
 */
export async function appendCycleDays(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  days: CyclePlan["days"],
  endsOn: string,
): Promise<void> {
  await assertExercisesExist(tx, userId, { days });
  await insertDays(tx, userId, cycleId, days);
  await tx
    .update(trainingCycles)
    .set({ endsOn })
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)));
}

/**
 * Replaces what already-stored days hold with a new set of days, keeping the
 * day rows themselves.
 *
 * A day keeps its id and its offset; its name, notes and estimate are updated
 * and its groups and planned exercises are deleted and written again with the
 * ids the new days carry. Nothing else about the cycle is touched. The caller
 * decides which days may be replaced; a day the user trained is never passed
 * here, but a later day whose only session was discarded can be. Deleting its
 * planned exercises sets `exercise_logs.planned_exercise_id` to null on that
 * session's logs (the column is ON DELETE SET NULL); the logs, their
 * snapshots and their sets are otherwise left as they were.
 */
export async function replaceDayContents(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  days: CyclePlan["days"],
): Promise<void> {
  await assertExercisesVisible(tx, userId, days);
  const estimates = await estimateDays(tx, userId, days);
  const stored = await tx
    .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
    .from(workoutDays)
    .where(
      and(
        eq(workoutDays.cycleId, cycleId),
        inArray(
          workoutDays.dayOffset,
          days.map((day) => day.dayOffset),
        ),
      ),
    );
  const dayIdByOffset = new Map(stored.map((row) => [row.dayOffset, row.id]));
  if (days.some((day) => !dayIdByOffset.has(day.dayOffset)))
    throw new Error("A rewritten day has no stored day to replace.");

  const dayIds = [...dayIdByOffset.values()];
  // Exercises before groups: an exercise points at its group.
  await tx
    .delete(plannedExercises)
    .where(inArray(plannedExercises.workoutDayId, dayIds));
  await tx.delete(exerciseGroups).where(inArray(exerciseGroups.workoutDayId, dayIds));

  // One statement for every day: each row takes its own name, flag, estimate
  // and notes from a per-id branch.
  const idOf = (day: CyclePlan["days"][number]) =>
    dayIdByOffset.get(day.dayOffset) as string;
  if (days.length > 0)
    await tx
      .update(workoutDays)
      .set({
        name: valueByKey(
          workoutDays.id,
          "text",
          days.map((day) => [idOf(day), day.name] as const),
        ),
        isRest: valueByKey(
          workoutDays.id,
          "boolean",
          days.map((day) => [idOf(day), day.isRest] as const),
        ),
        estimatedMinutes: valueByKey(
          workoutDays.id,
          "integer",
          days.map((day) => [idOf(day), estimates.get(day.dayOffset) ?? null] as const),
        ),
        notes: valueByKey(
          workoutDays.id,
          "text",
          days.map((day) => [idOf(day), day.notes ?? null] as const),
        ),
      })
      .where(
        and(eq(workoutDays.cycleId, cycleId), inArray(workoutDays.id, days.map(idOf))),
      );
  await writeDayChildren(tx, days, dayIdByOffset);
}

/** The groups and planned exercises of days whose rows already exist. */
async function writeDayChildren(
  tx: TransactionRunner,
  days: CyclePlan["days"],
  dayIdByOffset: ReadonlyMap<number, string>,
): Promise<void> {
  const groupRows = days.flatMap((day) =>
    day.groups.map((group, position) => ({
      id: group.id,
      workoutDayId: dayIdByOffset.get(day.dayOffset) as string,
      kind: group.kind,
      label: group.label,
      rounds: group.rounds,
      restSecondsAfter: group.restSecondsAfter,
      position,
    })),
  );

  if (groupRows.length > 0) await tx.insert(exerciseGroups).values(groupRows);

  const exerciseRows = days.flatMap((day) => {
    // The 2 of an A2 — counted per group, so a superset numbers its own members
    // rather than inheriting the day's running order.
    const seenInGroup = new Map<string, number>();

    return day.exercises.map((exercise, position) => {
      let groupPosition: number | null = null;

      if (exercise.groupId !== null) {
        groupPosition = seenInGroup.get(exercise.groupId) ?? 0;
        seenInGroup.set(exercise.groupId, groupPosition + 1);
      }

      return {
        id: exercise.id,
        workoutDayId: dayIdByOffset.get(day.dayOffset) as string,
        groupId: exercise.groupId,
        exerciseId: exercise.exerciseId,
        position,
        groupPosition,
        sets: exercise.sets,
        plannedSets: exercise.plannedSets ?? null,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetLoadKg: exercise.targetLoadKg?.toFixed(2) ?? null,
        targetLoadSource: exercise.targetLoadSource ?? null,
        trainingMaxKg: exercise.trainingMaxKg?.toFixed(2) ?? null,
        /*
         * The share of that reference, kept where the engine looks for it. The
         * plan is the only thing that writes this column, so a saved plan
         * carries the whole of it and nothing else is overwritten.
         */
        progressionConfig:
          exercise.percentOfMax == null
            ? null
            : { percentOfMax: exercise.percentOfMax },
        targetAssistedLoadKg: exercise.targetAssistedLoadKg?.toFixed(2) ?? null,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe?.toFixed(1) ?? null,
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetDistanceM: exercise.targetDistanceM?.toFixed(2) ?? null,
        restSeconds: exercise.restSeconds,
        progressionStrategy: exercise.progressionStrategy,
        sourceType: exercise.sourceType,
        note: exercise.note ?? null,
      };
    });
  });

  if (exerciseRows.length > 0) await tx.insert(plannedExercises).values(exerciseRows);
}

export class IncompatiblePrescriptionError extends Error {
  constructor() {
    super(
      "This edit conflicts with saved individual set targets. Refresh the editor and update or explicitly clear those targets.",
    );
    this.name = "IncompatiblePrescriptionError";
  }
}
