import "server-only";
import { and, desc, eq, gt, lte } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  aiRuns,
  coachMessages,
  coachThreads,
  planChangeRequests,
  planDrafts,
  trainingCycles,
  users,
} from "@/server/db/schema";
import {
  coachCompletionSchema,
  coachSendSchema,
  COACH_REQUEST_DEADLINE_MS,
  type CoachSend,
} from "@/lib/coach/contracts";
import {
  planChangeRequestSchema,
  type PlanChangeRequest,
} from "@/lib/cycles/plan-controls";
import { hashPayload } from "@/server/workouts/payload-hash";

export class CoachRepositoryError extends Error {
  constructor(public readonly reason: "not_found" | "conflict") {
    super(
      reason === "not_found"
        ? "That coach resource does not exist."
        : "That coach request is no longer valid.",
    );
  }
}

async function lockThread(tx: TransactionRunner, userId: string, threadId: string) {
  const [thread] = await tx
    .select()
    .from(coachThreads)
    .where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, userId)))
    .for("update");
  if (!thread) throw new CoachRepositoryError("not_found");
  return thread;
}

export type CoachThreadRow = typeof coachThreads.$inferSelect;
export type CoachMessageRow = typeof coachMessages.$inferSelect;

export async function findCoachThread(
  userId: string,
  threadId: string,
): Promise<CoachThreadRow | undefined> {
  const [thread] = await db
    .select()
    .from(coachThreads)
    .where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, userId)))
    .limit(1);
  return thread;
}

/** The owner's threads, most recently active first. Bounded like the messages. */
export async function listCoachThreads(userId: string): Promise<CoachThreadRow[]> {
  return db
    .select()
    .from(coachThreads)
    .where(eq(coachThreads.userId, userId))
    .orderBy(desc(coachThreads.updatedAt), desc(coachThreads.id))
    .limit(100);
}

export async function createCoachThread(userId: string, cycleId?: string) {
  return db.transaction(async (tx) => {
    if (cycleId) {
      const [cycle] = await tx
        .select({ id: trainingCycles.id })
        .from(trainingCycles)
        .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
        .for("share");
      if (!cycle) throw new CoachRepositoryError("not_found");
    }
    const [thread] = await tx
      .insert(coachThreads)
      .values({ userId, cycleId })
      .returning();
    return thread;
  });
}

/**
 * Whether this user has already recorded a turn under a request id.
 *
 * Read-only, for a caller that must know before any model work whether sending
 * the request again would only replay the saved reply. It does not compare the
 * payload: a reused id with different content is still refused where the turn
 * is claimed (`beginCoachTurn`).
 */
export async function hasRecordedCoachTurn(
  userId: string,
  requestId: string,
): Promise<boolean> {
  const [existing] = await db
    .select({ id: coachMessages.id })
    .from(coachMessages)
    .where(
      and(
        eq(coachMessages.userId, userId),
        eq(coachMessages.requestId, requestId),
        eq(coachMessages.role, "assistant"),
      ),
    )
    .limit(1);
  return existing !== undefined;
}

/** Claims one turn durably, without keeping a transaction open across inference. */
export async function beginCoachTurn(userId: string, input: CoachSend) {
  const request = coachSendSchema.parse(input);
  const payloadHash = hashPayload(request);
  return db.transaction(async (tx) => {
    // Owner lock serializes reuse of a request ID across different threads.
    const [owner] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!owner) throw new CoachRepositoryError("not_found");
    await lockThread(tx, userId, request.threadId);
    const now = new Date();
    await tx
      .update(coachMessages)
      .set({ status: "timeout", completedAt: now })
      .where(
        and(
          eq(coachMessages.threadId, request.threadId),
          eq(coachMessages.status, "pending"),
          lte(coachMessages.deadlineAt, now),
        ),
      );
    const [existing] = await tx
      .select()
      .from(coachMessages)
      .where(
        and(
          eq(coachMessages.userId, userId),
          eq(coachMessages.requestId, request.requestId),
          eq(coachMessages.role, "assistant"),
        ),
      );
    if (existing) {
      if (existing.payloadHash !== payloadHash)
        throw new CoachRepositoryError("conflict");
      return { replayed: true, message: existing };
    }
    const [pending] = await tx
      .select({ id: coachMessages.id })
      .from(coachMessages)
      .where(
        and(
          eq(coachMessages.threadId, request.threadId),
          eq(coachMessages.status, "pending"),
        ),
      );
    if (pending) throw new CoachRepositoryError("conflict");
    const common = {
      userId,
      threadId: request.threadId,
      requestId: request.requestId,
      payloadHash,
    };
    await tx.insert(coachMessages).values({
      ...common,
      role: "user",
      text: request.text,
      status: "completed",
      completedAt: now,
    });
    const [message] = await tx
      .insert(coachMessages)
      .values({
        ...common,
        role: "assistant",
        status: "pending",
        deadlineAt: new Date(now.getTime() + COACH_REQUEST_DEADLINE_MS),
      })
      .returning();
    await tx
      .update(coachThreads)
      .set({ updatedAt: now })
      .where(eq(coachThreads.id, request.threadId));
    return { replayed: false, message };
  });
}

