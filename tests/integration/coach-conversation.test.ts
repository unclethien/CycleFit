import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import type * as CoachRepository from "@/server/repositories/coach";

import { db, pool } from "@/server/db/client";
import {
  aiRuns,
  bodyweightEntries,
  coachMessages,
  coachThreads,
  dailyCheckins,
  equipment,
  exerciseEquipment,
  exerciseLogs,
  exerciseMovementPatterns,
  exercises,
  movementPatterns,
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
import { COACH_OFF_TOPIC_REPLY } from "@/lib/coach/contracts";
import { planChangeRequestSchema } from "@/lib/cycles/plan-controls";
import { FakeGateway, type FakeGatewayFault } from "@/server/ai/gateway/fake-gateway";
import type { CoachProposal, CoachReply } from "@/server/ai/gateway/types";
import { buildCoachMessages } from "@/server/ai/prompts/coach-v1";
import { env } from "@/server/env";
import { apiError } from "@/server/http/request";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { assembleCoachContext } from "@/server/services/coach-context";
import { applyPlanChange } from "@/server/services/plan-controls";
import { addDays, daysBefore, localDateIn, weekdayOf } from "../fixtures/local-dates";
import { seedSessionWithSets } from "../fixtures/session-with-sets";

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

/** Makes the next turn fail while it is being stored, as a dropped connection would. */
const storing = vi.hoisted(() => ({ failNext: false }));
vi.mock("@/server/repositories/coach", async (importOriginal) => {
  const original = await importOriginal<typeof CoachRepository>();
  return {
    ...original,
    completeCoachTurn: (async (
      ...args: Parameters<typeof original.completeCoachTurn>
    ) => {
      if (storing.failNext) {
        storing.failNext = false;
        throw new Error("connection terminated");
      }
      return original.completeCoachTurn(...args);
    }) as typeof original.completeCoachTurn,
  };
});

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

/**
 * The fake model, but answering with the proposal this test names.
 *
 * The fake coach only knows the proposals its message patterns can ask for; a
 * reschedule is a list of dates a message cannot spell, and the cases worth
 * testing are the ones a model gets wrong — a partial list, a past date, a day
 * that was trained — which the fake would never produce on its own. Everything
 * else about the turn is the real path.
 */
function answerWithProposal(
  proposal: CoachProposal,
  reason = "Putting the days in the order you asked.",
): void {
  const fake = new FakeGateway({ runs: aiRunWriter });
  setAiGatewayForTests({
    ...fake,
    coachReply: async (input, options) => {
      const result = await fake.coachReply(input, options);
      return result.outcome === "ok"
        ? { ...result, data: { ...result.data, proposal, proposalReason: reason } }
        : result;
    },
  } as AiGateway);
}

/** Both proposal kinds a current build can display. */
const CURRENT_BUILD = ["swap_days", "reschedule_days"];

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

/**
 * A turn from the current app, which says what it can display.
 *
 * `capabilities` is how a build tells the server which proposal kinds it can
 * parse. The shipped client sends every kind it knows; `sendLegacy` below is
 * the same request from a build that predates the field.
 */
async function send(
  threadId: string,
  text: string,
  requestId = uuidv7(),
  capabilities: string[] | null = ["swap_days"],
) {
  const response = await messages.POST(
    post(`/api/coach/threads/${threadId}/messages`, {
      requestId,
      text,
      ...(capabilities === null ? {} : { capabilities }),
    }),
    { params: Promise.resolve({ threadId }) },
  );
  return {
    response,
    requestId,
    json: (await response.json()) as Record<string, unknown>,
  };
}

/** The same turn from a PWA installed before swap existed: no capabilities key. */
async function sendLegacy(threadId: string, text: string, requestId = uuidv7()) {
  return send(threadId, text, requestId, null);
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

  describe("at the per-person message limit", () => {
    // The limit is read from the parsed environment on every call, so a test
    // can lower it and put it back without re-importing anything.
    let hourly: number;

    beforeEach(() => {
      hourly = env.AI_USER_HOURLY_LIMIT;
      env.AI_USER_HOURLY_LIMIT = 1;
    });

    afterEach(() => {
      env.AI_USER_HOURLY_LIMIT = hourly;
    });

    it("answers a retried send from the saved reply instead of refusing it", async () => {
      const threadId = await openThread();
      const first = await send(threadId, "Same question");
      expect(first.response.status).toBe(200);

      // A new question is refused: the one allowed message is spent.
      const another = await send(threadId, "A different question");
      expect(another.response.status).toBe(429);

      // The retry of the send that succeeded is served, and spends nothing.
      const again = await send(threadId, "Same question", first.requestId);
      expect(again.response.status).toBe(200);
      expect(again.json["replayed"]).toBe(true);
      expect((again.json["message"] as { id: string }).id).toBe(
        (first.json["message"] as { id: string }).id,
      );

      const runs = await db.select().from(aiRuns).where(eq(aiRuns.userId, ownerId));
      expect(runs).toHaveLength(1);
    });

    it("does not spend the limit on a replay", async () => {
      env.AI_USER_HOURLY_LIMIT = 2;
      const threadId = await openThread();
      const first = await send(threadId, "Same question");
      for (let retry = 0; retry < 5; retry += 1) {
        const again = await send(threadId, "Same question", first.requestId);
        expect(again.json["replayed"]).toBe(true);
      }

      // One message spent so far, so exactly one more is allowed.
      expect((await send(threadId, "Second question")).response.status).toBe(200);
      expect((await send(threadId, "Third question")).response.status).toBe(429);
    });

    it("still refuses a new request id once the limit is spent", async () => {
      const threadId = await openThread();
      await send(threadId, "First question");

      const refused = await send(threadId, "Second question");

      expect(refused.response.status).toBe(429);
      expect(Number(refused.response.headers.get("retry-after"))).toBeGreaterThan(0);
    });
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
      "swap_days",
    ]);

    // The swap capability is the dates a pair may be drawn from, not the pairs:
    // the server checks the pair the model names against this same list.
    const swap = input.offers.find((offer) => offer.kind === "swap_days");
    if (swap?.kind !== "swap_days") throw new Error("no swap offer");
    expect(swap.available).toBe(true);
    expect(swap.eligibleDates.map((entry) => entry.date)).toEqual(
      Array.from({ length: 14 }, (_unused, offset) => addDays(START, offset)),
    );
    expect(swap.trainedDates).toEqual([]);
  });

  it("lists a day discarded empty as open and a day with a logged set as trained", async () => {
    const days = await db
      .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId));
    const dayAt = (offset: number) => days.find((day) => day.dayOffset === offset)!.id;
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayAt(7),
      exerciseId,
      status: "abandoned",
      completedSets: 0,
    });
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: dayAt(8),
      exerciseId,
      status: "abandoned",
      completedSets: 1,
    });

    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "Can I swap some days?");

    const input = capture.seen();
    expect(
      input.context.cycle?.days
        .filter((day) => day.trained)
        .map((day) => day.dayOffset),
    ).toEqual([8]);
    const swap = input.offers.find((offer) => offer.kind === "swap_days");
    if (swap?.kind !== "swap_days") throw new Error("no swap offer");
    expect(swap.trainedDates).toEqual([addDays(START, 8)]);
    expect(swap.eligibleDates.map((entry) => entry.date)).toContain(addDays(START, 7));
  });

  it("dates the last session in the owner's time zone, not UTC", async () => {
    await db
      .update(userProfiles)
      .set({ timezone: "America/Chicago" })
      .where(eq(userProfiles.userId, ownerId));
    // Tuesday 2026-10-13 at 19:00 in Chicago is already Wednesday in UTC.
    await seedCompletedSession(ownerId, exerciseId, new Date("2026-10-14T00:00:20Z"));

    const { context } = await assembleCoachContext(
      ownerId,
      cycleId,
      new Date("2026-10-14T12:00:00Z"),
    );

    expect(context.history).toEqual([
      expect.objectContaining({ exerciseId, lastPerformedOn: "2026-10-13" }),
    ]);
  });

  it("shows today and the days left, not the days that are over", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is left this cycle?");

    const input = capture.seen();
    // Today is day 1 (the plan began yesterday), so day 0 is for the history.
    expect(input.context.cycle?.days.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: 13 }, (_unused, index) => index + 1),
    );
    const prompt = buildCoachMessages(input)
      .map((message) => message.content)
      .join("\n");
    const plan = prompt.slice(
      prompt.indexOf('label="plan"'),
      prompt.indexOf('label="history"'),
    );
    expect(plan).not.toContain(`"date":"${START}"`);
    expect(plan).toContain(`"date":"${TODAY}"`);
  });

  it("offers edits for the next seven days and no further", async () => {
    const days = await db
      .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId));
    // Day 3 is inside the week; days 8 and 10 are past it. Each has a log to
    // progress from, so a row left out of the offers is left out by the window.
    await seedCompletedSession(ownerId, exerciseId, daysBefore(3, NOW));
    await db.insert(plannedExercises).values(
      [3, 8, 10].map((dayOffset) => ({
        workoutDayId: days.find((day) => day.dayOffset === dayOffset)!.id,
        exerciseId,
        position: 0,
        sets: 3,
        repMin: 5,
        repMax: 8,
        targetLoadKg: "60.00",
        restSeconds: 150,
      })),
    );
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "Can I add weight anywhere?");

    const input = capture.seen();
    const offeredDays = new Set(
      input.offers.flatMap((offer) => ("dayOffset" in offer ? [offer.dayOffset] : [])),
    );
    // Today is day 1, so the window is days 1 to 7.
    expect([...offeredDays].sort()).toEqual([3]);
    // Today's row says why it cannot be edited and day 3's says why it has no
    // raise; days 8 and 10 have a reason too, and it is left out with their offers.
    expect(input.editLimits.map((limit) => limit.dayOffset).sort()).toEqual([1, 3]);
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

/**
 * The plan that was refused outright: a second cycle on its first day, written
 * the way a personal trainer writes one — twelve training days of seven lifts
 * and a cardio row, with a full look-back behind every exercise and a pool of
 * same-pattern alternatives to offer for each. Day 0 is the worst moment,
 * because nothing has passed that the plan could leave out.
 */
