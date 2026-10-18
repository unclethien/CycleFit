import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type * as CycleEditor from "@/server/repositories/cycle-editor";

import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import type { PlanGenerationInput } from "@/domain/planning/contract";
import { db, pool as dbPool } from "@/server/db/client";
import {
  aiRuns,
  equipment,
  planDrafts,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
} from "@/server/db/schema";
import {
  aiRunWriter,
  type AiRunWriter,
  type FinishRunInput,
} from "@/server/repositories/ai-runs";
import { deleteDraftCycle } from "@/server/repositories/cycle-editor";
import {
  PLANNER_TOTAL_DEADLINE_MS,
  PLANNER_TRANSPORT_POLICY,
} from "@/server/ai/gateway/omnirouter-gateway";
import { lockDraftCycle } from "@/server/repositories/plan-drafts";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * Planning that overlaps itself: two requests at once, a request replayed after
 * the connection dropped, a regenerate that fails halfway, a draft decided while
 * a new one is being written. Every claim is about what is left in the database,
 * because that is what a user is left with.
 */

const failures = vi.hoisted(() => ({ nextCreate: false }));
vi.mock("@/server/repositories/cycle-editor", async (importOriginal) => {
  const original = await importOriginal<typeof CycleEditor>();
  return {
    ...original,
    createCycle: (async (...args: Parameters<typeof original.createCycle>) => {
      if (failures.nextCreate) {
        failures.nextCreate = false;
        throw new Error("write failed");
      }
      return original.createCycle(...args);
    }) as typeof original.createCycle,
  };
});

let userId: string;

const startsOnWeekday = new Date().getUTCDay();
const AVAILABLE_DAYS = [
  startsOnWeekday,
  (startsOnWeekday + 2) % 7,
  (startsOnWeekday + 4) % 7,
];

