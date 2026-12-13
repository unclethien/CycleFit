import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { db, pool as dbPool } from "@/server/db/client";
import {
  aiRuns,
  bodyweightEntries,
  equipment,
  exercises,
  planDrafts,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { deleteDraftCycle } from "@/server/repositories/cycle-editor";
import { supersede } from "@/server/repositories/plan-drafts";
import { findPreferences, savePreferences } from "@/server/repositories/profile";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { loadPlanningContext } from "@/server/services/planning-context";
import type { PlanDraftPayload } from "@/domain/planning/contract";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import {
  budgetCeilingMinutes,
  budgetFloorMinutes,
  timedDay,
} from "@/domain/planning/fill-to-budget";
import { weekdayForOffset } from "@/domain/planning/validate-first-cycle";
import { dayCountOf, firstCycleDayCount, planWeeks } from "@/lib/cycles/cycle-length";
import { seedOwnedTreadmill } from "../fixtures/cardio-catalog";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * Generating, storing and approving a first cycle, against real Postgres.
 *
 * The claims worth proving here are the ones the safety chain rests on and
 * that no unit test can reach: that a generated plan lands as a draft nobody
 * has agreed to yet, that every rung of the fallback ladder still ends in a
 * usable cycle and leaves an honest `ai_runs` row behind, and that approval
 * re-asks the gate questions of the rows as they stand rather than trusting
 * the answers given at generation time.
 *
 * The gateway is bound through its test seam rather than through ENABLE_AI:
 * the failure branches are the point, and reaching them through the
 * environment would mean a real endpoint and a real key.
 */

let userId: string;

/** The cycle starts today, so the schedule is pinned to today's weekday. */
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

async function draftsOf(): Promise<
  { id: string; status: string; aiRunId: string | null; validationErrors: unknown }[]
> {
  return db
    .select({
      id: planDrafts.id,
      status: planDrafts.status,
      aiRunId: planDrafts.aiRunId,
      validationErrors: planDrafts.validationErrors,
    })
    .from(planDrafts)
    .where(eq(planDrafts.userId, userId))
    .orderBy(planDrafts.createdAt);
}

async function runsOf(): Promise<
  { id: string; status: string; task: string; userApproved: boolean | null }[]
> {
  return db
    .select({
      id: aiRuns.id,
      status: aiRuns.status,
      task: aiRuns.task,
      userApproved: aiRuns.userApproved,
    })
    .from(aiRuns)
    .where(eq(aiRuns.userId, userId))
    .orderBy(aiRuns.startedAt);
}

/** The generated cycle, or a failure the caller did not expect. */
async function generate(options: { regenerate?: boolean } = {}): Promise<string> {
  const outcome = await generateFirstCycle(userId, options);
  if (!outcome.ok) throw new Error(`generation refused: ${outcome.reason}`);
  return outcome.cycleId;
}

beforeEach(async () => {
  resetAiGateway();
  await resetCatalog();
  await db.delete(users);
  await seedCatalog();

  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "first-cycle-generation-1",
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

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  resetAiGateway();
  await resetCatalog();
  await db.delete(users);
  await dbPool.end();
});

describe("generateFirstCycle", () => {
  it("refuses a user who has not finished onboarding", async () => {
    await db
      .update(userProfiles)
      .set({ onboardedAt: null })
      .where(eq(userProfiles.userId, userId));

    const outcome = await generateFirstCycle(userId);

    expect(outcome).toEqual({ ok: false, reason: "not_onboarded" });
    expect(await draftsOf()).toEqual([]);
  });

  it("writes a deterministic cycle and a draft nobody has decided on", async () => {
    const outcome = await generateFirstCycle(userId);

    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");
    expect(outcome.source).toBe("deterministic");
    expect(outcome.summary).not.toBe("");

    const [drafted] = await draftsOf();
    expect(drafted?.status).toBe("draft");
    // No model was asked, so there is nothing to attribute the plan to.
    expect(drafted?.aiRunId).toBeNull();
    expect(await runsOf()).toEqual([]);

    const [cycle] = await db
      .select({
        status: trainingCycles.status,
        source: trainingCycles.source,
        planDraftId: trainingCycles.planDraftId,
      })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, outcome.cycleId));

    expect(cycle?.status).toBe("draft");
    expect(cycle?.source).toBe("deterministic");
    expect(cycle?.planDraftId).toBe(drafted?.id);
  });

  it("plans to a Sunday at least 13 days out and trains only on the weekdays the user offered", async () => {
    const cycleId = await generate();

    const [row] = await db
      .select({ startsOn: trainingCycles.startsOn, endsOn: trainingCycles.endsOn })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    const days = await db
      .select({ dayOffset: workoutDays.dayOffset, isRest: workoutDays.isRest })
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId));

    // Whatever weekday the suite runs on, the first cycle ends on a Sunday.
    const dayCount = firstCycleDayCount(row?.startsOn as string);
    expect(days).toHaveLength(dayCount);
    expect(new Set(days.map((day) => day.dayOffset)).size).toBe(dayCount);
    expect(dayCountOf(row?.startsOn as string, row?.endsOn as string)).toBe(dayCount);
    expect(new Date(`${row?.endsOn as string}T00:00:00Z`).getUTCDay()).toBe(0);
    expect(dayCount).toBeGreaterThanOrEqual(13);

    const training = days.filter((day) => !day.isRest);
    for (const week of planWeeks(dayCount)) {
      const inWeek = training.filter(
        (day) => day.dayOffset >= week.first && day.dayOffset <= week.last,
      ).length;
      if (week.last - week.first === 6) expect(inWeek).toBe(AVAILABLE_DAYS.length);
      else expect(inWeek).toBeLessThanOrEqual(AVAILABLE_DAYS.length);
    }
    for (const day of training) {
      const weekday = weekdayForOffset(row?.startsOn as string, day.dayOffset);
      expect(AVAILABLE_DAYS).toContain(weekday);
    }
  });

  describe("a chosen start date sets the first cycle's length", () => {
    beforeEach(() => {
      // A Saturday; only the Date is faked, the pool's driver needs real timers.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-09-26T12:00:00Z"));
    });

    it.each([
      ["a Monday", "2026-09-28", 14, "2026-10-11"],
      ["a Tuesday", "2026-09-29", 13, "2026-10-11"],
      ["a Wednesday", "2026-09-30", 19, "2026-10-18"],
      ["a Thursday", "2026-10-01", 18, "2026-10-18"],
      ["a Friday", "2026-10-02", 17, "2026-10-18"],
    ])(
      "%s start stores %i days ending %s",
      async (_day, startsOn, dayCount, endsOn) => {
        const outcome = await generateFirstCycle(userId, { startsOn });
        if (!outcome.ok) throw new Error(`generation refused: ${outcome.reason}`);

        const [row] = await db
          .select({ startsOn: trainingCycles.startsOn, endsOn: trainingCycles.endsOn })
          .from(trainingCycles)
          .where(eq(trainingCycles.id, outcome.cycleId));
        const days = await db
          .select({ dayOffset: workoutDays.dayOffset, isRest: workoutDays.isRest })
          .from(workoutDays)
          .where(eq(workoutDays.cycleId, outcome.cycleId));

        expect(row).toEqual({ startsOn, endsOn });
        expect(days).toHaveLength(dayCount);
      },
    );

    it.each([
      ["a Wednesday", "2026-09-30", 19],
      ["a Thursday", "2026-10-01", 18],
    ])(
      "a model's plan for %s start passes the gates at %i days",
      async (_day, startsOn, dayCount) => {
        setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));

        const outcome = await generateFirstCycle(userId, { startsOn });
        if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");
        expect(outcome.source).toBe("ai");

        const days = await db
          .select({ dayOffset: workoutDays.dayOffset })
          .from(workoutDays)
          .where(eq(workoutDays.cycleId, outcome.cycleId));
        expect(days).toHaveLength(dayCount);
        const [drafted] = await draftsOf();
        const [stored] = await db
          .select({ payload: planDrafts.payload })
          .from(planDrafts)
          .where(eq(planDrafts.id, drafted?.id ?? ""));
        expect((stored?.payload as PlanDraftPayload).days).toHaveLength(dayCount);
      },
    );
  });

  describe("for a user who has finished a cycle", () => {
    /** A Wednesday: a first-cycle plan from here is nineteen days, to 2026-11-01. */
    const WEDNESDAY = "2026-10-14";

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(`${WEDNESDAY}T12:00:00Z`));
      await db.insert(trainingCycles).values({
        id: uuidv7(),
        userId,
        status: "completed",
        startsOn: "2026-08-24",
        endsOn: "2026-09-06",
        source: "manual",
      });
    });

    async function storedLength(cycleId: string): Promise<number> {
      const days = await db
        .select({ dayOffset: workoutDays.dayOffset })
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, cycleId));
      const [row] = await db
        .select({ startsOn: trainingCycles.startsOn, endsOn: trainingCycles.endsOn })
        .from(trainingCycles)
        .where(eq(trainingCycles.id, cycleId));
      expect(dayCountOf(row?.startsOn as string, row?.endsOn as string)).toBe(
        days.length,
      );
      return days.length;
    }

    it("sizes a reset's replacement as a first cycle: 19 days from a Wednesday", async () => {
      const live = uuidv7();
      await db.insert(trainingCycles).values({
        id: live,
        userId,
        status: "active",
        startsOn: "2026-10-05",
        endsOn: "2026-10-18",
        source: "manual",
      });

      const outcome = await generateFirstCycle(userId, {
        replacement: true,
        startsOn: WEDNESDAY,
      });
      if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

      expect(await storedLength(outcome.cycleId)).toBe(19);
      const [replacement] = await db
        .select({ status: trainingCycles.status, endsOn: trainingCycles.endsOn })
        .from(trainingCycles)
        .where(eq(trainingCycles.id, outcome.cycleId));
      expect(replacement).toEqual({ status: "draft", endsOn: "2026-11-01" });
    });

    it("still plans fourteen days when nothing is being reset", async () => {
      const outcome = await generateFirstCycle(userId, { startsOn: WEDNESDAY });
      if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

      expect(await storedLength(outcome.cycleId)).toBe(14);
    });
  });

  describe("a schedule wish", () => {
    it("goes to the model alone, and only when there is one", async () => {
      const gateway = new FakeGateway({ runs: aiRunWriter });
      const asked = vi.spyOn(gateway, "generateWorkoutPlan");
      setAiGatewayForTests(gateway);

      await generate();
      await generate({ regenerate: true });
      const outcome = await generateFirstCycle(userId, {
        regenerate: true,
        wish: "start with Pull",
      });
      if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

      expect(asked.mock.calls[0]?.[0]).not.toHaveProperty("scheduleWish");
      expect(asked.mock.calls[2]?.[0].scheduleWish).toBe("start with Pull");
      expect(outcome.source).toBe("ai");
    });

    it("is ignored by the template the plan falls back to", async () => {
      setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter, failWith: "timeout" }));

      await generate();
      const wished = await generateFirstCycle(userId, {
        regenerate: true,
        wish: "start with Pull",
      });
      if (!wished.ok || wished.existing) throw new Error("expected a new cycle");

      expect(wished.source).toBe("deterministic");
      // The same template plan with or without the wish: it is not an input to it.
      const [first, second] = await draftsOf();
      const payloads = await db
        .select({ id: planDrafts.id, payload: planDrafts.payload })
        .from(planDrafts)
        .where(eq(planDrafts.userId, userId));
      const payloadOf = (id: string | undefined) =>
        payloads.find((row) => row.id === id)?.payload;
      expect(second?.status).toBe("draft");
      expect(first?.status).toBe("superseded");
      expect(payloadOf(second?.id)).toEqual(payloadOf(first?.id));
    });
  });

  it("starts the cycle on the user's calendar day, not on UTC's", async () => {
    // Half past ten at night in Chicago is already tomorrow in UTC. Only the
    // Date is faked: the pool's driver still needs real timers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-16T04:30:00Z"));
    await db
      .update(userProfiles)
      .set({ timezone: "America/Chicago" })
      .where(eq(userProfiles.userId, userId));

    const cycleId = await generate();

    const [cycle] = await db
      .select({ startsOn: trainingCycles.startsOn })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));

    expect(cycle?.startsOn).toBe("2026-03-15");
  });

  it("hands back the waiting draft rather than planning a second one", async () => {
    const first = await generate();
    const again = await generateFirstCycle(userId);

    expect(again).toEqual({ ok: true, existing: true, cycleId: first });
    expect(await draftsOf()).toHaveLength(1);
  });

  it("supersedes the waiting draft when asked to regenerate", async () => {
    const first = await generate();
    const second = await generate({ regenerate: true });

    expect(second).not.toBe(first);

    const drafts = await draftsOf();
    expect(drafts.map((draft) => draft.status)).toEqual(["superseded", "draft"]);

    // The replaced cycle goes with its draft; the draft row itself stays as the
    // record of what was proposed.
    const cycles = await db
      .select({ id: trainingCycles.id })
      .from(trainingCycles)
      .where(eq(trainingCycles.userId, userId));
    expect(cycles.map((cycle) => cycle.id)).toEqual([second]);
  });

  it("refuses while a cycle is already live", async () => {
    const cycleId = await generate();
    expect(await activateCycle(userId, cycleId)).toMatchObject({ ok: true });

    expect(await generateFirstCycle(userId)).toEqual({
      ok: false,
      reason: "already_active",
    });
  });
});