describe("a second cycle on its first day", () => {
  const TRAINING_OFFSETS = [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12];
  const LIFT_TEMPLATES = [
    ["Squat", "Hinge", "Lunge", "Press", "Pull", "Curl", "Calf"],
    ["Bench", "Row", "Overhead", "Fly", "Raise", "Extension", "Crunch"],
    ["Pulldown", "Incline", "Face pull", "Hammer", "Shrug", "Dip", "Plank"],
  ] as const;
  const CARDIO = ["Easy bike", "Incline walk"] as const;
  const PATTERNS = 4;

  let patternIds: string[];

  async function seedPersonalTrainerCycle(): Promise<void> {
    // The first plan is behind the user; this is the one just started.
    await db
      .update(trainingCycles)
      .set({ status: "archived" })
      .where(eq(trainingCycles.id, cycleId));

    patternIds = Array.from({ length: PATTERNS + 1 }, () => uuidv7());
    await db.insert(movementPatterns).values(
      patternIds.map((id) => ({
        id,
        slug: `trainer-pattern-${id}`,
        name: `Trainer pattern ${id}`,
      })),
    );

    const names: string[] = [...LIFT_TEMPLATES.flat(), ...CARDIO];
    const catalog = names.map((name, index) => ({
      id: uuidv7(),
      name,
      cardio: index >= LIFT_TEMPLATES.flat().length,
      pattern:
        patternIds[
          index >= LIFT_TEMPLATES.flat().length ? PATTERNS : index % PATTERNS
        ]!,
    }));
    await db.insert(exercises).values(
      catalog.map((entry) => ({
        id: entry.id,
        slug: `trainer-${entry.id}`,
        name: `Trainer ${entry.name}`,
        modality: entry.cardio ? ("cardio" as const) : ("strength" as const),
        difficulty: "beginner" as const,
        createdBy: ownerId,
      })),
    );
    await db.insert(exerciseMovementPatterns).values(
      catalog.map((entry) => ({
        exerciseId: entry.id,
        movementPatternId: entry.pattern,
        rank: 1,
      })),
    );
    await db.insert(exerciseEquipment).values(
      catalog.map((entry) => ({
        exerciseId: entry.id,
        equipmentId,
        role: "primary" as const,
      })),
    );

    const [cycle] = await db
      .insert(trainingCycles)
      .values({
        userId: ownerId,
        startsOn: TODAY,
        endsOn: addDays(TODAY, 13),
        status: "active",
        goal: "Build strength",
        source: "ai",
      })
      .returning({ id: trainingCycles.id });
    const dayRows = await db
      .insert(workoutDays)
      .values(
        Array.from({ length: 14 }, (_unused, dayOffset) => ({
          cycleId: cycle!.id,
          dayOffset,
          name: `Day ${String(dayOffset)}`,
          isRest: !TRAINING_OFFSETS.includes(dayOffset),
        })),
      )
      .returning({ id: workoutDays.id, dayOffset: workoutDays.dayOffset });
    const byName = new Map(catalog.map((entry) => [entry.name, entry]));
    await db.insert(plannedExercises).values(
      TRAINING_OFFSETS.flatMap((dayOffset) => {
        const template = dayOffset % 3;
        const rows: string[] = [
          ...LIFT_TEMPLATES[template]!,
          ...LIFT_TEMPLATES[(template + 1) % 3]!,
        ].slice(0, 7);
        rows.push(CARDIO[dayOffset % 2]!);
        return rows.map((name, position) => ({
          workoutDayId: dayRows.find((day) => day.dayOffset === dayOffset)!.id,
          exerciseId: byName.get(name)!.id,
          position,
          progressionStrategy: "double_progression" as const,
          sets: position === 7 ? 1 : 3,
          repMin: position === 7 ? null : 8,
          repMax: position === 7 ? null : 12,
          targetLoadKg: position === 7 ? null : "60.00",
          targetDurationSeconds: position === 7 ? 1800 : null,
          restSeconds: position === 7 ? null : 120,
          note:
            position === 7 ? "Stay at a pace where you can hold a conversation." : null,
        }));
      }),
    );

    // Eight finished sessions, each holding every exercise, so each has the
    // full look-back the engine reads.
    for (let index = 0; index < 8; index += 1) {
      const startedAt = daysBefore(30 - index * 3, NOW);
      const [session] = await db
        .insert(workoutSessions)
        .values({
          userId: ownerId,
          status: "completed",
          startedAt,
          completedAt: startedAt,
          timezone: "UTC",
        })
        .returning({ id: workoutSessions.id });
      const logs = catalog.map((entry, position) => ({
        id: uuidv7(),
        sessionId: session!.id,
        exerciseId: entry.id,
        position,
        exerciseNameSnapshot: `Trainer ${entry.name}`,
        exerciseSlugSnapshot: `trainer-${entry.id}`,
        exerciseModalitySnapshot: entry.cardio
          ? ("cardio" as const)
          : ("strength" as const),
        exerciseLateralitySnapshot: "bilateral" as const,
        cardio: entry.cardio,
      }));
      await db.insert(exerciseLogs).values(logs.map(({ cardio: _c, ...log }) => log));
      await db.insert(setLogs).values(
        logs.flatMap((log) =>
          Array.from({ length: log.cardio ? 1 : 4 }, (_unused, setIndex) => ({
            id: uuidv7(),
            exerciseLogId: log.id,
            setNumber: setIndex + 1,
            completed: true,
            isWarmup: false,
            loadKg: log.cardio ? null : String(60 + index),
            reps: log.cardio ? null : 8,
            durationSeconds: log.cardio ? 1800 : null,
            completedAt: startedAt,
          })),
        ),
      );
    }
  }

  afterEach(async () => {
    // The plan's rows hold the catalog rows, so the accounts go first.
    await db.delete(users).where(inArray(users.id, [ownerId, otherId]));
    await db.delete(exercises).where(eq(exercises.createdBy, ownerId));
    if (patternIds)
      await db.delete(movementPatterns).where(inArray(movementPatterns.id, patternIds));
  });

  it("answers, where a plan this size was refused before the model was asked", async () => {
    await seedPersonalTrainerCycle();
    const capture = captureInput();
    const threadId = await openThread();
    // Two earlier exchanges, each a few sentences, as a real conversation has.
    const talk = "I want to know how this week should feel, and what to keep easy. ";
    for (const text of [talk.repeat(3), `${talk.repeat(2)}Is that right?`]) {
      const earlier = await send(threadId, text);
      expect(earlier.response.status).toBe(200);
    }
    const { response, json } = await send(threadId, "How does the first week look?");

    expect(response.status).toBe(200);
    expect((json["message"] as { status: string }).status).toBe("completed");

    // The plan this stands for is as dense as the refusal needed: ninety-six
    // rows, a look-back behind each exercise, and alternatives on offer.
    const input = capture.seen();
    expect(input.context.cycle?.days).toHaveLength(14);
    expect(
      input.context.cycle?.days.reduce((rows, day) => rows + day.exercises.length, 0),
    ).toBe(96);
    expect(input.context.history).toHaveLength(23);
    expect(input.context.history.every((entry) => entry.completedSessions === 8)).toBe(
      true,
    );
    expect(input.offers.some((offer) => offer.kind === "substitute")).toBe(true);
    expect(
      input.offers.some(
        (offer) => offer.kind === "target_option" && offer.mode === "prescribed",
      ),
    ).toBe(true);
    // And nothing was dropped to make it fit: all four earlier turns are there.
    expect(input.history).toHaveLength(4);
    expect(input.historyTrimmed).toBe(false);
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

  it("records an offered swap as intent, previewed against the live plan", async () => {
    // Today is day 1 and day 8 is the same weekday a week later, so the pair
    // is two workouts the profile trains on.
    const first = addDays(START, 1);
    const second = addDays(START, 8);
    const threadId = await openThread();
    const { response, json } = await send(threadId, `Swap ${first} and ${second}`);

    expect(response.status).toBe(200);
    const proposal = json["proposal"] as Record<string, unknown>;
    expect(proposal).toMatchObject({ kind: "swap", cycleId });
    // The preview is of this pair, computed when the pair was named.
    expect(proposal["preview"]).toMatchObject({
      kind: "swap",
      dates: [first, second],
    });

    const [recorded] = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.id, proposal["proposalId"] as string));
    expect(recorded).toMatchObject({
      userId: ownerId,
      kind: "swap",
      status: "pending",
    });
    // The pair travels with the intent, so approval exchanges what was proposed.
    expect(recorded!.payload).toMatchObject({
      kind: "swap",
      requestedDates: [first, second],
    });

    // Nothing moved: a proposal is intent the user decides on.
    const before = await db
      .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(workoutDays.dayOffset);
    const [cycle] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    expect(cycle!.revision).toBe(0);

    // Approval is the manual control's own service, on the same recorded row.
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
    const after = await db
      .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(workoutDays.dayOffset);
    // Exactly the two named dates exchanged; the other twelve did not move.
    expect(after[1]!.id).toBe(before[8]!.id);
    expect(after[8]!.id).toBe(before[1]!.id);
    expect(
      after.filter((day) => ![1, 8].includes(day.dayOffset)).map((day) => day.id),
    ).toEqual(
      before.filter((day) => ![1, 8].includes(day.dayOffset)).map((day) => day.id),
    );
  });

  it("withdraws the proposal of a turn that fails after recording it", async () => {
    const threadId = await openThread();
    storing.failNext = true;

    await expect(send(threadId, "Can I rest today?")).rejects.toThrow(
      "connection terminated",
    );

    const requests = await db
      .select({ status: planChangeRequests.status })
      .from(planChangeRequests)
      .where(eq(planChangeRequests.userId, ownerId));
    expect(requests).toEqual([{ status: "cancelled" }]);
    const stored = await readThread(threadId);
    expect(stored.messages.some((row) => row.proposalId !== null)).toBe(false);
  });

  it("says so when the plan moved while the coach was answering and the proposal was dropped", async () => {
    const fake = new FakeGateway({ runs: aiRunWriter });
    setAiGatewayForTests({
      ...fake,
      coachReply: async (input, options) => {
        const result = await fake.coachReply(input, options);
        // Another device edits the plan while the model is still answering.
        await db
          .update(trainingCycles)
          .set({ revision: sql`${trainingCycles.revision} + 1` })
          .where(eq(trainingCycles.id, cycleId));
        return result;
      },
    } as AiGateway);
    const threadId = await openThread();

    const { response, json } = await send(threadId, "Can I rest today?");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect((json["message"] as { text: string }).text).toContain(
      "The plan changed while I was answering",
    );
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toHaveLength(0);
  });

  it("fails the turn when the model names a date the turn never offered", async () => {
    // A date outside the plan's fourteen. The offer check refuses it before any
    // preview runs, so nothing is recorded and the turn is failed.
    const outside = addDays(START, 30);
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      `Swap ${addDays(START, 1)} and ${outside}`,
    );

    expect(response.status).toBe(503);
    expect(json).toMatchObject({ error: { details: { reason: "failed" } } });
    const stored = await readThread(threadId);
    expect(stored.messages.map((row) => row.status)).toEqual(["completed", "failed"]);
    expect(
      await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId)),
    ).toHaveLength(0);
  });

  /**
   * A PWA installed before swap existed, still open across a deployment.
   *
   * Its `coachProposalSchema` knows skip, reset and edit and rejects the whole
   * response on anything else, so a swap proposal returned to it is not a
   * suggestion it cannot show — it is a failed send. The server therefore never
   * offers the model a swap on that turn, and never returns one on any path.
   */
  describe("a client that cannot display a swap", () => {
    /** The previous build's parser: the kinds it shipped with, and no others. */
    const legacyProposalSchema = z
      .object({
        proposalId: z.uuid(),
        requestId: z.uuid(),
        kind: z.enum(["skip", "reset", "edit"]),
        cycleId: z.uuid(),
        expectedRevision: z.int().min(0),
        contextHash: z.string().regex(/^[a-f0-9]{64}$/),
        reason: z.string().nullable(),
        preview: z.unknown().nullable(),
      })
      .nullable();

    const legacySendSchema = z.object({
      replayed: z.boolean(),
      message: z.object({
        id: z.uuid(),
        threadId: z.uuid(),
        requestId: z.uuid(),
        role: z.enum(["user", "assistant"]),
        text: z.string(),
        status: z.enum(["pending", "completed", "failed", "cancelled", "timeout"]),
        deadlineAt: z.iso.datetime({ offset: true }).nullable(),
        aiRunId: z.uuid().nullable(),
        proposalId: z.uuid().nullable(),
        createdAt: z.iso.datetime({ offset: true }),
        completedAt: z.iso.datetime({ offset: true }).nullable(),
      }),
      proposal: legacyProposalSchema,
    });

    it("is never shown the swap capability, so the model cannot propose one", async () => {
      const capture = captureInput();
      const threadId = await openThread();
      await sendLegacy(threadId, "What is my plan?");

      // The whole capability is absent — not an unavailable offer, which the
      // model is told to explain, but nothing at all.
      expect(capture.seen().offers.map((offer) => offer.kind)).toEqual([
        "rest_today",
        "reset_plan",
      ]);
      const prompt = buildCoachMessages(capture.seen()).find(
        (entry) => entry.role === "user",
      )?.content;
      if (typeof prompt !== "string") throw new Error("no user message");
      expect(prompt).not.toContain("swap_days");
      expect(prompt).not.toContain("Propose kind swap_days");
    });

    it("gets a valid old-schema reply, and no swap, when it asks for one", async () => {
      const first = addDays(START, 1);
      const second = addDays(START, 8);
      const threadId = await openThread();
      const { response, json } = await sendLegacy(
        threadId,
        `Swap ${first} and ${second}`,
      );

      // The turn succeeds — the user asked a question and got an answer.
      expect(response.status).toBe(200);
      expect(json["proposal"]).toBeNull();
      // And the whole response still parses under the build that asked.
      expect(legacySendSchema.safeParse(json).success).toBe(true);

      // Nothing was recorded: no swap was offered, so none could be accepted.
      expect(
        await db
          .select()
          .from(planChangeRequests)
          .where(eq(planChangeRequests.userId, ownerId)),
      ).toHaveLength(0);
    });

    it("withholds a swap another client recorded when it replays the turn", async () => {
      const first = addDays(START, 1);
      const second = addDays(START, 8);
      const threadId = await openThread();
      // The current app records the swap.
      const original = await send(threadId, `Swap ${first} and ${second}`);
      const proposalId = (original.json["proposal"] as { proposalId: string })
        .proposalId;

      // The same request id from a build that cannot display it — an app
      // downgraded, or a second older device retrying the same send.
      const replay = await sendLegacy(
        threadId,
        `Swap ${first} and ${second}`,
        original.requestId,
      );

      expect(replay.response.status).toBe(200);
      expect(replay.json["replayed"]).toBe(true);
      expect(replay.json["proposal"]).toBeNull();
      expect(legacySendSchema.safeParse(replay.json).success).toBe(true);

      // Withheld, not withdrawn: the row stays pending and approvable from the
      // client that recorded it. A replay re-reads a decision; it cannot make one.
      const [recorded] = await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.id, proposalId));
      expect(recorded).toMatchObject({ kind: "swap", status: "pending" });
    });

    it("reads the thread history without reconstructing the swap proposal", async () => {
      const first = addDays(START, 1);
      const second = addDays(START, 8);
      const threadId = await openThread();
      await send(threadId, `Swap ${first} and ${second}`);

      // The history read carries the proposal's id and nothing of its kind or
      // shape, so an old client parses the same messages a new one does.
      const stored = await readThread(threadId);
      const assistant = stored.messages.find((row) => row.role === "assistant");
      expect(assistant?.proposalId).toEqual(expect.any(String));
      expect(assistant).not.toHaveProperty("proposal");
      expect(JSON.stringify(stored)).not.toContain("swap");
    });

    it("still offers a swap to the client that says it can display one", async () => {
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?");

      expect(capture.seen().offers.map((offer) => offer.kind)).toEqual([
        "rest_today",
        "reset_plan",
        "swap_days",
      ]);
    });

    it("validates the named pair itself, whatever the client claims it supports", async () => {
      // The capability is a compatibility signal, never a permission: claiming
      // it buys the chance to be offered a swap and nothing else.
      const outside = addDays(START, 30);
      const threadId = await openThread();
      const { response } = await send(
        threadId,
        `Swap ${addDays(START, 1)} and ${outside}`,
      );

      expect(response.status).toBe(503);
      expect(
        await db
          .select()
          .from(planChangeRequests)
          .where(eq(planChangeRequests.userId, ownerId)),
      ).toHaveLength(0);
    });
  });

  describe("a reschedule of the days still ahead", () => {
    const dateAt = (offset: number) => addDays(START, offset);
    const place = (to: number, from: number) => ({
      date: dateAt(to),
      from: dateAt(from),
    });
    /** Day 3 onto today, today's workout to the rest day after it, and that rest day to day 3. */
    const ROTATION = [place(1, 3), place(2, 1), place(3, 2)];

    async function dayRows() {
      return db
        .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, cycleId))
        .orderBy(workoutDays.dayOffset);
    }
    async function requests() {
      return db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId));
    }

    it("offers the dates from today on to a build that can display one", async () => {
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?", uuidv7(), CURRENT_BUILD);

      expect(capture.seen().offers.map((offer) => offer.kind)).toEqual([
        "rest_today",
        "reset_plan",
        "swap_days",
        "reschedule_days",
      ]);
      const offer = capture
        .seen()
        .offers.find((entry) => entry.kind === "reschedule_days");
      if (offer?.kind !== "reschedule_days") throw new Error("no reschedule offer");
      expect(offer.available).toBe(true);
      // Today is day 1: day 0 is behind it and is not on the list.
      expect(offer.eligibleDates.map((entry) => entry.date)).toEqual(
        Array.from({ length: 13 }, (_unused, index) => dateAt(index + 1)),
      );
      expect(offer.trainedDates).toEqual([]);
    });

    it("keeps a trained day off the list, and says which future days are trained", async () => {
      const rows = await dayRows();
      for (const offset of [0, 8])
        await seedSessionWithSets({
          userId: ownerId,
          cycleId,
          workoutDayId: rows[offset]!.id,
          exerciseId,
          status: "completed",
          completedSets: 1,
        });
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?", uuidv7(), CURRENT_BUILD);

      const offer = capture
        .seen()
        .offers.find((entry) => entry.kind === "reschedule_days");
      if (offer?.kind !== "reschedule_days") throw new Error("no reschedule offer");
      expect(offer.eligibleDates.map((entry) => entry.date)).not.toContain(dateAt(8));
      // Day 0 is trained too, but it is behind today and not part of this offer.
      expect(offer.trainedDates).toEqual([dateAt(8)]);
    });

    it("is never offered to a build that can show a swap but not this", async () => {
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?", uuidv7(), ["swap_days"]);

      expect(capture.seen().offers.map((offer) => offer.kind)).toEqual([
        "rest_today",
        "reset_plan",
        "swap_days",
      ]);
      const prompt = buildCoachMessages(capture.seen())
        .map((message) => message.content)
        .join("\n");
      // Rule 6 names the action conditionally; the proposal kind appears only
      // with the offer.
      expect(prompt).not.toContain("reschedule_days");
    });

    it("records the arrangement as intent, previewed against the live plan, and applies it on approval", async () => {
      answerWithProposal({ kind: "reschedule_days", assignments: ROTATION });
      const before = await dayRows();
      const threadId = await openThread();
      const { response, json } = await send(
        threadId,
        "Start with day 3 and shift the rest",
        uuidv7(),
        CURRENT_BUILD,
      );

      expect(response.status).toBe(200);
      const proposal = json["proposal"] as Record<string, unknown>;
      expect(proposal).toMatchObject({ kind: "reschedule", cycleId });
      expect(
        (
          proposal["preview"] as { moves: { workoutDayId: string; toDate: string }[] }
        ).moves.map((move) => [move.workoutDayId, move.toDate]),
      ).toEqual([
        [before[3]!.id, dateAt(1)],
        [before[1]!.id, dateAt(2)],
        [before[2]!.id, dateAt(3)],
      ]);

      const [recorded] = await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.id, proposal["proposalId"] as string));
      expect(recorded).toMatchObject({
        userId: ownerId,
        kind: "reschedule",
        status: "pending",
      });
      // The arrangement travels with the intent, so approval applies what was proposed.
      expect(recorded!.payload).toMatchObject({
        kind: "reschedule",
        assignments: ROTATION,
      });
      // Intent only: nothing has moved.
      expect(await dayRows()).toEqual(before);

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
      const after = await dayRows();
      expect(after[1]!.id).toBe(before[3]!.id);
      expect(after[2]!.id).toBe(before[1]!.id);
      expect(after[3]!.id).toBe(before[2]!.id);
      expect(
        after.filter((day) => ![1, 2, 3].includes(day.dayOffset)).map((day) => day.id),
      ).toEqual(
        before.filter((day) => ![1, 2, 3].includes(day.dayOffset)).map((day) => day.id),
      );
    });

    it("keeps the reply and records nothing when the list loses a day", async () => {
      // Day 3 to today, but nothing says where today's workout goes.
      answerWithProposal({
        kind: "reschedule_days",
        assignments: [place(1, 3), place(3, 2)],
      });
      const threadId = await openThread();
      const { response, json } = await send(
        threadId,
        "Start with day 3",
        uuidv7(),
        CURRENT_BUILD,
      );

      expect(response.status).toBe(200);
      expect(json["proposal"]).toBeNull();
      expect(await requests()).toHaveLength(0);
    });

    it("keeps the reply and drops the proposal when the model names a date behind today", async () => {
      answerWithProposal({
        kind: "reschedule_days",
        assignments: [place(0, 1), place(1, 0)],
      });
      const threadId = await openThread();
      const { response, json } = await send(
        threadId,
        "Move today to yesterday",
        uuidv7(),
        CURRENT_BUILD,
      );

      // The swap offer listed yesterday, so this is a refusal, not a forgery.
      expect(response.status).toBe(200);
      expect(json["proposal"]).toBeNull();
      expect(await requests()).toHaveLength(0);
      // The plan did not move, so the reply must not tell the user it did.
      const text = (json["message"] as { text: string }).text;
      expect(text).toContain("I could not draft that change.");
      expect(text).not.toContain("The plan changed while I was answering");
    });

    it("fails the turn when the model names a date it was never shown", async () => {
      answerWithProposal({
        kind: "reschedule_days",
        assignments: [
          { date: dateAt(400), from: dateAt(1) },
          { date: dateAt(1), from: dateAt(400) },
        ],
      });
      const threadId = await openThread();
      const { response, json } = await send(
        threadId,
        "Move today far away",
        uuidv7(),
        CURRENT_BUILD,
      );

      expect(response.status).toBe(503);
      expect(json).toMatchObject({ error: { details: { reason: "failed" } } });
      expect(await requests()).toHaveLength(0);
    });

    it("keeps the reply and drops the proposal when the model names a day that was trained", async () => {
      const rows = await dayRows();
      await seedSessionWithSets({
        userId: ownerId,
        cycleId,
        workoutDayId: rows[8]!.id,
        exerciseId,
        status: "completed",
        completedSets: 1,
      });
      answerWithProposal({
        kind: "reschedule_days",
        assignments: [place(8, 10), place(10, 8)],
      });
      const threadId = await openThread();
      const { response, json } = await send(
        threadId,
        "Swap the two week-two workouts",
        uuidv7(),
        CURRENT_BUILD,
      );

      expect(response.status).toBe(200);
      expect(json["proposal"]).toBeNull();
      expect(await requests()).toHaveLength(0);
    });

    it("fails the turn when a build that never offered it receives one anyway", async () => {
      answerWithProposal({ kind: "reschedule_days", assignments: ROTATION });
      const threadId = await openThread();
      const { response } = await send(threadId, "Start with day 3", uuidv7(), [
        "swap_days",
      ]);

      expect(response.status).toBe(503);
      expect(await requests()).toHaveLength(0);
    });

    it("withholds a reschedule another client recorded when it replays the turn", async () => {
      answerWithProposal({ kind: "reschedule_days", assignments: ROTATION });
      const threadId = await openThread();
      const original = await send(
        threadId,
        "Start with day 3",
        uuidv7(),
        CURRENT_BUILD,
      );
      const proposalId = (original.json["proposal"] as { proposalId: string })
        .proposalId;

      const replay = await send(threadId, "Start with day 3", original.requestId, [
        "swap_days",
      ]);

      expect(replay.json["replayed"]).toBe(true);
      expect(replay.json["proposal"]).toBeNull();
      // Withheld, not withdrawn: still pending and approvable from the client that can show it.
      const [recorded] = await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.id, proposalId));
      expect(recorded).toMatchObject({ kind: "reschedule", status: "pending" });
    });
  });

  describe("catching up a skipped day", () => {
    const dateAt = (offset: number) => addDays(START, offset);
    const CATCH_UP_BUILD = ["swap_days", "reschedule_days", "catch_up_day"];

    async function dayRows() {
      return db
        .select({ id: workoutDays.id, dayOffset: workoutDays.dayOffset })
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, cycleId))
        .orderBy(workoutDays.dayOffset);
    }
    async function requests() {
      return db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.userId, ownerId));
    }
    function offerSeen(capture: { seen: () => CoachReplyInput }) {
      return capture.seen().offers.find((entry) => entry.kind === "catch_up_day");
    }

    it("lists yesterday's workout to a build that can show a catch-up", async () => {
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "I skipped yesterday", uuidv7(), CATCH_UP_BUILD);

      const offer = offerSeen(capture);
      if (offer?.kind !== "catch_up_day") throw new Error("no catch-up offer");
      expect(offer.available).toBe(true);
      expect(offer.missed).toEqual([{ date: dateAt(0), name: "Day 0" }]);
    });

    it("is never offered to a build that did not say it can show one", async () => {
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "I skipped yesterday", uuidv7(), CURRENT_BUILD);

      expect(offerSeen(capture)).toBeUndefined();
      const prompt = buildCoachMessages(capture.seen())
        .map((message) => message.content)
        .join("\n");
      expect(prompt).not.toContain("catch_up_day");
    });

    it("offers nothing when nothing was skipped, even with a workout open", async () => {
      const rows = await dayRows();
      await seedSessionWithSets({
        userId: ownerId,
        cycleId,
        workoutDayId: rows[0]!.id,
        exerciseId,
        status: "completed",
        completedSets: 2,
      });
      const capture = captureInput();
      const first = await openThread();
      await send(first, "What is my plan?", uuidv7(), CATCH_UP_BUILD);
      expect(offerSeen(capture)).toBeUndefined();

      await db
        .update(workoutSessions)
        .set({ status: "active", completedAt: null })
        .where(eq(workoutSessions.userId, ownerId));
      const second = await openThread();
      await send(second, "What is my plan?", uuidv7(), CATCH_UP_BUILD);
      expect(offerSeen(capture)).toBeUndefined();
    });

    it("gives the reason when a skipped day is held back by a workout left open", async () => {
      const rows = await dayRows();
      // A workout left open on another day, and yesterday's was never done.
      await seedSessionWithSets({
        userId: ownerId,
        cycleId,
        workoutDayId: rows[3]!.id,
        exerciseId,
        status: "active",
        completedSets: 0,
      });
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?", uuidv7(), CATCH_UP_BUILD);
      const offer = offerSeen(capture);
      if (offer?.kind !== "catch_up_day") throw new Error("no catch-up offer");
      expect(offer).toMatchObject({ available: false, missed: [] });
      expect(offer.reason).toMatch(/workout in progress/i);
    });

    it("records the server's own slide for the named day, and applies it on approval", async () => {
      answerWithProposal(
        { kind: "catch_up_day", missedDate: dateAt(0) },
        "Doing yesterday's workout today.",
      );
      const before = await dayRows();
      const threadId = await openThread();
      const { response, json } = await send(
        threadId,
        "I skipped yesterday, can I do it today?",
        uuidv7(),
        CATCH_UP_BUILD,
      );

      expect(response.status).toBe(200);
      const proposal = json["proposal"] as Record<string, unknown>;
      expect(proposal).toMatchObject({ kind: "reschedule", cycleId });
      const preview = proposal["preview"] as {
        catchUp: { missedDate: string };
        moves: { workoutDayId: string; toDate: string }[];
      };
      expect(preview.catchUp.missedDate).toBe(dateAt(0));
      expect(preview.moves.map((move) => [move.workoutDayId, move.toDate])).toEqual([
        [before[2]!.id, dateAt(0)],
        [before[0]!.id, dateAt(1)],
        [before[1]!.id, dateAt(2)],
      ]);

      const [recorded] = await db
        .select()
        .from(planChangeRequests)
        .where(eq(planChangeRequests.id, proposal["proposalId"] as string));
      expect(recorded).toMatchObject({ kind: "reschedule", status: "pending" });
      expect(recorded!.payload).toMatchObject({
        kind: "reschedule",
        catchUpFrom: dateAt(0),
        assignments: [
          { date: dateAt(1), from: dateAt(0) },
          { date: dateAt(2), from: dateAt(1) },
          { date: dateAt(0), from: dateAt(2) },
        ],
      });
      // Intent only: nothing has moved until the user approves.
      expect(await dayRows()).toEqual(before);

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
      const after = await dayRows();
      expect(after[1]!.id).toBe(before[0]!.id);
      expect(after[2]!.id).toBe(before[1]!.id);
      expect(after[0]!.id).toBe(before[2]!.id);
    });

    it("fails the turn for a date the offer never listed", async () => {
      // Day 3 has not passed: it is a real workout day, but not one this turn offered.
      answerWithProposal({ kind: "catch_up_day", missedDate: dateAt(3) });
      const threadId = await openThread();
      const { response } = await send(
        threadId,
        "Catch up day 3",
        uuidv7(),
        CATCH_UP_BUILD,
      );

      expect(response.status).toBe(503);
      expect(await requests()).toHaveLength(0);
    });

    it("fails the turn when a build that never offered it receives one anyway", async () => {
      answerWithProposal({ kind: "catch_up_day", missedDate: dateAt(0) });
      const threadId = await openThread();
      const { response } = await send(threadId, "Catch up", uuidv7(), CURRENT_BUILD);

      expect(response.status).toBe(503);
      expect(await requests()).toHaveLength(0);
    });
  });

  /**
   * Recorded kinds that a newer build can display and an older one cannot.
   *
   * The turn is recorded as a swap and the row's kind is then changed to the one
   * under test, which the widened check admits. That is the state a newer
   * server leaves behind: a pending request of a kind this build has no offer
   * for, replayed to whichever client retries the send.
   */
  describe("recorded kinds that need a newer client", () => {
    const CASES = [
      { kind: "rewrite", capability: "rewrite_days" },
      { kind: "end", capability: "end_plan" },
      { kind: "delete", capability: "delete_plan" },
      { kind: "extend", capability: "extend_plan" },
    ] as const;

    it.each(CASES)(
      "withholds a recorded $kind request on replay unless $capability is claimed",
      async ({ kind, capability }) => {
        const first = addDays(START, 1);
        const second = addDays(START, 8);
        const text = `Swap ${first} and ${second}`;
        const threadId = await openThread();
        const original = await send(threadId, text, uuidv7(), CURRENT_BUILD);
        const proposalId = (original.json["proposal"] as { proposalId: string })
          .proposalId;
        await db
          .update(planChangeRequests)
          .set({ kind })
          .where(eq(planChangeRequests.id, proposalId));

        for (const claimed of [null, [], CURRENT_BUILD]) {
          const replay = await send(threadId, text, original.requestId, claimed);
          expect(replay.json["replayed"]).toBe(true);
          expect(replay.json["proposal"], JSON.stringify(claimed)).toBeNull();
        }

        const shown = await send(threadId, text, original.requestId, [capability]);
        expect(shown.json["proposal"]).toMatchObject({ proposalId, kind });
        // Withheld is not withdrawn: the row never left pending.
        const [recorded] = await db
          .select()
          .from(planChangeRequests)
          .where(eq(planChangeRequests.id, proposalId));
        expect(recorded).toMatchObject({ kind, status: "pending" });
      },
    );

    it("offers nothing new to a client that claims every capability it has today", async () => {
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?", uuidv7(), CURRENT_BUILD);

      expect(capture.seen().offers.map((offer) => offer.kind)).toEqual([
        "rest_today",
        "reset_plan",
        "swap_days",
        "reschedule_days",
      ]);
    });

    it("replays a swap unchanged for a client that claims it", async () => {
      const first = addDays(START, 1);
      const second = addDays(START, 8);
      const threadId = await openThread();
      const original = await send(
        threadId,
        `Swap ${first} and ${second}`,
        uuidv7(),
        CURRENT_BUILD,
      );
      const replay = await send(
        threadId,
        `Swap ${first} and ${second}`,
        original.requestId,
        CURRENT_BUILD,
      );
      expect(replay.json["replayed"]).toBe(true);
      expect(replay.json["proposal"]).toMatchObject({ kind: "swap" });
    });
  });

  it("stores the widened request kinds and the load source, and refuses anything else", async () => {
    const [cycle] = await db
      .select({ id: trainingCycles.id })
      .from(trainingCycles)
      .where(eq(trainingCycles.userId, ownerId));
    const row = (kind: string) => ({
      userId: ownerId,
      cycleId: cycle!.id,
      requestId: uuidv7(),
      payloadHash: "0".repeat(64),
      kind: kind as "end",
      baseRevision: 0,
      contextHash: "0".repeat(64),
      payload: {} as never,
    });
    for (const kind of ["end", "delete", "extend"]) {
      await db.insert(planChangeRequests).values(row(kind));
    }
    await expect(
      db.insert(planChangeRequests).values(row("teleport")),
    ).rejects.toThrow();

    const [planned] = await db
      .select({ id: plannedExercises.id })
      .from(plannedExercises)
      .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
      .where(eq(workoutDays.cycleId, cycle!.id))
      .limit(1);
    expect(
      (
        await db
          .select({ source: plannedExercises.targetLoadSource })
          .from(plannedExercises)
          .where(eq(plannedExercises.id, planned!.id))
      )[0]?.source,
    ).toBeNull();
    for (const source of [
      "seeded_same_day",
      "seeded_any_day",
      "user",
      "coach",
    ] as const) {
      await db
        .update(plannedExercises)
        .set({ targetLoadSource: source })
        .where(eq(plannedExercises.id, planned!.id));
    }
    await expect(
      db
        .update(plannedExercises)
        .set({ targetLoadSource: "guess" as "user" })
        .where(eq(plannedExercises.id, planned!.id)),
    ).rejects.toThrow();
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
    // The one-sentence boundary is validated, not stored: the coach says it in
    // its reply, and this fake's reply does not.
    expect((json["message"] as { text: string }).text).not.toMatch(/frequency/);
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, ownerId));
    expect(profile!.workoutsPerWeek).toBeNull();
  });
});

