import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanDraftPayload,
  PlanGenerationInput,
} from "@/domain/planning/contract";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import { OmniRouterGateway } from "@/server/ai/gateway/omnirouter-gateway";
import type { FetchLike } from "@/server/ai/gateway/structured-output";
import type {
  AiRunWriter,
  FinishRunInput,
  StartRunInput,
} from "@/server/repositories/ai-runs";

/**
 * The planner's one repair, spent on a week that parsed and misses a muscle
 * group, through the real gateway with a stubbed socket.
 *
 * What these hold the gateway to: the question about the finished plan is asked
 * of the week laid across the cycle, as the caller will read it; a repair is one
 * more request and no more; it is recorded as a coverage repair; and a repair
 * that fails leaves the first answer in the caller's hands.
 */

const CONFIG = {
  baseUrl: "https://router.example.test/v1",
  apiKey: "sk-live-key-do-not-log",
  plannerModel: "planner-role",
  videoModel: "video-role",
  fastModel: "fast-role",
};

const CANDIDATE: PlanCandidate = {
  exerciseId: "11111111-1111-4111-8111-111111111111",
  name: "Barbell Bench Press",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "intermediate",
  patternSlug: "horizontal-push",
  equipmentSlug: "barbell",
};

const HEADERS = {
  "x-omniroute-model": "anthropic/claude-fable-5",
  "x-omniroute-provider": "anthropic",
  "x-omniroute-latency-ms": "1873",
  "x-omniroute-response-cost": "0.004821",
  "x-omniroute-request-id": "req_abc123",
};

const BASE: PlanGenerationInput = {
  userId: "user-1",
  cycleReviewId: null,
  startsOn: "2026-09-05",
  profile: {
    goal: "Get stronger",
    experience: "intermediate",
    availableDays: [6, 1],
    maxWorkoutMinutes: 90,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
  },
  candidates: [CANDIDATE],
  allowedActions: [],
};

/** A week whose first day is a push day of one lift, titled so the check can tell answers apart. */
function week(title: string): string {
  const days = Array.from({ length: 7 }, (_unused, dayOffset) =>
    dayOffset === 0
      ? {
          dayOffset,
          name: "Push A",
          isRest: false,
          exercises: [
            {
              exerciseId: CANDIDATE.exerciseId,
              allowedActionId: null,
              sets: 3,
              repMin: 8,
              repMax: 10,
              targetDurationSeconds: null,
              targetRir: 2,
              targetRpe: null,
              restSeconds: 90,
              progressionStrategy: "double_progression",
              sourceType: "established",
              explanation: "The main lift.",
            },
          ],
        }
      : { dayOffset, name: "Rest", isRest: true, exercises: [] },
  );

  return JSON.stringify({
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: title,
    summary: "Push once a week.",
    warnings: [],
    days,
  });
}

function completion(content: string, requestId = "req_1"): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 900, completion_tokens: 200, total_tokens: 1150 },
    }),
    { status: 200, headers: { ...HEADERS, "x-omniroute-request-id": requestId } },
  );
}

function harness(responses: Response[]) {
  const started: StartRunInput[] = [];
  const finished: FinishRunInput[] = [];
  const bodies: { messages: { role: string; content: string }[] }[] = [];
  const runs: AiRunWriter = {
    startRun: (input) => {
      started.push(input);
      return Promise.resolve("run-1");
    },
    finishRun: (_runId, input) => {
      finished.push(input);
      return Promise.resolve();
    },
  };
  let index = 0;
  const fetch: FetchLike = (_url, init) => {
    bodies.push(JSON.parse(String(init.body)) as (typeof bodies)[number]);
    const next = responses[index];
    index += 1;
    if (next === undefined) throw new Error("stub ran out of responses");
    return Promise.resolve(next);
  };

  return {
    gateway: new OmniRouterGateway({
      config: CONFIG,
      runs,
      fetch,
      sleep: () => Promise.resolve(),
    }),
    finished,
    bodies,
  };
}

