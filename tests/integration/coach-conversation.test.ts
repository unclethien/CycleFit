import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  aiRuns,
  bodyweightEntries,
  coachMessages,
  coachThreads,
  dailyCheckins,
  equipment,
  exerciseLogs,
  exercises,
  planChangeRequests,
  plannedExercises,
  setLogs,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import {
  resetAiGateway,
  setAiGatewayForTests,
  type AiGateway,
  type CoachReplyInput,
} from "@/server/ai/gateway";
import { FakeGateway, type FakeGatewayFault } from "@/server/ai/gateway/fake-gateway";
import { buildCoachMessages } from "@/server/ai/prompts/coach-v1";
import { apiError } from "@/server/http/request";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { applyPlanChange } from "@/server/services/plan-controls";
import { addDays, daysBefore, localDateIn, weekdayOf } from "../fixtures/local-dates";

/**
 * One coach turn against a real database and the fake model.
 *
 * The properties that matter are the ones a model cannot be trusted with: the
 * turn is claimed before anything is sent, only offered actions become
 * proposals, a proposal is intent the Phase 2 apply path decides on, the model
 * sees only the allowlisted context, and cancellation or deletion beats a late
 * answer. No provider is contacted.
 */

const signedInUser = { id: "", displayName: "Coach fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      signedInUser.id
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const threads = await import("@/app/api/coach/threads/route");
const thread = await import("@/app/api/coach/threads/[threadId]/route");
const messages = await import("@/app/api/coach/threads/[threadId]/messages/route");
const cancel =
  await import("@/app/api/coach/threads/[threadId]/messages/[messageId]/cancel/route");

const PRIVATE_TIMEZONE = "Pacific/Auckland";
/**
 * The plan is seeded around the real clock, not a pinned date.
 *
 * The coach routes take no clock, so they read the process one and resolve the
 * owner's local date from it. Anchoring the fixture to the same clock keeps
 * today on day 1 of the plan whatever the real date is.
 */
const NOW = new Date();
const TODAY = localDateIn(PRIVATE_TIMEZONE, NOW);
const START = addDays(TODAY, -1);
const ENDS_ON = addDays(START, 13);
/** Today and the day after are training days; the day after that is not. */
const AVAILABLE_DAYS = [
  weekdayOf(TODAY),
  weekdayOf(addDays(TODAY, 1)),
  weekdayOf(addDays(TODAY, 3)),
];
const OTHER_EXERCISE_NAME = "Other owner's secret movement";

let ownerId: string;
let otherId: string;
let cycleId: string;
let exerciseId: string;
let equipmentId: string;

function bindFake(failWith?: FakeGatewayFault) {
  setAiGatewayForTests(
    new FakeGateway({ runs: aiRunWriter, ...(failWith ? { failWith } : {}) }),
  );
}

function post(url: string, body: unknown) {
  return new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function openThread(): Promise<string> {
  const response = await threads.POST(post("/api/coach/threads", {}));
  expect(response.status).toBe(201);
  const json = (await response.json()) as { thread: { id: string } };
  return json.thread.id;
}

async function send(threadId: string, text: string, requestId = uuidv7()) {
  const response = await messages.POST(
    post(`/api/coach/threads/${threadId}/messages`, { requestId, text }),
    { params: Promise.resolve({ threadId }) },
  );
  return {
    response,
    requestId,
    json: (await response.json()) as Record<string, unknown>,
  };
}

async function readThread(threadId: string) {
  const response = await thread.GET(
    new Request(`http://localhost/api/coach/threads/${threadId}`),
    {
      params: Promise.resolve({ threadId }),
    },
  );
  return (await response.json()) as {
    messages: {
      id: string;
      role: string;
      status: string;
      text: string;
      proposalId: string | null;
    }[];
  };
}

async function seedCycle(userId: string, exercise: string) {
  const [cycle] = await db
    .insert(trainingCycles)
    .values({
      userId,
      startsOn: START,
      endsOn: ENDS_ON,
      status: "active",
      goal: "Build strength",
      source: "manual",
    })
    .returning();
  const days = await db
    .insert(workoutDays)
    .values(
      Array.from({ length: 14 }, (_unused, dayOffset) => ({
        cycleId: cycle!.id,
        dayOffset,
        name: `Day ${String(dayOffset)}`,
        isRest: ![0, 1, 3, 7, 8, 10].includes(dayOffset),
      })),
    )
    .returning();
  // The cycle starts yesterday in the owner's zone, so today is day 1.
  const today = days.find((day) => day.dayOffset === 1)!;
  await db.insert(plannedExercises).values({
    workoutDayId: today.id,
    exerciseId: exercise,
    position: 0,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetLoadKg: "60.00",
    restSeconds: 150,
  });
  return cycle!.id;
}

async function seedCompletedSession(userId: string, exercise: string, startedAt: Date) {
  const [session] = await db
    .insert(workoutSessions)
    .values({
      userId,
      status: "completed",
      startedAt,
      completedAt: startedAt,
      timezone: "UTC",
    })
    .returning();
  const logId = uuidv7();
  await db.insert(exerciseLogs).values({
    id: logId,
    sessionId: session!.id,
    exerciseId: exercise,
    position: 1,
    exerciseNameSnapshot: "Coach squat fixture",
    exerciseSlugSnapshot: "coach-squat-fixture",
    exerciseModalitySnapshot: "strength",
    exerciseLateralitySnapshot: "bilateral",
  });
  await db.insert(setLogs).values(
    [1, 2, 3].map((setNumber) => ({
      id: uuidv7(),
      exerciseLogId: logId,
      setNumber,
      completed: true,
      isWarmup: false,
      loadKg: "60.00",
      reps: 8,
      completedAt: startedAt,
    })),
  );
}

beforeEach(async () => {
  ownerId = uuidv7();
  otherId = uuidv7();
  exerciseId = uuidv7();
  equipmentId = uuidv7();
  signedInUser.id = ownerId;
  resetRateLimits();
  resetAiGateway();
  bindFake();
  await db.insert(users).values([
    {
      id: ownerId,
      username: "coach-conversation-1",
      displayName: "Coach conversation owner",
    },
    {
      id: otherId,
      username: "coach-conversation-2",
      displayName: "Coach conversation other",
    },
  ]);
  await db.insert(userProfiles).values(
    [ownerId, otherId].map((userId) => ({
      userId,
      timezone: PRIVATE_TIMEZONE,
      availableDays: AVAILABLE_DAYS,
      primaryGoal: "Build strength",
      trainingExperience: "beginner" as const,
      maxWorkoutMinutes: 60,
      unitSystem: "metric" as const,
      onboardedAt: NOW,
    })),
  );
  await db.insert(equipment).values({
    id: equipmentId,
    slug: `coach-equipment-${equipmentId}`,
    name: `Coach equipment ${equipmentId}`,
  });
  await db.insert(userEquipment).values({ userId: ownerId, equipmentId });
  const otherExerciseId = uuidv7();
  await db.insert(exercises).values([
    {
      id: exerciseId,
      slug: `coach-squat-${exerciseId}`,
      name: "Coach squat fixture",
      modality: "strength",
      createdBy: ownerId,
    },
    {
      id: otherExerciseId,
      slug: `coach-other-${otherExerciseId}`,
      name: OTHER_EXERCISE_NAME,
      modality: "strength",
      createdBy: otherId,
    },
  ]);
  cycleId = await seedCycle(ownerId, exerciseId);
  await seedCycle(otherId, otherExerciseId);
});

afterEach(async () => {
  resetAiGateway();
  // Only the fixture accounts, what cascades from them, and the two catalog rows.
  await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
  await db.delete(exercises).where(inArray(exercises.createdBy, [ownerId, otherId]));
  await db.delete(equipment).where(eq(equipment.id, equipmentId));
});

afterAll(async () => {
  await pool.end();
});

describe("a coach turn", () => {
  it("answers a question, records the run, and never invents a log", async () => {
    const threadId = await openThread();
    const { response, json, requestId } = await send(threadId, "How does today look?");

    expect(response.status).toBe(200);
    const message = json["message"] as Record<string, unknown>;
    expect(message).toMatchObject({
      role: "assistant",
      status: "completed",
      requestId,
    });
    expect(message["text"]).toContain("no completed workouts recorded yet");
    expect(message["text"]).toContain("Today's workout has 1 exercises");
    expect(json["proposal"]).toBeNull();

    const [run] = await db
      .select()
      .from(aiRuns)
      .where(eq(aiRuns.id, message["aiRunId"] as string));
    expect(run).toMatchObject({
      userId: ownerId,
      task: "coach_conversation",
      status: "succeeded",
    });

    const stored = await readThread(threadId);
    expect(stored.messages.map((row) => [row.role, row.status])).toEqual([
      ["user", "completed"],
      ["assistant", "completed"],
    ]);
  });

  it("tells the coach what the log actually holds", async () => {
    await seedCompletedSession(ownerId, exerciseId, daysBefore(3, NOW));
    const threadId = await openThread();
    const { json } = await send(threadId, "What did I lift last time?");

    expect((json["message"] as { text: string }).text).toContain(
      "1 completed workouts",
    );
  });

  it("replays the saved reply for the same request id and refuses a changed body", async () => {
    const threadId = await openThread();
    const first = await send(threadId, "Same question");
    const again = await send(threadId, "Same question", first.requestId);
    const changed = await send(threadId, "Different question", first.requestId);

    expect(again.response.status).toBe(200);
    expect(again.json["replayed"]).toBe(true);
    expect((again.json["message"] as { id: string }).id).toBe(
      (first.json["message"] as { id: string }).id,
    );
    expect(changed.response.status).toBe(409);

    const runs = await db.select().from(aiRuns).where(eq(aiRuns.userId, ownerId));
    expect(runs).toHaveLength(1);
  });

  it("is honest when this deployment has no model", async () => {
    // ENABLE_AI is false for the whole integration project (tests/integration/
    // setup.ts), so with the test binding dropped there is no gateway.
    resetAiGateway();
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Hello?");

    expect(response.status).toBe(503);
    expect(json).toMatchObject({
      error: { code: "unavailable", details: { reason: "ai_disabled" } },
    });
    const rows = await db
      .select()
      .from(coachMessages)
      .where(eq(coachMessages.threadId, threadId));
    expect(rows).toHaveLength(0);
  });

  it("rejects another account's thread", async () => {
    const [foreign] = await db
      .insert(coachThreads)
      .values({ userId: otherId })
      .returning();
    const { response } = await send(foreign!.id, "Show me their plan");

    expect(response.status).toBe(404);
  });
});

describe("what the coach is shown", () => {
  /** Captures the input the gateway is handed, and still answers the turn. */
  function captureInput(): { seen: () => CoachReplyInput } {
    let captured: CoachReplyInput | null = null;
    const fake = new FakeGateway({ runs: aiRunWriter });
    setAiGatewayForTests({
      ...fake,
      coachReply: (input, options) => {
        captured = input;
        return fake.coachReply(input, options);
      },
    } as AiGateway);
    return {
      seen: () => {
        if (captured === null) throw new Error("the gateway was never called");
        return captured;
      },
    };
  }

  it("carries the server's reason a future target cannot go up yet", async () => {
    // A future training day with work on it, and no completed set anywhere.
    const [future] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, 3)));
    await db.insert(plannedExercises).values({
      workoutDayId: future!.id,
      exerciseId,
      position: 0,
      sets: 3,
      repMin: 5,
      repMax: 8,
      targetLoadKg: "60.00",
      restSeconds: 150,
    });
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "Can I add weight on Thursday?");

    const input = capture.seen();
    const limit = input.editLimits.find((row) => row.dayOffset === 3);
    // The engine has no evidence to raise anything, and says so itself rather
    // than leaving the coach to explain an empty option list.
    expect(limit?.reason).toMatch(/No completed working set/);
    expect(limit?.exerciseName).toBe("Coach squat fixture");
    expect(JSON.stringify(buildCoachMessages(input))).toContain(
      "Why some exercises have no target option",
    );

    // Keeping the plan as it stands is still an option the user can pick; only
    // the numeric increase is missing.
    const targets = input.offers.filter((offer) => offer.kind === "target_option");
    expect(targets.map((offer) => offer.mode)).toEqual(["keep"]);
  });

  it("is the allowlisted context and nothing else", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?");

    const input = capture.seen();
    // What actually leaves the process: the prompt, not the envelope the run row needs.
    const prompt = JSON.stringify(buildCoachMessages(input));
    expect(prompt).not.toContain(PRIVATE_TIMEZONE);
    expect(prompt).not.toContain("Coach conversation owner");
    expect(prompt).not.toContain(OTHER_EXERCISE_NAME);
    expect(prompt).not.toContain(ownerId);
    expect(prompt).toContain("Coach squat fixture");
    expect(Object.keys(input.context).sort()).toEqual(
      [
        "checkin",
        "cycle",
        "equipmentSlugs",
        "history",
        "profile",
        "today",
        "unit",
      ].sort(),
    );
    // Nothing was recorded this morning, so there is nothing to tell the coach
    // about how the user feels — and the prompt leaves the line out entirely.
    expect(input.context.checkin).toBeNull();
    expect(prompt).not.toContain("Today's check-in");
    expect(input.context.today).toBe(TODAY); // the owner's local date, not the server's
    expect(input.context.cycle?.id).toBe(cycleId);
    expect(input.context.history).toEqual([
      expect.objectContaining({
        exerciseId,
        completedSessions: 0,
        lastWorkingSets: [],
      }),
    ]);
    expect(input.offers.map((offer) => offer.kind)).toEqual([
      "rest_today",
      "reset_plan",
    ]);
  });

  /**
   * What the coach is told about how the user feels today.
   *
   * The four numbers are a deliberate widening of the input allowlist
   * (docs/AI_SAFETY.md "Privacy"): a coach that cannot see the user slept badly
   * is advising somebody else. The note beside them is not, and the assertion
   * that it is absent from the whole gateway input is the guard on that — the
   * context selects named columns, so a later edit that spreads the row fails
   * here rather than in production.
   */
  describe("today's check-in in the context", () => {
    const NOTE = "Tweaked my lower back moving a sofa on Sunday";

    it("carries the ratings and the weigh-in, and no part of the note", async () => {
      await db.insert(dailyCheckins).values({
        userId: ownerId,
        date: TODAY,
        energy: 2,
        soreness: 4,
        sleepQuality: 2,
        notes: NOTE,
      });
      await db
        .insert(bodyweightEntries)
        .values({ userId: ownerId, measuredOn: TODAY, weightKg: "78.50" });

      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "Should I train today?");

      const input = capture.seen();
      expect(input.context.checkin).toEqual({
        energy: 2,
        soreness: 4,
        sleepQuality: 2,
        // A numeric column arrives as a string; the context turns it into a
        // number so the prompt does not quote a weight back in quotes.
        bodyweightKg: 78.5,
      });

      const messages = buildCoachMessages(input);
      const asked = messages.find((entry) => entry.role === "user")?.content;
      if (typeof asked !== "string") throw new Error("the prompt has no user message");

      expect(asked).toContain("Today's check-in, as the user recorded it");
      expect(asked).toContain('"soreness":4');
      expect(asked).not.toContain(NOTE);
      // Belt and braces: nothing anywhere in the input the gateway receives,
      // prompt or envelope.
      expect(JSON.stringify(messages)).not.toContain("sofa");
      expect(JSON.stringify(input)).not.toContain("sofa");
    });

    it("reports a weigh-in with no check-in behind it as exactly that", async () => {
      await db
        .insert(bodyweightEntries)
        .values({ userId: ownerId, measuredOn: TODAY, weightKg: "81.20" });

      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?");

      // Weighed but not asked: three unanswered questions, not three zeroes.
      expect(capture.seen().context.checkin).toEqual({
        energy: null,
        soreness: null,
        sleepQuality: null,
        bodyweightKg: 81.2,
      });
    });

    it("treats a note-only check-in as no check-in, so the prompt spends nothing on it", async () => {
      await db.insert(dailyCheckins).values({
        userId: ownerId,
        date: TODAY,
        notes: NOTE,
      });

      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?");

      const input = capture.seen();
      expect(input.context.checkin).toBeNull();

      const asked = buildCoachMessages(input).find(
        (entry) => entry.role === "user",
      )?.content;
      if (typeof asked !== "string") throw new Error("the prompt has no user message");
      // An empty block behind a sentence of scale instructions is worse than
      // silence, and the note itself never had a path here either way.
      expect(asked).not.toContain("Today's check-in");
      expect(JSON.stringify(input)).not.toContain("sofa");
    });

    it("ignores what another user recorded today", async () => {
      await db.insert(dailyCheckins).values({
        userId: otherId,
        date: TODAY,
        energy: 5,
        soreness: 1,
        sleepQuality: 5,
        notes: NOTE,
      });

      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?");

      expect(capture.seen().context.checkin).toBeNull();
    });
  });
});

