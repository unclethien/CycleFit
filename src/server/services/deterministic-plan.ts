import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import {
  buildDeterministicDraft,
  refreshCandidateIds,
  refreshOffersOf,
  rotatePreviousCycle,
  type RotatedPreviousCycle,
} from "@/domain/review";
import {
  ALLOWED_ACTION_KINDS,
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanCandidate,
  type PlanDraftPayload,
} from "@/domain/planning/contract";
import { diffPlans, type DiffAction } from "@/domain/planning/diff-plan";
import { finishDraft, withGateWarnings } from "@/domain/planning/finish-draft";
import {
  validateFirstCycle,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";
import type {
  PreviousCycleForGates,
  ReviewAction,
} from "@/domain/planning/validate-next-cycle";
import type { CyclePlan } from "@/lib/cycles/plan-input";
import type { PlanDiff } from "@/lib/cycles/plan-diff";
import type {
  AllowedActionView,
  CycleReviewView,
  NextCycleFallbackReason,
} from "@/lib/reviews/contract";
import { toKilograms } from "@/lib/workouts/load-units";
import {
  MAX_PLAN_DRAFT_WARNINGS,
  storedPlanDraftSchema,
} from "@/server/ai/schemas/plan-draft";
import { db, type TransactionRunner } from "@/server/db/client";
import { trainingCycles } from "@/server/db/schema";
import { lockPlanner } from "@/server/repositories/ai-runs";
import { createCycle } from "@/server/repositories/cycle-editor";
import {
  insertDraft,
  lockDraftCycle,
  supersede,
} from "@/server/repositories/plan-drafts";
import { findPlanningCandidatesByIds } from "@/server/repositories/planning-candidates";
import { findReviewEvidence, type ReviewEvidence } from "@/server/repositories/reviews";
import { readCycleReview } from "@/server/services/cycle-review";
import {
  loadPlanningContext,
  type PlanningContext,
} from "@/server/services/planning-context";
import { localDate } from "@/server/time/zone";

/**
 * The next cycle, planned from the last one's review and nothing else.
 *
 * No model is involved: the review already chose one move per exercise, and
 * this turns those moves into a draft the user can look at and approve. That is
 * the whole point of the deterministic path — the same review always produces
 * the same fortnight, so what the user approves is what the engine decided
 * rather than what a generator felt like writing that afternoon.
 *
 * A draft, never a live cycle (docs/AI_SAFETY.md, the human-approval step):
 * activation is a separate act, and it is what closes the cycle just reviewed.
 *
 * The eligibility ladder and the projections of the reviewed fortnight live
 * here too, because the model-written path asks exactly the same questions of
 * exactly the same fortnight. Two copies of "may this user plan another cycle
 * yet" would be two answers, and the one the user got would depend on which
 * button they pressed.
 */

export type DeterministicPlanRefusal =
  | "not_found"
  | "not_onboarded"
  /** Nothing to plan from: the cycle has no review this build can read. */
  | "no_review"
  /** A session landed after the review was computed; recompute it first. */
  | "stale_review"
  | "already_active"
  /** A draft for some other cycle is waiting; the user decides about that one first. */
  | "draft_exists"
  /** The draft being replaced was decided or replaced while the new plan was written. */
  | "draft_changed"
  | "invalid";

export type DeterministicPlanOutcome =
  | { ok: true; cycleId: string; existing: boolean }
  | { ok: false; reason: DeterministicPlanRefusal; message?: string };

export async function createDeterministicNextCycle(
  userId: string,
  cycleId: string,
  now = new Date(),
  options: { replaceDraft?: boolean } = {},
): Promise<DeterministicPlanOutcome> {
  const gated = await gateNextCycle(userId, cycleId, now, {
    replaceWaiting: options.replaceDraft === true,
  });

  if (!gated.ok) return { ok: false, reason: gated.reason };

  /*
   * Handing back the draft that already exists rather than producing a second
   * one: the review is deterministic, so a second draft would be the same
   * fortnight twice and the user would have to choose between two identical
   * plans. `replaceDraft` is the one thing that changes that answer — it says
   * the user has looked at a draft and wants the engine's plan in its place.
   */
  if (gated.kind === "waiting") {
    return { ok: true, cycleId: gated.waiting.cycleId, existing: true };
  }

  const planned = buildNextCyclePayload(gated.context);
  if (!planned.ok) {
    return { ok: false, reason: "invalid", message: planned.message };
  }

  const stored = await storeNextCycle({
    userId,
    previousCycleId: cycleId,
    reviewId: gated.context.review.id,
    aiRunId: null,
    source: "deterministic",
    payload: planned.payload,
    plan: planned.plan,
    /*
     * The engine's plan carries the same stored comparison a model's does. The
     * plan screen renders one panel for both, and a diff written for only one
     * of them would make "what changed" a property of who wrote the plan
     * rather than of the plan.
     */
    diff: nextCycleDiff(gated.context, planned.payload),
    replacing: gated.replacing,
  });
  if (!stored.ok) return { ok: false, reason: stored.reason };

  return { ok: true, cycleId: stored.cycleId, existing: stored.existing };
}

export type PlannedNextCycle =
  | { ok: true; payload: PlanDraftPayload; plan: CyclePlan }
  | { ok: false; message: string };

/**
 * The previous fortnight carried onto the new start with the review's actions
 * applied, before the cardio block is placed: the user's own rows, cardio
 * included, exactly as they left them.
 */
export function carriedOverDraft(context: NextCyclePlanContext): PlanDraftPayload {
  return buildDeterministicDraft({
    previous: context.evidence.structure,
    actions: context.review.actions,
    startsOn: context.startsOn,
    reviewId: context.review.id,
  });
}

/**
 * The engine's own fortnight, checked before it can become a draft.
 *
 * Shared with the model-written path, which falls back to exactly this when the
 * model is unreachable, incoherent or wrong: the fallback has to be the plan the
 * deterministic endpoint would have produced, or "use the deterministic plan
 * instead" would offer a third thing neither path wrote.
 */
export function buildNextCyclePayload(context: NextCyclePlanContext): PlannedNextCycle {
  /*
   * The cardio block is placed afresh on the carried-over days, so turning it
   * on or off changes this very cycle. The days are not filled: the review's
   * actions decide their sets, and the next-cycle gates hold them to it.
   */
  const payload = finishDraft(
    carriedOverDraft(context),
    context.planning.gates.profile,
    [...context.planning.gates.candidatesById.values()],
    MAX_PLAN_DRAFT_WARNINGS,
    { fill: false },
  );

  /*
   * The payload is checked against the schema that reads a stored draft before
   * it becomes one, so a draft this app wrote is held to the same shape as a
   * draft it reads back. The gates then ask the harder questions — is this
   * still the user's schedule, their equipment, within their session length —
   * exactly as they do for a generated first cycle.
   */
  const shaped = storedPlanDraftSchema.safeParse(payload);
  if (!shaped.success) {
    return {
      ok: false,
      message: shaped.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    };
  }

  const validated = validateFirstCycle(payload, gateContextOf(context));
  if (!validated.ok) {
    return {
      ok: false,
      message: validated.errors
        .map((error) => `${error.path}: ${error.message}`)
        .join("; "),
    };
  }

  // A gap in a muscle group is told to the user and never refused: the days are
  // the ones they just trained, and the review's actions leave no room to add.
  return {
    ok: true,
    payload: withGateWarnings(payload, validated.warnings, MAX_PLAN_DRAFT_WARNINGS),
    plan: validated.plan,
  };
}

/**
 * The gates as both next-cycle planners run them.
 *
 * The profile is read exactly as approval will read it again, with the saved
 * weekly frequency and not a derived one. A first cycle is held to the
 * frequency the user requested because a generator chose its days; a next cycle
 * repeats the days the user has just trained on, so the only schedule questions
 * left are the ones approval asks of every draft — offered weekdays, and an
 * explicit frequency when the profile states one. A muscle group a day leaves
 * out is a warning here, never an error: a next cycle may not add an exercise.
 */
export function gateContextOf(context: NextCyclePlanContext): FirstCycleContext {
  return {
    ...context.planning.gates,
    startsOn: context.startsOn,
    newId: uuidv7,
    coverage: "warn",
  };
}

export type StoredNextCycle =
  | {
      ok: true;
      cycleId: string;
      /** A draft planned from the same review was already waiting; this plan was not stored. */
      existing: boolean;
      /** Set with `existing`, for a caller that describes the draft that was there. */
      waiting?: WaitingDraftCycle;
    }
  | { ok: false; reason: "draft_exists" | "already_active" | "draft_changed" };

/**
 * Writes the draft and the draft cycle that carries it, in one commit.
 *
 * One transaction because the three writes are one act: a draft with no cycle
 * cannot be decided on, a cycle whose draft rolled back cannot be read, and the
 * draft this plan replaces must not survive alongside it — the user asked for
 * one plan, not two.
 *
 * The planning that came before ran outside any lock, so the state it read is
 * read again here under the user's planner lock. A plan whose draft was decided
 * or replaced meanwhile does not overwrite that decision, a live cycle that
 * appeared stops the write, and a draft a concurrent request wrote first is
 * handed back rather than joined by a second.
 */
export async function storeNextCycle(args: {
  userId: string;
  /** The reviewed cycle this plan follows. */
  previousCycleId: string;
  reviewId: string;
  /** The run that wrote it, when a model did. */
  aiRunId: string | null;
  source: "deterministic" | "ai";
  payload: PlanDraftPayload;
  plan: CyclePlan;
  diff: PlanDiff;
  replacing: WaitingDraftCycle | null;
  /**
   * Why the engine is writing this plan in the model's place, when it is.
   * Kept in the payload so the plan screen can still say so after a reload.
   */
  fallbackReason?: NextCycleFallbackReason | null;
}): Promise<StoredNextCycle> {
  return db.transaction(async (tx): Promise<StoredNextCycle> => {
    await lockPlanner(tx, args.userId);

    const drafts = await tx
      .select({
        cycleId: trainingCycles.id,
        previousCycleId: trainingCycles.previousCycleId,
        planDraftId: trainingCycles.planDraftId,
      })
      .from(trainingCycles)
      .where(
        and(eq(trainingCycles.userId, args.userId), eq(trainingCycles.status, "draft")),
      )
      .orderBy(asc(trainingCycles.createdAt), asc(trainingCycles.id));

    if (args.replacing) {
      const replacing = args.replacing;
      if (!drafts.some((draft) => draft.cycleId === replacing.cycleId))
        return { ok: false, reason: "draft_changed" };
      if (drafts.some((draft) => draft.cycleId !== replacing.cycleId))
        return { ok: false, reason: "draft_exists" };
      if (!(await discardDraftCycle(tx, args.userId, replacing)))
        return { ok: false, reason: "draft_changed" };
    } else {
      const sameReview = drafts.find(
        (draft) => draft.previousCycleId === args.previousCycleId,
      );
      if (sameReview)
        return {
          ok: true,
          existing: true,
          cycleId: sameReview.cycleId,
          waiting: draftCycleOf(sameReview),
        };
      if (drafts.length > 0) return { ok: false, reason: "draft_exists" };
    }

    // The reviewed cycle may still be live; it is completed when this plan is
    // activated. Any other live cycle means the user started something else.
    const [active] = await tx
      .select({ id: trainingCycles.id })
      .from(trainingCycles)
      .where(
        and(
          eq(trainingCycles.userId, args.userId),
          eq(trainingCycles.status, "active"),
        ),
      )
      .limit(1);
    if (active && active.id !== args.previousCycleId)
      return { ok: false, reason: "already_active" };

    const planDraftId = await insertDraft(
      {
        userId: args.userId,
        aiRunId: args.aiRunId,
        cycleReviewId: args.reviewId,
        payload: args.fallbackReason
          ? { ...args.payload, fallbackReason: args.fallbackReason }
          : args.payload,
        status: "draft",
        diff: args.diff,
      },
      tx,
    );

    const cycleId = await createCycle(
      args.userId,
      args.plan,
      {
        source: args.source,
        planDraftId,
        previousCycleId: args.previousCycleId,
      },
      tx,
    );
    return { ok: true, existing: false, cycleId };
  });
}

/**
 * What this plan changes about the cycle it follows.
 *
 * Built here for both planners so the panel the user reads is assembled the
 * same way whoever wrote the plan: the same rotated previous cycle, the same
 * names, the same action kinds on the cards.
 */
export function nextCycleDiff(
  context: NextCyclePlanContext,
  payload: PlanDraftPayload,
): PlanDiff {
  return diffPlans(
    previousCyclePayload(context.previous),
    payload,
    exerciseNames(context.previous, context.planning.pool.candidates),
    actionsOf(context.review.actions),
  );
}

/** A draft cycle already planned from the review under consideration. */
export type WaitingDraftCycle = {
  cycleId: string;
  /** Null only for a draft cycle somebody wrote by hand. */
  planDraftId: string | null;
};

/**
 * Everything either planner needs about the fortnight being followed, read
 * once.
 *
 * `previous` is the rotated reviewed cycle, and it is here rather than
 * recomputed by each caller because the prompt, the gates and the diff have to
 * agree about which offset a day landed on.
 */
export type NextCyclePlanContext = {
  evidence: ReviewEvidence;
  review: CycleReviewView;
  planning: PlanningContext;
  previous: RotatedPreviousCycle;
  /** ISO local date the new fortnight's day 0 falls on. */
  startsOn: string;
};

export type NextCycleGate =
  /** A draft planned from this review is waiting; nothing else was read. */
  | { ok: true; kind: "waiting"; waiting: WaitingDraftCycle }
  | {
      ok: true;
      kind: "ready";
      context: NextCyclePlanContext;
      /** The draft this plan is to replace, when the caller asked to replace one. */
      replacing: WaitingDraftCycle | null;
    }
  | { ok: false; reason: DeterministicPlanRefusal };

/**
 * May this user plan the cycle after `cycleId`, and from what?
 *
 * The order of the questions is the order the answers matter in: whose cycle
 * this is, whether it has been reviewed, whether a plan is already waiting,
 * whether another cycle is live, and only then whether there is a profile to
 * plan against. A waiting draft short-circuits the rest unless the caller means
 * to replace it — the honest answer to "plan the next cycle" is then "you
 * already have one", whatever else may also be true.
 */
export async function gateNextCycle(
  userId: string,
  cycleId: string,
  now: Date,
  options: { replaceWaiting?: boolean } = {},
): Promise<NextCycleGate> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };

  // The cycle first, so an id that is not this user's reads as missing rather
  // than as a cycle they have simply not reviewed yet.
  const evidence = await findReviewEvidence(userId, cycleId);
  if (!evidence) return { ok: false, reason: "not_found" };

  const review = await readCycleReview(userId, cycleId);
  if (!review) return { ok: false, reason: "no_review" };
  if (review.stale) return { ok: false, reason: "stale_review" };

  /*
   * Only the draft descended from this cycle counts as "already planned" — a
   * draft planned from something else is a different decision and blocks
   * instead.
   */
  const drafts = await db
    .select({
      cycleId: trainingCycles.id,
      previousCycleId: trainingCycles.previousCycleId,
      planDraftId: trainingCycles.planDraftId,
    })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "draft")))
    .orderBy(asc(trainingCycles.createdAt), asc(trainingCycles.id));

  const waiting = drafts.find((draft) => draft.previousCycleId === cycleId) ?? null;

  if (waiting && options.replaceWaiting !== true) {
    return { ok: true, kind: "waiting", waiting: draftCycleOf(waiting) };
  }
  if (drafts.some((draft) => draft.cycleId !== waiting?.cycleId)) {
    return { ok: false, reason: "draft_exists" };
  }

  /*
   * A live cycle other than the one under review means the user is mid-plan
   * somewhere else. The reviewed cycle itself is allowed to still be live: it
   * is completed when its successor is activated, in that same transaction.
   */
  const [active] = await db
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "active")))
    .limit(1);
  if (active && active.id !== cycleId) return { ok: false, reason: "already_active" };

  const planning = await loadPlanningContext(userId);
  // The gates ask questions about the user's equipment, restrictions and
  // schedule; without a finished profile there are no answers, and an
  // unanswerable safety check is a failed one.
  if (planning === null) return { ok: false, reason: "not_onboarded" };

  const startsOn = nextCycleStart(
    evidence.cycle.endsOn,
    localDate(now, evidence.timeZone),
  );

  return {
    ok: true,
    kind: "ready",
    context: {
      evidence,
      review,
      /*
       * The pool with the review's refresh candidates in it. Both planners
       * need them: gate 3 refuses an exercise that was never a candidate, and
       * a candidate the review ranked may have come from the user's inbox
       * rather than from the pool read. Nothing else is widened — the ids come
       * from the stored offers, and the read behind them applies the same
       * equipment and restriction joins the pool read does, so an exercise the
       * user could not be planned still does not arrive.
       */
      planning: await withRefreshCandidates(
        userId,
        planning,
        refreshCandidateIds(refreshOffersOf(review.actions)),
      ),
      previous: rotatePreviousCycle(evidence.structure, startsOn),
      startsOn,
    },
    replacing: waiting === null ? null : draftCycleOf(waiting),
  };
}

