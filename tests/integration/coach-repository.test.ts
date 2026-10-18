import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { db, pool } from "@/server/db/client";
import {
  aiRuns,
  coachMessages,
  coachThreads,
  planChangeRequests,
  planDrafts,
  trainingCycles,
  users,
  workoutDays,
} from "@/server/db/schema";
import {
  beginCoachTurn,
  cancelCoachTurn,
  completeCoachTurn,
  createCoachThread,
  deleteCoachThread,
  readCoachMessages,
  recordPlanChangeRequest,
} from "@/server/repositories/coach";
import type { PlanChangeRequest } from "@/lib/cycles/plan-controls";
import { planDraftSchema } from "@/server/ai/schemas/plan-draft";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import { COACH_REQUEST_DEADLINE_MS } from "@/lib/coach/contracts";

let ownerId: string;
let otherId: string;
let cycleId: string;
let otherCycleId: string;

async function seedCycle(userId: string) {
  const [cycle] = await db
    .insert(trainingCycles)
    .values({
      userId,
      startsOn: "2026-09-07",
      endsOn: "2026-09-20",
      goal: "Preserve this schedule",
      status: "active",
    })
    .returning();
  await db.insert(workoutDays).values(
    Array.from({ length: 14 }, (_, dayOffset) => ({
      cycleId: cycle!.id,
      dayOffset,
      name: `Day ${dayOffset + 1}`,
      isRest: true,
    })),
  );
  return cycle!.id;
}

function preview(overrides: Partial<PlanChangeRequest> = {}): PlanChangeRequest {
  return {
    schemaVersion: 1,
    requestId: uuidv7(),
    cycleId,
    kind: "reset",
    expectedRevision: 0,
    contextHash: "a".repeat(64),
    ...overrides,
  };
}

async function seedDraft(
  userId: string,
  status: typeof planDrafts.$inferInsert.status = "draft",
) {
  const payload = planDraftSchema.parse({
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Recovery plan",
    summary: "A proposed recovery schedule awaiting review.",
    warnings: [],
    days: Array.from({ length: 14 }, (_, dayOffset) => ({
      dayOffset,
      name: "Rest",
      isRest: true,
      exercises: [],
    })),
  });
  const [draft] = await db
    .insert(planDrafts)
    .values({ userId, payload, status })
    .returning();
  return draft!.id;
}

async function seedRun(userId: string) {
  const [run] = await db
    .insert(aiRuns)
    .values({ userId, task: "coach_conversation", requestedModel: "fast" })
    .returning();
  return run!.id;
}

async function pendingTurn(userId = ownerId) {
  const thread = await createCoachThread(userId);
  const input = {
    requestId: uuidv7(),
    threadId: thread!.id,
    text: "A private question about my schedule.",
  };
  const turn = await beginCoachTurn(userId, input);
  return { threadId: thread!.id, input, turn };
}

beforeEach(async () => {
  ownerId = uuidv7();
  otherId = uuidv7();
  await db.insert(users).values([
    {
      id: ownerId,
      username: "coach-repository-1",
      displayName: "Coach storage fixture",
    },
    {
      id: otherId,
      username: "coach-repository-2",
      displayName: "Other coach storage fixture",
    },
  ]);
  cycleId = await seedCycle(ownerId);
  otherCycleId = await seedCycle(otherId);
});

afterEach(async () => {
  // Only these fixture accounts and their cascade-owned records are removed.
  await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
});

afterAll(async () => {
  await pool.end();
});