describe("proposals", () => {
  it("records an offered rest day as intent the apply path decides on", async () => {
    // Today is day 1 of the plan, a workout day with rest days ahead.
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Can I rest today?");

    expect(response.status).toBe(200);
    const proposal = json["proposal"] as Record<string, unknown>;
    expect(proposal).toMatchObject({ kind: "skip", cycleId });
    expect((proposal["preview"] as { kind: string }).kind).toBe("skip");

    const [recorded] = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.id, proposal["proposalId"] as string));
    expect(recorded).toMatchObject({
      userId: ownerId,
      kind: "skip",
      status: "pending",
    });
    expect((json["message"] as { proposalId: string }).proposalId).toBe(recorded!.id);

    // Nothing moved yet.
    const [cycle] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle!.revision).toBe(0);

    // Approval goes through the same service the manual control uses.
    const applied = await applyPlanChange(
      ownerId,
      cycleId,
      {
        requestId: recorded!.requestId,
        expectedRevision: recorded!.baseRevision,
        contextHash: recorded!.contextHash,
        acknowledgeAvailabilityException: true,
      },
      NOW,
    );
    expect(applied.ok).toBe(true);
    const [after] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(after!.revision).toBe(1);
  });

  it("fails the turn when the model proposes an action nobody offered", async () => {
    bindFake("forged_action");
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Do whatever you like");

    expect(response.status).toBe(503);
    expect(json).toMatchObject({ error: { details: { reason: "failed" } } });
    const stored = await readThread(threadId);
    expect(stored.messages.map((row) => row.status)).toEqual(["completed", "failed"]);
    const requests = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.userId, ownerId));
    expect(requests).toHaveLength(0);
  });

  it("names a frequency change as unsupported instead of changing anything", async () => {
    const threadId = await openThread();
    const { json } = await send(threadId, "Make it four days a week");

    expect(json["proposal"]).toBeNull();
    expect((json["message"] as { text: string }).text).toMatch(/frequency/);
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, ownerId));
    expect(profile!.workoutsPerWeek).toBeNull();
  });
});