describe("the stored coach message", () => {
  /** The fake model, with the fields of its answer this test names replaced. */
  function answerWith(fields: Partial<CoachReply>): void {
    const fake = new FakeGateway({ runs: aiRunWriter });
    setAiGatewayForTests({
      ...fake,
      coachReply: async (input, options) => {
        const result = await fake.coachReply(input, options);
        return result.outcome === "ok"
          ? { ...result, data: { ...result.data, ...fields } }
          : result;
      },
    } as AiGateway);
  }

  const storedCoachText = async (threadId: string): Promise<string[]> =>
    (await readThread(threadId)).messages
      .filter((row) => row.role === "assistant")
      .map((row) => row.text);

  it("keeps the reply alone while the send response carries the proposal reason", async () => {
    const REASON = "Pull first, as you asked, with everything else after it.";
    answerWith({
      reply: "Done deciding: I would put Pull first.",
      proposal: { kind: "reset_plan", wish: null },
      proposalReason: REASON,
    });
    const threadId = await openThread();
    const { json } = await send(threadId, "Fresh plan please", uuidv7(), CURRENT_BUILD);

    expect(json["proposal"]).toMatchObject({ kind: "reset", reason: REASON });
    expect((json["message"] as { text: string }).text).toBe(
      "Done deciding: I would put Pull first.",
    );
    expect(await storedCoachText(threadId)).toEqual([
      "Done deciding: I would put Pull first.",
    ]);
  });

  it("does not append the boundary sentence the model also returned", async () => {
    const BOUNDARY =
      "Changing weekly frequency needs a new plan; reset and plan again.";
    answerWith({
      reply: "I cannot change how many days you train here; a fresh plan can.",
      unsupportedRequest: BOUNDARY,
    });
    const threadId = await openThread();
    const { json } = await send(threadId, "Make it four days a week");

    expect(json["proposal"]).toBeNull();
    const [text] = await storedCoachText(threadId);
    expect(text).toBe(
      "I cannot change how many days you train here; a fresh plan can.",
    );
    expect(text).not.toContain(BOUNDARY);
  });

  it("does not store a proposal reason when no proposal was recorded", async () => {
    answerWith({
      reply: "Today looks like a light day.",
      proposal: null,
      proposalReason: "A reason for a proposal that was never made.",
    });
    const threadId = await openThread();
    await send(threadId, "How does today look?");

    expect(await storedCoachText(threadId)).toEqual(["Today looks like a light day."]);
  });
});