describe("private coach ownership", () => {
  it("rejects every thread operation from another account", async () => {
    const { threadId, input } = await pendingTurn();
    const before = await readCoachMessages(ownerId, threadId);
    await expect(createCoachThread(otherId, cycleId)).rejects.toMatchObject({
      reason: "not_found",
    });
    for (const operation of [
      () => readCoachMessages(otherId, threadId),
      () => beginCoachTurn(otherId, { ...input, requestId: uuidv7() }),
      () =>
        completeCoachTurn(otherId, threadId, input.requestId, {
          text: "Forged response",
        }),
      () => cancelCoachTurn(otherId, threadId, input.requestId),
      () => deleteCoachThread(otherId, threadId),
    ]) {
      await expect(operation()).rejects.toMatchObject({ reason: "not_found" });
    }
    expect(await readCoachMessages(ownerId, threadId)).toEqual(before);
  });

  it("rejects foreign cycles and drafts without recording a proposal", async () => {
    const foreignDraftId = await seedDraft(otherId);
    await expect(
      recordPlanChangeRequest(ownerId, preview({ cycleId: otherCycleId })),
    ).rejects.toMatchObject({ reason: "not_found" });
    await expect(
      recordPlanChangeRequest(
        ownerId,
        preview({ kind: "edit", draftId: foreignDraftId }),
      ),
    ).rejects.toMatchObject({ reason: "not_found" });
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toEqual([]);
  });

  it.each(["approved", "rejected", "superseded", "invalid"] as const)(
    "rejects a %s draft",
    async (status) => {
      const draftId = await seedDraft(ownerId, status);
      await expect(
        recordPlanChangeRequest(ownerId, preview({ kind: "edit", draftId })),
      ).rejects.toMatchObject({ reason: "not_found" });
    },
  );

  it("rejects foreign and missing AI run or proposal references before storing a response", async () => {
    const { threadId, input } = await pendingTurn();
    const foreignRunId = await seedRun(otherId);
    const foreignProposal = await recordPlanChangeRequest(
      otherId,
      preview({ cycleId: otherCycleId }),
    );
    for (const reference of [
      { aiRunId: foreignRunId },
      { aiRunId: uuidv7() },
      { proposalId: foreignProposal.request!.id },
      { proposalId: uuidv7() },
    ]) {
      await expect(
        completeCoachTurn(ownerId, threadId, input.requestId, {
          text: "Unauthorized reference",
          ...reference,
        }),
      ).rejects.toMatchObject({ reason: "not_found" });
    }
    expect((await readCoachMessages(ownerId, threadId))[1]).toMatchObject({
      status: "pending",
      text: "",
      aiRunId: null,
      proposalId: null,
    });
    const aiRunId = await seedRun(ownerId);
    const proposal = await recordPlanChangeRequest(ownerId, preview());
    expect(
      await completeCoachTurn(ownerId, threadId, input.requestId, {
        text: "Your draft is ready for review.",
        aiRunId,
        proposalId: proposal.request!.id,
      }),
    ).toMatchObject({ status: "completed", aiRunId, proposalId: proposal.request!.id });
  });
});