export async function completeCoachTurn(
  userId: string,
  threadId: string,
  requestId: string,
  input: unknown,
) {
  const completion = coachCompletionSchema.parse(input);
  return db.transaction(async (tx) => {
    await lockThread(tx, userId, threadId);
    if (completion.aiRunId) {
      const [run] = await tx
        .select({ id: aiRuns.id })
        .from(aiRuns)
        .where(and(eq(aiRuns.id, completion.aiRunId), eq(aiRuns.userId, userId)));
      if (!run) throw new CoachRepositoryError("not_found");
    }
    if (completion.proposalId) {
      const [proposal] = await tx
        .select({ id: planChangeRequests.id })
        .from(planChangeRequests)
        .where(
          and(
            eq(planChangeRequests.id, completion.proposalId),
            eq(planChangeRequests.userId, userId),
          ),
        );
      if (!proposal) throw new CoachRepositoryError("not_found");
    }
    const now = new Date();
    const scope = and(
      eq(coachMessages.userId, userId),
      eq(coachMessages.threadId, threadId),
      eq(coachMessages.requestId, requestId),
      eq(coachMessages.role, "assistant"),
      eq(coachMessages.status, "pending"),
    );
    await tx
      .update(coachMessages)
      .set({ status: "timeout", completedAt: now })
      .where(and(scope, lte(coachMessages.deadlineAt, now)));
    const [message] = await tx
      .update(coachMessages)
      .set({ ...completion, status: "completed", completedAt: now })
      .where(and(scope, gt(coachMessages.deadlineAt, now)))
      .returning();
    return message ?? null;
  });
}

/**
 * Closes a pending turn the model did not answer usably. Only a turn that is
 * still pending changes: a cancellation or an expiry that got there first wins,
 * and the caller learns that from the null.
 */
export async function failCoachTurn(
  userId: string,
  threadId: string,
  requestId: string,
  status: "failed" | "timeout",
) {
  return db.transaction(async (tx) => {
    await lockThread(tx, userId, threadId);
    const [message] = await tx
      .update(coachMessages)
      .set({ status, completedAt: new Date() })
      .where(
        and(
          eq(coachMessages.userId, userId),
          eq(coachMessages.threadId, threadId),
          eq(coachMessages.requestId, requestId),
          eq(coachMessages.role, "assistant"),
          eq(coachMessages.status, "pending"),
        ),
      )
      .returning();
    return message ?? null;
  });
}

/** The pending assistant message a cancel route names by id, not by request. */
export async function cancelCoachMessage(
  userId: string,
  threadId: string,
  messageId: string,
) {
  return db.transaction(async (tx) => {
    await lockThread(tx, userId, threadId);
    const [message] = await tx
      .update(coachMessages)
      .set({ status: "cancelled", completedAt: new Date() })
      .where(
        and(
          eq(coachMessages.id, messageId),
          eq(coachMessages.userId, userId),
          eq(coachMessages.threadId, threadId),
          eq(coachMessages.role, "assistant"),
          eq(coachMessages.status, "pending"),
        ),
      )
      .returning();
    return message ?? null;
  });
}

export async function cancelCoachTurn(
  userId: string,
  threadId: string,
  requestId: string,
) {
  return db.transaction(async (tx) => {
    await lockThread(tx, userId, threadId);
    const [message] = await tx
      .update(coachMessages)
      .set({ status: "cancelled", completedAt: new Date() })
      .where(
        and(
          eq(coachMessages.userId, userId),
          eq(coachMessages.threadId, threadId),
          eq(coachMessages.requestId, requestId),
          eq(coachMessages.role, "assistant"),
          eq(coachMessages.status, "pending"),
        ),
      )
      .returning();
    return message ?? null;
  });
}

/**
 * The thread's recent messages, oldest first.
 *
 * A plain read: no transaction and no row lock. It used to take the thread's
 * write lock to sweep overdue turns to `timeout`, which made every conversation
 * load queue behind a turn that was mid-write and made a read the thing that
 * changed the rows. The sweep now belongs to the write path (`beginCoachTurn`
 * and `completeCoachTurn` both expire overdue turns before they act), and this
 * read presents an overdue pending turn as the `timeout` it is, so the screen
 * never shows a turn as still thinking past its deadline. The stored row catches
 * up with the next write.
 *
 * Ownership is checked the same way as before: a thread that is not this user's
 * is `not_found`.
 */