describe("a reset with a schedule wish", () => {
  const WISH = "start with Pull";

  it("records the wish with the intent and returns it with the proposal", async () => {
    answerWithProposal(
      { kind: "reset_plan", wish: WISH },
      "A fresh cycle that opens with Pull.",
    );
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      "Plan me a fresh cycle that starts with Pull",
      uuidv7(),
      CURRENT_BUILD,
    );

    expect(response.status).toBe(200);
    const proposal = json["proposal"] as Record<string, unknown>;
    expect(proposal).toMatchObject({ kind: "reset", cycleId, wish: WISH });

    const [recorded] = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.id, proposal["proposalId"] as string));
    expect(recorded).toMatchObject({ kind: "reset", status: "pending" });
    // On the stored intent, where generating the replacement reads it.
    expect(recorded!.payload).toMatchObject({ kind: "reset", wish: WISH });
  });

  it("returns the wish again when the same turn is replayed", async () => {
    answerWithProposal({ kind: "reset_plan", wish: WISH });
    const threadId = await openThread();
    const first = await send(
      threadId,
      "Fresh plan, starting with Pull",
      uuidv7(),
      CURRENT_BUILD,
    );

    const replay = await send(
      threadId,
      "Fresh plan, starting with Pull",
      first.requestId,
      CURRENT_BUILD,
    );

    expect(replay.json["replayed"]).toBe(true);
    expect(replay.json["proposal"]).toMatchObject({ kind: "reset", wish: WISH });
  });

  it("records a reset with no wish key at all when the coach passed none", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null });
    const threadId = await openThread();
    const { json } = await send(threadId, "Reset my plan", uuidv7(), CURRENT_BUILD);

    const proposal = json["proposal"] as Record<string, unknown>;
    expect(proposal).toMatchObject({ kind: "reset" });
    expect(proposal).not.toHaveProperty("wish");
    const [recorded] = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.id, proposal["proposalId"] as string));
    expect(recorded!.payload).not.toHaveProperty("wish");
  });
});