/** The planning context with the named exercises added to its pool. */
async function withRefreshCandidates(
  userId: string,
  planning: PlanningContext,
  exerciseIds: readonly string[],
): Promise<PlanningContext> {
  const missing = exerciseIds.filter(
    (exerciseId) => !planning.gates.candidatesById.has(exerciseId),
  );
  if (missing.length === 0) return planning;

  const extra = await findPlanningCandidatesByIds(userId, missing);
  if (extra.length === 0) return planning;

  const candidatesById = new Map(planning.gates.candidatesById);
  for (const candidate of extra) candidatesById.set(candidate.exerciseId, candidate);

  return {
    ...planning,
    pool: {
      ...planning.pool,
      candidates: [...planning.pool.candidates, ...extra],
    },
    gates: { ...planning.gates, candidatesById },
  };
}

function draftCycleOf(row: {
  cycleId: string;
  planDraftId: string | null;
}): WaitingDraftCycle {
  return { cycleId: row.cycleId, planDraftId: row.planDraftId };
}

/**
 * Throws away the draft cycle a new plan stands in for.
 *
 * `superseded` rather than `rejected`, like a regeneration: the user did not
 * turn the plan down on its merits, they asked for a different one, and the two
 * answers are read back differently. The draft row itself outlives the cycle —
 * what was proposed is exactly what the run history is for.
 */
