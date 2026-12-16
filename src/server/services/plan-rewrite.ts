import "server-only";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanDraftDay,
  type PlanDraftPayload,
} from "@/domain/planning/contract";
import { diffPlans } from "@/domain/planning/diff-plan";
import { rewritableOffsets } from "@/domain/planning/rewritable-days";
import { poolLookup } from "@/domain/planning/fill-to-budget";
import { classifyDay, type DayKind } from "@/domain/planning/muscle-coverage";
import { withLeadingWarning } from "@/domain/planning/pain-warning";
import { dayNameKey } from "@/domain/planning/start-with-day";
import { rowsKeepingGroups } from "@/domain/planning/muscle-coverage";
import { trimDayToSession } from "@/domain/planning/trim-day-to-session";
import { UnsupportedScheduleError } from "@/domain/planning/workout-schedule";
import {
  revalidateStoredCycle,
  weekdayForOffset,
} from "@/domain/planning/validate-first-cycle";
import { targetRirOf } from "@/domain/progression/effort";
import { dayCountOf } from "@/lib/cycles/cycle-length";
import type { PlanChangeApproval } from "@/lib/cycles/plan-controls";
import type { PlanDiff } from "@/lib/cycles/plan-diff";
import { cyclePlanSchema, type CyclePlan } from "@/lib/cycles/plan-input";
import type { UnitSystem } from "@/lib/workouts/load-units";
import {
  REWRITE_PROPOSAL_SCHEMA_VERSION,
  rewriteProposalSchema,
  type RewriteChangedExercise,
  type RewriteDate,
  type RewriteDraft,
  type RewriteProposal,
  type RewriteStartWithUnmet,
} from "@/lib/cycles/rewrite-proposal";
import { db, type TransactionRunner } from "@/server/db/client";
import { planChangeRequests, planDrafts, trainingCycles } from "@/server/db/schema";
import {
  findEditableCycle,
  replaceDayContents,
  type EditableCycle,
  type EditableDay,
} from "@/server/repositories/cycle-editor";
import {
  advanceCycleRevision,
  captureCycleRevision,
  plannedDate,
} from "@/server/repositories/cycle-revisions";
import { markDecided, supersede } from "@/server/repositories/plan-drafts";
import { withPlannedInspirationCandidates } from "@/server/services/cycle-activation";
import { readDraftPainWarning } from "@/server/services/draft-pain-warning";
import {
  markApplied,
  markStale,
  type RecordedPlanChange,
} from "@/server/services/plan-change-approval";
import {
  loadPlanControlContext,
  trainedDayIds,
  type PlanControlContext,
} from "@/server/services/plan-control-context";
import {
  askThePlanner,
  openRewriteOnSession,
} from "@/server/services/first-cycle-generation";
import {
  seedStartingLoads,
  withPlanLoads,
} from "@/server/services/seed-starting-loads";
import {
  loadPlanningContext,
  type PlanningContext,
} from "@/server/services/planning-context";

/**
 * Rewriting the days still ahead of a started plan.
 *
 * Three steps, each its own request, like a reset: record the intent, write the
 * replacement days as a draft while the live plan stays exactly as it is, then
 * approve. Only approval touches the plan, and it replaces the contents of the
 * days the rewrite named and nothing else: a day in the past, a day the user
 * trained, or today once any workout has been opened for it is never written.
 *
 * Two rungs. The planner model redraws the days still ahead for the session the
 * user chose, which may change their exercises. Whenever it is off, unreachable
 * or wrong, the deterministic rung takes over: every day still ahead is ended
 * sooner, whole exercises from the back, which needs no model and keeps every
 * exercise's identity.
 */

export type RewriteFailure =
  | "not_found"
  | "not_pending"
  | "not_active"
  | "stale_revision"
  | "context_changed"
  | "outside_cycle"
  | "nothing_to_rewrite"
  | "nothing_to_trim"
  | "not_onboarded"
  | "rewrite_invalid"
  | "no_rewrite";

/** Wording for the reasons only a rewrite can give; the shared ones live with the controls. */
export const REWRITE_MESSAGES = {
  nothing_to_rewrite:
    "There are no workouts left in this plan that a rewrite could replace.",
  nothing_to_trim: "Every workout still ahead already fits your workout length.",
  rewrite_invalid:
    "The rewrite would break a check on a day it replaces. Review your equipment and schedule, then try again.",
  no_rewrite: "Prepare the rewrite before approving it.",
} as const;

export const rewriteGenerationSchema = z.strictObject({
  requestId: z.uuid(),
  /** Throw the waiting rewrite away and plan it again. */
  regenerate: z.boolean().default(false),
});

export type RewriteGeneration =
  | ({ ok: true } & Omit<RewriteDraft, "ok">)
  | { ok: false; reason: RewriteFailure; message?: string };

export type PlanRewriteResult = {
  kind: "rewrite";
  cycleId: string;
  appliedAt: string;
  revision: number;
  today: string;
  rewrittenOffsets: number[];
  source: RewriteProposal["source"];
};

// --- scope ------------------------------------------------------------------