async function equip(...slugs: string[]): Promise<void> {
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const slug of slugs) {
    const row = rows.find((candidate) => candidate.slug === slug);
    if (!row) throw new Error(`fixture has no equipment ${slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
}

const draftsOf = () =>
  db
    .select({ id: planDrafts.id, status: planDrafts.status })
    .from(planDrafts)
    .where(eq(planDrafts.userId, userId))
    .orderBy(planDrafts.createdAt);

const runsOf = () =>
  db
    .select({ id: aiRuns.id, status: aiRuns.status, metadata: aiRuns.costMetadata })
    .from(aiRuns)
    .where(eq(aiRuns.userId, userId))
    .orderBy(aiRuns.startedAt);

const cyclesOf = () =>
  db
    .select({ id: trainingCycles.id, status: trainingCycles.status })
    .from(trainingCycles)
    .where(eq(trainingCycles.userId, userId));

/**
 * A run writer whose runs stay open until `release` is called, so a test can
 * act while the model is "still working".
 */
function heldRuns() {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opened!: () => void;
  const open = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const writer: AiRunWriter = {
    async startRun(input) {
      const id = await aiRunWriter.startRun(input);
      opened();
      return id;
    },
    async finishRun(runId: string, input: FinishRunInput) {
      await released;
      await aiRunWriter.finishRun(runId, input);
    },
  };
  return { writer, release, open };
}

/** Counts the runs a gateway opens, which is the number of model calls made. */
function countingRuns() {
  const state = { started: 0 };
  const writer: AiRunWriter = {
    startRun(input) {
      state.started += 1;
      return aiRunWriter.startRun(input);
    },
    finishRun: aiRunWriter.finishRun,
  };
  return { writer, state };
}

beforeEach(async () => {
  failures.nextCreate = false;
  resetAiGateway();
  await resetCatalog();
  await db.delete(users);
  await seedCatalog();

  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "planner-atomicity-1",
    displayName: "Planner",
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
  await equip(
    EQUIPMENT_ITEMS[0].slug,
    EQUIPMENT_ITEMS[1].slug,
    EQUIPMENT_ITEMS[2].slug,
  );
});

afterAll(async () => {
  resetAiGateway();
  await resetCatalog();
  await db.delete(users);
  await dbPool.end();
});

describe("one planner run at a time", () => {
  it("turns a second request away while the first is still planning, and calls the model once", async () => {
    const held = heldRuns();
    setAiGatewayForTests(new FakeGateway({ runs: held.writer }));

    const first = generateFirstCycle(userId, { requestId: "request-1" });
    await held.open;

    expect(await generateFirstCycle(userId, { requestId: "request-2" })).toEqual({
      ok: false,
      reason: "planning_in_progress",
    });

    held.release();
    const outcome = await first;
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(await draftsOf()).toEqual([expect.objectContaining({ status: "draft" })]);
    expect(await cyclesOf()).toHaveLength(1);
    expect(await runsOf()).toEqual([expect.objectContaining({ status: "succeeded" })]);
  });

  it("calls the model once when two requests claim the planner at the same instant", async () => {
    // Both requests are held at the claim until both have arrived, so only the
    // per-user lock stands between them and two model calls. The run stays open
    // until the turned-away request has been answered.
    let arrived = 0;
    let bothArrived!: () => void;
    const together = new Promise<void>((resolve) => {
      bothArrived = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writer: AiRunWriter = {
      async startRun(input) {
        arrived += 1;
        if (arrived === 2) bothArrived();
        await together;
        return aiRunWriter.startRun(input);
      },
      async finishRun(runId: string, input: FinishRunInput) {
        await released;
        await aiRunWriter.finishRun(runId, input);
      },
    };
    setAiGatewayForTests(new FakeGateway({ runs: writer }));

    const first = generateFirstCycle(userId, { requestId: "request-1" });
    const second = generateFirstCycle(userId, { requestId: "request-2" });
    // Whichever lost the claim is answered while the winner is still planning.
    setTimeout(release, 400);
    const outcomes = await Promise.all([first, second]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([
      { ok: false, reason: "planning_in_progress" },
    ]);
    // One run row is one model call.
    expect(await runsOf()).toHaveLength(1);
    expect(await draftsOf()).toHaveLength(1);
    expect(await cyclesOf()).toHaveLength(1);
  });

  it("is not blocked by a run that was left open past its lease", async () => {
    await db.insert(aiRuns).values({
      id: uuidv7(),
      userId,
      task: "plan_generation",
      requestedModel: "planner",
      status: "running",
      startedAt: new Date(Date.now() - 10 * 60_000),
    });
    setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));

    const outcome = await generateFirstCycle(userId);

    expect(outcome).toMatchObject({ ok: true, source: "ai" });
    expect((await runsOf()).map((run) => run.status)).toEqual(["timeout", "succeeded"]);
  });

  it("still counts a run that is past the planner's own deadline but inside its lease", async () => {
    expect(PLANNER_TRANSPORT_POLICY.totalDeadlineMs).toBe(PLANNER_TOTAL_DEADLINE_MS);
    await db.insert(aiRuns).values({
      id: uuidv7(),
      userId,
      task: "plan_generation",
      requestedModel: "planner",
      status: "running",
      startedAt: new Date(Date.now() - (PLANNER_TOTAL_DEADLINE_MS + 10_000)),
    });
    const counted = countingRuns();
    setAiGatewayForTests(new FakeGateway({ runs: counted.writer }));

    expect(await generateFirstCycle(userId)).toEqual({
      ok: false,
      reason: "planning_in_progress",
    });
    expect(await runsOf()).toEqual([expect.objectContaining({ status: "running" })]);
  });

  it("plans afresh for a request id whose earlier run wrote no draft", async () => {
    const waiting = await generateFirstCycle(userId);
    if (!waiting.ok) throw new Error("expected a cycle");

    // The model answers, the write fails, and nothing is drafted.
    failures.nextCreate = true;
    await expect(
      generateFirstCycle(userId, { requestId: "request-1", regenerate: true }),
    ).rejects.toThrow("write failed");

    const retried = await generateFirstCycle(userId, {
      requestId: "request-1",
      regenerate: true,
    });

    if (!retried.ok || retried.existing) throw new Error("expected a fresh plan");
    expect(retried.cycleId).not.toBe(waiting.cycleId);
    expect(await cyclesOf()).toEqual([{ id: retried.cycleId, status: "draft" }]);
  });

  it("does not plan twice for a request id that already ran", async () => {
    const counted = countingRuns();
    setAiGatewayForTests(new FakeGateway({ runs: counted.writer }));

    const first = await generateFirstCycle(userId, { requestId: "request-1" });
    if (!first.ok) throw new Error("expected a cycle");
    const replay = await generateFirstCycle(userId, {
      requestId: "request-1",
      regenerate: true,
    });

    expect(replay).toEqual({ ok: true, existing: true, cycleId: first.cycleId });
    expect(counted.state.started).toBe(1);
    expect((await runsOf())[0]?.metadata).toMatchObject({
      plannerRequestId: "request-1",
    });
  });

  it("plans from the template when the gateway throws instead of answering", async () => {
    class ThrowingGateway extends FakeGateway {
      override generateWorkoutPlan(
        _input: PlanGenerationInput,
      ): ReturnType<FakeGateway["generateWorkoutPlan"]> {
        return Promise.reject(new Error("connection reset"));
      }
    }
    setAiGatewayForTests(new ThrowingGateway({ runs: aiRunWriter }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const outcome = await generateFirstCycle(userId);

    expect(outcome).toMatchObject({ ok: true, source: "deterministic" });
    expect(await cyclesOf()).toHaveLength(1);
  });

  it("does not turn a defect in the planner call into a template plan", async () => {
    class BrokenGateway extends FakeGateway {
      override generateWorkoutPlan(
        _input: PlanGenerationInput,
      ): ReturnType<FakeGateway["generateWorkoutPlan"]> {
        return Promise.reject(new TypeError("cannot read properties of undefined"));
      }
    }
    setAiGatewayForTests(new BrokenGateway({ runs: aiRunWriter }));

    await expect(generateFirstCycle(userId)).rejects.toBeInstanceOf(TypeError);
    expect(await cyclesOf()).toEqual([]);
  });
});

describe("regenerating a waiting draft", () => {
  it("leaves the previous draft untouched when writing the new one fails", async () => {
    const first = await generateFirstCycle(userId);
    if (!first.ok) throw new Error("expected a cycle");
    const before = await draftsOf();

    failures.nextCreate = true;
    await expect(generateFirstCycle(userId, { regenerate: true })).rejects.toThrow(
      "write failed",
    );

    expect(await cyclesOf()).toEqual([{ id: first.cycleId, status: "draft" }]);
    expect(await draftsOf()).toEqual(before);
    expect(before[0]?.status).toBe("draft");
  });

  it("keeps the new plan out when the draft was thrown away while it was written", async () => {
    const waiting = await generateFirstCycle(userId);
    if (!waiting.ok) throw new Error("expected a cycle");

    const second = heldRuns();
    setAiGatewayForTests(new FakeGateway({ runs: second.writer }));
    const regenerating = generateFirstCycle(userId, { regenerate: true });
    await second.open;
    expect(await deleteDraftCycle(userId, waiting.cycleId)).toBe(true);
    second.release();

    expect(await regenerating).toEqual({ ok: false, reason: "draft_changed" });
    expect(await cyclesOf()).toEqual([]);
    expect((await draftsOf()).map((draft) => draft.status)).not.toContain("draft");
  });

  it("does not replace a draft that went live while the new plan was written", async () => {
    const waiting = await generateFirstCycle(userId);
    if (!waiting.ok) throw new Error("expected a cycle");

    const held = heldRuns();
    setAiGatewayForTests(new FakeGateway({ runs: held.writer }));
    const regenerating = generateFirstCycle(userId, { regenerate: true });
    await held.open;
    expect(await activateCycle(userId, waiting.cycleId)).toMatchObject({ ok: true });
    held.release();

    expect(await regenerating).toEqual({ ok: false, reason: "already_active" });
    expect(await cyclesOf()).toEqual([{ id: waiting.cycleId, status: "active" }]);
  });
});

describe("a regenerate commit meeting a decision on the draft it replaces", () => {
  /** Waits until some backend is blocked on a lock, so the commit is known to be queued. */
  async function untilSomeoneWaitsOnALock(): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const waiting = await db.execute<{ waiting: string }>(
        sql`select count(*)::text as waiting from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (Number(waiting.rows[0]?.waiting ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("the regenerate commit never queued behind the draft's cycle");
  }

  it("takes the cycle before the draft, so a decision made meanwhile waits instead of deadlocking", async () => {
    const waiting = await generateFirstCycle(userId);
    if (!waiting.ok) throw new Error("expected a cycle");

    let regenerating!: ReturnType<typeof generateFirstCycle>;
    await db.transaction(async (tx) => {
      // The deciding side's order: the draft's cycle first.
      expect(await lockDraftCycle(tx, userId, waiting.cycleId)).toBe(true);
      regenerating = generateFirstCycle(userId, { regenerate: true });
      await untilSomeoneWaitsOnALock();
      // Then the draft behind it. Were the commit holding the draft already,
      // this would wait on it while it waits on the cycle: a deadlock.
      await tx
        .update(planDrafts)
        .set({ status: "rejected" })
        .where(eq(planDrafts.userId, userId));
    });

    expect(await regenerating).toEqual({ ok: false, reason: "draft_changed" });
    expect((await draftsOf()).map((draft) => draft.status)).toEqual(["rejected"]);
  });
});

describe("starting a plan after its window", () => {
  it("refuses a draft whose last day is behind the user", async () => {
    const waiting = await generateFirstCycle(userId);
    if (!waiting.ok) throw new Error("expected a cycle");

    const longAfter = new Date(Date.now() + 60 * 86_400_000);

    expect(await activateCycle(userId, waiting.cycleId, longAfter)).toEqual({
      ok: false,
      reason: "window_passed",
    });
    expect(await cyclesOf()).toEqual([{ id: waiting.cycleId, status: "draft" }]);
  });

  it("still starts a draft whose first days have already passed", async () => {
    const waiting = await generateFirstCycle(userId);
    if (!waiting.ok) throw new Error("expected a cycle");

    const aWeekIn = new Date(Date.now() + 7 * 86_400_000);

    expect(await activateCycle(userId, waiting.cycleId, aWeekIn)).toMatchObject({
      ok: true,
    });
  });
});