async function discardDraftCycle(
  tx: TransactionRunner,
  userId: string,
  draft: WaitingDraftCycle,
): Promise<boolean> {
  // The cycle row before its plan draft, the order activation, rejection and
  // cancellation take them in, so a decision landing now waits instead of
  // deadlocking with this commit.
  if (!(await lockDraftCycle(tx, userId, draft.cycleId))) return false;
  // Only a draft still waiting can be replaced; one decided meanwhile is left alone.
  if (draft.planDraftId !== null && !(await supersede(tx, userId, draft.planDraftId)))
    return false;

  const removed = await tx
    .delete(trainingCycles)
    .where(
      and(
        eq(trainingCycles.id, draft.cycleId),
        eq(trainingCycles.userId, userId),
        eq(trainingCycles.status, "draft"),
      ),
    )
    .returning({ id: trainingCycles.id });
  return removed.length > 0;
}

/**
 * `AllowedActionView.proposed` is unknown by contract, and the gates need a
 * bundle. Parsed at this boundary rather than cast: the column is jsonb written
 * by whichever build computed the review.
 */
const targetBundleSchema = z.strictObject({
  sets: z.int().nullable(),
  repMin: z.int().nullable(),
  repMax: z.int().nullable(),
  targetLoad: z.number().nullable(),
  targetDurationSeconds: z.int().nullable(),
});