type RewriteScope = {
  todayOffset: number;
  /** Every day a rewrite replaces, rest days included. */
  offsets: number[];
  /** The ones that are workouts, which is what the user is told about. */
  workoutOffsets: number[];
};

/**
 * What a rewrite would replace, from state read in the caller's transaction.
 *
 * One function for preview, generation and approval: the three have to agree on
 * the set, and the fingerprint they share covers the sessions it was read from.
 */
export function rewriteScopeOf(
  context: PlanControlContext,
):
  | { ok: true; scope: RewriteScope }
  | { ok: false; reason: "outside_cycle" | "nothing_to_rewrite" } {
  const todayOffset = calendarDaysBetween(context.cycle.startsOn, context.today);
  const today = context.days.find((day) => day.dayOffset === todayOffset);
  if (todayOffset < 0 || !today) return { ok: false, reason: "outside_cycle" };

  const offsets = rewritableOffsets({
    days: context.days,
    trainedDayIds: trainedDayIds(context),
    // Any session, a discarded one too: another device may still hold a queued
    // start that names today's rows.
    todaySessionExists: context.sessions.some(
      (session) => session.workoutDayId === today.id,
    ),
    todayOffset,
  });
  const rest = new Map(context.days.map((day) => [day.dayOffset, day.isRest]));
  const workoutOffsets = offsets.filter((offset) => rest.get(offset) === false);
  if (workoutOffsets.length === 0) return { ok: false, reason: "nothing_to_rewrite" };
  return { ok: true, scope: { todayOffset, offsets, workoutOffsets } };
}

function calendarDaysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  );
}

export type RewritePreviewDetails = {
  dates: RewriteDate[];
  includesToday: boolean;
  budgetMinutes: number | null;
};

export function previewRewriteDetails(
  context: PlanControlContext,
):
  | { ok: true; details: RewritePreviewDetails }
  | { ok: false; reason: "outside_cycle" | "nothing_to_rewrite" } {
  const scope = rewriteScopeOf(context);
  if (!scope.ok) return scope;
  const byOffset = new Map(context.days.map((day) => [day.dayOffset, day]));
  return {
    ok: true,
    details: {
      dates: scope.scope.workoutOffsets.map((dayOffset) => ({
        dayOffset,
        date: plannedDate(context.cycle.startsOn, dayOffset),
        name: byOffset.get(dayOffset)?.name ?? null,
        isRest: false,
      })),
      includesToday: scope.scope.workoutOffsets.includes(scope.scope.todayOffset),
      budgetMinutes: context.profile?.maxWorkoutMinutes ?? null,
    },
  };
}

export type RewriteOffer =
  | { ok: true; today: string; expectedRevision: number }
  | { ok: false; reason: RewriteFailure };

/**
 * Whether the plan page should offer a rewrite, and the date it would be for.
 *
 * Read from the same scope the preview and the approval use, so the page never
 * offers a rewrite those two would refuse for want of a day to replace. No lock
 * and no write: the control asks again when it is pressed.
 */
