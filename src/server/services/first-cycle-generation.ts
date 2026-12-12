import "server-only";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type { PlanDraftPayload, PlannerProfile } from "@/domain/planning/contract";
import { liftingCandidates } from "@/domain/planning/cardio-block";
import { finishDraft, withGateWarnings } from "@/domain/planning/finish-draft";
import { poolLookup } from "@/domain/planning/fill-to-budget";
import { classifyDay, type DayKind } from "@/domain/planning/muscle-coverage";
import { startWithDay, firstTrainingDayName } from "@/domain/planning/start-with-day";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { UnsupportedScheduleError } from "@/domain/planning/workout-schedule";
import {
  coverageProblems,
  validateFirstCycle,
  type CoverageMode,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";
import { cycleDayCount } from "@/lib/cycles/cycle-length";
import type { CyclePlan } from "@/lib/cycles/plan-input";
import { startDateIssue } from "@/lib/cycles/start-date";
import { requestedWorkouts } from "@/lib/onboarding/training-schedule";
import { getAiGateway } from "@/server/ai/gateway";
import { isPlannerDefect } from "@/server/ai/gateway/types";
import { MAX_PLAN_DRAFT_WARNINGS } from "@/server/ai/schemas/plan-draft";
import { db, type TransactionRunner } from "@/server/db/client";
import { trainingCycles } from "@/server/db/schema";
import {
  findPlannerRunByRequestId,
  isPlannerRunning,
  lockPlanner,
  PlannerBusyError,
} from "@/server/repositories/ai-runs";
import { createCycle, isFirstCycle } from "@/server/repositories/cycle-editor";
import {
  findGeneratedDraftCycle,
  insertDraft,
  lockDraftCycle,
  supersede,
} from "@/server/repositories/plan-drafts";
import type { PlanningCandidatePool } from "@/server/repositories/planning-candidates";
import { withDraftPainWarning } from "@/server/services/draft-pain-warning";
import {
  loadPlanningContext,
  type PlanningContext,
} from "@/server/services/planning-context";
import {
  seedStartingLoads,
  withDraftLoads,
} from "@/server/services/seed-starting-loads";
import { localDate, resolveTimeZone } from "@/server/time/zone";

/**
 * The first cycle, from onboarding answers to a draft the user can look at.
 *
 * The ladder is the whole design: ask the model, and take the deterministic
 * template whenever the model is off, unreachable, slow, incoherent or wrong.
 * Every rung ends in the same place — a draft of the cycle's real length that
 * passed the gates: through the first Sunday at least thirteen days out for a
 * first cycle (`@/lib/cycles/cycle-length`), fourteen days otherwise. If the
 * template cannot fill the requested frequency, the user gets an actionable
 * schedule adjustment message. The app otherwise keeps working with no key, no
 * network and no provider.
 *
 * Nothing here trusts the model with anything but wording and selection. The
 * candidate pool decides what may be named, the gates decide what may be
 * stored, and a person decides what goes live: this function only ever produces
 * a draft (docs/AI_SAFETY.md, gate 14).
 */

export type GeneratedSource = "deterministic" | "ai";

export type FirstCycleGeneration =
  /** A generated draft was already waiting; nothing new was produced. */
  | { ok: true; existing: true; cycleId: string }
  | {
      ok: true;
      existing: false;
      cycleId: string;
      source: GeneratedSource;
      summary: string;
      warnings: string[];
      /** Set when the plan was asked to open on a named session and does not. */
      startWithUnmet?: { requested: string; actual: string | null };
    }
  | {
      ok: false;
      reason:
        | "not_onboarded"
        | "already_active"
        /** Another plan is being drafted for this user; this request planned nothing. */
        | "planning_in_progress"
        /** The draft being replaced was decided or replaced while the new one was written. */
        | "draft_changed";
    }
  | { ok: false; reason: "unsupported_schedule"; message: string }
  | { ok: false; reason: "invalid_start_date"; message: string };

/**
 * Spends one model call from the caller's budget: null when it was spent, or the
 * caller's own refusal when the budget is gone.
 *
 * Called once, at the point a request is known to need the model: after the
 * replay, waiting-draft and start-date checks and only when a model is bound,
 * so a request the app answers by itself spends nothing. The refusal is the
 * caller's to define and is handed back untouched; this service never reads it.
 */
export type ChargeModelCall<Refusal> = () => Refusal | null;

/** The caller's budget refused the model call; nothing was asked or written. */
export type ModelCallRefused<Refusal> = {
  ok: false;
  reason: "model_call_refused";
  refusal: Refusal;
};

/** Raised where the model would have been asked, so nothing after it runs. */
class ModelCallRefusedError extends Error {
  constructor() {
    super("The caller's budget refused the model call.");
    this.name = "ModelCallRefusedError";
  }
}

/**
 * The deterministic template produced something the gates refused.
 *
 * Not a user-facing failure and not something to fall back from — there is
 * nothing further down the ladder. It means the template and the gates
 * disagree, which is a fault in this app, and it should read as one.
 */
export class TemplateRejectedError extends Error {
  constructor(readonly reasons: string[]) {
    super(`The deterministic first cycle failed its own gates: ${reasons.join("; ")}`);
    this.name = "TemplateRejectedError";
  }
}

export type Accepted = {
  payload: PlanDraftPayload;
  plan: CyclePlan;
  warnings: string[];
  source: GeneratedSource;
  /** The run that produced it, when a model did. */
  aiRunId: string | null;
};

/**
 * What a screen whose generate request was cut needs to know: whether a plan is
 * still being drafted, and which generated draft is waiting.
 */
export async function readFirstCycleDraft(
  userId: string,
): Promise<{ planning: boolean; cycleId: string | null }> {
  const [planning, waiting] = await Promise.all([
    isPlannerRunning(userId),
    findGeneratedDraftCycle(userId),
  ]);
  return { planning, cycleId: waiting?.cycleId ?? null };
}

type FirstCycleOptions = {
  regenerate?: boolean;
  /**
   * Plan again while a cycle is still live. Only the reset workflow sets
   * this, after it has recorded the user's intent against that cycle; the
   * public generate endpoint never does, so its `already_active` refusal
   * stands. The live cycle is untouched here — approval, not generation,
   * decides whether it is ever archived.
   */
  replacement?: boolean;
  /**
   * The day the cycle opens on, as the user picked it at onboarding.
   * Today in the profile's zone when absent, which is every other caller.
   */
  startsOn?: string;
  /**
   * The instant "today" is read at, in the profile's zone, and the starting
   * weights' history window ends at. The current time when absent; a caller
   * that judged a start day at one instant passes it so the two agree.
   */
  now?: Date;
  /**
   * What the lifter asked a new plan to do about its order, from Kai's reset.
   * Goes to the model's prompt as an untrusted request and nowhere else: the
   * template fallback ignores it, and no gate reads it.
   */
  wish?: string;
  /**
   * The training day the plan should open on, from Kai's reset: the first
   * training day on or after `startsOn` takes this name when a day carries
   * it and the reordered plan still passes the gates, whichever planner wrote
   * the plan. Otherwise the plan keeps its own order and its draft says so.
   */
  startWith?: string;
  /**
   * Hand back the waiting draft only when it is this one; `null` means none
   * is, so a waiting draft is replaced. For a caller whose draft is bound to
   * a request that carries its own wish: a draft planned for an earlier
   * request would hand back a plan that never saw it. Absent for every other
   * caller, which takes whichever draft is waiting.
   */
  reuseDraftId?: string | null;
  /**
   * The id the client minted for this request. A request that comes again
   * with an id a planner run already used is a replay of a call the
   * connection dropped, and hands back what that run wrote instead of
   * planning a second time.
   */
  requestId?: string;
};

/**
 * A first cycle, or the draft already waiting. With `chargeModelCall`, a
 * request that needs the model spends from the caller's budget first and ends
 * with `model_call_refused`, carrying the caller's refusal, when it is gone.
 */
export function generateFirstCycle<Refusal>(
  userId: string,
  options: FirstCycleOptions & { chargeModelCall: ChargeModelCall<Refusal> },
): Promise<FirstCycleGeneration | ModelCallRefused<Refusal>>;
export function generateFirstCycle(
  userId: string,
  options?: FirstCycleOptions,
): Promise<FirstCycleGeneration>;
export async function generateFirstCycle<Refusal>(
  userId: string,
  options: FirstCycleOptions & { chargeModelCall?: ChargeModelCall<Refusal> } = {},
): Promise<FirstCycleGeneration | ModelCallRefused<Refusal>> {
  const planning = await loadPlanningContext(userId);

  if (planning === null) return { ok: false, reason: "not_onboarded" };

  if (options.replacement !== true && (await hasActiveCycle(userId)))
    return { ok: false, reason: "already_active" };

  const waiting = await findGeneratedDraftCycle(userId);

  let regenerate = options.regenerate === true;
  if (options.requestId !== undefined) {
    const earlier = await findPlannerRunByRequestId(userId, options.requestId);
    if (earlier?.inFlight === true)
      return { ok: false, reason: "planning_in_progress" };
    // The run this id opened is over, so what it wrote is already waiting:
    // asking again would replace it with a plan nobody reviewed. A run that
    // wrote nothing has nothing to hand back, so the retry plans afresh.
    if (earlier?.wroteDraft === true) regenerate = false;
  }

  // Regenerating is an explicit ask. Without it, handing back the draft the
  // user already has beats quietly producing a second one they never asked
  // for and would have to choose between.
  if (
    waiting &&
    !regenerate &&
    (options.reuseDraftId === undefined || waiting.planDraftId === options.reuseDraftId)
  ) {
    return { ok: true, existing: true, cycleId: waiting.cycleId };
  }

  // The user's today, not the server's calendar date: the bound the client
  // checked was relative to the same day, and the two must agree.
  const today = localDate(
    options.now ?? new Date(),
    resolveTimeZone(planning.timeZone),
  );
  const issue =
    options.startsOn === undefined ? null : startDateIssue(options.startsOn, today);
  if (issue !== null)
    return { ok: false, reason: "invalid_start_date", message: issue };

  const startsOn = options.startsOn ?? today;
  // Generated plans follow nothing, so this is a first cycle unless the user
  // has finished one. A replacement is sized as a first cycle regardless: Kai's
  // reset follows the same through-the-first-Sunday rule for everyone, and the
  // write below is told so its length check agrees.
  const replacement = options.replacement === true;
  const first =
    replacement || (await isFirstCycle(db, userId, { previousCycleId: null }));
  const dayCount = cycleDayCount(startsOn, { first });

  // The caller's refusal is kept here and handed back as it came; the planner
  // below only learns whether the call may go ahead.
  const charge = options.chargeModelCall;
  const refused: { refusal: Refusal | null } = { refusal: null };

  let chosen: Accepted;
  try {
    chosen = await planCycleDraft({
      userId,
      startsOn,
      dayCount,
      planning,
      ...(options.wish === undefined ? {} : { scheduleWish: options.wish }),
      ...(options.startWith === undefined ? {} : { startWith: options.startWith }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
      ...(charge === undefined
        ? {}
        : {
            chargeModelCall: () => {
              refused.refusal = charge();
              return refused.refusal === null;
            },
          }),
    });
  } catch (error) {
    if (error instanceof UnsupportedScheduleError) {
      return { ok: false, reason: "unsupported_schedule", message: error.message };
    }
    if (error instanceof PlannerBusyError) {
      return { ok: false, reason: "planning_in_progress" };
    }
    if (error instanceof ModelCallRefusedError && refused.refusal !== null) {
      return { ok: false, reason: "model_call_refused", refusal: refused.refusal };
    }
    throw error;
  }

  // A plan written whole can bring back an exercise the user flagged pain on;
  // it stays, and the draft says so first. A user with no history gets nothing.
  chosen = await withDraftPainWarning(
    userId,
    chosen,
    planning.pool.candidates,
    options.now ?? new Date(),
  );

  const stored = await db.transaction((tx) =>
    storeDraft(tx, userId, chosen, {
      waiting,
      replacement,
      reuseDraftId: options.reuseDraftId,
    }),
  );
  if (!stored.ok) return stored;
  if (stored.existing) return { ok: true, existing: true, cycleId: stored.cycleId };
  const cycleId = stored.cycleId;

  return {
    ok: true,
    existing: false,
    cycleId,
    source: chosen.source,
    summary: chosen.payload.summary,
    warnings: chosen.warnings,
    ...(chosen.payload.startWithUnmet === true &&
    chosen.payload.startWithRequested !== undefined
      ? {
          startWithUnmet: {
            requested: chosen.payload.startWithRequested,
            actual: chosen.payload.startWithActual ?? null,
          },
        }
      : {}),
  };
}

/**
 * Writes the chosen draft, retiring the one it replaces, in one commit under the
 * user's planner lock.
 *
 * The model call ran outside any lock, so what the world looked like when it
 * began may not be what it looks like now. Read again here: a live cycle that
 * appeared stops the write, a draft that was decided or replaced while this one
 * was written is not overwritten, and a draft that a concurrent request wrote
 * first is handed back instead of being joined by a second. Nothing is retired
 * until the replacement is certain to be stored, and the retirement and the
 * insert land together, so a failure leaves the previous draft exactly as it was.
 */
async function storeDraft(
  tx: TransactionRunner,
  userId: string,
  chosen: Accepted,
  context: {
    waiting: Awaited<ReturnType<typeof findGeneratedDraftCycle>>;
    replacement: boolean;
    reuseDraftId: string | null | undefined;
  },
): Promise<
  | { ok: true; existing: true; cycleId: string }
  | { ok: true; existing: false; cycleId: string }
  | { ok: false; reason: "already_active" | "draft_changed" }
> {
  await lockPlanner(tx, userId);

  if (!context.replacement && (await hasActiveCycle(userId, tx)))
    return { ok: false, reason: "already_active" };

  const current = await findGeneratedDraftCycle(userId, tx);

  if (context.waiting) {
    // The draft's cycle first, then its plan draft: the order activation,
    // rejection and cancellation take them in.
    if (!(await lockDraftCycle(tx, userId, context.waiting.cycleId)))
      return { ok: false, reason: "draft_changed" };
    // Still the draft the user was looking at, and still undecided.
    if (current?.planDraftId !== context.waiting.planDraftId)
      return { ok: false, reason: "draft_changed" };
    // Superseded rather than rejected: the user did not turn this plan down,
    // they asked for a different one.
    if (!(await supersede(tx, userId, context.waiting.planDraftId)))
      return { ok: false, reason: "draft_changed" };
    await tx
      .delete(trainingCycles)
      .where(
        and(
          eq(trainingCycles.id, context.waiting.cycleId),
          eq(trainingCycles.userId, userId),
          eq(trainingCycles.status, "draft"),
        ),
      );
  } else if (current) {
    // A concurrent request wrote its draft while this one was planning. It is
    // handed back when it answers the caller, and never joined by a second.
    return context.reuseDraftId === undefined ||
      current.planDraftId === context.reuseDraftId
      ? { ok: true, existing: true, cycleId: current.cycleId }
      : { ok: false, reason: "draft_changed" };
  }

  const planDraftId = await insertDraft(
    {
      userId,
      aiRunId: chosen.aiRunId,
      payload: chosen.payload,
      status: "draft",
    },
    tx,
  );
  const cycleId = await createCycle(
    userId,
    chosen.plan,
    {
      source: chosen.source,
      planDraftId,
      sizedAsFirstCycle: context.replacement,
    },
    tx,
  );
  return { ok: true, existing: false, cycleId };
}

type CycleRequest = {
  userId: string;
  /** The day the cycle opens on; not checked here, the caller owns that rule. */
  startsOn: string;
  dayCount: number;
  planning: PlanningContext;
  /** A wish for the model; the template fallback never sees it. */
  scheduleWish?: string;
  /** The training day the plan should open on; see `generateFirstCycle`. */
  startWith?: string;
  /**
   * The offset the order of the sessions opens on, for a rewrite of a plan
   * that is already under way: `startWith` then names the session of the first
   * training day at or after it. The plan's first day when absent.
   */
  startFrom?: number;
  /**
   * The kind of the session `startWith` stands for, for a rewrite that names a
   * session of the stored plan: when no session of the new week carries the
   * name, the first of this kind opens it instead.
   */
  startWithKind?: DayKind;
  /**
   * The instant the seeded weights are read as of; their history window ends
   * here. The current time when absent.
   */
  now?: Date;
  /** The client's id for the request, recorded on the planner run. */
  requestId?: string;
  /**
   * Spends the caller's budget for the model call, just before the model is
   * asked: false when the budget is gone, which stops the request with nothing
   * asked or written rather than falling back to the template. Absent for a
   * caller that charged its own budget already or has none.
   */
  chargeModelCall?: () => boolean;
  /**
   * The plan is a rewrite of days that already exist, so the model is asked in
   * the rewrite wording: the lifter does have a history, and may name an
   * emphasis as well as an order.
   */
  rewrite?: true;
  /**
   * The first plan offset a rewrite replaces, which the rewrite wording tells
   * the model so that "which focus comes first" means the first day it
   * replaces rather than the cycle's first day.
   */
  rewriteFromOffset?: number;
  /**
   * The day offsets a missing muscle group may refuse the plan on; a gap on any
   * other day is only a warning. For a rewrite, which redraws some days of a
   * plan and cannot change the rest. Every day when absent.
   */
  coverageOffsets?: readonly number[];
};

/**
 * Why a model asked for a cycle gave nothing storable.
 *
 * `ai_off` is a configuration rather than a failure; the other two are the
 * model's call failing and the model's plan failing a gate, which a caller that
 * tells its user about the fallback words differently.
 */
export type PlannerMiss = "ai_off" | "model_unavailable" | "failed_gates";

/** The profile the planner reads, with the schedule's legacy default resolved. */
function plannerProfileOf(planning: PlanningContext): PlannerProfile {
  // Resolve the legacy default for new generation only. Approval still reads
  // the saved nullable preference so older drafts retain their original gate.
  return {
    ...planning.profile,
    workoutsPerWeek: requestedWorkouts(planning.profile),
  };
}

/**
 * The gates for a draft of this request. `coverage` says what a missing muscle
 * group does: refuse the draft, for a plan written from nothing (`error`), or
 * only say so, for a draft already accepted that is being reordered or given
 * starting weights (`warn`).
 */
function cycleContextOf(
  request: CycleRequest,
  profile: PlannerProfile,
  coverage: CoverageMode = "error",
): FirstCycleContext {
  return {
    ...request.planning.gates,
    profile,
    startsOn: request.startsOn,
    dayCount: request.dayCount,
    newId: uuidv7,
    coverage,
    ...(request.coverageOffsets === undefined
      ? {}
      : { coverageOffsets: request.coverageOffsets }),
  };
}

/**
 * A draft of a whole cycle of `dayCount` days from `startsOn`: the model's when
 * it gives one that passes the gates, the deterministic template otherwise.
 * Writes no cycle; a model plan that failed a gate leaves its `invalid` draft
 * behind, as always.
 */
export async function planCycleDraft(request: CycleRequest): Promise<Accepted> {
  const asked = await askThePlanner(request);
  const profile = plannerProfileOf(request.planning);
  const accepted = asked.ok
    ? asked.draft
    : fromTemplate(
        profile,
        request.planning.pool,
        request.startsOn,
        request.dayCount,
        cycleContextOf(request, profile),
      );
  const ordered =
    request.startWith === undefined
      ? accepted
      : withStartingDay(accepted, request.startWith, request, profile);
  return withStartingLoads(ordered, request, profile);
}

/**
 * A model's plan for a rewrite, reordered so the first day the rewrite
 * replaces that trains opens on `request.startWith`, from `request.startFrom`.
 * The name is the stored plan's own, which the model was never shown, so a name
 * that matches nothing is tried without its variant token and then by
 * `request.startWithKind`.
 *
 * Unlike a reset, the reordered week is judged with muscle coverage refusing on
 * the days the rewrite replaces: the rotation can bring a session with a gap
 * from a day the rewrite does not replace onto one it does. A week the gates
 * refuse is not worth losing the model's own, which passed them: the plan stays
 * in the planner's order and says so in its payload, as does a name nothing
 * matches. Not seeded: the rewrite seeds the days it takes.
 */
export function openRewriteOnSession(
  accepted: Accepted,
  request: CycleRequest & { startWith: string },
): Accepted {
  const profile = plannerProfileOf(request.planning);
  const lookup = poolLookup(request.planning.pool.candidates);
  const wanted = request.startWithKind;
  const ordered = startWithDay(
    accepted.payload.days,
    request.startWith,
    request.startFrom,
    wanted === undefined
      ? {}
      : {
          kind: {
            wanted,
            of: (day) => classifyDay(day.exercises, lookup, day.name),
          },
        },
  );
  if (!ordered.ok)
    return withStartWithMiss(accepted, request.startWith, ordered.firstDayName);
  if (ordered.days === accepted.payload.days) return accepted;

  const payload: PlanDraftPayload = { ...accepted.payload, days: ordered.days };
  const gated = validateFirstCycle(payload, cycleContextOf(request, profile, "error"));
  if (gated.ok)
    return { ...accepted, payload, plan: gated.plan, warnings: gated.warnings };
  console.warn(
    "reordered rewrite refused by the planning gates; keeping the planner's order",
    gated.errors.map((error) => `${error.path}: ${error.message}`),
  );
  return withStartWithMiss(
    accepted,
    request.startWith,
    firstTrainingDayName(accepted.payload.days, request.startFrom),
  );
}

/**
 * The accepted draft reordered so its first training day is `startWith`, on
 * either path.
 *
 * Done on the finished plan rather than asked of the planner: the model only
 * ever sees the request as a wish and the template never read it, so neither
 * can be trusted to open on the named day. The gates then judge the reordered
 * plan, and a plan they refuse, or one with no day of that name, stays as it
 * was with the miss recorded in its draft for the review to say. This runs
 * before the starting weights are seeded, so seeding sees the final day names.
 */
function withStartingDay(
  accepted: Accepted,
  startWith: string,
  request: CycleRequest,
  profile: PlannerProfile,
): Accepted {
  const ordered = startWithDay(accepted.payload.days, startWith, request.startFrom);
  if (ordered.ok) {
    if (ordered.days === accepted.payload.days) return accepted;

    const payload: PlanDraftPayload = { ...accepted.payload, days: ordered.days };
    const gated = validateFirstCycle(payload, cycleContextOf(request, profile, "warn"));
    if (gated.ok)
      return { ...accepted, payload, plan: gated.plan, warnings: gated.warnings };
    console.warn(
      "reordered plan refused by the planning gates; keeping the original order",
      gated.errors.map((error) => `${error.path}: ${error.message}`),
    );
  }

  const actual = ordered.ok
    ? firstTrainingDayName(accepted.payload.days, request.startFrom)
    : ordered.firstDayName;
  return withStartWithMiss(accepted, startWith, actual);
}

/** The draft with the session it could not open on, and the one it does, recorded. */
function withStartWithMiss(
  accepted: Accepted,
  startWith: string,
  actual: string | null,
): Accepted {
  return {
    ...accepted,
    payload: {
      ...accepted.payload,
      startWithUnmet: true,
      startWithRequested: startWith.trim(),
      ...(actual === null ? {} : { startWithActual: actual }),
    },
  };
}

/**
 * The accepted draft with its empty-load rows given the weight the user would be
 * prescribed for them (`seedStartingLoads`), on either path.
 *
 * Seeding happens after the planner's gates because a model's plan has no load
 * for them to judge, and the gates then run once more on the seeded rows: gate
 * 7 refuses a load on an exercise that cannot log one, and approval re-runs it,
 * so a seed it would refuse could never be activated. Seeding only improves a
 * plan, so a seeded tree the gates refuse is dropped and the plan stands as it
 * was.
 */
async function withStartingLoads(
  accepted: Accepted,
  request: CycleRequest,
  profile: PlannerProfile,
): Promise<Accepted> {
  try {
    const loads = await seedStartingLoads(request.userId, accepted.payload.days, {
      unitSystem: profile.unitSystem,
      now: request.now ?? new Date(),
    });
    if (loads.length === 0) return accepted;

    const payload: PlanDraftPayload = {
      ...accepted.payload,
      days: withDraftLoads(accepted.payload.days, loads),
      startingLoads: loads,
    };
    const gated = validateFirstCycle(payload, cycleContextOf(request, profile, "warn"));
    if (!gated.ok) {
      console.warn(
        "seeded starting loads refused by the planning gates; keeping the unseeded plan",
        gated.errors.map((error) => `${error.path}: ${error.message}`),
      );
      return accepted;
    }
    return { ...accepted, payload, plan: gated.plan, warnings: gated.warnings };
  } catch (error) {
    console.warn("seeding starting loads failed; keeping the unseeded plan", error);
    return accepted;
  }
}

/**
 * The model's attempt alone, with the reason it gave nothing when it did not.
 *
 * For a caller whose fallback is not the template: the rewrite of a started
 * plan falls back to trimming the plan's own days.
 */
export async function askThePlanner(
  request: CycleRequest,
): Promise<{ ok: true; draft: Accepted } | { ok: false; reason: PlannerMiss }> {
  const profile = plannerProfileOf(request.planning);
  return askTheModel(
    request.userId,
    request.startsOn,
    profile,
    request.planning.pool,
    cycleContextOf(request, profile),
    request.scheduleWish,
    request.rewrite,
    request.requestId,
    request.rewriteFromOffset,
    request.chargeModelCall,
  );
}

/**
 * What a model's week still lacks once the app has finished it, as sentences
 * for a repair: the muscle groups a push, pull or leg day leaves out.
 *
 * The week is finished exactly as the answer will be (filled, with the cardio
 * block placed and the trims keeping each group's last unit) and judged by the
 * same coverage gate in `error` mode, so the repair is asked for precisely the
 * gaps that would otherwise refuse the plan.
 */
function coverageIssuesOf(
  profile: PlannerProfile,
  pool: PlanningCandidatePool,
  context: FirstCycleContext,
): (week: PlanDraftPayload) => string[] {
  return (week) => {
    const finished = finishDraft(
      week,
      profile,
      pool.candidates,
      MAX_PLAN_DRAFT_WARNINGS,
      { fill: true },
    );
    return coverageProblems(finished.days, {
      ...context,
      coverage: "error",
    }).errors.map((error) => error.message);
  };
}

/**
 * One attempt at a model-written plan, or the reason there is none.
 *
 * Every way the attempt can fail to produce something storable — no model
 * bound, the call failed, the response would not parse, the plan broke a gate —
 * is a miss, and `planCycleDraft` answers all of them with the template;
 * branching on which would only invite the answers to diverge. The reason is
 * kept for a caller that tells its user why a plan is not the model's.
 *
 * A plan that parsed but broke a gate is recorded as an `invalid` draft before
 * the fallback runs. It is the only trace that a model got it wrong, and
 * without it a run history full of `succeeded` would describe a planner that
 * never makes mistakes.
 */
async function askTheModel(
  userId: string,
  startsOn: string,
  profile: PlannerProfile,
  pool: PlanningCandidatePool,
  context: FirstCycleContext,
  scheduleWish?: string,
  rewrite?: true,
  requestId?: string,
  rewriteFromOffset?: number,
  chargeModelCall?: () => boolean,
): Promise<{ ok: true; draft: Accepted } | { ok: false; reason: PlannerMiss }> {
  const gateway = getAiGateway();

  // No model bound: this deployment runs on the template, and that is a
  // supported configuration rather than a failure to report.
  if (gateway === null) return { ok: false, reason: "ai_off" };

  // The first point a model call is certain to be needed. A spent budget is a
  // refusal for the caller to report, not a miss for the template to answer.
  if (chargeModelCall !== undefined && !chargeModelCall())
    throw new ModelCallRefusedError();

  let result: Awaited<ReturnType<typeof gateway.generateWorkoutPlan>>;
  try {
    result = await gateway.generateWorkoutPlan({
      userId,
      // The first cycle is generated from onboarding answers; there is no
      // previous cycle to review and no engine action to choose among.
      cycleReviewId: null,
      startsOn,
      dayCount: context.dayCount,
      profile,
      candidates: liftingCandidates(pool.candidates),
      allowedActions: [],
      ...(scheduleWish === undefined ? {} : { scheduleWish }),
      ...(rewrite === undefined ? {} : { rewrite }),
      ...(rewriteFromOffset === undefined ? {} : { rewriteFromOffset }),
      ...(requestId === undefined ? {} : { requestId }),
      semanticIssues: coverageIssuesOf(profile, pool, context),
    });
  } catch (error) {
    // Another plan in flight is a refusal to wait on, not a model that failed.
    if (error instanceof PlannerBusyError) throw error;
    // A defect in the code is not a model that failed; hiding it behind the
    // template would leave it unfixed.
    if (isPlannerDefect(error)) throw error;
    // A gateway or database fault is the model not answering, and the template
    // answers in its place like any other miss.
    console.error(
      "[planner-fallback] the planner call failed; planning without the model",
      error,
    );
    return { ok: false, reason: "model_unavailable" };
  }

  if (result.outcome !== "ok") return { ok: false, reason: "model_unavailable" };

  // A model's day that comes in short is topped up rather than thrown away,
  // and the cardio block is placed after the lifting; the gates then judge
  // the plan as it will be stored.
  const payload = finishDraft(
    result.data,
    profile,
    pool.candidates,
    MAX_PLAN_DRAFT_WARNINGS,
    { fill: true },
  );
  const gated = validateFirstCycle(payload, context);

  if (!gated.ok) {
    await insertDraft({
      userId,
      aiRunId: result.runId,
      payload,
      status: "invalid",
      validationErrors: gated.errors,
    });
    return { ok: false, reason: "failed_gates" };
  }

  return {
    ok: true,
    draft: {
      payload: withGateWarnings(payload, gated.warnings, MAX_PLAN_DRAFT_WARNINGS),
      plan: gated.plan,
      warnings: gated.warnings,
      source: "ai",
      aiRunId: result.runId,
    },
  };
}

/** Supported template plans must pass the same gates as a model's output. */
function fromTemplate(
  profile: PlannerProfile,
  pool: PlanningCandidatePool,
  startsOn: string,
  dayCount: number,
  context: FirstCycleContext,
): Accepted {
  const payload = templateFirstCycle(profile, pool.candidates, startsOn, dayCount);
  const gated = validateFirstCycle(payload, context);

  if (!gated.ok) {
    throw new TemplateRejectedError(
      gated.errors.map((error) => `${error.path}: ${error.message}`),
    );
  }

  return {
    payload: withGateWarnings(payload, gated.warnings, MAX_PLAN_DRAFT_WARNINGS),
    plan: gated.plan,
    warnings: gated.warnings,
    source: "deterministic",
    aiRunId: null,
  };
}

async function hasActiveCycle(
  userId: string,
  runner: TransactionRunner | typeof db = db,
): Promise<boolean> {
  const [active] = await runner
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "active")))
    .limit(1);

  return active !== undefined;
}