describe("durable coach turns", () => {
  it("stores one user/assistant pair and replays an identical request without another turn", async () => {
    const { threadId, input, turn } = await pendingTurn();
    expect(turn.replayed).toBe(false);
    expect(
      turn.message!.deadlineAt!.getTime() - turn.message!.createdAt.getTime(),
    ).toBeGreaterThan(COACH_REQUEST_DEADLINE_MS - 5000);
    expect(
      turn.message!.deadlineAt!.getTime() - turn.message!.createdAt.getTime(),
    ).toBeLessThan(COACH_REQUEST_DEADLINE_MS + 5000);
    expect(await beginCoachTurn(ownerId, input)).toMatchObject({
      replayed: true,
      message: { id: turn.message!.id },
    });
    const completion = await completeCoachTurn(ownerId, threadId, input.requestId, {
      text: "Consider your recovery needs.",
    });
    expect(await beginCoachTurn(ownerId, input)).toEqual({
      replayed: true,
      message: completion,
    });
    expect(await readCoachMessages(ownerId, threadId)).toMatchObject([
      { role: "user", text: input.text, status: "completed" },
      { role: "assistant", text: "Consider your recovery needs.", status: "completed" },
    ]);
  });

  it("rejects changed text or thread under the same owner request ID", async () => {
    const { threadId, input } = await pendingTurn();
    const otherThread = await createCoachThread(ownerId);
    for (const changed of [
      { ...input, text: "A different question" },
      { ...input, threadId: otherThread!.id },
    ]) {
      await expect(beginCoachTurn(ownerId, changed)).rejects.toMatchObject({
        reason: "conflict",
      });
    }
    expect(await readCoachMessages(ownerId, threadId)).toHaveLength(2);
    expect(await readCoachMessages(ownerId, otherThread!.id)).toEqual([]);
  });

  it("allows the same request ID in independent owner namespaces", async () => {
    const { input } = await pendingTurn();
    const otherThread = await createCoachThread(otherId);
    expect(
      await beginCoachTurn(otherId, { ...input, threadId: otherThread!.id }),
    ).toMatchObject({ replayed: false });
  });

  it("serializes simultaneous identical requests into one persisted turn", async () => {
    const thread = await createCoachThread(ownerId);
    const input = { threadId: thread!.id, requestId: uuidv7(), text: "One question" };
    const outcomes = await Promise.all([
      beginCoachTurn(ownerId, input),
      beginCoachTurn(ownerId, input),
    ]);
    expect(outcomes.map((outcome) => outcome.replayed).sort()).toEqual([false, true]);
    expect(new Set(outcomes.map((outcome) => outcome.message!.id)).size).toBe(1);
    expect(await readCoachMessages(ownerId, thread!.id)).toHaveLength(2);
  });

  it("allows only one pending turn when distinct requests arrive together", async () => {
    const thread = await createCoachThread(ownerId);
    const outcomes = await Promise.allSettled(
      ["First", "Second"].map((text) =>
        beginCoachTurn(ownerId, { threadId: thread!.id, requestId: uuidv7(), text }),
      ),
    );
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(
      1,
    );
    expect(outcomes.find((outcome) => outcome.status === "rejected")).toMatchObject({
      reason: { reason: "conflict" },
    });
    const messages = await readCoachMessages(ownerId, thread!.id);
    expect(messages).toHaveLength(2);
    expect(messages.filter((message) => message.status === "pending")).toHaveLength(1);
  });

  it("serializes a conflicting request ID across different threads", async () => {
    const threads = await Promise.all([
      createCoachThread(ownerId),
      createCoachThread(ownerId),
    ]);
    const requestId = uuidv7();
    const outcomes = await Promise.allSettled(
      threads.map((thread) =>
        beginCoachTurn(ownerId, {
          requestId,
          threadId: thread!.id,
          text: "Concurrent request",
        }),
      ),
    );
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(
      1,
    );
    expect(outcomes.find((outcome) => outcome.status === "rejected")).toMatchObject({
      reason: { reason: "conflict" },
    });
    expect(
      await db.select().from(coachMessages).where(eq(coachMessages.userId, ownerId)),
    ).toHaveLength(2);
  });

  it("accepts one completion and never overwrites its text with duplicate output", async () => {
    const { threadId, input } = await pendingTurn();
    const outcomes = await Promise.all(
      ["Response one", "Response two"].map((text) =>
        completeCoachTurn(ownerId, threadId, input.requestId, { text }),
      ),
    );
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    const accepted = outcomes.find(Boolean);
    expect((await readCoachMessages(ownerId, threadId))[1]!.text).toBe(accepted!.text);
  });

  it("persists timeout and rejects completion after the stored deadline", async () => {
    const { threadId, input, turn } = await pendingTurn();
    await db
      .update(coachMessages)
      .set({ deadlineAt: new Date(0) })
      .where(eq(coachMessages.id, turn.message!.id));
    expect(
      await completeCoachTurn(ownerId, threadId, input.requestId, {
        text: "Late response",
      }),
    ).toBeNull();
    expect((await readCoachMessages(ownerId, threadId))[1]).toMatchObject({
      status: "timeout",
      text: "",
      completedAt: expect.any(Date),
    });
    expect(await beginCoachTurn(ownerId, input)).toMatchObject({
      replayed: true,
      message: { status: "timeout" },
    });
    expect(
      await beginCoachTurn(ownerId, { ...input, requestId: uuidv7() }),
    ).toMatchObject({ replayed: false });
  });

  it("expires an abandoned pending turn when the next request arrives", async () => {
    const { threadId, input, turn } = await pendingTurn();
    await db
      .update(coachMessages)
      .set({ deadlineAt: new Date(0) })
      .where(eq(coachMessages.id, turn.message!.id));
    expect(
      await beginCoachTurn(ownerId, { ...input, requestId: uuidv7() }),
    ).toMatchObject({ replayed: false });
    expect(
      (await readCoachMessages(ownerId, threadId)).map((message) => message.status),
    ).toEqual(["completed", "timeout", "completed", "pending"]);
  });

  it("shows an abandoned turn as timed out without writing when history is read", async () => {
    const { threadId, turn } = await pendingTurn();
    await db
      .update(coachMessages)
      .set({ deadlineAt: new Date(0) })
      .where(eq(coachMessages.id, turn.message!.id));
    expect((await readCoachMessages(ownerId, threadId))[1]).toMatchObject({
      status: "timeout",
      text: "",
      completedAt: expect.any(Date),
    });
    // A read changes nothing: the stored row waits for the next write.
    expect(
      (
        await db
          .select()
          .from(coachMessages)
          .where(eq(coachMessages.id, turn.message!.id))
      )[0]!.status,
    ).toBe("pending");
  });

  it("reads history while another transaction holds the thread's write lock", async () => {
    const { threadId } = await pendingTurn();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const lockTaken = new Promise<void>((resolve) => {
      locked = resolve;
    });

    const holder = db.transaction(async (tx) => {
      await tx
        .select()
        .from(coachThreads)
        .where(eq(coachThreads.id, threadId))
        .for("update");
      locked();
      await held;
    });
    await lockTaken;

    try {
      // Would wait forever behind the held row lock if the read took it.
      const read = await Promise.race([
        readCoachMessages(ownerId, threadId),
        new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 3000)),
      ]);
      expect(read).not.toBe("blocked");
      expect(read).toHaveLength(2);
    } finally {
      release();
      await holder;
    }
  });

  it("returns only the latest hundred messages in chronological order", async () => {
    const thread = await createCoachThread(ownerId);
    const rows = Array.from({ length: 51 }, (_, index) => {
      const requestId = uuidv7();
      return (["user", "assistant"] as const).map((role, roleIndex) => ({
        id: uuidv7(),
        userId: ownerId,
        threadId: thread!.id,
        requestId,
        payloadHash: "a".repeat(64),
        role,
        status: "completed" as const,
        text: `${role} message ${index}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index * 2 + roleIndex)),
        completedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index * 2 + roleIndex)),
      }));
    }).flat();
    await db.insert(coachMessages).values(rows);
    const history = await readCoachMessages(ownerId, thread!.id);
    expect(history.map((message) => message.id)).toEqual(
      rows.slice(-100).map((message) => message.id),
    );
    expect(
      await db
        .select({ id: coachMessages.id })
        .from(coachMessages)
        .where(eq(coachMessages.threadId, thread!.id)),
    ).toHaveLength(102);
  });

  it("cancels a turn durably and rejects late completion", async () => {
    const { threadId, input } = await pendingTurn();
    expect(await cancelCoachTurn(ownerId, threadId, input.requestId)).toMatchObject({
      status: "cancelled",
      text: "",
    });
    expect(await cancelCoachTurn(ownerId, threadId, input.requestId)).toBeNull();
    expect(
      await completeCoachTurn(ownerId, threadId, input.requestId, {
        text: "Late response",
      }),
    ).toBeNull();
    expect(await beginCoachTurn(ownerId, input)).toMatchObject({
      replayed: true,
      message: { status: "cancelled" },
    });
    expect((await readCoachMessages(ownerId, threadId))[1]!.text).toBe("");
  });

  it("deletes pending chat and prevents late inference from recreating it", async () => {
    const { threadId, input } = await pendingTurn();
    await deleteCoachThread(ownerId, threadId);
    await expect(
      completeCoachTurn(ownerId, threadId, input.requestId, { text: "Late response" }),
    ).rejects.toMatchObject({ reason: "not_found" });
    expect(
      await db.select().from(coachMessages).where(eq(coachMessages.threadId, threadId)),
    ).toEqual([]);
    expect(
      await db.select().from(coachThreads).where(eq(coachThreads.id, threadId)),
    ).toEqual([]);
  });
});

describe("plan request storage and retention", () => {
  it("records intent without applying, approving or revising the saved cycle", async () => {
    const before = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    const beforeDays = await db
      .select()
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(workoutDays.dayOffset);
    const draftId = await seedDraft(ownerId);
    for (const input of [
      preview(),
      preview({ kind: "skip", requestedDate: "2026-09-07" }),
      preview({ kind: "edit", draftId }),
    ]) {
      expect(await recordPlanChangeRequest(ownerId, input)).toMatchObject({
        replayed: false,
        request: { status: "pending", baseRevision: 0, result: null, decidedAt: null },
      });
    }
    expect(
      await db.select().from(trainingCycles).where(eq(trainingCycles.id, cycleId)),
    ).toEqual(before);
    expect(
      await db
        .select()
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, cycleId))
        .orderBy(workoutDays.dayOffset),
    ).toEqual(beforeDays);
    expect(
      (await db.select().from(planDrafts).where(eq(planDrafts.id, draftId)))[0]!.status,
    ).toBe("draft");
  });

  it("rejects stale revisions before inserting intent", async () => {
    await db
      .update(trainingCycles)
      .set({ revision: 2 })
      .where(eq(trainingCycles.id, cycleId));
    await expect(recordPlanChangeRequest(ownerId, preview())).rejects.toMatchObject({
      reason: "conflict",
    });
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toEqual([]);
  });

  it("replays identical requests after revision advances but rejects changed context or payload", async () => {
    const input = preview();
    const first = await recordPlanChangeRequest(ownerId, input);
    await db
      .update(trainingCycles)
      .set({ revision: 1 })
      .where(eq(trainingCycles.id, cycleId));
    expect(await recordPlanChangeRequest(ownerId, input)).toEqual({
      replayed: true,
      request: first.request,
    });
    for (const changed of [
      preview({ ...input, contextHash: "b".repeat(64) }),
      preview({ ...input, kind: "skip", requestedDate: "2026-09-08" }),
      preview({ ...input, expectedRevision: 1 }),
    ]) {
      await expect(recordPlanChangeRequest(ownerId, changed)).rejects.toMatchObject({
        reason: "conflict",
      });
    }
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toHaveLength(1);
  });

  it("serializes concurrent identical and conflicting plan request retries", async () => {
    const input = preview();
    const identical = await Promise.all([
      recordPlanChangeRequest(ownerId, input),
      recordPlanChangeRequest(ownerId, input),
    ]);
    expect(identical.map((outcome) => outcome.replayed).sort()).toEqual([false, true]);
    const next = preview();
    const conflicting = await Promise.allSettled([
      recordPlanChangeRequest(ownerId, next),
      recordPlanChangeRequest(ownerId, { ...next, contextHash: "b".repeat(64) }),
    ]);
    expect(
      conflicting.filter((outcome) => outcome.status === "fulfilled"),
    ).toHaveLength(1);
    expect(conflicting.find((outcome) => outcome.status === "rejected")).toMatchObject({
      reason: { reason: "conflict" },
    });
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toHaveLength(2);
  });

  it("scopes plan request IDs to their account", async () => {
    const input = preview();
    const first = await recordPlanChangeRequest(ownerId, input);
    const second = await recordPlanChangeRequest(otherId, {
      ...input,
      cycleId: otherCycleId,
    });
    expect(second.replayed).toBe(false);
    expect(second.request!.id).not.toBe(first.request!.id);
  });

  it("deletes chat while retaining the plan request audit without private text", async () => {
    const { threadId, input } = await pendingTurn();
    const proposal = await recordPlanChangeRequest(ownerId, preview());
    const aiRunId = await seedRun(ownerId);
    await completeCoachTurn(ownerId, threadId, input.requestId, {
      text: "Private coaching response",
      aiRunId,
      proposalId: proposal.request!.id,
    });
    await deleteCoachThread(ownerId, threadId);
    expect(
      await db.select().from(coachMessages).where(eq(coachMessages.threadId, threadId)),
    ).toEqual([]);
    const retained = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.id, proposal.request!.id));
    expect(retained).toEqual([proposal.request]);
    expect(JSON.stringify(retained)).not.toContain(input.text);
    expect(JSON.stringify(retained)).not.toContain("Private coaching response");
  });

  it("detaches optional AI and proposal references when their records are removed", async () => {
    const { threadId, input } = await pendingTurn();
    const aiRunId = await seedRun(ownerId);
    const proposal = await recordPlanChangeRequest(ownerId, preview());
    await completeCoachTurn(ownerId, threadId, input.requestId, {
      text: "Preserved response",
      aiRunId,
      proposalId: proposal.request!.id,
    });
    await db.delete(aiRuns).where(eq(aiRuns.id, aiRunId));
    await db
      .delete(planChangeRequests)
      .where(eq(planChangeRequests.id, proposal.request!.id));
    expect((await readCoachMessages(ownerId, threadId))[1]).toMatchObject({
      text: "Preserved response",
      aiRunId: null,
      proposalId: null,
    });
  });

  it("cascades account deletion through all private storage while preserving the other account", async () => {
    const ownTurn = await pendingTurn();
    const otherTurn = await pendingTurn(otherId);
    const draftId = await seedDraft(ownerId);
    const proposal = await recordPlanChangeRequest(
      ownerId,
      preview({ kind: "edit", draftId }),
    );
    const aiRunId = await seedRun(ownerId);
    await completeCoachTurn(ownerId, ownTurn.threadId, ownTurn.input.requestId, {
      text: "Private response",
      aiRunId,
      proposalId: proposal.request!.id,
    });
    const otherMessages = await readCoachMessages(otherId, otherTurn.threadId);
    await db.delete(users).where(eq(users.id, ownerId));
    expect(
      await db.select().from(coachThreads).where(eq(coachThreads.userId, ownerId)),
    ).toEqual([]);
    expect(
      await db.select().from(coachMessages).where(eq(coachMessages.userId, ownerId)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toEqual([]);
    expect(
      await db.select().from(planDrafts).where(eq(planDrafts.id, draftId)),
    ).toEqual([]);
    expect(await db.select().from(aiRuns).where(eq(aiRuns.id, aiRunId))).toEqual([]);
    expect(await readCoachMessages(otherId, otherTurn.threadId)).toEqual(otherMessages);
  });

  it("removes cycle-specific proposals while preserving and detaching its conversation", async () => {
    const thread = await createCoachThread(ownerId, cycleId);
    const input = {
      threadId: thread!.id,
      requestId: uuidv7(),
      text: "Discuss this cycle",
    };
    await beginCoachTurn(ownerId, input);
    const proposal = await recordPlanChangeRequest(ownerId, preview());
    await completeCoachTurn(ownerId, thread!.id, input.requestId, {
      text: "Cycle advice",
      proposalId: proposal.request!.id,
    });
    await db
      .delete(trainingCycles)
      .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, ownerId)));
    expect(
      (await db.select().from(coachThreads).where(eq(coachThreads.id, thread!.id)))[0]!
        .cycleId,
    ).toBeNull();
    expect((await readCoachMessages(ownerId, thread!.id))[1]).toMatchObject({
      text: "Cycle advice",
      proposalId: null,
    });
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.cycleId, cycleId)),
    ).toEqual([]);
  });
});