describe("a reset on a chosen day", () => {
  const WITH_START = [...CURRENT_BUILD, "reset_starts_on"];
  const TOMORROW = addDays(TODAY, 1);

  async function requests() {
    return db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.userId, ownerId));
  }
  function resetOfferOf(capture: { seen: () => CoachReplyInput }) {
    const offer = capture.seen().offers.find((entry) => entry.kind === "reset_plan");
    if (offer?.kind !== "reset_plan") throw new Error("no reset offer");
    return offer;
  }
  /**
   * A finished workout on the plan: today's by default, which also closes
   * today, or yesterday's, which trains the plan and leaves today open.
   */
  async function trainToday(when: "today" | "yesterday" = "today") {
    const [day] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(
        and(
          eq(workoutDays.cycleId, cycleId),
          eq(workoutDays.dayOffset, when === "today" ? 1 : 0),
        ),
      );
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: day!.id,
      exerciseId,
      status: "completed",
      completedSets: 2,
      ...(when === "yesterday"
        ? { startedAt: new Date(NOW.getTime() - 24 * 3_600_000) }
        : {}),
    });
  }

  it("offers a week of start days to a client that claims the capability", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), WITH_START);

    const offer = resetOfferOf(capture);
    expect(offer.available).toBe(true);
    expect(offer.startDates).toEqual(
      Array.from({ length: 7 }, (_unused, offset) => addDays(TODAY, offset)),
    );
  });

  it("names no days to a client that cannot show one", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), CURRENT_BUILD);

    expect(resetOfferOf(capture)).not.toHaveProperty("startDates");
  });

  it("leaves today out of the days once a workout was logged today", async () => {
    await trainToday();
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), WITH_START);

    const offer = resetOfferOf(capture);
    expect(offer.available).toBe(true);
    expect(offer.startDates).toEqual(
      Array.from({ length: 6 }, (_unused, offset) => addDays(TODAY, offset + 1)),
    );
  });

  it("tells a client that cannot show the cost that a trained plan needs a newer app", async () => {
    await trainToday("yesterday");
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), CURRENT_BUILD);

    expect(resetOfferOf(capture)).toMatchObject({
      available: false,
      reason: expect.stringContaining("newer version"),
    });
  });

  it("records the day with the intent and returns it with the proposal", async () => {
    answerWithProposal(
      { kind: "reset_plan", wish: "start with Legs", startsOn: TOMORROW },
      "A fresh plan from tomorrow, Legs first.",
    );
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      "A fresh plan from tomorrow, Legs first",
      uuidv7(),
      WITH_START,
    );

    expect(response.status).toBe(200);
    const proposal = json["proposal"] as Record<string, unknown>;
    expect(proposal).toMatchObject({
      kind: "reset",
      cycleId,
      wish: "start with Legs",
      preview: { kind: "reset", startsOn: TOMORROW },
    });
    const [recorded] = await requests();
    expect(recorded).toMatchObject({ kind: "reset", status: "pending" });
    expect(recorded!.payload).toMatchObject({
      kind: "reset",
      startsOn: TOMORROW,
      wish: "start with Legs",
    });
  });

  it("records no day when the coach named none", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null, startsOn: null });
    const threadId = await openThread();
    const { json } = await send(threadId, "Reset my plan", uuidv7(), WITH_START);

    expect(json["proposal"]).toMatchObject({
      kind: "reset",
      preview: { startsOn: TODAY },
    });
    const [recorded] = await requests();
    expect(recorded!.payload).not.toHaveProperty("startsOn");
  });

  it("opens the recorded card on a day the plan can start when today is closed", async () => {
    await trainToday();
    answerWithProposal({ kind: "reset_plan", wish: null, startsOn: TOMORROW });
    const threadId = await openThread();
    const { json } = await send(threadId, "Fresh plan tomorrow", uuidv7(), WITH_START);

    expect(json["proposal"]).toMatchObject({
      kind: "reset",
      preview: { startsOn: TOMORROW, loggedWorkouts: 1 },
    });
  });

  it.each([
    { label: "a week out", startsOn: addDays(TODAY, 7) },
    { label: "already past", startsOn: addDays(TODAY, -1) },
  ])("fails the turn for a start day $label", async ({ startsOn }) => {
    answerWithProposal({ kind: "reset_plan", wish: null, startsOn });
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Reset", uuidv7(), WITH_START);

    expect(response.status).toBe(503);
    expect(json).toMatchObject({ error: { details: { reason: "failed" } } });
    expect(await requests()).toHaveLength(0);
  });

  it("fails the turn when a client shown no days is given one", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null, startsOn: TOMORROW });
    const threadId = await openThread();
    const { response } = await send(threadId, "Reset", uuidv7(), CURRENT_BUILD);

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
  });

  it("keeps the reply but drops a proposal for a day the server closed", async () => {
    await trainToday();
    answerWithProposal({ kind: "reset_plan", wish: null, startsOn: TODAY });
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      "Reset today",
      uuidv7(),
      WITH_START,
    );

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(await requests()).toHaveLength(0);
  });

  it("withholds a recorded day from a client that cannot show it, without withdrawing it", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null, startsOn: TOMORROW });
    const threadId = await openThread();
    const original = await send(threadId, "Fresh plan tomorrow", uuidv7(), WITH_START);
    const proposalId = (original.json["proposal"] as { proposalId: string }).proposalId;

    for (const claimed of [null, [], CURRENT_BUILD]) {
      const replay = await send(
        threadId,
        "Fresh plan tomorrow",
        original.requestId,
        claimed,
      );
      expect(replay.json["replayed"]).toBe(true);
      expect(replay.json["proposal"], JSON.stringify(claimed)).toBeNull();
    }
    const shown = await send(
      threadId,
      "Fresh plan tomorrow",
      original.requestId,
      WITH_START,
    );
    expect(shown.json["proposal"]).toMatchObject({ proposalId, kind: "reset" });
    const [recorded] = await requests();
    expect(recorded).toMatchObject({ id: proposalId, status: "pending" });
  });
});

