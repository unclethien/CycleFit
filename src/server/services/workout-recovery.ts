import "server-only";
import { and, eq } from "drizzle-orm";
import {
  workoutOperationSchema,
  type OperationOf,
  type OperationResult,
} from "@/lib/workouts/operations";
import type { RecoveryCandidate } from "@/lib/workouts/recovery";
import { db, type TransactionRunner } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import {
  clientOperations,
  trainingCycles,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import type { CycleRevisionSnapshot } from "@/server/db/schema/cycle-revisions";
import {
  findActiveCycleRevisions,
  plannedDate,
} from "@/server/repositories/cycle-revisions";
import { claimOperation, recordResult } from "@/server/repositories/operations";
import {
  startRecoveredSession,
  validateRecoveredSession,
} from "@/server/repositories/session-start";
import { hashPayload } from "@/server/workouts/payload-hash";
import {
  signRecoveryToken,
  verifyRecoveryToken,
  type RecoveryTokenClaims,
} from "@/server/workouts/recovery-token";
import type { ApplyOutcome } from "./workout-ops";

type StartOperation = OperationOf<"start_session">;
type Failure = { ok: false; reason: "not_found" | "conflict"; message: string };
export type WorkoutRecoveryPreview =
  | { ok: true; candidates: RecoveryCandidate[]; alreadyApplied?: OperationResult }
  | Failure;
const startSchema = workoutOperationSchema.options[0];

class RecoveryRejected extends Error {
  constructor(
    readonly reason: "not_found" | "conflict",
    message: string,
  ) {
    super(message);
  }
}
const reject = (message: string): never => {
  throw new RecoveryRejected("conflict", message);
};

function parseStart(operation: StartOperation): StartOperation {
  const parsed = startSchema.safeParse(operation);
  if (
    !parsed.success ||
    !parsed.data.payload.cycleId ||
    !parsed.data.payload.workoutDayId
  )
    return reject("Recovery requires the original planned workout identifiers.");
  return parsed.data;
}

function matchesOperation(
  claims: RecoveryTokenClaims,
  userId: string,
  operation: StartOperation,
): boolean {
  return (
    claims.userId === userId &&
    claims.operationId === operation.operationId &&
    claims.entityId === operation.entityId &&
    claims.payloadHash === hashPayload(operation.payload) &&
    claims.cycleId === operation.payload.cycleId &&
    claims.workoutDayId === operation.payload.workoutDayId
  );
}

/** Recovery replay is stricter than ordinary queue replay; the ordinary policy is unchanged. */
async function exactPrior(
  tx: TransactionRunner,
  userId: string,
  operation: StartOperation,
): Promise<OperationResult | null> {
  const [prior] = await tx
    .select()
    .from(clientOperations)
    .where(eq(clientOperations.operationId, operation.operationId))
    .limit(1);
  if (!prior) return null;
  if (prior.userId !== userId)
    throw new RecoveryRejected("not_found", "That operation does not exist.");
  if (
    prior.kind !== operation.kind ||
    prior.entityId !== operation.entityId ||
    prior.payloadHash !== hashPayload(operation.payload) ||
    prior.result === null
  )
    return reject(
      "That change does not match the saved workout. Keep the original change on this phone.",
    );
  return prior.result as OperationResult;
}

async function candidatesFor(
  tx: TransactionRunner,
  userId: string,
  operation: StartOperation,
): Promise<CycleRevisionSnapshot[]> {
  const { payload } = operation;
  const [cycle] = await tx
    .select()
    .from(trainingCycles)
    .where(
      and(eq(trainingCycles.id, payload.cycleId!), eq(trainingCycles.userId, userId)),
    )
    .for("update")
    .limit(1);
  if (!cycle)
    throw new RecoveryRejected("not_found", "That training cycle does not exist.");
  if (cycle.status !== "active" && cycle.status !== "archived")
    return reject("This cycle is not eligible for original-workout recovery.");
  const [day] = await tx
    .select()
    .from(workoutDays)
    .where(
      and(eq(workoutDays.id, payload.workoutDayId!), eq(workoutDays.cycleId, cycle.id)),
    )
    .limit(1);
  if (!day)
    throw new RecoveryRejected(
      "not_found",
      "That original workout day does not exist.",
    );
  const snapshots = await findActiveCycleRevisions(tx, userId, cycle.id);
  const baseline = snapshots[0]?.cycle.revision ?? 0;
  const requiresRecovery =
    cycle.status === "archived" ||
    (payload.planRevision !== undefined && payload.planRevision !== cycle.revision) ||
    (payload.plannedFor !== undefined &&
      payload.plannedFor !== plannedDate(cycle.startsOn, day.dayOffset)) ||
    ((payload.planRevision === undefined || payload.plannedFor === undefined) &&
      cycle.revision !== baseline);
  if (!requiresRecovery)
    return reject(
      "This workout can use ordinary synchronization; recovery cannot bypass its checks.",
    );
  const [active] = await tx
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(
      and(eq(workoutSessions.userId, userId), eq(workoutSessions.status, "active")),
    )
    .limit(1);
  if (active)
    return reject(
      "Resolve the active workout normally before recovering this workout.",
    );
  const eligible: CycleRevisionSnapshot[] = [];
  for (const snapshot of snapshots) {
    const originalDay = snapshot.days.find(
      (row) => row.id === payload.workoutDayId && row.cycleId === cycle.id,
    );
    if (
      !originalDay ||
      originalDay.isRest ||
      snapshot.cycle.revision > cycle.revision ||
      (payload.planRevision !== undefined &&
        payload.planRevision !== snapshot.cycle.revision) ||
      (payload.plannedFor !== undefined &&
        payload.plannedFor !== originalDay.plannedFor)
    )
      continue;
    const invalid = await validateRecoveredSession(tx, userId, operation, snapshot);
    if (!invalid) eligible.push(snapshot);
  }
  if (eligible.length === 0)
    return reject(
      "No preserved original plan can safely match this workout. Keep every change on this phone for reconciliation.",
    );
  return eligible;
}

function claimsFor(
  userId: string,
  operation: StartOperation,
  snapshot: CycleRevisionSnapshot,
) {
  const day = snapshot.days.find((row) => row.id === operation.payload.workoutDayId)!;
  return {
    userId,
    operationId: operation.operationId,
    entityId: operation.entityId,
    payloadHash: hashPayload(operation.payload),
    cycleId: snapshot.cycle.id,
    workoutDayId: day.id,
    revision: snapshot.cycle.revision,
    plannedFor: day.plannedFor,
    snapshotHash: hashPayload(snapshot),
  };
}

export async function previewWorkoutRecovery(
  userId: string,
  input: StartOperation,
): Promise<WorkoutRecoveryPreview> {
  try {
    const operation = parseStart(input);
    return await db.transaction(async (tx) => {
      const prior = await exactPrior(tx, userId, operation);
      if (prior) return { ok: true, candidates: [], alreadyApplied: prior };
      const snapshots = await candidatesFor(tx, userId, operation);
      return {
        ok: true,
        candidates: snapshots.map((snapshot) => {
          const claims = claimsFor(userId, operation, snapshot);
          return {
            revision: claims.revision,
            plannedFor: claims.plannedFor,
            dayName: snapshot.days.find(
              (day) => day.id === operation.payload.workoutDayId,
            )!.name,
            token: signRecoveryToken(claims),
          };
        }),
      };
    });
  } catch (error) {
    if (error instanceof RecoveryRejected)
      return { ok: false, reason: error.reason, message: error.message };
    throw error;
  }
}

export async function recoverWorkout(
  userId: string,
  input: StartOperation,
  token: string,
): Promise<ApplyOutcome> {
  try {
    const operation = parseStart(input);
    return await db.transaction(async (tx) => {
      // Same ordering as ordinary synchronization: claim, cycle, canonical identities.
      const claimed = await claimOperation(tx, {
        operationId: operation.operationId,
        userId,
        kind: operation.kind,
        entityId: operation.entityId,
        payloadHash: hashPayload(operation.payload),
      });
      if (!claimed) {
        const prior = await exactPrior(tx, userId, operation);
        if (!prior)
          return reject(
            "That workout is still being recorded. Retry its original operation.",
          );
        const recovery = prior.detail.recovery as
          { revision?: number; plannedFor?: string; snapshotHash?: string } | undefined;
        if (recovery) {
          const claims = verifyRecoveryToken(token, true);
          if (
            !claims ||
            !matchesOperation(claims, userId, operation) ||
            claims.revision !== recovery.revision ||
            claims.plannedFor !== recovery.plannedFor ||
            claims.snapshotHash !== recovery.snapshotHash
          )
            return reject(
              "The recovery selection does not match the recorded original workout.",
            );
        }
        return { status: "replayed", result: prior };
      }
      const claims = verifyRecoveryToken(token);
      if (!claims || !matchesOperation(claims, userId, operation))
        return reject(
          "The recovery confirmation changed or expired. Preview the original workout again.",
        );
      const snapshots = await candidatesFor(tx, userId, operation);
      const snapshot = snapshots.find(
        (candidate) =>
          candidate.cycle.revision === claims.revision &&
          hashPayload(candidate) === claims.snapshotHash &&
          candidate.days.some(
            (day) =>
              day.id === claims.workoutDayId && day.plannedFor === claims.plannedFor,
          ),
      );
      if (!snapshot)
        return reject(
          "The selected original plan is no longer recoverable. Keep this workout on this phone.",
        );
      const started = await startRecoveredSession(tx, userId, operation, snapshot);
      if (!started.ok) throw new RecoveryRejected(started.reason, started.message);
      const result: OperationResult = {
        kind: "start_session",
        entityId: operation.entityId,
        appliedAt: new Date().toISOString(),
        detail: {
          ...started.detail,
          recovery: {
            revision: claims.revision,
            plannedFor: claims.plannedFor,
            snapshotHash: claims.snapshotHash,
            hadPlanRevision: operation.payload.planRevision !== undefined,
            hadPlannedFor: operation.payload.plannedFor !== undefined,
          },
        },
      };
      await recordResult(tx, operation.operationId, result);
      return { status: "applied", result };
    });
  } catch (error) {
    if (error instanceof RecoveryRejected)
      return { status: "rejected", reason: error.reason, message: error.message };
    if (isUniqueViolation(error))
      return {
        status: "rejected",
        reason: "conflict",
        message:
          "A workout or one of its original identifiers is already recorded. Keep this workout on this phone.",
      };
    throw error;
  }
}
