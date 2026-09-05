import "server-only";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, type TransactionRunner } from "@/server/db/client";
import { aiRuns } from "@/server/db/schema";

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

export async function startRun(input: StartRunInput): Promise<string> {
  const id = uuidv7();

  await db.insert(aiRuns).values({
    id,
    userId: input.userId,
    task: input.task,
    requestedModel: input.requestedModel,
    promptVersion: input.promptVersion ?? null,
    schemaVersion: input.schemaVersion ?? null,
    inputHash: input.inputHash ?? null,
    status: "running",
  });

  return id;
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
      costMetadata: input.costMetadata ?? null,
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
