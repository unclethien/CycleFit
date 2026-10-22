import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type { PlanDraftDay, PlanDraftPayload } from "@/domain/planning/contract";
import { classifyDay } from "@/domain/planning/muscle-coverage";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import {
  budgetCeilingMinutes,
  poolLookup,
  timedDay,
} from "@/domain/planning/fill-to-budget";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { coverageProblems } from "@/domain/planning/validate-first-cycle";
import { WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { OmniRouterGateway } from "@/server/ai/gateway/omnirouter-gateway";
import type { FetchLike } from "@/server/ai/gateway/structured-output";
import { storedPlanDraftSchema } from "@/server/ai/schemas/plan-draft";
import { db, pool as dbPool } from "@/server/db/client";
import {
  aiRuns,
  equipment,
  planDrafts,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { loadPlanningContext } from "@/server/services/planning-context";
import { localDate } from "@/server/time/zone";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";
import {
  asChestOnlyDay,
  seedShoulderAndTricepsLifts,
  splitWeekDays,
} from "../fixtures/group-lifts";

/**
 * A model's first plan that leaves a push day without shoulders or triceps,
 * through the real gateway with only the socket replaced, against real Postgres.
 *
 * The plan is asked for once more with the gaps named. A second answer that
 * covers them is stored as the model's plan; one that still misses is refused,
 * recorded as an invalid draft, and replaced by the template, which covers every
 * group the session has room for.
 */

let userId: string;
let lifts: Awaited<ReturnType<typeof seedShoulderAndTricepsLifts>>;

const startsOnWeekday = new Date().getUTCDay();
// Five days a week is a push, pull and legs week, the only kind the gate checks.
const AVAILABLE_DAYS = splitWeekDays(startsOnWeekday);

const HEADERS = {
  "x-omniroute-model": "anthropic/claude-fable-5",
  "x-omniroute-provider": "anthropic",
  "x-omniroute-latency-ms": "2431",
  "x-omniroute-response-cost": "0.0091",
  "x-omniroute-request-id": "req_coverage",
};

const SESSION_MINUTES = 60;

beforeEach(async () => {
  resetAiGateway();
  await resetCatalog();
  await db.delete(users);
  await seedCatalog();
  lifts = await seedShoulderAndTricepsLifts();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "muscle-coverage-gate-1", displayName: "Planner" });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "intermediate",
    availableDays: AVAILABLE_DAYS,
    maxWorkoutMinutes: SESSION_MINUTES,
    onboardedAt: new Date(),
  });
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const item of EQUIPMENT_ITEMS) {
    const row = rows.find((candidate) => candidate.slug === item.slug);
    if (!row) throw new Error(`fixture has no equipment ${item.slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
});

afterAll(async () => {
  resetAiGateway();
  await resetCatalog();
  await db.delete(users);
  await dbPool.end();
});

type Answers = { fetch: FetchLike; sent: () => string[] };

/** Answers each request with the next body, repeating the last, and keeps what was sent. */
function answering(...contents: string[]): Answers {
  const sent: string[] = [];
  const fetch: FetchLike = (_url, init) => {
    sent.push(String(init.body));
    const content = contents[Math.min(sent.length - 1, contents.length - 1)] as string;
    return Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 1200, completion_tokens: 800, total_tokens: 1900 },
        }),
        {
          status: 200,
          headers: {
            ...HEADERS,
            "x-omniroute-request-id": `req_${String(sent.length)}`,
          },
        },
      ),
    );
  };
  return { fetch, sent: () => sent };
}

function bind(fetchImpl: FetchLike): void {
  setAiGatewayForTests(
    new OmniRouterGateway({
      config: {
        baseUrl: "https://router.invalid.test/v1",
        apiKey: "sk-test-key",
        plannerModel: "planner-role",
        videoModel: "video-role",
        fastModel: "fast-role",
      },
      runs: aiRunWriter,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
    }),
  );
}

async function planning() {
  const loaded = await loadPlanningContext(userId);
  if (loaded === null) throw new Error("fixture user is not onboarded");
  return loaded;
}

/** The template's week, which covers every group and so is what a good answer looks like. */
async function wholeWeek(): Promise<PlanDraftPayload> {
  const { profile, pool } = await planning();
  const payload = templateFirstCycle(
    profile,
    pool.candidates,
    localDate(new Date(), "UTC"),
  );
  return {
    ...payload,
    days: payload.days.filter((day) => day.dayOffset < WEEK_DAY_COUNT),
  };
}

/** The same week with every push day written as chest work alone. */
async function chestOnlyWeek(): Promise<PlanDraftPayload> {
  const { pool } = await planning();
  const lookup = poolLookup(pool.candidates);
  const whole = await wholeWeek();

  let pushDays = 0;
  const days = whole.days.map((day): PlanDraftDay => {
    if (day.isRest || classifyDay(day.exercises, lookup) !== "push") return day;
    pushDays += 1;
    return asChestOnlyDay(day, pool.candidates, SESSION_MINUTES);
  });

  expect(pushDays, "the fixture catalog writes a push day").toBeGreaterThan(0);
  return { ...whole, days };
}

/** What gate 15 would refuse in the stored week: a group the session has room for and no row works. */
async function refusedGaps(days: PlanDraftDay[]): Promise<string[]> {
  const { profile, pool } = await planning();
  const { errors } = coverageProblems(days, {
    coverage: "error",
    profile,
    candidatesById: new Map(pool.candidates.map((entry) => [entry.exerciseId, entry])),
  });
  return errors.map((error) => error.message);
}

async function draftOf(cycleId: string) {
  const [cycle] = await db
    .select({ planDraftId: trainingCycles.planDraftId, source: trainingCycles.source })
    .from(trainingCycles)
    .where(eq(trainingCycles.id, cycleId));
  const [draft] = await db
    .select()
    .from(planDrafts)
    .where(eq(planDrafts.id, cycle?.planDraftId as string));
  return { cycle, draft };
}

describe("a first cycle whose push day misses shoulders and triceps", () => {
  it("asks the model once more, and stores the corrected week as the model's own", async () => {
    const whole = JSON.stringify(await wholeWeek());
    const stub = answering(JSON.stringify(await chestOnlyWeek()), whole);
    bind(stub.fetch);

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(outcome.source).toBe("ai");
    expect(stub.sent()).toHaveLength(2);

    // The gaps are named to the model, by day, in fenced data.
    const repair = stub.sent()[1] as string;
    expect(repair).toContain("<plan-gaps>");
    expect(repair).toMatch(/is a push day with no shoulders or triceps/);

    const [run] = await db.select().from(aiRuns).where(eq(aiRuns.userId, userId));
    expect(run).toMatchObject({
      status: "succeeded",
      repairAttempted: true,
      validationErrorCount: 0,
    });
    expect(run?.costMetadata).toMatchObject({ repairKind: "coverage" });

    const { draft } = await draftOf(outcome.cycleId);
    expect(draft).toMatchObject({ status: "draft", aiRunId: run?.id });

    // Every training day is covered and lands in its share of the session.
    const { pool } = await planning();
    const stored = storedPlanDraftSchema.parse(draft?.payload);
    const trained = stored.days.filter((day) => !day.isRest);
    expect(trained.length).toBeGreaterThan(0);
    expect(await refusedGaps(stored.days)).toEqual([]);
    for (const day of trained) {
      const minutes = estimateDayMinutes(timedDay(day, pool.candidates));
      expect(minutes).toBeLessThanOrEqual(budgetCeilingMinutes(SESSION_MINUTES));
    }
  });

  it("refuses a week that is still missing them, records why, and writes the template's", async () => {
    const stub = answering(JSON.stringify(await chestOnlyWeek()));
    bind(stub.fetch);

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    // The answer and the one repair it is allowed, and then the ladder's next rung.
    expect(stub.sent()).toHaveLength(2);
    expect(outcome.source).toBe("deterministic");

    const drafts = await db
      .select({
        status: planDrafts.status,
        validationErrors: planDrafts.validationErrors,
        aiRunId: planDrafts.aiRunId,
      })
      .from(planDrafts)
      .where(eq(planDrafts.userId, userId))
      .orderBy(planDrafts.createdAt);

    expect(drafts.some((draft) => draft.status === "invalid")).toBe(true);
    const refused = drafts.find((draft) => draft.status === "invalid");
    expect(JSON.stringify(refused?.validationErrors)).toContain(
      "no shoulders or triceps",
    );
    expect(refused?.aiRunId).not.toBeNull();

    const [run] = await db.select().from(aiRuns).where(eq(aiRuns.userId, userId));
    expect(run).toMatchObject({ repairAttempted: true });

    const { draft } = await draftOf(outcome.cycleId);
    expect(draft?.aiRunId).toBeNull();
    const stored = storedPlanDraftSchema.parse(draft?.payload);
    expect(stored.days.some((day) => !day.isRest)).toBe(true);
    expect(await refusedGaps(stored.days)).toEqual([]);
  });
});

describe("approving a draft that already misses them", () => {
  it("activates it: a plan someone holds is never refused for a muscle group", async () => {
    const { pressId, extensionId } = lifts;
    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");
    expect(outcome.source).toBe("deterministic");

    // The draft was written whole; the user edited the press and the extension out.
    const dayIds = (
      await db
        .select({ id: workoutDays.id })
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, outcome.cycleId))
    ).map((day) => day.id);
    const removed = await db
      .delete(plannedExercises)
      .where(
        and(
          inArray(plannedExercises.workoutDayId, dayIds),
          inArray(plannedExercises.exerciseId, [pressId, extensionId]),
        ),
      )
      .returning({ id: plannedExercises.id });
    expect(removed.length).toBeGreaterThan(0);
    // The rows left in each day stay in their order, numbered from the top.
    for (const dayId of dayIds) {
      const left = await db
        .select({ id: plannedExercises.id })
        .from(plannedExercises)
        .where(eq(plannedExercises.workoutDayId, dayId))
        .orderBy(asc(plannedExercises.position));
      for (const [position, row] of left.entries()) {
        await db
          .update(plannedExercises)
          .set({ position })
          .where(eq(plannedExercises.id, row.id));
      }
    }

    const activated = await activateCycle(userId, outcome.cycleId);
    expect(activated.ok ? "ok" : JSON.stringify(activated)).toBe("ok");
  });
});