/**
 * One action as little of it as the gates need, so a computed review and a
 * stored `allowed_actions` row both fit.
 */
export type GateActionRow = {
  id: string;
  action: string;
  exerciseId: string | null;
  workoutDayId: string | null;
  blocked: boolean;
  proposed: unknown;
  current: unknown;
};

/**
 * The review's actions as the next-cycle gates read them.
 *
 * Every action travels, blocked ones included: "allowed" means unblocked, and
 * the gates decide that themselves rather than trusting the caller to have
 * filtered correctly. An action whose stored bundle will not parse proposes
 * nothing, which holds the row to what it carried last cycle — the safe reading
 * of a payload nobody can make sense of. An action whose *kind* will not parse
 * is dropped: this build cannot say what it authorises, so it authorises
 * nothing, and a draft citing it is refused rather than waved through.
 */
export function gateActionsOf(actions: readonly GateActionRow[]): ReviewAction[] {
  return actions.flatMap((action) => {
    const kind = actionKindSchema.safeParse(action.action);
    if (!kind.success) return [];

    const bundle = targetBundleSchema.safeParse(action.proposed);
    const current = targetBundleSchema.safeParse(action.current);

    return [
      {
        id: action.id,
        action: kind.data,
        exerciseId: action.exerciseId,
        workoutDayId: action.workoutDayId,
        blocked: action.blocked,
        proposed: bundle.success ? bundle.data : null,
        current: current.success ? current.data : null,
      },
    ];
  });
}