export async function readRewriteOffer(
  userId: string,
  cycleId: string,
  expectedRevision: number,
  now = new Date(),
): Promise<RewriteOffer> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };
  return db.transaction(
    async (tx) => {
      const loaded = await loadPlanControlContext(tx, {
        userId,
        cycleId,
        kind: "rewrite",
        expectedRevision,
        now,
        lock: false,
      });
      if (!loaded.ok) return { ok: false as const, reason: loaded.reason };
      const scope = rewriteScopeOf(loaded.context);
      if (!scope.ok) return { ok: false as const, reason: scope.reason };
      return {
        ok: true as const,
        today: loaded.context.today,
        expectedRevision: loaded.context.cycle.revision,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

// --- generating -------------------------------------------------------------

type ExerciseInput = EditableDay["exercises"][number];

/** A stored day as `cyclePlanSchema` reads it. */
function planDayInput(
  day: Pick<
    EditableDay,
    "dayOffset" | "name" | "isRest" | "estimatedMinutes" | "notes"
  > & {
    groups: EditableDay["groups"];
    exercises: ExerciseInput[];
  },
) {
  return {
    dayOffset: day.dayOffset,
    name: day.name,
    isRest: day.isRest,
    estimatedMinutes: day.estimatedMinutes,
    notes: day.notes ?? undefined,
    groups: day.groups.map((group) => ({
      id: group.id,
      kind: group.kind,
      label: group.label,
      rounds: group.rounds,
      restSecondsAfter: group.restSecondsAfter,
    })),
    exercises: day.exercises.map((exercise) => ({
      id: exercise.id,
      exerciseId: exercise.exerciseId,
      groupId: exercise.groupId,
      sets: exercise.sets,
      plannedSets: exercise.plannedSets,
      repMin: exercise.repMin,
      repMax: exercise.repMax,
      targetLoadKg: exercise.targetLoadKg,
      // Kept through a trim, which carries the load: its owner goes with it.
      ...(exercise.targetLoadSource == null
        ? {}
        : { targetLoadSource: exercise.targetLoadSource }),
      targetAssistedLoadKg: exercise.targetAssistedLoadKg,
      targetRir: targetRirOf(exercise),
      targetRpe: null,
      targetDurationSeconds: exercise.targetDurationSeconds,
      targetDistanceM: exercise.targetDistanceM,
      restSeconds: exercise.restSeconds,
      progressionStrategy: exercise.progressionStrategy,
      trainingMaxKg: exercise.trainingMaxKg,
      percentOfMax: exercise.percentOfMax,
      sourceType: exercise.sourceType,
      note: exercise.note ?? undefined,
    })),
  };
}

/** The same day with every group and exercise given an id it has never had. */
function withFreshIds<T extends ReturnType<typeof planDayInput>>(day: T): T {
  const groupIds = new Map(day.groups.map((group) => [group.id, uuidv7()]));
  return {
    ...day,
    groups: day.groups.map((group) => ({ ...group, id: groupIds.get(group.id)! })),
    exercises: day.exercises.map((exercise) => ({
      ...exercise,
      id: uuidv7(),
      groupId:
        exercise.groupId === null ? null : (groupIds.get(exercise.groupId) ?? null),
    })),
  };
}

function draftDayOf(day: CyclePlan["days"][number]): PlanDraftDay {
  return {
    dayOffset: day.dayOffset,
    name: day.name ?? `Day ${String(day.dayOffset + 1)}`,
    isRest: day.isRest,
    exercises: day.exercises.map((exercise) => ({
      groupId: exercise.groupId,
      exerciseId: exercise.exerciseId,
      allowedActionId: null,
      sets: exercise.sets ?? 1,
      repMin: exercise.repMin,
      repMax: exercise.repMax,
      targetLoadKg: exercise.targetLoadKg,
      targetDurationSeconds: exercise.targetDurationSeconds,
      targetRir: targetRirOf(exercise),
      targetRpe: null,
      restSeconds: exercise.restSeconds ?? 0,
      progressionStrategy: exercise.progressionStrategy,
      sourceType: exercise.sourceType,
      explanation: "",
    })),
  };
}

function draftPayloadOf(days: readonly CyclePlan["days"][number][]): PlanDraftPayload {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Plan",
    summary: "",
    warnings: [],
    days: days.map(draftDayOf),
  };
}

function changedExercisesOf(diff: PlanDiff): RewriteChangedExercise[] {
  return diff.days.flatMap((day) =>
    day.changes.flatMap((change) =>
      change.kind === "added" || change.kind === "removed"
        ? [
            {
              dayOffset: day.dayOffset,
              exerciseId: change.exerciseId,
              name: change.name,
              change: change.kind,
            },
          ]
        : [],
    ),
  );
}

/** Which day of the plan a gate's path points at, when it points at one. */
function dayIndexOf(path: string): number | null {
  const match = /^days\[(\d+)\]/.exec(path);
  return match ? Number(match[1]) : null;
}

/**
 * The gates a trim can change the answer to: a day's length (9) and the layout
 * of its groups (8). The gates about which exercises may be planned (3, 4, 5, 7)
 * concern what is added, and a trim only removes; the schedule gate (2) is about
 * days a trim never moves. Reading them here would refuse a rewrite over a fact
 * about the existing plan that the rewrite cannot fix.
 */
const TRIM_REWRITE_GATES: ReadonlySet<number> = new Set([8, 9]);
/** A redrawn day can name an exercise the plan never had, so those are read too. */
const MODEL_REWRITE_GATES: ReadonlySet<number> = new Set([3, 4, 5, 7, 8, 9]);
const MAX_REWRITE_WARNINGS = 5;

type Drafted =
  | {
      ok: true;
      proposal: RewriteProposal;
      dates: RewriteDate[];
      aiRunId: string | null;
    }
  | { ok: false; reason: RewriteFailure; message?: string };

/** A request this user recorded for this plan, or null. */
async function findRecordedRewrite(
  userId: string,
  cycleId: string,
  requestId: string,
): Promise<RecordedPlanChange | null> {
  const [recorded] = await db
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.requestId, requestId),
      ),
    );
  if (!recorded || recorded.cycleId !== cycleId || recorded.kind !== "rewrite")
    return null;
  return recorded;
}

/**
 * Plans the replacement days for a recorded rewrite. Outside any lock and
 * writing nothing to the plan: the draft is a row of its own.
 *
 * Generating again while a draft waits returns that draft, as the reset does;
 * `regenerate` throws it away first.
 */
