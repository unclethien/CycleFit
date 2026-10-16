import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { resetAiGateway } from "@/server/ai/gateway";
import { db, pool } from "@/server/db/client";
import {
  planDrafts,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import type * as ValidateModule from "@/domain/planning/validate-first-cycle";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * A reordered plan the gates refuse is not stored in the new order.
 *
 * No reordering of finished sessions among the days that already train breaks a
 * real gate, so the gates are made to refuse the one order under test: any plan
 * that opens with the session the lifter named. The original order, which the
 * same gates accepted a moment earlier, must survive with the miss recorded.
 */

vi.mock("@/domain/planning/validate-first-cycle", async (importOriginal) => {
  const actual = await importOriginal<typeof ValidateModule>();
  return {
    ...actual,
    validateFirstCycle: (
      ...args: Parameters<typeof actual.validateFirstCycle>
    ): ReturnType<typeof actual.validateFirstCycle> => {
      const [draft] = args;
      const first = draft.days.find((day) => !day.isRest);
      if (first?.name === "Full body C")
        return {
          ok: false,
          errors: [
            { gate: 9, path: "days[0].exercises", message: "refused for the test" },
          ],
        };
      return actual.validateFirstCycle(...args);
    },
  };
});

const NOW = new Date("2026-10-15T10:00:00Z");
const FRIDAY = "2026-10-16";

let userId: string;

beforeEach(async () => {
  resetAiGateway();
  await resetCatalog();
  await seedCatalog();
  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "plan-start-with-gates-1",
    displayName: "Start with gates owner",
  });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: [1, 3, 5],
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  const { equipment } = await import("@/server/db/schema");
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const item of EQUIPMENT_ITEMS) {
    const row = rows.find((candidate) => candidate.slug === item.slug);
    if (!row) throw new Error(`fixture has no equipment ${item.slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
});

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});
afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("a named opening session that breaks a gate", () => {
  it("keeps the original order and records the miss in the draft", async () => {
    const generated = await generateFirstCycle(userId, {
      now: NOW,
      startsOn: FRIDAY,
      startWith: "Full body C",
    });
    if (!generated.ok || generated.existing) throw new Error("expected a new draft");

    expect(generated.startWithUnmet).toEqual({
      requested: "Full body C",
      actual: "Full body A",
    });
    const sessions = await db
      .select({ name: workoutDays.name })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, generated.cycleId))
      .orderBy(asc(workoutDays.dayOffset));
    expect(sessions.filter((day) => day.name !== "Rest").slice(0, 3)).toEqual([
      { name: "Full body A" },
      { name: "Full body B" },
      { name: "Full body C" },
    ]);

    const [cycle] = await db
      .select({ planDraftId: trainingCycles.planDraftId })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, generated.cycleId));
    const [draft] = await db
      .select({ payload: planDrafts.payload })
      .from(planDrafts)
      .where(eq(planDrafts.id, cycle?.planDraftId as string));
    expect(draft?.payload).toMatchObject({
      startWithUnmet: true,
      startWithRequested: "Full body C",
      startWithActual: "Full body A",
    });
  });

  it("opens with a session the gates accept", async () => {
    const generated = await generateFirstCycle(userId, {
      now: NOW,
      startsOn: FRIDAY,
      startWith: "Full body B",
    });
    if (!generated.ok || generated.existing) throw new Error("expected a new draft");

    expect(generated).not.toHaveProperty("startWithUnmet");
    const [first] = await db
      .select({ name: workoutDays.name })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, generated.cycleId))
      .orderBy(asc(workoutDays.dayOffset))
      .limit(1);
    expect(first?.name).toBe("Full body B");
  });
});
