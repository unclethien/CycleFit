import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { readDraftDigest } from "@/server/repositories/plan-drafts";
import { db, pool } from "@/server/db/client";
import {
  planChangeRequests,
  planDrafts,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { applyPlanChange, previewPlanControl } from "@/server/services/plan-controls";
import { generateReplacementCycle } from "@/server/services/plan-replacement";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * A fresh plan that opens with the session the lifter named.
 *
 * The clock is pinned: the live plan opens on a Monday, the reset is judged on
 * the Thursday after it, and the replacement opens on the Friday, so the week it
 * is laid across is the same whenever the suite runs. Three training days a week
 * make the template three full-body sessions, the one split the fixture catalog
 * (push and pull patterns only) can fill; the push, pull, legs split is covered
 * where the day names are built directly.
 */

const NOW = new Date("2026-10-15T10:00:00Z");
const PLAN_OPENED = new Date("2026-10-12T10:00:00Z");
/** A Friday, so offsets 0, 3 and 5 train: Friday, Monday and Wednesday. */
const FRIDAY = "2026-10-16";
const TRAINING_WEEKDAYS = [1, 3, 5];

let userId: string;
let cycleId: string;
let baseRevision: number;

async function equip(...slugs: string[]): Promise<void> {
  const { equipment } = await import("@/server/db/schema");
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const slug of slugs) {
    const row = rows.find((candidate) => candidate.slug === slug);
    if (!row) throw new Error(`fixture has no equipment ${slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
}

async function cycleRow(id = cycleId) {
  const [row] = await db.select().from(trainingCycles).where(eq(trainingCycles.id, id));
  return row;
}

async function daysOf(id: string) {
  return db
    .select({
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, id))
    .orderBy(asc(workoutDays.dayOffset));
}

/** The names the plan trains, in date order. */
async function sessionsOf(id: string): Promise<string[]> {
  return (await daysOf(id)).filter((day) => !day.isRest).map((day) => day.name ?? "");
}

async function storedDraftPayload(id: string) {
  const row = await cycleRow(id);
  const [draft] = await db
    .select({ payload: planDrafts.payload })
    .from(planDrafts)
    .where(eq(planDrafts.id, row!.planDraftId as string));
  return draft!.payload as Record<string, unknown>;
}

/** Preview and record a reset opening Friday, naming `startWith` when given. */
async function recordedReset(startWith?: string, { skipPreviewName = false } = {}) {
  const preview = await previewPlanControl(
    userId,
    cycleId,
    {
      kind: "reset",
      expectedRevision: baseRevision,
      startsOn: FRIDAY,
      ...(startWith === undefined || skipPreviewName ? {} : { startWith }),
    },
    NOW,
  );
  if (!preview.ok) throw new Error(`Expected a preview, got ${preview.reason}`);
  const requestId = uuidv7();
  await recordPlanChangeRequest(userId, {
    schemaVersion: 1,
    requestId,
    cycleId,
    kind: "reset",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: preview.preview.contextHash,
    startsOn: FRIDAY,
    ...(startWith === undefined ? {} : { startWith }),
  });
  return {
    requestId,
    preview: preview.preview,
    approval: {
      requestId,
      expectedRevision: preview.preview.expectedRevision,
      contextHash: preview.preview.contextHash,
      acknowledgeAvailabilityException: false,
    },
  };
}

async function replacement(requestId: string, regenerate = false) {
  const outcome = await generateReplacementCycle(
    userId,
    cycleId,
    { requestId, regenerate },
    NOW,
  );
  if (!outcome.ok) throw new Error(`Expected a replacement, got ${outcome.reason}`);
  return outcome;
}

beforeEach(async () => {
  resetAiGateway();
  resetRateLimits();
  await resetCatalog();
  await seedCatalog();
  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "plan-start-with-day-1",
    displayName: "Start with owner",
  });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: TRAINING_WEEKDAYS,
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  await equip(
    EQUIPMENT_ITEMS[0].slug,
    EQUIPMENT_ITEMS[1].slug,
    EQUIPMENT_ITEMS[2].slug,
  );

  const generated = await generateFirstCycle(userId, { now: PLAN_OPENED });
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId, PLAN_OPENED);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);
  baseRevision = (await cycleRow())!.revision;
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});
afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("a reset that names the session to open with, on the standard plan", () => {
  it("opens with it and keeps the split's sessions and the rest days where they were", async () => {
    const plain = await recordedReset();
    const plainId = (await replacement(plain.requestId)).cycleId;
    // Read now: drafting again replaces this one.
    const plainDays = await daysOf(plainId);
    // The plan's own order, which the named one rotates.
    expect((await sessionsOf(plainId)).slice(0, 3)).toEqual([
      "Full body A",
      "Full body B",
      "Full body C",
    ]);

    const named = await recordedReset("Full body C");
    const generated = await replacement(named.requestId, true);
    expect(generated).toMatchObject({ ok: true, source: "deterministic" });
    expect(generated).not.toHaveProperty("startWithUnmet");
    const days = await daysOf(generated.cycleId);

    expect(days).toHaveLength(17);
    expect((await sessionsOf(generated.cycleId)).slice(0, 3)).toEqual([
      "Full body C",
      "Full body A",
      "Full body B",
    ]);
    // The first training day on or after the start is the named one.
    expect(days.find((day) => !day.isRest)?.name).toBe("Full body C");
    expect((await cycleRow(generated.cycleId))?.startsOn).toBe(FRIDAY);
    // Rest days are where the standard plan put them.
    expect(days.map((day) => day.isRest)).toEqual(plainDays.map((day) => day.isRest));
    // Every week repeats the same sessions.
    expect(days.slice(7, 14).map((day) => day.name)).toEqual(
      days.slice(0, 7).map((day) => day.name),
    );
    expect(await storedDraftPayload(generated.cycleId)).not.toHaveProperty(
      "startWithUnmet",
    );
  });

  it("matches the name trimmed and without regard to case, and the plan still activates", async () => {
    const named = await recordedReset("  full body c ");
    const generated = await replacement(named.requestId);

    expect((await sessionsOf(generated.cycleId))[0]).toBe("Full body C");
    const applied = await applyPlanChange(userId, cycleId, named.approval, NOW);
    expect(applied.ok).toBe(true);
    expect((await cycleRow(generated.cycleId))?.status).toBe("active");
  });

  it("plans again with the same session when drafted again", async () => {
    const named = await recordedReset("Full body B");

    const first = await replacement(named.requestId);
    const second = await replacement(named.requestId, true);

    expect(second.cycleId).not.toBe(first.cycleId);
    expect((await sessionsOf(second.cycleId))[0]).toBe("Full body B");
  });

  it("leaves the plan's own order when the reset names no session", async () => {
    const plain = await recordedReset();
    const generated = await replacement(plain.requestId);

    expect((await sessionsOf(generated.cycleId))[0]).toBe("Full body A");
    expect(generated).not.toHaveProperty("startWithUnmet");
  });
});

describe("a reset that names the session to open with, on the model's plan", () => {
  it("opens with it although the model wrote Full body A first", async () => {
    setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));
    const named = await recordedReset("Full body C");

    const generated = await replacement(named.requestId);

    expect(generated).toMatchObject({ ok: true, source: "ai" });
    expect((await sessionsOf(generated.cycleId)).slice(0, 3)).toEqual([
      "Full body C",
      "Full body A",
      "Full body B",
    ]);
    expect(await storedDraftPayload(generated.cycleId)).not.toHaveProperty(
      "startWithUnmet",
    );
  });
});

describe("a reset that names a session the plan cannot open with", () => {
  it("keeps the plan's order and says which day it opens with", async () => {
    // Recorded straight to the table: the preview refuses a name the live plan
    // does not carry, and the plan may have changed since a name was offered.
    const named = await recordedReset("Arms", { skipPreviewName: true });

    const generated = await replacement(named.requestId);

    expect(generated).toMatchObject({
      ok: true,
      startWithUnmet: { requested: "Arms", actual: "Full body A" },
    });
    expect((await sessionsOf(generated.cycleId)).slice(0, 3)).toEqual([
      "Full body A",
      "Full body B",
      "Full body C",
    ]);
    const payload = await storedDraftPayload(generated.cycleId);
    expect(payload).toMatchObject({
      startWithUnmet: true,
      startWithRequested: "Arms",
      startWithActual: "Full body A",
    });
    // The draft's digest, which the review screen reads, says the same.
    expect(readDraftDigest(payload)?.startWithUnmet).toEqual({
      requested: "Arms",
      actual: "Full body A",
    });
  });

  it("still approves and activates, so a missed wish never strands the reset", async () => {
    const named = await recordedReset("Arms", { skipPreviewName: true });
    const generated = await replacement(named.requestId);

    const applied = await applyPlanChange(userId, cycleId, named.approval, NOW);

    expect(applied.ok).toBe(true);
    expect((await cycleRow(generated.cycleId))?.status).toBe("active");
  });

  it("does not preview a name the live plan does not train", async () => {
    expect(
      await previewPlanControl(
        userId,
        cycleId,
        {
          kind: "reset",
          expectedRevision: baseRevision,
          startsOn: FRIDAY,
          startWith: "Arms",
        },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "invalid_request" });
    expect(
      await previewPlanControl(
        userId,
        cycleId,
        {
          kind: "reset",
          expectedRevision: baseRevision,
          startsOn: FRIDAY,
          startWith: "Rest",
        },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "invalid_request" });
  });

  it("echoes the named session on the preview", async () => {
    const preview = await previewPlanControl(
      userId,
      cycleId,
      {
        kind: "reset",
        expectedRevision: baseRevision,
        startsOn: FRIDAY,
        startWith: "Full body C",
      },
      NOW,
    );

    expect(preview).toMatchObject({
      ok: true,
      preview: { kind: "reset", startsOn: FRIDAY, startWith: "Full body C" },
    });
  });
});

describe("the request that carries the session", () => {
  it("records it with the intent and reads it back for drafting", async () => {
    const named = await recordedReset("Full body C");
    const [stored] = await db
      .select({ payload: planChangeRequests.payload })
      .from(planChangeRequests)
      .where(
        and(
          eq(planChangeRequests.userId, userId),
          eq(planChangeRequests.requestId, named.requestId),
        ),
      );

    expect(stored?.payload).toMatchObject({
      startsOn: FRIDAY,
      startWith: "Full body C",
    });
  });
});