export async function generateRewrite(
  userId: string,
  cycleId: string,
  input: z.infer<typeof rewriteGenerationSchema>,
  now = new Date(),
): Promise<RewriteGeneration> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };
  const recorded = await findRecordedRewrite(userId, cycleId, input.requestId);
  if (!recorded) return { ok: false, reason: "not_found" };
  if (recorded.status !== "pending") return { ok: false, reason: "not_pending" };

  const read = await db.transaction(
    (tx) => readRewriteInputs(tx, userId, recorded, now),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  if (!read.ok) return read;

  if (recorded.draftId !== null && !input.regenerate) {
    const waiting = await readWaitingProposal(userId, recorded, read.context);
    if (waiting) return waiting;
  }

  const planning = await loadPlanningContext(userId);
  if (planning === null) return { ok: false, reason: "not_onboarded" };

  // The model first, which can take minutes; the trim answers for every way it
  // can come back without a usable plan.
  const attempt = await planWithModel(userId, read, planning, now, {
    wish: recorded.payload.wish,
    startWith: recorded.payload.startWith,
  });
  const drafted = attempt.ok
    ? attempt.drafted
    : await trimRemainingDays(
        userId,
        read,
        planning,
        attempt.fallbackReason,
        recorded.payload.startWith,
      );
  if (!drafted.ok) return drafted;

  const draftId = await storeProposal(
    userId,
    recorded,
    drafted.proposal,
    drafted.aiRunId,
  );
  if (draftId === null) return { ok: false, reason: "not_pending" };
  return viewOf(draftId, drafted.proposal, drafted.dates);
}

/**
 * The draft already bound to a request, for a screen whose long request was cut
 * by the connection and is asking whether the server finished anyway. Null
 * while none is bound; it never plans anything.
 */
export async function readRewriteDraft(
  userId: string,
  cycleId: string,
  requestId: string,
): Promise<
  | { ok: true; rewrite: RewriteDraft | null }
  | { ok: false; reason: "not_found" | "not_pending" }
> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };
  const recorded = await findRecordedRewrite(userId, cycleId, requestId);
  if (!recorded) return { ok: false, reason: "not_found" };
  if (recorded.status !== "pending") return { ok: false, reason: "not_pending" };
  if (recorded.draftId === null) return { ok: true, rewrite: null };

  const [bound] = await db
    .select({
      payload: planDrafts.payload,
      status: planDrafts.status,
      startsOn: trainingCycles.startsOn,
    })
    .from(planDrafts)
    .innerJoin(trainingCycles, eq(trainingCycles.id, cycleId))
    .where(and(eq(planDrafts.id, recorded.draftId), eq(planDrafts.userId, userId)));
  const envelope = bound ? rewriteProposalSchema.safeParse(bound.payload) : null;
  if (!bound || bound.status !== "draft" || !envelope?.success)
    return { ok: true, rewrite: null };
  return {
    ok: true,
    rewrite: viewOf(
      recorded.draftId,
      envelope.data,
      datesOf(bound.startsOn, envelope.data),
    ),
  };
}

type RewriteInputs = {
  ok: true;
  context: PlanControlContext;
  scope: RewriteScope;
  editable: EditableCycle;
  /** The instant the inputs were read at; the pain flags are read as of it too. */
  now: Date;
};

async function readRewriteInputs(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  now: Date,
): Promise<RewriteInputs | { ok: false; reason: RewriteFailure }> {
  const loaded = await loadPlanControlContext(tx, {
    userId,
    cycleId: recorded.cycleId,
    kind: "rewrite",
    expectedRevision: recorded.baseRevision,
    now,
    lock: false,
  });
  if (!loaded.ok) return { ok: false, reason: loaded.reason };
  const context = loaded.context;
  if (
    context.contextHash !== recorded.contextHash ||
    recorded.payload.requestedDate !== context.today
  )
    return { ok: false, reason: "context_changed" };
  const scope = rewriteScopeOf(context);
  if (!scope.ok) return { ok: false, reason: scope.reason };

  const editable = await findEditableCycle(userId, recorded.cycleId);
  // The tree is read outside this snapshot; a plan that moved in between is
  // stale rather than half old and half new.
  if (!editable || editable.revision !== context.cycle.revision)
    return { ok: false, reason: "stale_revision" };
  return { ok: true, context, scope: scope.scope, editable, now };
}

/** What `composeProposal` needs to know about the days it was handed. */
type Composition = {
  /** Every day of the plan, the ones outside the rewrite exactly as stored. */
  nextDays: unknown[];
  source: RewriteProposal["source"];
  summary: string;
  fallbackReason: string | null;
  /** Which gates may refuse the rewrite; every other gate only informs. */
  gates: ReadonlySet<number>;
  /** The model run behind the days, when a model wrote them. */
  aiRunId?: string | null;
  /** Exercises the days name that the stored plan does not. */
  addedExerciseIds?: readonly string[];
  /** Set when the rewrite was asked to open on a named session and does not. */
  startWithUnmet?: RewriteStartWithUnmet;
};

/**
 * Judges a rewrite of the days ahead and turns it into the proposal the user
 * reviews.
 *
 * The composite — the live days outside the rewrite plus the new ones — goes
 * through the gates that run on a stored plan. A problem on a day the rewrite
 * replaces refuses it; a problem on a day it does not touch is told to the user
 * as a warning, because nothing here can fix it.
 */