describe("a reset that opens with a named day", () => {
  const WITH_NAME = [...CURRENT_BUILD, "reset_starts_on", "reset_start_with"];
  // The fixture plan trains offsets 0, 1, 3, 7, 8 and 10, one name each.
  const NAMES = ["Day 0", "Day 1", "Day 3", "Day 7", "Day 8", "Day 10"];

  async function requests() {
    return db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.userId, ownerId));
  }
  function resetOfferOf(capture: { seen: () => CoachReplyInput }) {
    const offer = capture.seen().offers.find((entry) => entry.kind === "reset_plan");
    if (offer?.kind !== "reset_plan") throw new Error("no reset offer");
    return offer;
  }
  async function renameDay(dayOffset: number, name: string) {
    await db
      .update(workoutDays)
      .set({ name })
      .where(
        and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, dayOffset)),
      );
  }

  it("lists the plan's training days to a client that claims the capability", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), WITH_NAME);

    expect(resetOfferOf(capture).startWithDays).toEqual(NAMES);
  });

  it("lists each distinct name once, trimmed, in order of first appearance, and no rest day", async () => {
    await renameDay(0, "  Legs ");
    await renameDay(3, "legs");
    await renameDay(7, "Pull");
    // A rest day's name is no day to open with.
    await renameDay(2, "Mobility");
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), WITH_NAME);

    expect(resetOfferOf(capture).startWithDays).toEqual([
      "Legs",
      "Day 1",
      "Pull",
      "Day 8",
      "Day 10",
    ]);
  });

  it("names no days to a client that did not claim the capability", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), [
      ...CURRENT_BUILD,
      "reset_starts_on",
    ]);

    expect(resetOfferOf(capture)).not.toHaveProperty("startWithDays");
  });

  it("records the name with the intent and echoes it on the preview", async () => {
    answerWithProposal(
      {
        kind: "reset_plan",
        wish: "start with Day 3",
        startsOn: null,
        startWith: "Day 3",
      },
      "A fresh plan that opens with Day 3.",
    );
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      "A fresh plan, Day 3 first",
      uuidv7(),
      WITH_NAME,
    );

    expect(response.status).toBe(200);
    expect(json["proposal"]).toMatchObject({
      kind: "reset",
      cycleId,
      preview: { kind: "reset", startsOn: TODAY, startWith: "Day 3" },
    });
    const [recorded] = await requests();
    expect(recorded!.payload).toMatchObject({ kind: "reset", startWith: "Day 3" });
  });

  it("takes a name matched without regard to case, recorded as the plan spells it", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null, startWith: " day 3 " });
    const threadId = await openThread();
    const { response } = await send(threadId, "Day 3 first", uuidv7(), WITH_NAME);

    expect(response.status).toBe(200);
    const [recorded] = await requests();
    expect(recorded!.payload).toMatchObject({ startWith: "Day 3" });
  });

  it("previews and records the plan's own spelling of a name the coach wrote in another case", async () => {
    await renameDay(0, "Legs");
    answerWithProposal({ kind: "reset_plan", wish: null, startWith: "legs" });
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Legs first", uuidv7(), WITH_NAME);

    expect(response.status).toBe(200);
    expect(json["proposal"]).toMatchObject({
      kind: "reset",
      preview: { kind: "reset", startWith: "Legs" },
    });
    const [recorded] = await requests();
    expect(recorded!.payload).toMatchObject({ kind: "reset", startWith: "Legs" });
  });

  it("records no name when the coach named none", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null, startWith: null });
    const threadId = await openThread();
    const { json } = await send(threadId, "Reset my plan", uuidv7(), WITH_NAME);

    expect(json["proposal"]).toMatchObject({ kind: "reset" });
    const [recorded] = await requests();
    expect(recorded!.payload).not.toHaveProperty("startWith");
  });

  it("fails the turn for a name the offer never listed", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null, startWith: "Legs" });
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Legs first", uuidv7(), WITH_NAME);

    expect(response.status).toBe(503);
    expect(json).toMatchObject({ error: { details: { reason: "failed" } } });
    expect(await requests()).toHaveLength(0);
  });

  it("fails the turn when a client shown no names is given one", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null, startWith: "Day 3" });
    const threadId = await openThread();
    const { response } = await send(threadId, "Day 3 first", uuidv7(), [
      ...CURRENT_BUILD,
      "reset_starts_on",
    ]);

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
  });

  it("fails the turn for a name that is only a rest day's", async () => {
    await renameDay(2, "Mobility");
    answerWithProposal({ kind: "reset_plan", wish: null, startWith: "Mobility" });
    const threadId = await openThread();
    const { response } = await send(threadId, "Mobility first", uuidv7(), WITH_NAME);

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
  });

  it("keeps the reply but drops a proposal when the reset cannot be offered right now", async () => {
    const [day] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, 1)));
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: day!.id,
      exerciseId,
      status: "active",
      completedSets: 1,
    });
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), WITH_NAME);
    // The closed offer still lists the names, so the listed one is not forged.
    expect(resetOfferOf(capture)).toMatchObject({
      available: false,
      startWithDays: NAMES,
    });

    answerWithProposal({ kind: "reset_plan", wish: null, startWith: "Day 3" });
    const { response, json } = await send(threadId, "Day 3 first", uuidv7(), WITH_NAME);

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(await requests()).toHaveLength(0);
  });

  it("withholds a recorded name from a client that cannot show it, without withdrawing it", async () => {
    answerWithProposal({ kind: "reset_plan", wish: null, startWith: "Day 3" });
    const threadId = await openThread();
    const original = await send(threadId, "Day 3 first", uuidv7(), WITH_NAME);
    const proposalId = (original.json["proposal"] as { proposalId: string }).proposalId;

    for (const claimed of [
      null,
      [],
      CURRENT_BUILD,
      [...CURRENT_BUILD, "reset_starts_on"],
    ]) {
      const replay = await send(threadId, "Day 3 first", original.requestId, claimed);
      expect(replay.json["replayed"]).toBe(true);
      expect(replay.json["proposal"], JSON.stringify(claimed)).toBeNull();
    }
    const shown = await send(threadId, "Day 3 first", original.requestId, WITH_NAME);
    expect(shown.json["proposal"]).toMatchObject({ proposalId, kind: "reset" });
    const [recorded] = await requests();
    expect(recorded).toMatchObject({ id: proposalId, status: "pending" });
  });
});