describe("the fallback ladder", () => {
  it("keeps the model's plan when it passes the gates", async () => {
    setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(outcome.source).toBe("ai");

    const [run] = await runsOf();
    expect(run).toMatchObject({ task: "plan_generation", status: "succeeded" });
    // Nobody has looked at it yet, so the human column stays empty.
    expect(run?.userApproved).toBeNull();

    const [drafted] = await draftsOf();
    expect(drafted).toMatchObject({ status: "draft", aiRunId: run?.id });
  });

  it("tops up a model's short days instead of throwing the plan away", async () => {
    setAiGatewayForTests(
      new FakeGateway({ runs: aiRunWriter, failWith: "short_days" }),
    );

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(outcome.source).toBe("ai");
    const [drafted] = await draftsOf();
    expect(drafted).toMatchObject({ status: "draft" });

    const [stored] = await db
      .select({ payload: planDrafts.payload })
      .from(planDrafts)
      .where(eq(planDrafts.id, drafted?.id ?? ""));
    const payload = stored?.payload as PlanDraftPayload;
    const pool = (await loadPlanningContext(userId))?.pool.candidates ?? [];
    const short = payload.days.filter(
      (day) =>
        !day.isRest && estimateDayMinutes(timedDay(day, pool)) < budgetFloorMinutes(60),
    );

    for (const day of payload.days.filter((candidate) => !candidate.isRest)) {
      expect(day.exercises.length).toBeGreaterThan(2);
      expect(estimateDayMinutes(timedDay(day, pool))).toBeLessThanOrEqual(
        budgetCeilingMinutes(60),
      );
    }
    // A day the pool could not fill says so rather than passing as full.
    for (const day of short) {
      expect(payload.warnings.some((warning) => warning.startsWith(day.name))).toBe(
        true,
      );
    }
  });

  describe("with cardio after lifting", () => {
    let treadmillId: string;

    beforeEach(async () => {
      ({ exerciseId: treadmillId } = await seedOwnedTreadmill(userId));
      await db
        .update(userProfiles)
        .set({ includeCardio: true, maxWorkoutMinutes: 90 })
        .where(eq(userProfiles.userId, userId));
    });

    /** The stored draft's training days, with each day's minutes. */
    async function storedTrainingDays() {
      const [drafted] = await draftsOf();
      const [stored] = await db
        .select({ payload: planDrafts.payload })
        .from(planDrafts)
        .where(eq(planDrafts.id, drafted?.id ?? ""));
      const pool = (await loadPlanningContext(userId))?.pool.candidates ?? [];
      return (stored?.payload as PlanDraftPayload).days
        .filter((day) => !day.isRest)
        .map((day) => ({ day, minutes: estimateDayMinutes(timedDay(day, pool)) }));
    }

    it.each([
      ["the template", null],
      ["a model", "fake"],
    ] as const)(
      "ends every training day with thirty minutes of cardio from %s",
      async (_, gateway) => {
        if (gateway) setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));

        const cycleId = await generate();
        const days = await storedTrainingDays();

        expect(days.length).toBeGreaterThan(0);
        // The fixture catalog trains no squat or hinge, so no day is a leg day.
        for (const { day, minutes } of days) {
          const cardio = day.exercises.filter((row) => row.exerciseId === treadmillId);
          expect(cardio).toEqual([
            expect.objectContaining({
              sets: 1,
              targetDurationSeconds: 1800,
              restSeconds: 0,
            }),
          ]);
          expect(minutes).toBeLessThanOrEqual(90);
        }

        const activated = await activateCycle(userId, cycleId);
        expect(activated.ok).toBe(true);
      },
    );

    it("never offers the model a cardio exercise to plan as a lift", async () => {
      const gateway = new FakeGateway({ runs: aiRunWriter });
      const asked = vi.spyOn(gateway, "generateWorkoutPlan");
      setAiGatewayForTests(gateway);

      await generate();

      const candidates = asked.mock.calls[0]?.[0].candidates ?? [];
      expect(candidates.length).toBeGreaterThan(0);
      expect(candidates.map((candidate) => candidate.exerciseId)).not.toContain(
        treadmillId,
      );
    });

    it("plans no cardio once the toggle is off", async () => {
      await db
        .update(userProfiles)
        .set({ includeCardio: false })
        .where(eq(userProfiles.userId, userId));

      await generate();

      for (const { day } of await storedTrainingDays()) {
        expect(day.exercises.map((row) => row.exerciseId)).not.toContain(treadmillId);
      }
    });
  });

  it("falls back to the template when the response will not validate", async () => {
    setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter, failWith: "zod" }));

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(outcome.source).toBe("deterministic");
    expect((await runsOf())[0]).toMatchObject({ status: "failed_validation" });
    expect(await draftsOf()).toEqual([
      expect.objectContaining({ status: "draft", aiRunId: null }),
    ]);
  });

  it("falls back to the template when the call times out", async () => {
    setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter, failWith: "timeout" }));

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(outcome.source).toBe("deterministic");
    expect((await runsOf())[0]).toMatchObject({ status: "timeout" });
  });

  it("records a plan that broke a gate and then plans without the model", async () => {
    setAiGatewayForTests(
      new FakeGateway({ runs: aiRunWriter, failWith: "outside_pool" }),
    );

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(outcome.source).toBe("deterministic");

    // The run itself succeeded — the model answered, and the answer was
    // refused afterwards. Collapsing the two would hide which happened.
    expect((await runsOf())[0]).toMatchObject({ status: "succeeded" });

    const drafts = await draftsOf();
    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toMatchObject({ status: "invalid" });
    expect(drafts[0]?.validationErrors).toEqual(
      expect.arrayContaining([expect.objectContaining({ gate: 3 })]),
    );
    // The refused plan never became a cycle; the template's did.
    expect(drafts[1]).toMatchObject({ status: "draft", aiRunId: null });
  });
});