async function composeProposal(
  userId: string,
  read: RewriteInputs,
  planning: PlanningContext,
  composition: Composition,
): Promise<Drafted> {
  const { context, scope, editable } = read;
  const replaced = new Set(scope.offsets);

  const frame = { startsOn: editable.startsOn, goal: editable.goal };
  const current = cyclePlanSchema.safeParse({
    ...frame,
    days: editable.days.map(planDayInput),
  });
  const next = cyclePlanSchema.safeParse({ ...frame, days: composition.nextDays });
  if (!current.success || !next.success)
    return { ok: false, reason: "rewrite_invalid" };

  // The gates read an exercise's pattern and laterality off the planner's pool,
  // which is capped and does not carry what the user added themselves, so every
  // exercise on the plan is added back by id. Without it the budget check would
  // price an off-pool exercise without its warm-up and call a long day short.
  const gates = await withPlannedInspirationCandidates(
    userId,
    planning,
    [
      ...editable.days.flatMap((day) =>
        day.exercises.map((exercise) => exercise.exerciseId),
      ),
      ...(composition.addedExerciseIds ?? []),
    ],
    db,
  );
  const issues = revalidateStoredCycle(next.data, gates).filter((issue) =>
    composition.gates.has(issue.gate),
  );
  const label = (index: number) =>
    next.data.days[index]?.name ?? `Day ${String(index + 1)}`;
  const blocking = issues.find((issue) => {
    const index = dayIndexOf(issue.path);
    return index !== null && replaced.has(index);
  });
  if (blocking) {
    const index = dayIndexOf(blocking.path) ?? 0;
    return {
      ok: false,
      reason: "rewrite_invalid",
      message: `${label(index)} would still break a check: ${blocking.message}`,
    };
  }
  const general = [
    ...new Set(
      issues.flatMap((issue) => {
        const index = dayIndexOf(issue.path);
        return index === null
          ? []
          : [`${label(index)} is outside this rewrite and unchanged: ${issue.message}`];
      }),
    ),
  ];

  const names = new Map(
    [...gates.candidatesById.values()].map(
      (candidate) => [candidate.exerciseId, candidate.name] as const,
    ),
  );
  for (const day of editable.days)
    for (const exercise of day.exercises)
      names.set(exercise.exerciseId, exercise.exerciseName);
  const pick = (days: CyclePlan["days"]) =>
    days.filter((day) => replaced.has(day.dayOffset));
  // The new days can keep or bring back an exercise the user flagged pain on.
  // It stays; the warning saying so goes first and is never the one the cap drops.
  const painWarning = await readDraftPainWarning(
    userId,
    pick(next.data.days),
    (exerciseId) => names.get(exerciseId),
    read.now,
  );
  const warnings = withLeadingWarning(general, painWarning, MAX_REWRITE_WARNINGS);
  const diff = diffPlans(
    draftPayloadOf(pick(current.data.days)),
    draftPayloadOf(pick(next.data.days)),
    names,
  );

  const proposal: RewriteProposal = {
    kind: "rewrite_proposal",
    schemaVersion: REWRITE_PROPOSAL_SCHEMA_VERSION,
    cycleId: editable.id,
    baseRevision: context.cycle.revision,
    requestedDate: context.today,
    rewritableOffsets: scope.offsets,
    source: composition.source,
    summary: composition.summary,
    days: pick(next.data.days),
    diff,
    changedExercises: changedExercisesOf(diff),
    warnings,
    fallbackReason: composition.fallbackReason,
    ...(composition.startWithUnmet === undefined
      ? {}
      : { startWithUnmet: composition.startWithUnmet }),
  };
  const checked = rewriteProposalSchema.safeParse(proposal);
  if (!checked.success) return { ok: false, reason: "rewrite_invalid" };
  return {
    ok: true,
    proposal: checked.data,
    dates: datesOf(editable.startsOn, checked.data),
    aiRunId: composition.aiRunId ?? null,
  };
}

/**
 * The redrawn days with their empty-load rows seeded. Seeding only improves a
 * rewrite, so a failure is logged and the new rows stay without a load.
 */
async function withSeededLoads(
  userId: string,
  days: CyclePlan["days"],
  unitSystem: UnitSystem,
  now: Date,
): Promise<CyclePlan["days"]> {
  try {
    return withPlanLoads(
      days,
      await seedStartingLoads(userId, days, { unitSystem, now }),
    );
  } catch (error) {
    console.warn("seeding starting loads failed; keeping the unseeded rows", error);
    return days;
  }
}

/**
 * The model rung: the planner redraws the whole cycle from the live plan's own
 * start date and length, and only the days the rewrite may replace are taken.
 *
 * A rewrite redraws the workouts the plan has and never moves the schedule: a
 * day the plan trains must be a workout in the model's draft too, and a workout
 * the model puts on one of the plan's rest days is left out. A draft that cannot
 * cover a workout day is a miss, and so is one the gates refuse on a day it
 * replaces. Rest days in the rewrite keep what they hold.
 *
 * The schedule gate is left to the plan as it stands: the rewrite cannot change
 * how many workouts a week holds or which weekdays they fall on, and reading it
 * here would only repeat what the plan already says.
 */
