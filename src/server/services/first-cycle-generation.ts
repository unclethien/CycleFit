import "server-only";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type { PlanDraftPayload, PlannerProfile } from "@/domain/planning/contract";
import { liftingCandidates } from "@/domain/planning/cardio-block";
import { finishDraft } from "@/domain/planning/finish-draft";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { UnsupportedScheduleError } from "@/domain/planning/workout-schedule";
import {
  validateFirstCycle,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";
import { cycleDayCount } from "@/lib/cycles/cycle-length";
import type { CyclePlan } from "@/lib/cycles/plan-input";
import { startDateIssue } from "@/lib/cycles/start-date";
import { requestedWorkouts } from "@/lib/onboarding/training-schedule";
import { getAiGateway } from "@/server/ai/gateway";
import { MAX_PLAN_DRAFT_WARNINGS } from "@/server/ai/schemas/plan-draft";
import { db } from "@/server/db/client";
import { trainingCycles } from "@/server/db/schema";
import { createCycle, isFirstCycle } from "@/server/repositories/cycle-editor";
import {
  findGeneratedDraftCycle,
  insertDraft,
  supersede,
} from "@/server/repositories/plan-drafts";
import type { PlanningCandidatePool } from "@/server/repositories/planning-candidates";
import { loadPlanningContext } from "@/server/services/planning-context";
import { localDate, resolveTimeZone } from "@/server/time/zone";

/**
 * The first cycle, from onboarding answers to a draft the user can look at.
 *
 * The ladder is the whole design: ask the model, and take the deterministic
 * template whenever the model is off, unreachable, slow, incoherent or wrong.
 * Every rung ends in the same place — a draft of the cycle's real length that
 * passed the gates: through the nearest Sunday for a first cycle
 * (`@/lib/cycles/cycle-length`), fourteen days otherwise. If the template cannot fill the requested frequency, the user
 * gets an actionable schedule adjustment message. The app otherwise keeps
 * working with no key, no network and no provider.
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
    }
  | { ok: false; reason: "not_onboarded" | "already_active" }
  | { ok: false; reason: "unsupported_schedule"; message: string }
  | { ok: false; reason: "invalid_start_date"; message: string };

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

type Accepted = {
  payload: PlanDraftPayload;
  plan: CyclePlan;
  warnings: string[];
  source: GeneratedSource;
  /** The run that produced it, when a model did. */
  aiRunId: string | null;
};

export async function generateFirstCycle(
  userId: string,
  options: {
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
  } = {},
): Promise<FirstCycleGeneration> {
  const planning = await loadPlanningContext(userId);

  if (planning === null) return { ok: false, reason: "not_onboarded" };

  if (options.replacement !== true && (await hasActiveCycle(userId)))
    return { ok: false, reason: "already_active" };

  const waiting = await findGeneratedDraftCycle(userId);

  // Regenerating is an explicit ask. Without it, handing back the draft the
  // user already has beats quietly producing a second one they never asked
  // for and would have to choose between.
  if (waiting && options.regenerate !== true) {
    return { ok: true, existing: true, cycleId: waiting.cycleId };
  }

  const { pool } = planning;
  // Resolve the legacy default for new generation only. Approval still reads
  // the saved nullable preference so older drafts retain their original gate.
  const profile: PlannerProfile = {
    ...planning.profile,
    workoutsPerWeek: requestedWorkouts(planning.profile),
  };
  // The user's today, not the server's calendar date: the bound the client
  // checked was relative to the same day, and the two must agree.
  const today = localDate(new Date(), resolveTimeZone(planning.timeZone));
  const issue =
    options.startsOn === undefined ? null : startDateIssue(options.startsOn, today);
  if (issue !== null)
    return { ok: false, reason: "invalid_start_date", message: issue };

  const startsOn = options.startsOn ?? today;
  // Generated plans follow nothing, so this is a first cycle unless the user
  // has finished one — a reset after a completed cycle plans fourteen days.
  const first = await isFirstCycle(db, userId, { previousCycleId: null });
  const dayCount = cycleDayCount(startsOn, { first });
  const context: FirstCycleContext = {
    ...planning.gates,
    profile,
    startsOn,
    dayCount,
    newId: uuidv7,
  };

  let chosen: Accepted;
  try {
    chosen =
      (await askTheModel(userId, startsOn, profile, pool, context)) ??
      fromTemplate(profile, pool, startsOn, dayCount, context);
  } catch (error) {
    if (error instanceof UnsupportedScheduleError) {
      return { ok: false, reason: "unsupported_schedule", message: error.message };
    }
    throw error;
  }

  if (waiting) {
    await db.transaction(async (tx) => {
      // Superseded rather than rejected: the user did not turn this plan down,
      // they asked for a different one.
      await supersede(tx, userId, waiting.planDraftId);
      await tx
        .delete(trainingCycles)
        .where(
          and(
            eq(trainingCycles.id, waiting.cycleId),
            eq(trainingCycles.userId, userId),
            eq(trainingCycles.status, "draft"),
          ),
        );
    });
  }

  const planDraftId = await insertDraft({
    userId,
    aiRunId: chosen.aiRunId,
    payload: chosen.payload,
    status: "draft",
  });

  const cycleId = await createCycle(userId, chosen.plan, {
    source: chosen.source,
    planDraftId,
  });

  return {
    ok: true,
    existing: false,
    cycleId,
    source: chosen.source,
    summary: chosen.payload.summary,
    warnings: chosen.warnings,
  };
}

/**
 * One attempt at a model-written plan, or null to take the template.
 *
 * Null covers every way the attempt can fail to produce something storable —
 * no model bound, the call failed, the response would not parse, the plan
 * broke a gate — because the caller's answer is the same in all four cases and
 * branching on which would only invite them to diverge.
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
): Promise<Accepted | null> {
  const gateway = getAiGateway();

  // No model bound: this deployment runs on the template, and that is a
  // supported configuration rather than a failure to report.
  if (gateway === null) return null;

  const result = await gateway.generateWorkoutPlan({
    userId,
    // The first cycle is generated from onboarding answers; there is no
    // previous cycle to review and no engine action to choose among.
    cycleReviewId: null,
    startsOn,
    dayCount: context.dayCount,
    profile,
    candidates: liftingCandidates(pool.candidates),
    allowedActions: [],
  });

  if (result.outcome !== "ok") return null;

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
    return null;
  }

  return {
    payload,
    plan: gated.plan,
    warnings: gated.warnings,
    source: "ai",
    aiRunId: result.runId,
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
    payload,
    plan: gated.plan,
    warnings: gated.warnings,
    source: "deterministic",
    aiRunId: null,
  };
}

async function hasActiveCycle(userId: string): Promise<boolean> {
  const [active] = await db
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "active")))
    .limit(1);

  return active !== undefined;
}
