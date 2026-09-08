import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import { buildDeterministicDraft } from "@/domain/review";
import {
  validateFirstCycle,
  type FirstCycleContext,
} from "@/domain/planning/validate-first-cycle";
import { storedPlanDraftSchema } from "@/server/ai/schemas/plan-draft";
import { db } from "@/server/db/client";
import { trainingCycles } from "@/server/db/schema";
import { createCycle } from "@/server/repositories/cycle-editor";
import { insertDraft } from "@/server/repositories/plan-drafts";
import { findReviewEvidence } from "@/server/repositories/reviews";
import { readCycleReview } from "@/server/services/cycle-review";
import { loadPlanningContext } from "@/server/services/planning-context";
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
  | "invalid";

export type DeterministicPlanOutcome =
  | { ok: true; cycleId: string; existing: boolean }
  | { ok: false; reason: DeterministicPlanRefusal; message?: string };

export async function createDeterministicNextCycle(
  userId: string,
  cycleId: string,
  now = new Date(),
): Promise<DeterministicPlanOutcome> {
  if (!z.uuid().safeParse(cycleId).success) return { ok: false, reason: "not_found" };

  // The cycle first, so an id that is not this user's reads as missing rather
  // than as a cycle they have simply not reviewed yet.
  const evidence = await findReviewEvidence(userId, cycleId);
  if (!evidence) return { ok: false, reason: "not_found" };

  const review = await readCycleReview(userId, cycleId);
  if (!review) return { ok: false, reason: "no_review" };
  if (review.stale) return { ok: false, reason: "stale_review" };

  /*
   * Handing back the draft that already exists rather than producing a second
   * one: the review is deterministic, so a second draft would be the same
   * fortnight twice and the user would have to choose between two identical
   * plans. Only the draft descended from this cycle counts — a draft planned
   * from something else is a different decision and blocks instead.
   */
  const drafts = await db
    .select({ id: trainingCycles.id, previousCycleId: trainingCycles.previousCycleId })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "draft")))
    .orderBy(asc(trainingCycles.createdAt), asc(trainingCycles.id));

  const waiting = drafts.find((draft) => draft.previousCycleId === cycleId);
  if (waiting) return { ok: true, cycleId: waiting.id, existing: true };
  if (drafts.length > 0) return { ok: false, reason: "draft_exists" };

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

  const payload = buildDeterministicDraft({
    previous: evidence.structure,
    actions: review.actions,
    startsOn,
    reviewId: review.id,
  });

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
      reason: "invalid",
      message: shaped.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    };
  }

  /*
   * The gates read the profile exactly as approval will read it again, with
   * the saved weekly frequency and not a derived one. A first cycle is held to
   * the frequency the user requested because a generator chose its days; this
   * draft repeats the days the user has just trained on, so the only schedule
   * questions left are the ones approval asks of every draft — offered
   * weekdays, and an explicit frequency when the profile states one.
   */
  const context: FirstCycleContext = {
    ...planning.gates,
    startsOn,
    newId: uuidv7,
  };
  const gated = validateFirstCycle(payload, context);
  if (!gated.ok) {
    return {
      ok: false,
      reason: "invalid",
      message: gated.errors
        .map((error) => `${error.path}: ${error.message}`)
        .join("; "),
    };
  }

  const planDraftId = await insertDraft({
    userId,
    aiRunId: null,
    cycleReviewId: review.id,
    payload,
    status: "draft",
  });

  const nextCycleId = await createCycle(userId, gated.plan, {
    source: "deterministic",
    planDraftId,
    previousCycleId: cycleId,
  });

  return { ok: true, cycleId: nextCycleId, existing: false };
}

/**
 * The day the next fortnight begins.
 *
 * Never before the old cycle is over and never in the past, and always on the
 * same weekday phase as the cycle it repeats: the draft carries the previous
 * cycle's day offsets, so a start that shifted the phase would land its
 * workouts on weekdays the user never offered and the schedule gate would
 * refuse the whole plan. A review read three days late therefore starts the
 * next cycle on the following matching day rather than being unbuildable.
 */
export function nextCycleStart(endsOn: string, today: string): string {
  const first = addDays(endsOn, 1);
  if (today <= first) return first;

  const gap = daysBetween(first, today);
  return addDays(first, Math.ceil(gap / 7) * 7);
}

function addDays(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00.000Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  const millis =
    Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`);
  return Math.round(millis / 86_400_000);
}
