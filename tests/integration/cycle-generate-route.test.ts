import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { firstCycleDayCount } from "@/lib/cycles/cycle-length";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  equipment,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
} from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { resetAiGateway } from "@/server/ai/gateway";
import { activateCycle } from "@/server/services/cycle-activation";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * First-cycle generation at the HTTP boundary, against real Postgres.
 *
 * The service's own suite proves what gets written; what is left to prove here
 * is the contract the client codes against — which status code means "here is
 * your plan", which means "you already have one", and that a second call is
 * not a second plan. Only the auth guard is mocked.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const { POST: generateRoute } = await import("@/app/api/cycles/generate/route");

const weekday = new Date().getUTCDay();
const AVAILABLE_DAYS = [weekday, (weekday + 2) % 7, (weekday + 4) % 7];

/** The profile's zone is UTC, so today for this user is today in UTC. */
const TODAY = new Date().toISOString().slice(0, 10);

function daysFromToday(days: number): string {
  const date = new Date(`${TODAY}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function post(body?: unknown): Request {
  return new Request("http://localhost/api/cycles/generate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(async () => {
  resetAiGateway();
  authenticated = true;

  await resetCatalog();
  await db.delete(users);
  await seedCatalog();

  signedInUser.id = uuidv7();
  await db.insert(users).values({
    id: signedInUser.id,
    username: "cycle-generate-route-1",
    displayName: "Lifter",
  });
  await db.insert(userProfiles).values({
    userId: signedInUser.id,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: AVAILABLE_DAYS,
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });

  const [kit] = await db
    .select({ id: equipment.id })
    .from(equipment)
    .where(eq(equipment.slug, EQUIPMENT_ITEMS[0].slug));
  await db
    .insert(userEquipment)
    .values({ userId: signedInUser.id, equipmentId: kit?.id as string });
});

afterAll(async () => {
  resetAiGateway();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

describe("POST /api/cycles/generate", () => {
  it("turns an unauthenticated call away", async () => {
    authenticated = false;

    expect((await generateRoute(post())).status).toBe(401);
  });

  it("creates a cycle and reports what produced it", async () => {
    const response = await generateRoute(post());
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.source).toBe("deterministic");
    expect(typeof body.summary).toBe("string");
    expect(Array.isArray(body.warnings)).toBe(true);

    const [cycle] = await db
      .select({ userId: trainingCycles.userId })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, body.cycleId));
    expect(cycle?.userId).toBe(signedInUser.id);
  });

  it("points a second call at the plan already waiting", async () => {
    const first = await (await generateRoute(post())).json();
    const response = await generateRoute(post());
    const body = await response.json();

    // 200, not 201: nothing was created.
    expect(response.status).toBe(200);
    expect(body).toEqual({ cycleId: first.cycleId, existing: true });
  });

  it("plans again when the caller asks to regenerate", async () => {
    const first = await (await generateRoute(post())).json();
    const response = await generateRoute(post({ regenerate: true }));
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.cycleId).not.toBe(first.cycleId);
  });

  it("refuses a user who has not finished onboarding", async () => {
    await db
      .update(userProfiles)
      .set({ onboardedAt: null })
      .where(eq(userProfiles.userId, signedInUser.id));

    const response = await generateRoute(post());

    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("conflict");
  });

  it("refuses while a cycle is already live", async () => {
    const { cycleId } = await (await generateRoute(post())).json();
    expect(await activateCycle(signedInUser.id, cycleId)).toMatchObject({ ok: true });

    const response = await generateRoute(post());

    expect(response.status).toBe(409);
    expect((await response.json()).error.message).toMatch(/already have an active/i);
  });

  it("starts the cycle on the day the caller asked for", async () => {
    const startsOn = daysFromToday(7);
    const response = await generateRoute(post({ startsOn }));
    const body = await response.json();

    expect(response.status).toBe(201);

    const [cycle] = await db
      .select({ startsOn: trainingCycles.startsOn, endsOn: trainingCycles.endsOn })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, body.cycleId));
    expect(cycle?.startsOn).toBe(startsOn);
    // A first cycle runs through a Sunday at least 13 days out, both ends included.
    expect(cycle?.endsOn).toBe(daysFromToday(6 + firstCycleDayCount(startsOn)));
  });

  it("starts today when the caller names no day", async () => {
    const body = await (await generateRoute(post())).json();

    const [cycle] = await db
      .select({ startsOn: trainingCycles.startsOn })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, body.cycleId));
    expect(cycle?.startsOn).toBe(TODAY);
  });

  it("refuses a day that has already passed", async () => {
    const response = await generateRoute(post({ startsOn: daysFromToday(-1) }));

    // A cycle starting yesterday would open on day two with day one missed.
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toMatch(/cannot start in the past/i);
    expect(await db.select().from(trainingCycles)).toHaveLength(0);
  });

  it("refuses a day beyond the planning horizon", async () => {
    const response = await generateRoute(post({ startsOn: daysFromToday(31) }));

    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toMatch(/next 30 days/i);
    expect(await db.select().from(trainingCycles)).toHaveLength(0);
  });

  it("rejects a body that is not a generate request", async () => {
    const response = await generateRoute(post({ regenerate: "yes" }));

    expect(response.status).toBe(400);
  });
});
