import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  planChangeRequests,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import {
  resetAiGateway,
  setAiGatewayForTests,
  type AiGateway,
  type CoachReplyInput,
} from "@/server/ai/gateway";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import type { CoachProposal } from "@/server/ai/gateway/types";
import { buildCoachMessages } from "@/server/ai/prompts/coach-v1";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyPlanChange } from "@/server/services/plan-controls";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * Kai adding weeks to a plan whose weeks can be copied, against the fake model.
 *
 * The plan is one the generator wrote, so the same gates that wrote it accept a
 * longer one. A Friday start is seventeen days: a week fits and two do not, so
 * the offer lists one count and a proposal for the other is a refusal rather
 * than a forgery. The coach routes read the process clock, which is held at that
 * Friday so the answers do not depend on the day the suite runs.
 */

const signedInUser = { id: "", displayName: "Extend fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const threads = await import("@/app/api/coach/threads/route");
const messages = await import("@/app/api/coach/threads/[threadId]/messages/route");

const FRIDAY = new Date("2026-10-16T09:00:00Z");
const CLAIMS = ["swap_days", "reschedule_days", "extend_plan"];

let userId: string;
let cycleId: string;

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
  return ((await response.json()) as { thread: { id: string } }).thread.id;
}

async function send(
  threadId: string,
  text: string,
  requestId = uuidv7(),
  capabilities: string[] = CLAIMS,
) {
  const response = await messages.POST(
    post(`/api/coach/threads/${threadId}/messages`, { requestId, text, capabilities }),
    { params: Promise.resolve({ threadId }) },
  );
  return {
    response,
    requestId,
    json: (await response.json()) as Record<string, unknown>,
  };
}

/** The fake model, answering with the proposal this test names. */
function answerWithProposal(proposal: CoachProposal | null): {
  seen: () => CoachReplyInput;
} {
  let captured: CoachReplyInput | null = null;
  const fake = new FakeGateway({ runs: aiRunWriter });
  setAiGatewayForTests({
    ...fake,
    coachReply: async (input, options) => {
      captured = input;
      const result = await fake.coachReply(input, options);
      return result.outcome === "ok"
        ? {
            ...result,
            data: {
              ...result.data,
              proposal,
              proposalReason: "You asked for more weeks on this plan.",
            },
          }
        : result;
    },
  } as AiGateway);
  return {
    seen: () => {
      if (captured === null) throw new Error("the gateway was never called");
      return captured;
    },
  };
}

async function requests() {
  return db
    .select()
    .from(planChangeRequests)
    .where(eq(planChangeRequests.userId, userId));
}

async function dayCount() {
  const rows = await db
    .select({ id: workoutDays.id })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId));
  return rows.length;
}

beforeEach(async () => {
  resetAiGateway();
  resetRateLimits();
  await resetCatalog();
  await seedCatalog();
  userId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values({
    id: userId,
    username: "coach-extend-plan-1",
    displayName: "Coach extend owner",
  });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: [2, 4, 6],
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  const { equipment } = await import("@/server/db/schema");
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const item of EQUIPMENT_ITEMS.slice(0, 3)) {
    const row = rows.find((candidate) => candidate.slug === item.slug)!;
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }

  const generated = await generateFirstCycle(userId, { now: FRIDAY });
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId, FRIDAY);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);

  // Only the date is held: timers and the connection pool keep running.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FRIDAY);
});

afterEach(async () => {
  vi.useRealTimers();
  resetAiGateway();
  await db.delete(users).where(eq(users.id, userId));
});
afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("a coach turn about extending a plan", () => {
  it("offers the weeks the plan has room for, each with the day it would then end on", async () => {
    const capture = answerWithProposal(null);
    const threadId = await openThread();
    await send(threadId, "Can you add a week?");

    const offer = capture.seen().offers.find((entry) => entry.kind === "extend_plan");
    // Seventeen days and a week is twenty-four; two weeks would be thirty-one.
    expect(offer).toEqual({
      kind: "extend_plan",
      available: true,
      reason: null,
      options: [{ weeks: 1, endsOn: "2026-11-08" }],
    });
    // The coach is told, in words, what the control does and the weeks it may name.
    const prompt = buildCoachMessages(capture.seen())
      .map((message) => message.content)
      .join("\n");
    expect(prompt).toContain("extend_plan adds whole weeks");
    expect(prompt).toContain('"extend":[{"weeks":1,"endsOn":"2026-11-08"}]');
  });

  it("records the proposed week as intent, with the days it adds, and changes nothing until approval", async () => {
    answerWithProposal({ kind: "extend_plan", weeks: 1 });
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Add a week");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toMatchObject({
      kind: "extend",
      cycleId,
      preview: {
        kind: "extend",
        weeks: 1,
        currentEndsOn: "2026-11-01",
        endsOn: "2026-11-08",
        dayCount: 24,
      },
    });
    const [recorded] = await requests();
    expect(recorded).toMatchObject({ kind: "extend", status: "pending" });
    expect(recorded!.payload).toMatchObject({ kind: "extend", weeks: 1 });
    expect(await dayCount()).toBe(17);

    const applied = await applyPlanChange(
      userId,
      cycleId,
      {
        requestId: recorded!.requestId,
        expectedRevision: recorded!.baseRevision,
        contextHash: recorded!.contextHash,
        acknowledgeAvailabilityException: false,
      },
      FRIDAY,
    );
    expect(applied).toMatchObject({
      ok: true,
      result: { kind: "extend", dayCount: 24 },
    });
    expect(await dayCount()).toBe(24);
    const [cycle] = await db
      .select({ endsOn: trainingCycles.endsOn })
      .from(trainingCycles)
      .where(and(eq(trainingCycles.id, cycleId)));
    expect(cycle?.endsOn).toBe("2026-11-08");
  });

  it("keeps the reply and drops the proposal when the model names weeks the offer did not list", async () => {
    answerWithProposal({ kind: "extend_plan", weeks: 2 });
    const threadId = await openThread();
    const { response, json } = await send(threadId, "Add two weeks");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(await requests()).toHaveLength(0);
    expect(await dayCount()).toBe(17);
  });

  it("fails the turn and records nothing for a client that was never offered it", async () => {
    answerWithProposal({ kind: "extend_plan", weeks: 1 });
    const threadId = await openThread();
    const { response } = await send(threadId, "Add a week", uuidv7(), [
      "swap_days",
      "reschedule_days",
    ]);

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
  });

  it("returns the same proposal on replay to a client that can show it, and withholds it from one that cannot", async () => {
    answerWithProposal({ kind: "extend_plan", weeks: 1 });
    const threadId = await openThread();
    const first = await send(threadId, "Add a week");
    const proposalId = (first.json["proposal"] as { proposalId: string }).proposalId;

    const shown = await send(threadId, "Add a week", first.requestId);
    expect(shown.json["replayed"]).toBe(true);
    expect(shown.json["proposal"]).toMatchObject({ proposalId, kind: "extend" });

    const withheld = await send(threadId, "Add a week", first.requestId, [
      "swap_days",
      "reschedule_days",
    ]);
    expect(withheld.json["replayed"]).toBe(true);
    expect(withheld.json["proposal"]).toBeNull();
    // Withheld is not withdrawn: it is still pending for a client that can show it.
    const [recorded] = await requests();
    expect(recorded).toMatchObject({
      id: proposalId,
      kind: "extend",
      status: "pending",
    });
    expect(await requests()).toHaveLength(1);
  });
});