/** Names the first push day of any week titled "gappy", as the service's check does. */
function complainAboutGappy(seen: PlanDraftPayload[] = []) {
  return (draft: PlanDraftPayload): string[] => {
    seen.push(draft);
    return draft.cycleTitle === "gappy"
      ? ["Push A is a push day with no shoulders or triceps."]
      : [];
  };
}

describe("OmniRouterGateway.generateWorkoutPlan with a semantic check", () => {
  it("asks the model once more with the gaps, keeps its corrected week, and records a coverage repair", async () => {
    const { gateway, finished, bodies } = harness([
      completion(week("gappy"), "req_1"),
      completion(week("whole"), "req_2"),
    ]);

    const result = await gateway.generateWorkoutPlan({
      ...BASE,
      semanticIssues: complainAboutGappy(),
    });

    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(true);
    expect(result.data?.cycleTitle).toBe("whole");

    expect(bodies).toHaveLength(2);
    const repair = bodies[1]?.messages ?? [];
    expect(repair.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(repair[3]?.content).toContain(
      "Push A is a push day with no shoulders or triceps.",
    );
    expect(repair[3]?.content).toContain("<plan-gaps>");

    expect(finished[0]).toMatchObject({
      status: "succeeded",
      repairAttempted: true,
      validationErrorCount: 0,
      costMetadata: {
        requestId: "req_2",
        repairKind: "coverage",
        priorAttempts: [expect.objectContaining({ requestId: "req_1" })],
      },
    });
  });

  it("asks the check about the week laid across the whole cycle", async () => {
    const seen: PlanDraftPayload[] = [];
    const { gateway } = harness([completion(week("whole"))]);

    await gateway.generateWorkoutPlan({
      ...BASE,
      semanticIssues: complainAboutGappy(seen),
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.days).toHaveLength(14);
    expect(seen[0]?.days[7]?.name).toBe("Push A");
  });

  it("does not spend a repair on a week the check has no complaint about", async () => {
    const { gateway, finished, bodies } = harness([completion(week("whole"))]);

    const result = await gateway.generateWorkoutPlan({
      ...BASE,
      semanticIssues: complainAboutGappy(),
    });

    expect(result.repaired).toBe(false);
    expect(bodies).toHaveLength(1);
    expect(finished[0]?.repairAttempted).toBe(false);
    expect(finished[0]?.costMetadata).not.toHaveProperty("repairKind");
  });

  it("sends no repair when the caller supplied no check", async () => {
    const { gateway, bodies } = harness([completion(week("gappy"))]);

    const result = await gateway.generateWorkoutPlan(BASE);

    expect(result.outcome).toBe("ok");
    expect(result.data?.cycleTitle).toBe("gappy");
    expect(bodies).toHaveLength(1);
  });

  it("returns the first week when the repair fails, and still records what was tried", async () => {
    const { gateway, finished, bodies } = harness([
      completion(week("gappy"), "req_1"),
      new Response("down", { status: 400 }),
    ]);

    const result = await gateway.generateWorkoutPlan({
      ...BASE,
      semanticIssues: complainAboutGappy(),
    });

    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(false);
    expect(result.data?.cycleTitle).toBe("gappy");
    expect(bodies).toHaveLength(2);
    expect(finished[0]).toMatchObject({
      status: "succeeded",
      repairAttempted: true,
      validationErrorCount: 1,
      costMetadata: { requestId: "req_1", repairKind: "coverage" },
    });
  });

  it("returns a corrected week that is still gappy, for the caller's own gate to judge", async () => {
    const { gateway, bodies } = harness([
      completion(week("gappy"), "req_1"),
      completion(week("gappy"), "req_2"),
    ]);

    const result = await gateway.generateWorkoutPlan({
      ...BASE,
      semanticIssues: complainAboutGappy(),
    });

    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(true);
    expect(result.data?.cycleTitle).toBe("gappy");
    expect(bodies).toHaveLength(2);
  });
});
