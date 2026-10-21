import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import type { PlanDraftPayload } from "@/domain/planning/contract";
import { currentDraftSummary } from "@/domain/planning/legacy-summary";
import type { GateError } from "@/domain/planning/validate-first-cycle";
import type { StartingLoadRecord } from "@/domain/progression/starting-load";
import { startingLoadRecordSchema } from "@/server/ai/schemas/plan-draft";
import type { PlanDiff } from "@/lib/cycles/plan-diff";
import { db, type TransactionRunner } from "@/server/db/client";
import { planDrafts, trainingCycles } from "@/server/db/schema";
import { markUserDecision } from "./ai-runs";

/**
 * The drafts a person decides about (docs/AI_SAFETY.md, step four of the
 * safety chain).
 *
 * A draft is the record of what was proposed, kept whether or not it was taken:
 * an approved one says what the user agreed to, a rejected one says what they
 * turned down, and an `invalid` one says the generator produced something the
 * gates refused — which is the only trace that a model got it wrong, since
 * nothing invalid is ever written into a cycle.
 *
 * Only a draft that carries a cycle can be acted on. An `invalid` draft has
 * none, which is why the finder below joins through `training_cycles` rather
 * than reading this table alone.
 */

export type PlanDraftStatus = (typeof planDrafts.status.enumValues)[number];

export type InsertDraftInput = {
  userId: string;
  /** Null for a deterministic template draft — no model was involved. */
  aiRunId: string | null;
  payload: PlanDraftPayload;
  status: Extract<PlanDraftStatus, "draft" | "invalid">;
  /**
   * The review this draft was planned from. Null for a first cycle, which has
   * no fortnight behind it; set for a next cycle so the numbers that chose its
   * targets can still be read back beside it.
   */
  cycleReviewId?: string | null;
  /** The gates that refused it. Only ever set alongside `invalid`. */
  validationErrors?: GateError[];
  /**
   * What this plan changes about the cycle it follows, computed once here.
   *
   * Stored rather than derived on demand because the previous cycle keeps
   * moving — it gets completed, its logs stay editable — and a comparison
   * recomputed at render time would answer a slightly different question every
   * time the plan screen was opened. Null for a first cycle, which follows
   * nothing.
   */
  diff?: PlanDiff | null;
};

/**
 * Writes the draft row.
 *
 * Takes a runner so the draft and the cycle it belongs to can land in one
 * commit: a draft with no cycle cannot be decided on, and a cycle pointing at a
 * draft that was rolled back cannot be read.
 */
export async function insertDraft(
  input: InsertDraftInput,
  tx: TransactionRunner = db,
): Promise<string> {
  const id = uuidv7();

  await tx.insert(planDrafts).values({
    id,
    userId: input.userId,
    cycleReviewId: input.cycleReviewId ?? null,
    aiRunId: input.aiRunId,
    payload: input.payload,
    status: input.status,
    validationErrors: input.validationErrors ?? null,
    diff: input.diff ?? null,
  });

  return id;
}

/**
 * What the user still has waiting for a decision, if anything.
 *
 * Scoped to a draft cycle rather than to the draft row because a generated plan
 * the user has already activated or thrown away is decided, and offering it
 * back would let a second generation attach to a cycle that is already live.
 */
export type GeneratedDraftCycle = {
  cycleId: string;
  planDraftId: string;
  aiRunId: string | null;
  payload: unknown;
};

export async function findGeneratedDraftCycle(
  userId: string,
  runner: TransactionRunner = db,
): Promise<GeneratedDraftCycle | undefined> {
  const [row] = await runner
    .select({
      cycleId: trainingCycles.id,
      planDraftId: planDrafts.id,
      aiRunId: planDrafts.aiRunId,
      payload: planDrafts.payload,
    })
    .from(trainingCycles)
    .innerJoin(planDrafts, eq(planDrafts.id, trainingCycles.planDraftId))
    .where(
      and(
        eq(trainingCycles.userId, userId),
        eq(trainingCycles.status, "draft"),
        eq(planDrafts.userId, userId),
        eq(planDrafts.status, "draft"),
      ),
    )
    .orderBy(desc(trainingCycles.createdAt), desc(trainingCycles.id))
    .limit(1);

  return row;
}