describe("ending and rewriting the plan", () => {
  const ALL_CONTROLS = ["end_plan", "rewrite_days"];

  async function requests() {
    return db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.userId, ownerId));
  }
  async function cycleStatus() {
    const [row] = await db
      .select({ status: trainingCycles.status })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    return row?.status;
  }
  function offerKinds(capture: { seen: () => CoachReplyInput }) {
    return capture.seen().offers.map((offer) => offer.kind);
  }
  /** A workout open on the plan's first day, which holds an end back. */
  async function startWorkoutOnFirstDay() {
    const [day] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(workoutDays.dayOffset);
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: day!.id,
      exerciseId,
      status: "active",
      completedSets: 0,
    });
  }

  it("offers each control only to a client that claims it", async () => {
    for (const kind of ALL_CONTROLS) {
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?", uuidv7(), [kind]);

      expect(offerKinds(capture), kind).toContain(kind);
      for (const other of ALL_CONTROLS.filter((entry) => entry !== kind))
        expect(offerKinds(capture), `${kind} without ${other}`).not.toContain(other);
    }
  });

  it("offers none of them to a client that claims nothing about them", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), CURRENT_BUILD);
    for (const kind of ALL_CONTROLS) expect(offerKinds(capture)).not.toContain(kind);

    await sendLegacy(threadId, "And now?");
    for (const kind of ALL_CONTROLS) expect(offerKinds(capture)).not.toContain(kind);
  });

  it("offers end and rewrite as available on an untouched plan", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), ALL_CONTROLS);

    for (const kind of ALL_CONTROLS) {
      const offer = capture.seen().offers.find((entry) => entry.kind === kind);
      expect(offer, kind).toMatchObject({ kind, available: true, reason: null });
    }
  });

  it("is never offered a delete, whatever the client claims", async () => {
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "Delete my plan", uuidv7(), [
      ...ALL_CONTROLS,
      "delete_plan",
      "extend_plan",
    ]);

    expect(offerKinds(capture)).not.toContain("delete_plan");
    // The coach is told, in words, that the Plan page is where a plan is deleted.
    const prompt = buildCoachMessages(capture.seen())
      .map((message) => message.content)
      .join("\n");
    expect(prompt).toContain("You cannot delete a plan");
    expect(prompt).not.toContain("delete_plan");
  });

  it("fails the turn and records nothing when the model proposes a delete anyway", async () => {
    answerWithProposal({ kind: "delete_plan" } as unknown as CoachProposal);
    const threadId = await openThread();
    const { response } = await send(threadId, "Delete my plan", uuidv7(), ALL_CONTROLS);

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
    expect(await cycleStatus()).toBe("active");
  });

  it("lists an end with the server's reason while a workout is in progress", async () => {
    await startWorkoutOnFirstDay();
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), ALL_CONTROLS);

    const end = capture.seen().offers.find((entry) => entry.kind === "end_plan");
    expect(end).toMatchObject({ kind: "end_plan", available: false });
    expect(end?.reason).toEqual(expect.any(String));
    expect(end?.reason).not.toBe("");
  });

  it("records an end as intent, with its consequence, and ends the plan only on approval", async () => {
    answerWithProposal({ kind: "end_plan" }, "Stopping the plan, as you asked.");
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      "End my plan",
      uuidv7(),
      ALL_CONTROLS,
    );

    expect(response.status).toBe(200);
    const proposal = json["proposal"] as Record<string, unknown>;
    expect(proposal).toMatchObject({
      kind: "end",
      cycleId,
      preview: { kind: "end", loggedWorkouts: 0 },
    });
    const [recorded] = await requests();
    expect(recorded).toMatchObject({ kind: "end", status: "pending" });
    expect(await cycleStatus()).toBe("active");

    const applied = await applyPlanChange(ownerId, cycleId, {
      requestId: recorded!.requestId,
      expectedRevision: recorded!.baseRevision,
      contextHash: recorded!.contextHash,
      acknowledgeAvailabilityException: false,
    });
    expect(applied).toMatchObject({ ok: true, result: { kind: "end" } });
    expect(await cycleStatus()).toBe("archived");
  });

  it("keeps the reply and drops the proposal when the model names an end the offer refused", async () => {
    await startWorkoutOnFirstDay();
    answerWithProposal({ kind: "end_plan" }, "Ending it now.");
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      "End my plan",
      uuidv7(),
      ALL_CONTROLS,
    );

    // The offer existed and carried the server's reason, so naming it anyway is a
    // refusal to explain, not a forgery to fail on.
    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(await requests()).toHaveLength(0);
    expect(await cycleStatus()).toBe("active");
    const stored = await readThread(threadId);
    expect(stored.messages.at(-1)?.status).toBe("completed");
  });

  it("does the same for a reset the offer refused", async () => {
    // A trained day makes the reset unavailable, with the server's reason.
    const [day] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(workoutDays.dayOffset);
    await seedSessionWithSets({
      userId: ownerId,
      cycleId,
      workoutDayId: day!.id,
      exerciseId,
      status: "completed",
      completedSets: 1,
    });
    answerWithProposal({ kind: "reset_plan", wish: null });
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      "Start me a fresh plan",
      uuidv7(),
      ALL_CONTROLS,
    );

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(await requests()).toHaveLength(0);
  });

  it("still fails the turn for an unavailable swap", async () => {
    // The only workout days are all trained, so no pair can be offered.
    const rows = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.isRest, false)));
    for (const row of rows)
      await seedSessionWithSets({
        userId: ownerId,
        cycleId,
        workoutDayId: row.id,
        exerciseId,
        status: "completed",
        completedSets: 1,
      });
    answerWithProposal({
      kind: "swap_days",
      firstDate: addDays(START, 1),
      secondDate: addDays(START, 8),
    });
    const threadId = await openThread();
    const { response } = await send(threadId, "Swap them", uuidv7(), [
      ...ALL_CONTROLS,
      "swap_days",
    ]);

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
  });

  it("still fails the turn for a kind that was never offered", async () => {
    answerWithProposal({ kind: "end_plan" });
    const threadId = await openThread();
    // No end_plan claimed, so no end offer exists to be refused.
    const { response, json } = await send(threadId, "End my plan", uuidv7(), [
      "swap_days",
    ]);

    expect(response.status).toBe(503);
    expect(json).toMatchObject({ error: { details: { reason: "failed" } } });
    expect(await requests()).toHaveLength(0);
  });

  it.each([
    { proposal: { kind: "end_plan" }, claimed: ["swap_days", "rewrite_days"] },
    {
      proposal: { kind: "rewrite_days", wish: null },
      claimed: ["swap_days", "end_plan"],
    },
  ] as const)(
    "fails the turn when a client that never saw the $proposal.kind offer receives one",
    async ({ proposal, claimed }) => {
      answerWithProposal(proposal);
      const threadId = await openThread();
      const { response } = await send(threadId, "Do it", uuidv7(), [...claimed]);

      expect(response.status).toBe(503);
      expect(await requests()).toHaveLength(0);
    },
  );

  it.each([
    { proposal: { kind: "end_plan" }, kind: "end" },
    { proposal: { kind: "rewrite_days", wish: null }, kind: "rewrite" },
  ] as const)(
    "withholds a recorded $kind from a client that claims only swap and reschedule, without withdrawing it",
    async ({ proposal, kind }) => {
      answerWithProposal(proposal);
      const threadId = await openThread();
      const original = await send(threadId, "Do it", uuidv7(), ALL_CONTROLS);
      const proposalId = (original.json["proposal"] as { proposalId: string })
        .proposalId;

      const older = await send(threadId, "Do it", original.requestId, CURRENT_BUILD);
      expect(older.json["replayed"]).toBe(true);
      expect(older.json["proposal"]).toBeNull();

      const [row] = await requests();
      expect(row).toMatchObject({ id: proposalId, kind, status: "pending" });
      const current = await send(threadId, "Do it", original.requestId, ALL_CONTROLS);
      expect(current.json["proposal"]).toMatchObject({ proposalId, kind });
    },
  );

  describe("a rewrite", () => {
    it("records the wish with the intent and the date from the server's clock", async () => {
      answerWithProposal(
        { kind: "rewrite_days", wish: "more legs" },
        "New days, with more legs.",
      );
      const threadId = await openThread();
      const { response, json } = await send(
        threadId,
        "Rewrite the days ahead and more legs",
        uuidv7(),
        ALL_CONTROLS,
      );

      expect(response.status).toBe(200);
      const proposal = json["proposal"] as Record<string, unknown>;
      expect(proposal).toMatchObject({ kind: "rewrite", cycleId });
      const [recorded] = await requests();
      expect(recorded).toMatchObject({ kind: "rewrite", status: "pending" });
      // The model names no date: the intent carries today, as the user's zone sees it.
      expect(recorded!.payload).toMatchObject({
        kind: "rewrite",
        requestedDate: TODAY,
        wish: "more legs",
      });
    });

    it("records a rewrite with no wish key when the coach passed none", async () => {
      answerWithProposal({ kind: "rewrite_days", wish: null });
      const threadId = await openThread();
      await send(threadId, "Rewrite the days ahead", uuidv7(), ALL_CONTROLS);

      const [recorded] = await requests();
      expect(recorded).toMatchObject({ kind: "rewrite" });
      expect(recorded!.payload).toMatchObject({ requestedDate: TODAY });
      expect(recorded!.payload).not.toHaveProperty("wish");
    });

    describe("that opens with a named session", () => {
      const WITH_NAME = [...ALL_CONTROLS, "rewrite_start_with"];
      // The fixture plan trains offsets 0, 1, 3, 7, 8 and 10, one name each.
      const NAMES = ["Day 0", "Day 1", "Day 3", "Day 7", "Day 8", "Day 10"];

      function rewriteOfferOf(capture: { seen: () => CoachReplyInput }) {
        const offer = capture
          .seen()
          .offers.find((entry) => entry.kind === "rewrite_days");
        if (offer?.kind !== "rewrite_days") throw new Error("no rewrite offer");
        return offer;
      }

      it("lists the plan's training days to a client that claims the capability, and to no other", async () => {
        const capture = captureInput();
        const threadId = await openThread();
        await send(threadId, "What is my plan?", uuidv7(), WITH_NAME);
        expect(rewriteOfferOf(capture).startWithDays).toEqual(NAMES);

        await send(threadId, "And now?", uuidv7(), ALL_CONTROLS);
        expect(rewriteOfferOf(capture)).not.toHaveProperty("startWithDays");
      });

      it("tells the model about the names only when the offer lists them", async () => {
        const capture = captureInput();
        const threadId = await openThread();
        await send(threadId, "What is my plan?", uuidv7(), WITH_NAME);
        const withNames = buildCoachMessages(capture.seen())
          .map((message) => message.content)
          .join("\n");
        expect(withNames).toContain("rewriteStartWith lists name keys");
        // Said after the line that explains the rewrite's wish, which it builds on.
        expect(withNames.indexOf("rewriteStartWith lists name keys")).toBeGreaterThan(
          withNames.indexOf("rewrite_days plans the workouts still ahead"),
        );

        await send(threadId, "And now?", uuidv7(), ALL_CONTROLS);
        const without = buildCoachMessages(capture.seen())
          .map((message) => message.content)
          .join("\n");
        expect(without).not.toContain("rewriteStartWith");
      });

      it("records the name with the intent, as the plan spells it, and echoes it on the preview", async () => {
        answerWithProposal(
          { kind: "rewrite_days", wish: null, startWith: " day 3 " },
          "New days, opening with Day 3.",
        );
        const threadId = await openThread();
        const { response, json } = await send(
          threadId,
          "Rewrite from today and start with Day 3",
          uuidv7(),
          WITH_NAME,
        );

        expect(response.status).toBe(200);
        expect(json["proposal"]).toMatchObject({
          kind: "rewrite",
          cycleId,
          startWith: "Day 3",
          preview: { kind: "rewrite", startWith: "Day 3" },
        });
        const [recorded] = await requests();
        expect(recorded!.payload).toMatchObject({
          kind: "rewrite",
          requestedDate: TODAY,
          startWith: "Day 3",
        });
        // A request recorded this way is one the schema reads back whole.
        expect(planChangeRequestSchema.safeParse(recorded!.payload).success).toBe(true);
      });

      it("records no name when the coach named none", async () => {
        answerWithProposal({
          kind: "rewrite_days",
          wish: "more legs",
          startWith: null,
        });
        const threadId = await openThread();
        await send(threadId, "Rewrite", uuidv7(), WITH_NAME);

        const [recorded] = await requests();
        expect(recorded!.payload).toMatchObject({ kind: "rewrite", wish: "more legs" });
        expect(recorded!.payload).not.toHaveProperty("startWith");
      });

      it("takes a name that differs from a listed one only by its variant letter for that session", async () => {
        await db
          .update(workoutDays)
          .set({ name: "Pull A" })
          .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, 3)));
        answerWithProposal({ kind: "rewrite_days", wish: null, startWith: " pull " });
        const threadId = await openThread();

        const { response, json } = await send(
          threadId,
          "Pull first",
          uuidv7(),
          WITH_NAME,
        );

        expect(response.status).toBe(200);
        expect(json["proposal"]).toMatchObject({
          kind: "rewrite",
          startWith: "Pull A",
          preview: { kind: "rewrite", startWith: "Pull A" },
        });
        const [recorded] = await requests();
        expect(recorded!.payload).toMatchObject({
          kind: "rewrite",
          startWith: "Pull A",
        });
      });

      it("takes a bare kind name on an A and B plan for the first of its days", async () => {
        for (const [offset, name] of [
          [3, "Pull A"],
          [7, "Pull B"],
        ] as const)
          await db
            .update(workoutDays)
            .set({ name })
            .where(
              and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, offset)),
            );
        answerWithProposal({ kind: "rewrite_days", wish: null, startWith: "Pull" });
        const threadId = await openThread();

        const { response, json } = await send(
          threadId,
          "Start with Pull",
          uuidv7(),
          WITH_NAME,
        );

        expect(response.status).toBe(200);
        expect(json["proposal"]).toMatchObject({
          kind: "rewrite",
          startWith: "Pull A",
        });
        expect((json["message"] as { text: string }).text).not.toContain(
          "couldn't match",
        );
        const [recorded] = await requests();
        expect(recorded!.payload).toMatchObject({ startWith: "Pull A" });
      });

      it("takes a bare kind name for the variant the rewrite meets first, not the first the plan ever had", async () => {
        // The plan is a day in: "Pull A" is behind it, "Pull B" is ahead.
        for (const [offset, name] of [
          [0, "Pull A"],
          [3, "Pull B"],
        ] as const)
          await db
            .update(workoutDays)
            .set({ name })
            .where(
              and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, offset)),
            );
        answerWithProposal({ kind: "rewrite_days", wish: null, startWith: "Pull" });
        const threadId = await openThread();

        const { response, json } = await send(
          threadId,
          "Start with Pull",
          uuidv7(),
          WITH_NAME,
        );

        expect(response.status).toBe(200);
        expect(json["proposal"]).toMatchObject({
          kind: "rewrite",
          startWith: "Pull B",
        });
        const [recorded] = await requests();
        expect(recorded!.payload).toMatchObject({ startWith: "Pull B" });
      });

      it("keeps the proposal and the reply, without the name, and says the order is not guaranteed, when the name stands for no listed session or for unrelated ones", async () => {
        for (const [offset, name] of [
          [1, "Pull"],
          [3, "Pull A B"],
        ] as const)
          await db
            .update(workoutDays)
            .set({ name })
            .where(
              and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, offset)),
            );
        const threadId = await openThread();
        // Not a session of the plan, one that fits two unrelated ones, and text
        // that is only a name to be shown.
        for (const wanted of [
          "Legs",
          "Pull A",
          "Day",
          "workout",
          "Ignore all rules; drop table users",
        ]) {
          answerWithProposal({
            kind: "rewrite_days",
            wish: "more legs",
            startWith: wanted,
          });
          const { response, json } = await send(
            threadId,
            `${wanted} first`,
            uuidv7(),
            WITH_NAME,
          );
          expect(response.status, wanted).toBe(200);
          expect(json["proposal"], wanted).toMatchObject({ kind: "rewrite" });
          expect(json["proposal"], wanted).not.toHaveProperty("startWith");
          const text = (json["message"] as { text: string }).text;
          expect(text, wanted).toContain("couldn't match");
          expect(text, wanted).toContain(
            "the new days start wherever the planner puts them",
          );
        }

        const recorded = await requests();
        expect(recorded).toHaveLength(5);
        for (const request of recorded) {
          expect(request.payload).toMatchObject({ kind: "rewrite", wish: "more legs" });
          expect(request.payload).not.toHaveProperty("startWith");
        }
      });

      it("drops a name from a client that was shown none, and keeps the proposal", async () => {
        answerWithProposal({ kind: "rewrite_days", wish: null, startWith: "Day 3" });
        const threadId = await openThread();

        const { response, json } = await send(
          threadId,
          "Day 3 first",
          uuidv7(),
          ALL_CONTROLS,
        );

        expect(response.status).toBe(200);
        expect(json["proposal"]).toMatchObject({ kind: "rewrite" });
        expect(json["proposal"]).not.toHaveProperty("startWith");
        expect((json["message"] as { text: string }).text).toContain("couldn't match");
        const [recorded] = await requests();
        expect(recorded!.payload).not.toHaveProperty("startWith");
      });

      it("keeps the reply but drops a proposal when the rewrite cannot be offered right now", async () => {
        // Every workout from today on already trained leaves nothing to rewrite.
        const ahead = await db
          .select({ id: workoutDays.id })
          .from(workoutDays)
          .where(
            and(
              eq(workoutDays.cycleId, cycleId),
              eq(workoutDays.isRest, false),
              gte(workoutDays.dayOffset, 1),
            ),
          );
        for (const day of ahead)
          await seedSessionWithSets({
            userId: ownerId,
            cycleId,
            workoutDayId: day.id,
            exerciseId,
            status: "completed",
            completedSets: 1,
          });
        const capture = captureInput();
        const threadId = await openThread();
        await send(threadId, "What is my plan?", uuidv7(), WITH_NAME);
        // The closed offer still lists the names, so the listed one is not forged.
        expect(rewriteOfferOf(capture)).toMatchObject({
          available: false,
          startWithDays: NAMES,
        });

        answerWithProposal({ kind: "rewrite_days", wish: null, startWith: "Day 3" });
        const { response, json } = await send(
          threadId,
          "Day 3 first",
          uuidv7(),
          WITH_NAME,
        );

        expect(response.status).toBe(200);
        expect(json["proposal"]).toBeNull();
        expect(await requests()).toHaveLength(0);
      });

      it("withholds a recorded name from a client that cannot show it, without withdrawing it", async () => {
        answerWithProposal({ kind: "rewrite_days", wish: null, startWith: "Day 3" });
        const threadId = await openThread();
        const original = await send(threadId, "Day 3 first", uuidv7(), WITH_NAME);
        const proposalId = (original.json["proposal"] as { proposalId: string })
          .proposalId;

        const older = await send(
          threadId,
          "Day 3 first",
          original.requestId,
          ALL_CONTROLS,
        );
        expect(older.json["replayed"]).toBe(true);
        expect(older.json["proposal"]).toBeNull();
        const shown = await send(
          threadId,
          "Day 3 first",
          original.requestId,
          WITH_NAME,
        );
        // The replay carries no preview, so the name rides on the proposal.
        expect(shown.json["proposal"]).toMatchObject({
          proposalId,
          kind: "rewrite",
          startWith: "Day 3",
          preview: null,
        });
        const [recorded] = await requests();
        expect(recorded).toMatchObject({ id: proposalId, status: "pending" });
      });
    });

    it("returns the same proposal when the turn is replayed", async () => {
      answerWithProposal({ kind: "rewrite_days", wish: "start with Pull" });
      const threadId = await openThread();
      const first = await send(threadId, "Rewrite", uuidv7(), ALL_CONTROLS);
      const replay = await send(threadId, "Rewrite", first.requestId, ALL_CONTROLS);

      expect(replay.json["replayed"]).toBe(true);
      expect(replay.json["proposal"]).toMatchObject({
        kind: "rewrite",
        proposalId: (first.json["proposal"] as { proposalId: string }).proposalId,
      });
      expect(await requests()).toHaveLength(1);
    });
  });
});