const actionKindSchema = z.enum(ALLOWED_ACTION_KINDS);

/** Which move and reason each action id names, so a diff card can say what authorised it. */
function actionsOf(actions: readonly AllowedActionView[]): Map<string, DiffAction> {
  return new Map(
    actions.map((action) => [
      action.id,
      { kind: action.action, reasonCode: action.reasonCode },
    ]),
  );
}

/**
 * The reviewed fortnight as the gates compare against it.
 *
 * Loads cross into kilograms here, once: the review frames every load in the
 * user's own unit and a plan row stores kilograms, and the same conversion
 * feeds the load rule and the stored comparison so neither can report a change
 * the other does not see.
 */
export function previousCycleForGates(
  previous: RotatedPreviousCycle,
): PreviousCycleForGates {
  return {
    unit: previous.unit,
    days: previous.days.map((day) => ({
      dayOffset: day.dayOffset,
      isRest: day.isRest,
      exercises: (day.isRest ? [] : day.exercises).map((exercise) => ({
        exerciseId: exercise.exerciseId,
        sets: exercise.sets,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetLoadKg: loadKilogramsOf(exercise.targetLoad, previous.unit),
      })),
    })),
  };
}

/**
 * The reviewed fortnight as a draft payload, so one comparison function serves
 * both plans.
 *
 * Only the fields a comparison reads are meaningful: the title, the summary and
 * the groups have no counterpart in a diff and are left empty rather than
 * invented. This payload is never stored and never becomes a cycle.
 */