export async function readCoachMessages(userId: string, threadId: string) {
  const thread = await findCoachThread(userId, threadId);
  if (!thread) throw new CoachRepositoryError("not_found");

  const now = new Date();
  // A bounded recent window for the UI; model input has its own stricter budget.
  const recent = await db
    .select()
    .from(coachMessages)
    .where(and(eq(coachMessages.userId, userId), eq(coachMessages.threadId, threadId)))
    .orderBy(desc(coachMessages.createdAt), desc(coachMessages.id))
    .limit(100);

  return recent.reverse().map((message): CoachMessageRow => {
    const overdue =
      message.status === "pending" &&
      message.deadlineAt !== null &&
      message.deadlineAt.getTime() <= now.getTime();
    return overdue
      ? { ...message, status: "timeout", completedAt: message.deadlineAt }
      : message;
  });
}

/** Deletion wins against late inference: completion cannot recreate the thread. */
export async function deleteCoachThread(userId: string, threadId: string) {
  return db.transaction(async (tx) => {
    await lockThread(tx, userId, threadId);
    await tx
      .delete(coachThreads)
      .where(and(eq(coachThreads.id, threadId), eq(coachThreads.userId, userId)));
  });
}

/**
 * The still-open plan changes this thread's messages proposed.
 *
 * Read before the thread is deleted, because the link lives on the message row
 * and cascades away with it. A proposal outliving the conversation that made it
 * is approvable from a screen the user believes they closed.
 */
export async function findThreadProposals(
  userId: string,
  threadId: string,
): Promise<{ cycleId: string; requestId: string }[]> {
  return db
    .select({
      cycleId: planChangeRequests.cycleId,
      requestId: planChangeRequests.requestId,
    })
    .from(coachMessages)
    .innerJoin(planChangeRequests, eq(planChangeRequests.id, coachMessages.proposalId))
    .where(
      and(
        eq(coachMessages.userId, userId),
        eq(coachMessages.threadId, threadId),
        eq(planChangeRequests.status, "pending"),
      ),
    );
}

export async function findPlanChangeRequestById(userId: string, id: string) {
  const [row] = await db
    .select()
    .from(planChangeRequests)
    .where(and(eq(planChangeRequests.id, id), eq(planChangeRequests.userId, userId)))
    .limit(1);
  return row;
}

/** Records intent only. It does not validate training safety or apply a plan. */
export async function recordPlanChangeRequest(
  userId: string,
  input: PlanChangeRequest,
) {
  const request = planChangeRequestSchema.parse(input);
  const payloadHash = hashPayload(request);
  return db.transaction(async (tx) => {
    const [cycle] = await tx
      .select()
      .from(trainingCycles)
      .where(
        and(eq(trainingCycles.id, request.cycleId), eq(trainingCycles.userId, userId)),
      )
      .for("update");
    if (!cycle) throw new CoachRepositoryError("not_found");
    // Check replay before the current revision: an already-applied request is still a replay.
    const [existing] = await tx
      .select()
      .from(planChangeRequests)
      .where(
        and(
          eq(planChangeRequests.userId, userId),
          eq(planChangeRequests.requestId, request.requestId),
        ),
      );
    if (existing) {
      if (existing.payloadHash !== payloadHash)
        throw new CoachRepositoryError("conflict");
      return { replayed: true, request: existing };
    }
    if (cycle.revision !== request.expectedRevision)
      throw new CoachRepositoryError("conflict");
    if (request.draftId) {
      const [draft] = await tx
        .select({ id: planDrafts.id })
        .from(planDrafts)
        .where(
          and(
            eq(planDrafts.id, request.draftId),
            eq(planDrafts.userId, userId),
            eq(planDrafts.status, "draft"),
          ),
        );
      if (!draft) throw new CoachRepositoryError("not_found");
    }
    const [recorded] = await tx
      .insert(planChangeRequests)
      .values({
        id: uuidv7(),
        userId,
        cycleId: cycle.id,
        requestId: request.requestId,
        payloadHash,
        kind: request.kind,
        baseRevision: request.expectedRevision,
        contextHash: request.contextHash,
        draftId: request.draftId,
        payload: request,
      })
      .onConflictDoNothing()
      .returning();
    if (!recorded) throw new CoachRepositoryError("conflict");
    return { replayed: false, request: recorded };
  });
}