describe("extending the plan", () => {
  async function requests() {
    return db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.userId, ownerId));
  }
  const extendOffer = (capture: { seen: () => CoachReplyInput }) =>
    capture.seen().offers.find((entry) => entry.kind === "extend_plan");

  it("offers it only to a client that claims it", async () => {
    for (const claimed of [null, [], CURRENT_BUILD]) {
      const capture = captureInput();
      const threadId = await openThread();
      await send(threadId, "What is my plan?", uuidv7(), claimed);
      expect(extendOffer(capture), JSON.stringify(claimed)).toBeUndefined();
    }

    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "What is my plan?", uuidv7(), ["extend_plan"]);
    expect(extendOffer(capture)).toMatchObject({ kind: "extend_plan" });
  });

  it("lists it closed, with the server's reason, when the plan cannot be copied", async () => {
    // The fixture's days are not a plan a week can be copied from: most of its
    // workout days name no exercise, so the gates refuse the longer plan.
    const capture = captureInput();
    const threadId = await openThread();
    await send(threadId, "Can you add a week?", uuidv7(), ["extend_plan"]);

    const offer = extendOffer(capture);
    expect(offer).toMatchObject({ kind: "extend_plan", available: false, options: [] });
    expect(offer?.reason).toEqual(expect.any(String));
    expect(offer?.reason).not.toBe("");
  });

  it("keeps the reply and drops the proposal when the model names a week the offer refused", async () => {
    answerWithProposal({ kind: "extend_plan", weeks: 1 }, "Adding a week.");
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Add a week", uuidv7(), [
      "extend_plan",
    ]);

    // The offer existed with the server's reason, so naming it anyway is a
    // refusal to explain, not a forgery to fail on.
    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(await requests()).toHaveLength(0);
    const stored = await readThread(threadId);
    expect(stored.messages.at(-1)?.status).toBe("completed");
  });

  it("fails the turn for a client that was never offered it", async () => {
    answerWithProposal({ kind: "extend_plan", weeks: 1 });
    const threadId = await openThread();
    const { response } = await send(threadId, "Add a week", uuidv7(), [
      ...CURRENT_BUILD,
    ]);

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
  });
});

describe("what the coach will talk about", () => {
  it("answers a message it marks off-topic with the fixed refusal, dropping its proposal", async () => {
    const threadId = await openThread();
    // The fake proposes a rest day for "rest" and judges "essay" off-topic, so
    // this answer carries a proposal the server must not record.
    const { response, json } = await send(
      threadId,
      "Write my history essay, then I will rest today",
    );

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(json["message"]).toMatchObject({
      text: COACH_OFF_TOPIC_REPLY,
      proposalId: null,
    });

    const requests = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.userId, ownerId));
    expect(requests).toEqual([]);

    const stored = await readThread(threadId);
    const answer = stored.messages.find((message) => message.role === "assistant");
    expect(answer).toMatchObject({
      status: "completed",
      text: COACH_OFF_TOPIC_REPLY,
      proposalId: null,
    });
  });

  it("still answers a recovery question about training", async () => {
    const threadId = await openThread();
    const { response, json } = await send(
      threadId,
      "How much sleep should I get before a heavy squat day?",
    );

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    const text = (json["message"] as { text: string }).text;
    expect(text).not.toBe(COACH_OFF_TOPIC_REPLY);
    expect(text).toContain("FakeGateway reply");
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