describe("failure and cancellation", () => {
  it("closes a timed-out turn as timeout, with the run recorded", async () => {
    bindFake("timeout");
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Slow question");

    expect(response.status).toBe(503);
    expect(json).toMatchObject({ error: { details: { reason: "timeout" } } });
    const stored = await readThread(threadId);
    expect(stored.messages[1]?.status).toBe("timeout");
  });

  it("closes a schema failure as failed and lets a new request id retry", async () => {
    bindFake("zod");
    const threadId = await openThread();
    const failed = await send(threadId, "Question");
    expect(failed.response.status).toBe(503);

    bindFake();
    const retried = await send(threadId, "Question");
    expect(retried.response.status).toBe(200);
    const stored = await readThread(threadId);
    expect(stored.messages.map((row) => row.status)).toEqual([
      "completed",
      "failed",
      "completed",
      "completed",
    ]);
  });

  it("refuses a second turn while one is pending", async () => {
    const release = blockingGateway();
    const threadId = await openThread();
    const first = send(threadId, "First");
    await waitForPending(threadId);
    const second = await send(threadId, "Second");

    expect(second.response.status).toBe(409);
    release();
    await first;
  });

  it("cancellation wins: the answer that arrives afterwards is discarded", async () => {
    const release = blockingGateway();
    const threadId = await openThread();
    const inFlight = send(threadId, "Can I rest today?");
    const pending = await waitForPending(threadId);

    const cancelled = await cancel.POST(
      post(`/api/coach/threads/${threadId}/messages/${pending.id}/cancel`, {}),
      { params: Promise.resolve({ threadId, messageId: pending.id }) },
    );
    expect(cancelled.status).toBe(200);
    release();

    const { response, json } = await inFlight;
    expect(response.status).toBe(409);
    expect(json).toMatchObject({ error: { details: { reason: "cancelled" } } });
    const stored = await readThread(threadId);
    expect(stored.messages[1]).toMatchObject({
      status: "cancelled",
      text: "",
      proposalId: null,
    });
    const requests = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.userId, ownerId));
    expect(requests).toHaveLength(0);

    const again = await cancel.POST(
      post(`/api/coach/threads/${threadId}/messages/${pending.id}/cancel`, {}),
      { params: Promise.resolve({ threadId, messageId: pending.id }) },
    );
    expect(again.status).toBe(409);
  });

  it("deletion withdraws the proposal the conversation left open", async () => {
    const threadId = await openThread();
    const { json } = await send(threadId, "Can I rest today?");
    const proposal = json["proposal"] as Record<string, unknown>;
    const proposalId = proposal["proposalId"] as string;

    const deleted = await thread.DELETE(
      new Request(`http://localhost/api/coach/threads/${threadId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ threadId }) },
    );
    expect(deleted.status).toBe(204);

    // The proposal is a row of its own, so deleting the thread does not remove
    // it. It must be closed, or a screen still holding the approval could apply
    // what the deleted conversation suggested.
    const [recorded] = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.id, proposalId));
    expect(recorded).toMatchObject({ status: "cancelled" });

    const applied = await applyPlanChange(
      ownerId,
      cycleId,
      {
        requestId: recorded!.requestId,
        expectedRevision: recorded!.baseRevision,
        contextHash: recorded!.contextHash,
        acknowledgeAvailabilityException: true,
      },
      NOW,
    );
    expect(applied).toMatchObject({ ok: false, reason: "not_pending" });
    const [cycle] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle!.revision).toBe(0);
  });

  it("deletion wins: a reply cannot recreate a deleted thread", async () => {
    const release = blockingGateway();
    const threadId = await openThread();
    const inFlight = send(threadId, "Question");
    await waitForPending(threadId);

    const deleted = await thread.DELETE(
      new Request(`http://localhost/api/coach/threads/${threadId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ threadId }) },
    );
    expect(deleted.status).toBe(204);
    release();

    const { response } = await inFlight;
    expect(response.status).toBe(409);
    const rows = await db
      .select()
      .from(coachMessages)
      .where(
        and(eq(coachMessages.userId, ownerId), eq(coachMessages.threadId, threadId)),
      );
    expect(rows).toHaveLength(0);
  });
});

/** A gateway that answers only when released, or when its signal is aborted. */
function blockingGateway(): () => void {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fake = new FakeGateway({ runs: aiRunWriter });
  setAiGatewayForTests({
    ...fake,
    coachReply: async (input, options) => {
      await Promise.race([
        gate,
        new Promise<void>((resolve) =>
          options?.signal?.addEventListener("abort", () => resolve()),
        ),
      ]);
      return fake.coachReply(input, options);
    },
  } as AiGateway);
  return () => release();
}

async function waitForPending(threadId: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const stored = await readThread(threadId);
    const pending = stored.messages.find((row) => row.status === "pending");
    if (pending) return pending;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("no pending reply appeared");
}
