import "server-only";
import { and, eq, gt, gte, lte, ne, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { PLANNER_TOTAL_DEADLINE_MS } from "@/server/ai/gateway/omnirouter-gateway";
import { db, type TransactionRunner } from "@/server/db/client";
import { aiRuns, planDrafts } from "@/server/db/schema";

/**
 * The audit trail behind every model call (docs/AI_ARCHITECTURE.md: one
 * `ai_runs` row per attempt, successful or not).
 *
 * The row is opened before the request and closed after it, so a call that
 * never came back is distinguishable from one that was never made — a gateway
 * that only wrote on success would leave a timeout looking like silence.
 *
 * The writer is the gateway, not the service: only the gateway knows what it
 * asked for, what answered, and how long it took. The service comes back later
 * for `user_approved`, which is the one field a model has no say in.
 *
 * Nothing here records the prompt or the response. `input_hash` and
 * `output_hash` exist so two runs can be compared without the table becoming a
 * copy of everything a user ever told the app, and no field on this table ever
 * carries a credential.
 */

export type AiRunTask = (typeof aiRuns.task.enumValues)[number];
export type AiRunStatus = (typeof aiRuns.status.enumValues)[number];
/** Every status a finished call can land on — `running` is not an ending. */
export type AiRunTerminalStatus = Exclude<AiRunStatus, "running">;

export type StartRunInput = {
  userId: string;
  task: AiRunTask;
  /** The logical role asked for ("planner"), never a provider model name. */
  requestedModel: string;
  promptVersion?: string | null;
  schemaVersion?: number | null;
  inputHash?: string | null;
  /**
   * Open the run only when this user has no other planner run in flight. A
   * planner call takes a minute or two and costs a model call, so a second one
   * started beside it is refused with `PlannerBusyError` instead of racing it
   * to a duplicate draft.
   */
  exclusive?: boolean;
  /**
   * The id the client minted for the request that asked for this run. Kept in
   * the run's metadata so a request replayed after the connection dropped is
   * recognised rather than planned again.
   */
  requestId?: string | undefined;
};

export type FinishRunInput = {
  status: AiRunTerminalStatus;
  resolvedModel?: string | null;
  provider?: string | null;
  latencyMs?: number | null;
  validationErrorCount?: number;
  repairAttempted?: boolean;
  outputHash?: string | null;
  costMetadata?: unknown;
};

/**
 * What a gateway needs from this module.
 *
 * A port rather than a direct import so `FakeGateway` can be driven by a
 * recorder in unit tests and by the real repository in integration tests,
 * without the unit tests needing a database or the integration tests a mock.
 */
export type AiRunWriter = {
  startRun(input: StartRunInput): Promise<string>;
  finishRun(runId: string, input: FinishRunInput): Promise<void>;
};

/**
 * How long a planner run may stay `running` before it stops counting as in
 * flight: the planner's whole exchange deadline (every request, retry and the
 * repair share it) plus a margin for the writes around the call. A live call is
 * therefore never overtaken, and a process that died mid-call locks its user
 * out of planning for four minutes at most.
 */
export const PLANNER_RUN_LEASE_MS = PLANNER_TOTAL_DEADLINE_MS + 30_000;

/** Another planner run is already in flight for this user. */
export class PlannerBusyError extends Error {
  constructor() {
    super("A plan is already being drafted. Give it a moment.");
    this.name = "PlannerBusyError";
  }
}

/** Advisory-lock namespace for one person's planning, paired with `hashtext(user_id)`. */
const PLANNER_LOCK_KEY = 4_172_093;

/**
 * Takes this person's planner lock for the rest of the transaction.
 *
 * Held only around claiming a run and committing a draft, never across the
 * model call: the `running` row is what stands in for the lock while the model
 * works. Written as a select FROM the lock function because a select with no
 * source is never sent to Postgres at all.
 */
export async function lockPlanner(
  tx: TransactionRunner,
  userId: string,
): Promise<void> {
  await tx
    .select({ locked: sql<number>`1` })
    .from(sql`pg_advisory_xact_lock(${PLANNER_LOCK_KEY}, hashtext(${userId}))`);
}

const plannerRequestIdOf = (requestId: string | undefined) =>
  requestId === undefined ? null : { plannerRequestId: requestId };

export async function startRun(
  input: StartRunInput,
  now: Date = new Date(),
): Promise<string> {
  const id = uuidv7();
  const row = {
    id,
    userId: input.userId,
    task: input.task,
    requestedModel: input.requestedModel,
    promptVersion: input.promptVersion ?? null,
    schemaVersion: input.schemaVersion ?? null,
    inputHash: input.inputHash ?? null,
    costMetadata: plannerRequestIdOf(input.requestId),
    status: "running" as const,
  };

  if (input.exclusive !== true) {
    await db.insert(aiRuns).values(row);
    return id;
  }

  await db.transaction(async (tx) => {
    await lockPlanner(tx, input.userId);

    const horizon = new Date(now.getTime() - PLANNER_RUN_LEASE_MS);
    const [inFlight] = await tx
      .select({ id: aiRuns.id })
      .from(aiRuns)
      .where(plannerRunInFlight(input.userId, horizon))
      .limit(1);
    if (inFlight) throw new PlannerBusyError();

    // A run past its lease belongs to a process that is gone; closing it says
    // so, instead of leaving a `running` row that never ends.
    await tx
      .update(aiRuns)
      .set({ status: "timeout", completedAt: now })
      .where(
        and(
          eq(aiRuns.userId, input.userId),
          eq(aiRuns.task, "plan_generation"),
          eq(aiRuns.status, "running"),
          lte(aiRuns.startedAt, horizon),
        ),
      );

    await tx.insert(aiRuns).values(row);
  });

  return id;
}

function plannerRunInFlight(userId: string, horizon: Date) {
  return and(
    eq(aiRuns.userId, userId),
    eq(aiRuns.task, "plan_generation"),
    eq(aiRuns.status, "running"),
    gt(aiRuns.startedAt, horizon),
  );
}

/** Whether a planner run for this user is in flight right now. */
export async function isPlannerRunning(
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [inFlight] = await db
    .select({ id: aiRuns.id })
    .from(aiRuns)
    .where(plannerRunInFlight(userId, new Date(now.getTime() - PLANNER_RUN_LEASE_MS)))
    .limit(1);
  return inFlight !== undefined;
}

/**
 * The planner run a client request id opened, when there is one.
 *
 * A request that arrives again with an id that already ran is a replay of a
 * call the connection dropped, and answers from what that run produced.
 * `wroteDraft` says whether anything was drafted from the run's start on: a run
 * that ended without writing (the model answered and the commit was refused, or
 * the write threw) has nothing to answer from, and a retry plans afresh.
 */
export async function findPlannerRunByRequestId(
  userId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<{ inFlight: boolean; wroteDraft: boolean } | null> {
  const [run] = await db
    .select({ status: aiRuns.status, startedAt: aiRuns.startedAt })
    .from(aiRuns)
    .where(
      and(
        eq(aiRuns.userId, userId),
        eq(aiRuns.task, "plan_generation"),
        sql`${aiRuns.costMetadata}->>'plannerRequestId' = ${requestId}`,
      ),
    )
    .limit(1);
  if (!run) return null;
  const inFlight =
    run.status === "running" &&
    run.startedAt.getTime() > now.getTime() - PLANNER_RUN_LEASE_MS;
  if (inFlight) return { inFlight, wroteDraft: false };

  // `invalid` is a plan the gates refused, kept for the run history; it is not
  // something a replay can hand back.
  const [written] = await db
    .select({ id: planDrafts.id })
    .from(planDrafts)
    .where(
      and(
        eq(planDrafts.userId, userId),
        gte(planDrafts.createdAt, run.startedAt),
        ne(planDrafts.status, "invalid"),
      ),
    )
    .limit(1);
  return { inFlight, wroteDraft: written !== undefined };
}

/**
 * Metadata the gateway reports is added to what the run opened with rather than
 * replacing it, so the request id recorded at the start survives the finish.
 */
function mergedCostMetadata(recorded: unknown) {
  if (recorded === undefined || recorded === null) return sql`${aiRuns.costMetadata}`;
  if (typeof recorded !== "object" || Array.isArray(recorded)) return recorded;
  return sql`coalesce(${aiRuns.costMetadata}, '{}'::jsonb) || ${JSON.stringify(recorded)}::jsonb`;
}

export async function finishRun(runId: string, input: FinishRunInput): Promise<void> {
  await db
    .update(aiRuns)
    .set({
      status: input.status,
      resolvedModel: input.resolvedModel ?? null,
      provider: input.provider ?? null,
      completedAt: new Date(),
      latencyMs: input.latencyMs ?? null,
      validationErrorCount: input.validationErrorCount ?? 0,
      repairAttempted: input.repairAttempted ?? false,
      outputHash: input.outputHash ?? null,
      costMetadata: mergedCostMetadata(input.costMetadata),
    })
    .where(eq(aiRuns.id, runId));
}

/** The repository as the port, for whoever constructs a gateway. */
export const aiRunWriter: AiRunWriter = { startRun, finishRun };

/**
 * Record what the person decided about the run's output.
 *
 * Takes a runner so it can join the activation transaction: the approval and
 * the cycle going live are one event, and a row saying a user approved a plan
 * that was never activated would misreport the only human signal this table
 * carries. Never defaulted — null means nobody has decided yet.
 */
export async function markUserDecision(
  tx: TransactionRunner,
  runId: string,
  approved: boolean,
): Promise<void> {
  await tx.update(aiRuns).set({ userApproved: approved }).where(eq(aiRuns.id, runId));
}