/**
 * Record the person's answer, on the draft and on the run behind it.
 *
 * Both rows or neither: `plan_drafts.status` is what the app reads back and
 * `ai_runs.user_approved` is the only human signal in the run history, and a
 * pair that disagrees would make one of the two lie about the same decision.
 *
 * Takes a runner so it joins the caller's transaction — approving a draft and
 * activating its cycle are one event.
 */
export async function markDecided(
  tx: TransactionRunner,
  userId: string,
  planDraftId: string,
  status: Extract<PlanDraftStatus, "approved" | "rejected">,
): Promise<void> {
  const [decided] = await tx
    .update(planDrafts)
    .set({ status, decidedAt: new Date() })
    .where(and(eq(planDrafts.id, planDraftId), eq(planDrafts.userId, userId)))
    .returning({ aiRunId: planDrafts.aiRunId });

  if (decided?.aiRunId) {
    await markUserDecision(tx, decided.aiRunId, status === "approved");
  }
}

/**
 * Retire a draft the user asked to replace.
 *
 * `superseded` rather than `rejected`: the user did not turn this plan down,
 * they asked for another one, and the two answer different questions when the
 * run history is read back. No `decided_at` for the same reason — nobody
 * decided anything about it.
 *
 * Only a draft still waiting can be retired. A plan that was approved or
 * rejected while its replacement was being written is a decision, and marking
 * it superseded would rewrite that history; the caller is told it did not
 * apply and abandons the replacement.
 */
export async function supersede(
  tx: TransactionRunner,
  userId: string,
  planDraftId: string,
): Promise<boolean> {
  const retired = await tx
    .update(planDrafts)
    .set({ status: "superseded" })
    .where(
      and(
        eq(planDrafts.id, planDraftId),
        eq(planDrafts.userId, userId),
        eq(planDrafts.status, "draft"),
      ),
    )
    .returning({ id: planDrafts.id });
  return retired.length > 0;
}

/**
 * Takes the row lock on a draft cycle, true while it is still a draft.
 *
 * Activating, rejecting and cancelling a draft lock its cycle row first and then
 * the plan draft behind it. A commit that retires a draft takes them in that
 * order too, so two of them meeting can only wait for each other, never each
 * hold what the other needs next. False means the cycle is gone or no longer a
 * draft, and the caller abandons what it was about to write.
 */
export async function lockDraftCycle(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<boolean> {
  const locked = await tx
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(
      and(
        eq(trainingCycles.id, cycleId),
        eq(trainingCycles.userId, userId),
        eq(trainingCycles.status, "draft"),
      ),
    )
    .for("update");
  return locked.length > 0;
}

/**
 * What the review banner shows above a generated cycle.
 *
 * Read back through a lenient schema rather than cast: the column is `jsonb`
 * holding a payload written by an older build of this app, and a draft whose
 * shape has moved on should render without its summary rather than break the
 * editor that was only ever going to show two strings from it.
 */
export type PlanDraftDigest = {
  summary: string;
  warnings: string[];
  /** Set when the engine's plan stands in for a model's; see the payload type. */
  fallbackReason?: string | null | undefined;
  /**
   * Set when the plan was asked to open on a named session and does not: the
   * name asked for, and the one it opens on when it opens on any.
   */
  startWithUnmet?: { requested: string; actual: string | null } | undefined;
};

const digestSchema = z
  .object({
    summary: z.string(),
    warnings: z.array(z.string()),
    fallbackReason: z.string().nullish(),
    startWithUnmet: z.literal(true).optional().catch(undefined),
    startWithRequested: z.string().optional().catch(undefined),
    startWithActual: z.string().optional().catch(undefined),
  })
  .transform(({ startWithUnmet, startWithRequested, startWithActual, ...digest }) => ({
    ...digest,
    summary: currentDraftSummary(digest.summary),
    ...(startWithUnmet && startWithRequested
      ? {
          startWithUnmet: {
            requested: startWithRequested,
            actual: startWithActual ?? null,
          },
        }
      : {}),
  }));

/**
 * The weights the app seeded into a draft, for the review to say where they came
 * from. Read as leniently as the digest: a payload that predates the field, or
 * that some other build wrote, has none.
 */
const startingLoadsSchema = z.object({
  startingLoads: z.array(startingLoadRecordSchema).catch([]),
});

export function readStartingLoads(payload: unknown): StartingLoadRecord[] {
  const parsed = startingLoadsSchema.safeParse(payload);
  return parsed.success ? parsed.data.startingLoads : [];
}

export function readDraftDigest(payload: unknown): PlanDraftDigest | null {
  const parsed = digestSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}