describe("approving a generated cycle", () => {
  it("rechecks an explicit weekly count changed after drafting", async () => {
    // A Monday, so the cycle's two weeks are its first and last seven days: a
    // later weekday would start a short first week that ends on Sunday. Only
    // the Date is faked: the pool's driver still needs real timers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T17:00:00Z"));
    const cycleId = await generate();
    const preferences = await findPreferences(userId);
    if (!preferences) throw new Error("expected preferences");
    await savePreferences(userId, { ...preferences, workoutsPerWeek: 2 });

    expect(await activateCycle(userId, cycleId)).toEqual({
      ok: false,
      reason: "invalid",
      problems: [
        expect.objectContaining({
          dayIndex: null,
          reason: expect.stringContaining("no longer matches your training schedule"),
        }),
      ],
    });
    expect((await draftsOf())[0]?.status).toBe("draft");

    const replacementId = await generate({ regenerate: true });
    const days = await db
      .select()
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, replacementId));
    for (const weekStart of [0, 7]) {
      expect(
        days.filter(
          (day) =>
            !day.isRest && day.dayOffset >= weekStart && day.dayOffset < weekStart + 7,
        ),
      ).toHaveLength(2);
    }
    expect(await activateCycle(userId, replacementId)).toMatchObject({ ok: true });
  });

  it("does not rewrite an active cycle when the saved frequency changes", async () => {
    const cycleId = await generate();
    expect(await activateCycle(userId, cycleId)).toMatchObject({ ok: true });
    const before = await db
      .select()
      .from(workoutDays)
      .where(eq(workoutDays.cycleId, cycleId))
      .orderBy(workoutDays.dayOffset);
    const [cycleBefore] = await db
      .select()
      .from(trainingCycles)
      .where(eq(trainingCycles.id, cycleId));
    const preferences = await findPreferences(userId);
    if (!preferences) throw new Error("expected preferences");
    await savePreferences(userId, { ...preferences, workoutsPerWeek: 2 });

    expect(
      await db
        .select()
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, cycleId))
        .orderBy(workoutDays.dayOffset),
    ).toEqual(before);
    expect(
      await db.select().from(trainingCycles).where(eq(trainingCycles.id, cycleId)),
    ).toEqual([cycleBefore]);
    expect(await generateFirstCycle(userId, { regenerate: true })).toEqual({
      ok: false,
      reason: "already_active",
    });
  });

  it("marks the draft and the run when the plan goes live", async () => {
    setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));
    const cycleId = await generate();

    expect(await activateCycle(userId, cycleId)).toMatchObject({ ok: true });

    const [drafted] = await db
      .select({ status: planDrafts.status, decidedAt: planDrafts.decidedAt })
      .from(planDrafts)
      .where(eq(planDrafts.userId, userId));

    expect(drafted?.status).toBe("approved");
    expect(drafted?.decidedAt).toBeInstanceOf(Date);
    expect((await runsOf())[0]?.userApproved).toBe(true);
  });

  it("refuses a plan whose exercises the user can no longer equip", async () => {
    const cycleId = await generate();
    await db.delete(userEquipment).where(eq(userEquipment.userId, userId));

    const refused = await activateCycle(userId, cycleId);
    expect(refused).toMatchObject({ ok: false, reason: "invalid" });
    // Each row the user can no longer do is named, with its day.
    const problems =
      refused.ok === false && refused.reason === "invalid" ? refused.problems : [];
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      expect(problem.dayIndex).not.toBeNull();
      expect(problem.plannedExerciseId).not.toBeNull();
      expect(problem.exerciseName).toEqual(expect.any(String));
    }
    expect((await draftsOf())[0]?.status).toBe("draft");
  });

  it("refuses a plan that now trains on a weekday the user does not train", async () => {
    const cycleId = await generate();
    await db
      .update(userProfiles)
      // Every offered weekday moved on by one, so the planned sessions all now
      // fall on days the user says they cannot train.
      .set({ availableDays: AVAILABLE_DAYS.map((day) => (day + 1) % 7) })
      .where(eq(userProfiles.userId, userId));

    const refused = await activateCycle(userId, cycleId);
    expect(refused).toMatchObject({ ok: false, reason: "invalid" });
    // Each misplaced workout is named by its day, not by one of its rows.
    const problems =
      refused.ok === false && refused.reason === "invalid" ? refused.problems : [];
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      expect(problem.dayIndex).not.toBeNull();
      expect(problem.plannedExerciseId).toBeNull();
      expect(problem.reason).toContain("day you do not train");
    }
  });

  it("leaves a hand-written cycle alone when the pool shrinks", async () => {
    const cycleId = await generate();
    await db
      .update(trainingCycles)
      .set({ source: "manual", planDraftId: null })
      .where(eq(trainingCycles.id, cycleId));
    await db.delete(userEquipment).where(eq(userEquipment.userId, userId));

    // The gates bound what a generator may hand the user; a plan the user
    // wrote is their own decision and is not re-argued at approval.
    expect(await activateCycle(userId, cycleId)).toMatchObject({ ok: true });
  });

  it("marks the draft rejected when the cycle is thrown away", async () => {
    setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter }));
    const cycleId = await generate();

    expect(await deleteDraftCycle(userId, cycleId)).toBe(true);

    const [drafted] = await draftsOf();
    expect(drafted?.status).toBe("rejected");
    expect((await runsOf())[0]?.userApproved).toBe(false);
  });
});