function previousCyclePayload(previous: RotatedPreviousCycle): PlanDraftPayload {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Previous cycle",
    summary: "The fortnight this plan follows.",
    warnings: [],
    days: previous.days.map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name ?? `Day ${String(day.dayIndex + 1)}`,
      isRest: day.isRest,
      groups: [],
      exercises: (day.isRest ? [] : day.exercises).map((exercise) => ({
        groupId: exercise.groupId,
        exerciseId: exercise.exerciseId,
        allowedActionId: null,
        sets: exercise.sets ?? 1,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetLoadKg: loadKilogramsOf(exercise.targetLoad, previous.unit),
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe,
        restSeconds: exercise.restSeconds ?? 0,
        progressionStrategy: exercise.progressionStrategy,
        sourceType: "established",
        explanation: "",
      })),
    })),
  };
}

/**
 * Exercise ids to names for the comparison, which carries ids only.
 *
 * The reviewed cycle first because it names what it actually planned, then the
 * candidate pool for anything new to the plan. An id in neither is left to the
 * comparison's own fallback rather than guessed at here.
 */
function exerciseNames(
  previous: RotatedPreviousCycle,
  candidates: readonly PlanCandidate[],
): Map<string, string> {
  const names = new Map<string, string>(
    candidates.map((candidate) => [candidate.exerciseId, candidate.name]),
  );

  for (const day of previous.days) {
    for (const exercise of day.exercises) {
      names.set(exercise.exerciseId, exercise.name);
    }
  }

  return names;
}

function loadKilogramsOf(load: number | null, unit: RotatedPreviousCycle["unit"]) {
  return load === null ? null : toKilograms(load, unit);
}

/**
 * The day the next fortnight begins: the day after the old one ends, or today
 * when the review is read later. Weekdays are the draft's concern — it rotates
 * the fortnight to the new start's phase — so nothing here waits for a
 * matching calendar date, and a review read late starts training at once.
 */
export function nextCycleStart(endsOn: string, today: string): string {
  const first = addDays(endsOn, 1);
  return today <= first ? first : today;
}

function addDays(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00.000Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}