async function planWithModel(
  userId: string,
  read: RewriteInputs,
  planning: PlanningContext,
  now: Date,
  intent: { wish: string | undefined; startWith: string | undefined },
): Promise<
  | { ok: true; drafted: Extract<Drafted, { ok: true }> }
  | { ok: false; fallbackReason: string | null }
> {
  const { scope, editable } = read;
  const { wish, startWith } = intent;
  // The first workout the rewrite replaces: where the order of the sessions
  // opens, for the model's wording and for the rotation alike.
  const firstWorkout =
    scope.workoutOffsets.length > 0
      ? Math.min(...scope.workoutOffsets)
      : Math.min(...scope.offsets);
  const request = {
    userId,
    startsOn: editable.startsOn,
    dayCount: dayCountOf(editable.startsOn, editable.endsOn),
    planning: pinnedToPlanSchedule(planning, editable),
    rewrite: true as const,
    // The model writes one week laid across the plan by weekday, and only the
    // days from here on are taken, so it is told where the rewrite starts.
    rewriteFromOffset: firstWorkout,
    // A missing muscle group refuses the redrawn days only; the rest of the
    // plan is as stored and the rewrite cannot change it.
    coverageOffsets: scope.offsets,
    ...(wish === undefined ? {} : { scheduleWish: wish }),
  };
  let asked: Awaited<ReturnType<typeof askThePlanner>>;
  try {
    asked = await askThePlanner(request);
  } catch (error) {
    // A schedule the planner cannot fill is the profile's, not the model's;
    // the trim does not read it.
    if (error instanceof UnsupportedScheduleError)
      return { ok: false, fallbackReason: "schedule_differs" };
    throw error;
  }
  if (!asked.ok)
    return {
      ok: false,
      fallbackReason: asked.reason === "ai_off" ? null : asked.reason,
    };

  // The model only ever sees the request as a wish and cannot be trusted to
  // open on the day named, so the finished week is rotated among the sessions
  // the rewrite replaces: the first one that trains takes the named session
  // and the rest follow in the planner's order. This runs before the gates
  // judge the composite and before the redrawn rows are seeded, so both see the
  // days that will be stored.
  const draft =
    startWith === undefined
      ? asked.draft
      : openRewriteOnSession(asked.draft, {
          ...request,
          startWith,
          startFrom: firstWorkout,
          ...startWithKindOf(editable, planning, startWith),
        });
  const startWithUnmet: RewriteStartWithUnmet | undefined =
    draft.payload.startWithUnmet === true &&
    draft.payload.startWithRequested !== undefined
      ? {
          requested: draft.payload.startWithRequested,
          actual: draft.payload.startWithActual ?? null,
        }
      : undefined;
  const replaced = new Set(scope.offsets);
  const planned = new Map(draft.plan.days.map((day) => [day.dayOffset, day]));
  // Every workout the plan has in the rewrite needs a workout of the model's
  // on that day. Workouts the model adds on a rest day are not taken.
  const covered = editable.days.every(
    (day) =>
      !replaced.has(day.dayOffset) ||
      day.isRest ||
      planned.get(day.dayOffset)?.isRest === false,
  );
  if (!covered) return { ok: false, fallbackReason: "schedule_differs" };

  // The redrawn workouts are all new rows, so each starts from the weight the
  // user would be prescribed for it, as a new plan's do. A rest day keeps its rows.
  const redrawn = editable.days.flatMap((day) =>
    replaced.has(day.dayOffset) && !day.isRest ? [planned.get(day.dayOffset)!] : [],
  );
  const seeded = new Map(
    (await withSeededLoads(userId, redrawn, planning.profile.unitSystem, now)).map(
      (day) => [day.dayOffset, day] as const,
    ),
  );
  const nextDays = editable.days.map((day) => {
    if (!replaced.has(day.dayOffset)) return planDayInput(day);
    return day.isRest ? withFreshIds(planDayInput(day)) : seeded.get(day.dayOffset)!;
  });
  const redrawnCount = scope.workoutOffsets.length;
  const composed = await composeProposal(userId, read, planning, {
    nextDays,
    source: "model",
    summary: modelSummary(redrawnCount, planning.profile.maxWorkoutMinutes),
    fallbackReason: null,
    gates: MODEL_REWRITE_GATES,
    aiRunId: draft.aiRunId,
    addedExerciseIds: [...planned.values()].flatMap((day) =>
      day.exercises.map((exercise) => exercise.exerciseId),
    ),
    ...(startWithUnmet === undefined ? {} : { startWithUnmet }),
  });
  if (!composed.ok) return { ok: false, fallbackReason: "failed_gates" };
  return { ok: true, drafted: composed };
}

/**
 * The kind (push, pull or legs) of the stored session named `startWith`: the
 * names the model writes are its own, so "Pull A" of the plan may come back as
 * "Back & Biceps", and the kind is what finds it. Nothing when the plan has no
 * such day or the day is none of the three kinds.
 */