describe("the run and draft records", () => {
  it("opens a run before the call and closes it after", async () => {
    const runId = await aiRunWriter.startRun({
      userId,
      task: "plan_generation",
      requestedModel: "planner",
      schemaVersion: 1,
    });

    const [opened] = await runsOf();
    expect(opened).toMatchObject({ id: runId, status: "running" });

    await aiRunWriter.finishRun(runId, {
      status: "succeeded",
      resolvedModel: "fake",
      latencyMs: 12,
    });

    const [closed] = await db
      .select({
        status: aiRuns.status,
        completedAt: aiRuns.completedAt,
        latencyMs: aiRuns.latencyMs,
        resolvedModel: aiRuns.resolvedModel,
      })
      .from(aiRuns)
      .where(eq(aiRuns.id, runId));

    expect(closed).toMatchObject({
      status: "succeeded",
      latencyMs: 12,
      resolvedModel: "fake",
    });
    expect(closed?.completedAt).toBeInstanceOf(Date);
  });

  it("supersedes only the named user's draft", async () => {
    await generate();
    const [mine] = await draftsOf();

    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "first-cycle-generation-2",
      displayName: "Someone else",
    });
    await db.transaction(async (tx) => {
      await supersede(tx, otherId, mine?.id as string);
    });

    expect((await draftsOf())[0]?.status).toBe("draft");
  });

  it("never lets an exercise outside the catalog reach a cycle", async () => {
    // Retiring an exercise does not retract a plan already written from it;
    // that is what the approval re-check is for, not the generator.
    await db.update(exercises).set({ active: false });

    const outcome = await generateFirstCycle(userId);
    expect(outcome).toMatchObject({ ok: false, reason: "unsupported_schedule" });
    expect(await draftsOf()).toEqual([]);
    expect(
      await db.select().from(trainingCycles).where(eq(trainingCycles.userId, userId)),
    ).toEqual([]);
  });
});

