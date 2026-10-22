import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { dayCountOf, firstCycleDayCount } from "@/lib/cycles/cycle-length";
import { WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { storedPlanDraftSchema } from "@/server/ai/schemas/plan-draft";
import { OmniRouterGateway } from "@/server/ai/gateway/omnirouter-gateway";
import {
  forgetRefusedSamplingForTests,
  type FetchLike,
} from "@/server/ai/gateway/structured-output";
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
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { loadPlanningContext } from "@/server/services/planning-context";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { localDate } from "@/server/time/zone";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * The real gateway driving the real generation service, against real Postgres,
 * with only the socket replaced.
 *
 * The unit tests prove the gateway maps a response onto a run row. What they
 * cannot prove is that the row it writes is one this schema accepts and that a
 * model's plan survives the whole chain — gates, draft, cycle — with `source`
 * and the run id still attached at the end. Every column asserted here is one
 * a user would later read in a cost report or a run history.
 */

let userId: string;

const startsOnWeekday = new Date().getUTCDay();
const AVAILABLE_DAYS = [
  startsOnWeekday,
  (startsOnWeekday + 2) % 7,
  (startsOnWeekday + 4) % 7,
];

const HEADERS = {
  "x-omniroute-model": "anthropic/claude-fable-5",
  "x-omniroute-provider": "anthropic",
  "x-omniroute-latency-ms": "2431",
  "x-omniroute-response-cost": "0.0091",
  "x-omniroute-request-id": "req_integration",
};

/** The plan the model "wrote", titled so it cannot be confused with the fallback. */
const MODEL_TITLE = "The model wrote this one";

async function equipUser(): Promise<void> {
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);

  for (const item of EQUIPMENT_ITEMS.slice(0, 3)) {
    const row = rows.find((candidate) => candidate.slug === item.slug);
    if (!row) throw new Error(`fixture has no equipment ${item.slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
}

/**
 * A week the gates will accept, borrowed from the deterministic template.
 *
 * Writing one by hand would mean hardcoding catalog ids and re-deriving the
 * minute budget in the test; the template already produces a plan its own tests
 * prove the gates take, so retitling it isolates what this file is actually
 * about. The template writes the fortnight it will be trained over and a model
 * is asked for one week, so only the first seven days are handed back — which
 * is also what makes the mirror observable at the far end.
 */
async function modelPlan(): Promise<string> {
  const planning = await loadPlanningContext(userId);
  if (planning === null) throw new Error("fixture user is not onboarded");

  const payload = templateFirstCycle(
    planning.profile,
    planning.pool.candidates,
    localDate(new Date(), "UTC"),
  );

  return JSON.stringify({
    ...payload,
    cycleTitle: MODEL_TITLE,
    days: payload.days.filter((day) => day.dayOffset < WEEK_DAY_COUNT),
  });
}

function answerWith(content: string): { fetch: FetchLike; calls: number } {
  const state = { calls: 0 };

  const fetch: FetchLike = () => {
    state.calls += 1;
    return Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 1200, completion_tokens: 800, total_tokens: 1900 },
        }),
        { status: 200, headers: HEADERS },
      ),
    );
  };

  return {
    fetch,
    get calls() {
      return state.calls;
    },
  };
}

function bindGateway(fetchImpl: FetchLike): void {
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

/**
 * One stored day with everything the mirror is allowed to change removed: the
 * offset, and the group ids the second week has to re-key to stay unique.
 */
function withoutGroupIds(
  day:
    | {
        dayOffset: number;
        groups: { id: string }[];
        exercises: { groupId: string | null }[];
      }
    | undefined,
) {
  if (day === undefined) throw new Error("the stored plan is missing a day");
  return {
    ...day,
    dayOffset: day.dayOffset % WEEK_DAY_COUNT,
    groups: day.groups.map(({ id: _id, ...group }) => group),
    exercises: day.exercises.map(({ groupId: _groupId, ...row }) => row),
  };
}

beforeEach(async () => {
  resetAiGateway();
  vi.unstubAllGlobals();
  await resetCatalog();
  await db.delete(users);
  await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "omnirouter-ai-runs-1", displayName: "Planner" });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "intermediate",
    availableDays: AVAILABLE_DAYS,
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  await equipUser();
});

afterAll(async () => {
  resetAiGateway();
  vi.unstubAllGlobals();
  await resetCatalog();
  await db.delete(users);
  await dbPool.end();
});

describe("a first cycle written through OmniRouter", () => {
  it("stores the model's plan and one run row that says what it cost", async () => {
    const stub = answerWith(await modelPlan());
    bindGateway(stub.fetch);

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(outcome.source).toBe("ai");
    expect(stub.calls).toBe(1);

    const runs = await db.select().from(aiRuns).where(eq(aiRuns.userId, userId));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      task: "plan_generation",
      status: "succeeded",
      requestedModel: "planner-role",
      resolvedModel: "anthropic/claude-fable-5",
      provider: "anthropic",
      latencyMs: 2431,
      promptVersion: "first-cycle-v15",
      repairAttempted: false,
      validationErrorCount: 0,
      // Nobody has looked at the plan yet.
      userApproved: null,
    });
    expect(runs[0]?.costMetadata).toEqual({
      responseCost: "0.0091",
      requestId: "req_integration",
      usage: { prompt_tokens: 1200, completion_tokens: 800, total_tokens: 1900 },
    });
    expect(runs[0]?.completedAt).toBeInstanceOf(Date);

    const [cycle] = await db
      .select({
        goal: trainingCycles.goal,
        source: trainingCycles.source,
        status: trainingCycles.status,
        planDraftId: trainingCycles.planDraftId,
        startsOn: trainingCycles.startsOn,
        endsOn: trainingCycles.endsOn,
      })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, outcome.cycleId));

    // The stored plan is the model's, not the fallback's.
    expect(cycle).toMatchObject({
      goal: MODEL_TITLE,
      source: "ai",
      status: "draft",
    });

    const [draft] = await db
      .select({
        id: planDrafts.id,
        status: planDrafts.status,
        aiRunId: planDrafts.aiRunId,
        payload: planDrafts.payload,
      })
      .from(planDrafts)
      .where(eq(planDrafts.userId, userId));

    expect(draft).toMatchObject({ status: "draft", aiRunId: runs[0]?.id });
    expect(cycle?.planDraftId).toBe(draft?.id);

    // The model was asked for seven days and the stored plan is the whole
    // first cycle, through the first Sunday at least 13 days out: every later
    // date is the app's copy of the week's day on the same weekday, written
    // before anything downstream — gates, diff, draft — ever saw the answer.
    const stored = storedPlanDraftSchema.parse(draft?.payload);
    const dayCount = firstCycleDayCount(cycle!.startsOn);
    expect(stored.days).toHaveLength(dayCount);
    expect(dayCountOf(cycle!.startsOn, cycle!.endsOn)).toBe(dayCount);
    for (let dayOffset = WEEK_DAY_COUNT; dayOffset < dayCount; dayOffset += 1) {
      expect(withoutGroupIds(stored.days[dayOffset])).toEqual(
        withoutGroupIds(stored.days[dayOffset % WEEK_DAY_COUNT]),
      );
    }
  });

  it("sends a reset's schedule wish to the model and records it in the run's identity only", async () => {
    const sent: string[] = [];
    const answering = answerWith(await modelPlan());
    const capturing: FetchLike = (url, init) => {
      sent.push(String(init.body));
      return answering.fetch(url, init);
    };
    bindGateway(capturing);

    const wished = await generateFirstCycle(userId, { wish: "start with Pull" });
    if (!wished.ok || wished.existing) throw new Error("expected a new cycle");
    const plain = await generateFirstCycle(userId, { regenerate: true });
    if (!plain.ok || plain.existing) throw new Error("expected a new cycle");

    // The model saw the wish as fenced data, and only on the request that had one.
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain("schedule-request");
    expect(sent[0]).toContain("start with Pull");
    expect(sent[1]).not.toContain("schedule-request");

    // Two runs asked different things, so their identities differ; the run row
    // keeps the hash and not the words.
    const runs = await db
      .select()
      .from(aiRuns)
      .where(eq(aiRuns.userId, userId))
      .orderBy(aiRuns.startedAt);
    expect(runs).toHaveLength(2);
    expect(runs[0]?.inputHash).not.toBe(runs[1]?.inputHash);
    expect(JSON.stringify(runs)).not.toContain("Pull");
  });

  it("still stores the model's plan when the model refuses temperature", async () => {
    forgetRefusedSamplingForTests();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const plan = await modelPlan();
    const bodies: Record<string, unknown>[] = [];
    const answering = answerWith(plan);

    // Refuses any request that carries `temperature`, as the production model does.
    const refusing: FetchLike = (url, init) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);

      if ("temperature" in body) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                message: "[400]: `temperature` is deprecated for this model.",
                type: "invalid_request_error",
                code: "bad_request",
              },
            }),
            { status: 400, statusText: "Bad Request" },
          ),
        );
      }

      return answering.fetch(url, init);
    };
    bindGateway(refusing);

    try {
      const outcome = await generateFirstCycle(userId);
      if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

      expect(outcome.source).toBe("ai");
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).not.toHaveProperty("temperature");

      // One run row, with the final outcome: the refusal is not its own run.
      const runs = await db.select().from(aiRuns).where(eq(aiRuns.userId, userId));
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ status: "succeeded", repairAttempted: false });
    } finally {
      forgetRefusedSamplingForTests();
    }
  });

  it("records the failure and still hands the user a cycle", async () => {
    const stub = answerWith("I'd rather write you a poem about squats.");
    bindGateway(stub.fetch);

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    // Two requests: the answer, and the one repair it is allowed.
    expect(stub.calls).toBe(2);
    expect(outcome.source).toBe("deterministic");

    const [run] = await db.select().from(aiRuns).where(eq(aiRuns.userId, userId));
    expect(run).toMatchObject({ status: "failed_validation", repairAttempted: true });
    expect(run?.validationErrorCount).toBeGreaterThan(0);

    const [cycle] = await db
      .select({ source: trainingCycles.source })
      .from(trainingCycles)
      .where(eq(trainingCycles.id, outcome.cycleId));

    expect(cycle?.source).toBe("deterministic");
  });

  it("never reaches the network with AI switched off", async () => {
    // ENABLE_AI is false for the whole integration project (tests/integration/
    // setup.ts), so this is the configuration every deployment without a key
    // runs. Nothing may dial out on it, and a stub that throws is the only way
    // to prove a call that was never made.
    const forbidden = vi.fn(() => {
      throw new Error("ENABLE_AI=false must not reach the model gateway");
    });
    vi.stubGlobal("fetch", forbidden);

    const outcome = await generateFirstCycle(userId);
    if (!outcome.ok || outcome.existing) throw new Error("expected a new cycle");

    expect(outcome.source).toBe("deterministic");
    expect(forbidden).not.toHaveBeenCalled();
    expect(await db.select().from(aiRuns).where(eq(aiRuns.userId, userId))).toEqual([]);
  });
});