function startWithKindOf(
  editable: RewriteInputs["editable"],
  planning: PlanningContext,
  startWith: string,
): { startWithKind?: DayKind } {
  const stored = editable.days.find(
    (day) => !day.isRest && dayNameKey(day.name ?? "") === dayNameKey(startWith),
  );
  if (stored === undefined) return {};
  const kind = classifyDay(
    stored.exercises,
    poolLookup(planning.pool.candidates),
    stored.name,
  );
  return kind === null ? {} : { startWithKind: kind };
}

/**
 * The planning context with the schedule narrowed to the weekdays the plan
 * trains on.
 *
 * A profile may offer more days than it asks for workouts, and the planner
 * would then choose its own subset, which a rewrite cannot take: it redraws the
 * plan's workouts and never moves them. Offering exactly the plan's weekdays
 * puts that limit in the prompt and in the gate that checks the draft.
 */
function pinnedToPlanSchedule(
  planning: PlanningContext,
  editable: EditableCycle,
): PlanningContext {
  const availableDays = [
    ...new Set(
      editable.days
        .filter((day) => !day.isRest)
        .map((day) => weekdayForOffset(editable.startsOn, day.dayOffset)),
    ),
  ].sort((a, b) => a - b);
  const profile = {
    ...planning.profile,
    availableDays,
    workoutsPerWeek: availableDays.length,
  };
  return { ...planning, profile, gates: { ...planning.gates, profile } };
}

function modelSummary(days: number, budget: number): string {
  const what = days === 1 ? "1 workout" : `${String(days)} workouts`;
  return `Plans ${what} again to fit your ${String(budget)} minutes. Some exercises may change; every change is listed below.`;
}

/**
 * The first rung: every workout still ahead ended sooner until it fits.
 *
 * `fallbackReason` is why the model's rewrite was not used, when one was asked
 * for; the trim itself never needs a reason.
 */
async function trimRemainingDays(
  userId: string,
  read: RewriteInputs,
  planning: PlanningContext,
  fallbackReason: string | null,
  startWith: string | undefined,
): Promise<Drafted> {
  const { scope, editable } = read;
  const budget = planning.profile.maxWorkoutMinutes;

  const replaced = new Set(scope.offsets);
  const lookup = poolLookup(planning.pool.candidates);
  let shortened = 0;
  const nextDays = editable.days.map((day) => {
    if (!replaced.has(day.dayOffset)) return planDayInput(day);
    // An extra goes before the last lift for a muscle group, as everywhere a
    // plan is shortened.
    const trimmed = trimDayToSession(
      day,
      budget,
      rowsKeepingGroups(day.exercises, lookup, day.name),
    );
    if (trimmed.droppedExerciseIds.length > 0) shortened += 1;
    return withFreshIds(
      planDayInput({ ...day, groups: trimmed.groups, exercises: trimmed.exercises }),
    );
  });
  if (shortened === 0) return { ok: false, reason: "nothing_to_trim" };

  return composeProposal(userId, read, planning, {
    nextDays,
    source: "trim",
    summary: trimSummary(shortened, budget),
    fallbackReason,
    gates: TRIM_REWRITE_GATES,
    ...unmetStartOfTrim(read, startWith),
  });
}

/**
 * What a trim says about the session the user asked to open on. A trim only
 * shortens the days it has and never reorders them, so the first workout the
 * rewrite replaces keeps the session it already is; when that is not the one
 * named, the miss is told in the same words as a model's, so the review never
 * implies the new days start with it.
 */
function unmetStartOfTrim(
  read: RewriteInputs,
  startWith: string | undefined,
): { startWithUnmet?: RewriteStartWithUnmet } {
  if (startWith === undefined) return {};
  const replaced = new Set(read.scope.workoutOffsets);
  const first = read.editable.days
    .filter((day) => !day.isRest && replaced.has(day.dayOffset))
    .sort((a, b) => a.dayOffset - b.dayOffset)[0];
  const actual = first?.name ?? null;
  if (actual !== null && dayNameKey(actual) === dayNameKey(startWith)) return {};
  return { startWithUnmet: { requested: startWith.trim(), actual } };
}

function trimSummary(days: number, budget: number): string {
  const what = days === 1 ? "1 workout" : `${String(days)} workouts`;
  return `Ends ${what} sooner so each fits your ${String(budget)} minutes. Exercises stay as written; only the ones at the end of a day go.`;
}

function datesOf(startsOn: string, proposal: RewriteProposal): RewriteDate[] {
  return proposal.days
    .filter((day) => !day.isRest)
    .map((day) => ({
      dayOffset: day.dayOffset,
      date: plannedDate(startsOn, day.dayOffset),
      name: day.name,
      isRest: false,
    }));
}

function viewOf(
  draftId: string,
  proposal: RewriteProposal,
  dates: RewriteDate[],
): RewriteDraft {
  return {
    ok: true,
    draftId,
    source: proposal.source,
    summary: proposal.summary,
    warnings: proposal.warnings,
    fallbackReason: proposal.fallbackReason,
    ...(proposal.startWithUnmet === undefined
      ? {}
      : { startWithUnmet: proposal.startWithUnmet }),
    diff: proposal.diff,
    changedExercises: proposal.changedExercises,
    dates,
  };
}