/**
 * What the planner is told about the person's body.
 *
 * Against real rows because the two claims worth proving are both the
 * database's: that the seven newest weigh-ins come back newest first out of a
 * longer log, and that a user who has never stepped on a scale reaches the
 * prompt as an empty list rather than as a missing field.
 */
describe("the body history the planning context loads", () => {
  /** Nine consecutive days, oldest first, so the read has to do the ordering. */
  const WEIGH_INS = Array.from({ length: 9 }, (_, index) => ({
    measuredOn: `2026-09-0${String(index + 1)}`,
    weightKg: (80 + index / 10).toFixed(2),
  }));

  it("hands over the seven newest weigh-ins, newest first, with the height", async () => {
    await db
      .update(userProfiles)
      .set({ heightCm: 178 })
      .where(eq(userProfiles.userId, userId));
    await db
      .insert(bodyweightEntries)
      .values(WEIGH_INS.map((entry) => ({ userId, ...entry })));

    const context = await loadPlanningContext(userId);

    expect(context?.profile.heightCm).toBe(178);
    expect(context?.profile.bodyweightHistory).toEqual([
      { measuredOn: "2026-09-09", weightKg: 80.8 },
      { measuredOn: "2026-09-08", weightKg: 80.7 },
      { measuredOn: "2026-09-07", weightKg: 80.6 },
      { measuredOn: "2026-09-06", weightKg: 80.5 },
      { measuredOn: "2026-09-05", weightKg: 80.4 },
      { measuredOn: "2026-09-04", weightKg: 80.3 },
      { measuredOn: "2026-09-03", weightKg: 80.2 },
    ]);
  });

  it("gives a user who has never weighed in an empty list and no height", async () => {
    const context = await loadPlanningContext(userId);

    expect(context?.profile.heightCm).toBeNull();
    expect(context?.profile.bodyweightHistory).toEqual([]);
  });
});
