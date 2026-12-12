import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { db, pool } from "@/server/db/client";
import {
  aiRuns,
  equipment,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
} from "@/server/db/schema";
import type * as AiQuota from "@/server/http/ai-quota";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { previewPlanControl } from "@/server/services/plan-controls";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * What spends the per-person planning budget, at the HTTP boundary.
 *
 * The budget is for the bill, so it is spent by a model call and by nothing
 * else: a replayed request, a draft that was already waiting and a plan the
 * template wrote cost nothing. A user whose budget is gone is still handed the
 * draft they have, and is refused only when the request would ask the model.
 * A reset ("Plan again") spends exactly one call, in its own route.
 *
 * The real quota is counted: `enforceAiQuota` is wrapped, never replaced, and a
 * call it answered with nothing is a spend.
 */

const spent = vi.hoisted(() => ({ planner: 0 }));

vi.mock("@/server/http/ai-quota", async (importOriginal) => {
  const actual = await importOriginal<typeof AiQuota>();
  return {
    ...actual,
    enforceAiQuota: (userId: string, kind: AiQuota.AiQuotaKind) => {
      const refused = actual.enforceAiQuota(userId, kind);
      if (refused === null && kind === "planner") spent.planner += 1;
      return refused;
    },
  };
});

const signedInUser = { id: "", displayName: "Quota fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const { enforceAiQuota } = await import("@/server/http/ai-quota");
const { POST: generateRoute } = await import("@/app/api/cycles/generate/route");
const { POST: replacementRoute } =
  await import("@/app/api/cycles/[cycleId]/changes/replacement/route");

const weekday = new Date().getUTCDay();
const AVAILABLE_DAYS = [weekday, (weekday + 2) % 7, (weekday + 4) % 7];

let userId: string;

function generate(body: Record<string, unknown> = {}): Promise<Response> {
  return generateRoute(
    new Request("http://localhost/api/cycles/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

function bindModel(): void {
  setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));
}

/** Spends the rest of the planning budget the way a burst of requests would. */
function exhaustPlannerBudget(): void {
  for (let calls = 0; calls < 1_000_000; calls += 1) {
    if (enforceAiQuota(userId, "planner") !== null) return;
  }
  throw new Error("the planning budget never ran out");
}

async function plannerRuns(): Promise<number> {
  return (await db.select().from(aiRuns).where(eq(aiRuns.userId, userId))).length;
}

async function cyclesOf(): Promise<number> {
  return (
    await db.select().from(trainingCycles).where(eq(trainingCycles.userId, userId))
  ).length;
}

beforeEach(async () => {
  resetAiGateway();
  resetRateLimits();
  spent.planner = 0;
  await resetCatalog();
  await seedCatalog();

  userId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values({
    id: userId,
    username: "planner-quota-1",
    displayName: "Quota owner",
  });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: AVAILABLE_DAYS,
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  const kit = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const item of EQUIPMENT_ITEMS.slice(0, 3)) {
    const row = kit.find((candidate) => candidate.slug === item.slug);
    if (!row) throw new Error(`fixture has no equipment ${item.slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

afterAll(async () => {
  resetAiGateway();
  await resetCatalog();
  await pool.end();
});

describe("the generate route's planning budget", () => {
  it("spends one call when the model is asked for a plan", async () => {
    bindModel();

    const response = await generate();

    expect(response.status).toBe(201);
    expect((await response.json()).source).toBe("ai");
    expect(spent.planner).toBe(1);
  });

  it("spends nothing when the template writes the plan", async () => {
    const response = await generate();

    expect(response.status).toBe(201);
    expect((await response.json()).source).toBe("deterministic");
    expect(spent.planner).toBe(0);
  });

  it("spends nothing when it hands back the draft already waiting", async () => {
    bindModel();
    const first = await (await generate()).json();

    const response = await generate();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cycleId: first.cycleId, existing: true });
    expect(spent.planner).toBe(1);
  });

  it("spends nothing on a replayed request", async () => {
    bindModel();
    const requestId = uuidv7();
    const first = await (await generate({ regenerate: true, requestId })).json();

    // The connection dropped and the client sent the same request again.
    const replayed = await generate({ regenerate: true, requestId });

    expect(replayed.status).toBe(200);
    expect(await replayed.json()).toEqual({ cycleId: first.cycleId, existing: true });
    expect(spent.planner).toBe(1);
    expect(await plannerRuns()).toBe(1);
  });

  it("still hands back the waiting draft once the budget is gone", async () => {
    bindModel();
    const first = await (await generate()).json();
    exhaustPlannerBudget();

    const response = await generate();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cycleId: first.cycleId, existing: true });
  });

  it("refuses a plan that needs the model once the budget is gone, writing nothing", async () => {
    bindModel();
    exhaustPlannerBudget();

    const response = await generate({ regenerate: true });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await response.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.message).toContain("planning requests");
    expect(await plannerRuns()).toBe(0);
    expect(await cyclesOf()).toBe(0);
  });
});

describe("a reset's planning budget", () => {
  it("spends exactly one call to plan the replacement", async () => {
    const generated = await generateFirstCycle(userId);
    if (!generated.ok)
      throw new Error(`fixture generation refused: ${generated.reason}`);
    const cycleId = generated.cycleId;
    const activated = await activateCycle(userId, cycleId);
    if (!activated.ok)
      throw new Error(`fixture activation refused: ${activated.reason}`);
    const [live] = await db
      .select({ revision: trainingCycles.revision })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    const preview = await previewPlanControl(userId, cycleId, {
      kind: "reset",
      expectedRevision: live?.revision ?? 0,
    });
    if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
    const requestId = uuidv7();
    await recordPlanChangeRequest(userId, {
      schemaVersion: 1,
      requestId,
      cycleId,
      kind: "reset",
      expectedRevision: preview.preview.expectedRevision,
      contextHash: preview.preview.contextHash,
    });
    bindModel();
    spent.planner = 0;

    const planned = await replacementRoute(
      new Request(`http://localhost/api/cycles/${cycleId}/changes/replacement`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId }),
      }),
      { params: Promise.resolve({ cycleId }) },
    );

    expect(planned.status).toBe(200);
    expect((await planned.json()).replacement).toMatchObject({
      ok: true,
      existing: false,
      source: "ai",
    });
    expect(spent.planner).toBe(1);
  });
});