/** The draft already bound to this request, when it still describes this plan. */
async function readWaitingProposal(
  userId: string,
  recorded: RecordedPlanChange,
  context: PlanControlContext,
): Promise<RewriteGeneration | null> {
  if (recorded.draftId === null) return null;
  const [draft] = await db
    .select({ payload: planDrafts.payload, status: planDrafts.status })
    .from(planDrafts)
    .where(and(eq(planDrafts.id, recorded.draftId), eq(planDrafts.userId, userId)));
  const envelope = draft ? rewriteProposalSchema.safeParse(draft.payload) : null;
  if (
    !draft ||
    draft.status !== "draft" ||
    !envelope?.success ||
    envelope.data.baseRevision !== context.cycle.revision
  )
    return null;
  return viewOf(
    recorded.draftId,
    envelope.data,
    datesOf(context.cycle.startsOn, envelope.data),
  );
}

/**
 * Stores the proposal and binds it to the request it answers, retiring the one
 * it replaces. Null when the request was decided while the draft was being made.
 */
async function storeProposal(
  userId: string,
  recorded: RecordedPlanChange,
  proposal: RewriteProposal,
  aiRunId: string | null,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        status: planChangeRequests.status,
        draftId: planChangeRequests.draftId,
      })
      .from(planChangeRequests)
      .where(eq(planChangeRequests.id, recorded.id))
      .for("update");
    if (!current || current.status !== "pending") return null;
    if (current.draftId !== null) await supersede(tx, userId, current.draftId);

    const draftId = uuidv7();
    await tx.insert(planDrafts).values({
      id: draftId,
      userId,
      cycleReviewId: null,
      aiRunId,
      payload: proposal,
      status: "draft",
      diff: proposal.diff,
    });
    await tx
      .update(planChangeRequests)
      .set({ draftId })
      .where(eq(planChangeRequests.id, recorded.id));
    return draftId;
  });
}

// --- applying ---------------------------------------------------------------

/**
 * Applies a recorded rewrite under the cycle's row lock.
 *
 * Everything the user reviewed is checked again against state read inside the
 * lock: the revision, the fingerprint (which covers the plan's rows and every
 * session's set count), the date the rewrite was recorded for, and the set of
 * days it covers. Any difference closes the request instead of writing, so a
 * set logged, a workout opened or a day passed since the preview cannot be
 * overwritten by a plan drawn up before it.
 */
export async function applyRewriteWithin(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  _approval: PlanChangeApproval,
  now: Date,
): Promise<
  { ok: true; result: PlanRewriteResult } | { ok: false; reason: RewriteFailure }
> {
  const loaded = await loadPlanControlContext(tx, {
    userId,
    cycleId: recorded.cycleId,
    kind: "rewrite",
    expectedRevision: recorded.baseRevision,
    now,
    lock: true,
  });
  if (!loaded.ok) {
    if (loaded.reason === "stale_revision") await markStale(tx, recorded, now);
    return { ok: false, reason: loaded.reason };
  }
  const context = loaded.context;
  const stale = async (reason: RewriteFailure) => {
    await markStale(tx, recorded, now);
    return { ok: false as const, reason };
  };
  if (
    context.contextHash !== recorded.contextHash ||
    recorded.payload.requestedDate !== context.today
  )
    return stale("context_changed");

  const scope = rewriteScopeOf(context);
  if (!scope.ok) return stale(scope.reason);

  if (recorded.draftId === null) return { ok: false, reason: "no_rewrite" };
  const [draft] = await tx
    .select({ payload: planDrafts.payload, status: planDrafts.status })
    .from(planDrafts)
    .where(and(eq(planDrafts.id, recorded.draftId), eq(planDrafts.userId, userId)))
    .for("update");
  const envelope = draft ? rewriteProposalSchema.safeParse(draft.payload) : null;
  if (
    !draft ||
    draft.status !== "draft" ||
    !envelope?.success ||
    envelope.data.cycleId !== recorded.cycleId ||
    envelope.data.baseRevision !== recorded.baseRevision ||
    envelope.data.requestedDate !== context.today
  )
    return stale("no_rewrite");

  const covered = scope.scope.offsets;
  const proposed = envelope.data.rewritableOffsets;
  if (
    covered.length !== proposed.length ||
    covered.some((offset, index) => offset !== proposed[index])
  )
    return stale("context_changed");

  await captureCycleRevision(tx, userId, recorded.cycleId);
  await replaceDayContents(tx, userId, recorded.cycleId, envelope.data.days);
  await advanceCycleRevision(tx, userId, recorded.cycleId);
  await markDecided(tx, userId, recorded.draftId, "approved");

  const result: PlanRewriteResult = {
    kind: "rewrite",
    cycleId: recorded.cycleId,
    appliedAt: now.toISOString(),
    revision: context.cycle.revision + 1,
    today: context.today,
    rewrittenOffsets: covered,
    source: envelope.data.source,
  };
  await markApplied(tx, recorded.id, result, now);
  return { ok: true, result };
}
