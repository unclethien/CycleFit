import { describe, expect, it } from "vitest";

import type { PlanCandidate, PlanGenerationInput } from "@/domain/planning/contract";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import {
  NotImplementedError,
  OmniRouterGateway,
  resolveOmniRouterConfig,
} from "@/server/ai/gateway/omnirouter-gateway";
import type { FetchLike } from "@/server/ai/gateway/structured-output";
import { PROMPT_VERSION } from "@/server/ai/prompts/first-cycle-v1";
import type {
  AiRunWriter,
  FinishRunInput,
  StartRunInput,
} from "@/server/repositories/ai-runs";

/**
 * The gateway's own job: one call in, one honest `ai_runs` row out.
 *
 * The claims worth holding it to are the ones nobody notices when they break.
 * A run row that records the role but not what the router resolved it to leaves
 * a cost report that cannot be read. A latency taken from the wrong clock makes
 * a fast provider look slow. And a key that reaches an error message reaches a
 * log, which reaches wherever logs go.
 */

const API_KEY = "sk-live-key-do-not-log";

const CONFIG = {
  baseUrl: "https://router.example.test/v1",
  apiKey: API_KEY,
  plannerModel: "planner-role",
};

const CANDIDATE: PlanCandidate = {
  exerciseId: "11111111-1111-4111-8111-111111111111",
  name: "Barbell Back Squat",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "intermediate",
  patternSlug: "squat",
  equipmentSlug: "barbell",
};

const INPUT: PlanGenerationInput = {
  userId: "user-1",
  cycleReviewId: null,
  startsOn: "2026-09-05",
  profile: {
    goal: "Get stronger",
    experience: "beginner",
    availableDays: [6, 1],
    maxWorkoutMinutes: 45,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
  },
  candidates: [CANDIDATE],
  allowedActions: [],
};

/** A schema-valid draft: fourteen rest days is the cheapest plan that parses. */
function validDraft(title = "Two easy weeks"): string {
  return JSON.stringify({
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: title,
    summary: "Rest, then rest some more.",
    warnings: [],
    days: Array.from({ length: 14 }, (_unused, dayOffset) => ({
      dayOffset,
      name: "Rest",
      isRest: true,
      exercises: [],
    })),
  });
}

const HEADERS = {
  "x-omniroute-model": "anthropic/claude-fable-5",
  "x-omniroute-provider": "anthropic",
  "x-omniroute-latency-ms": "1873",
  "x-omniroute-response-cost": "0.004821",
  "x-omniroute-request-id": "req_abc123",
};

function completion(
  content: string,
  headers: Record<string, string> = HEADERS,
): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 900, completion_tokens: 200, total_tokens: 1150 },
    }),
    { status: 200, headers },
  );
}

function recorder(): {
  runs: AiRunWriter;
  started: StartRunInput[];
  finished: { runId: string; input: FinishRunInput }[];
} {
  const started: StartRunInput[] = [];
  const finished: { runId: string; input: FinishRunInput }[] = [];

  return {
    started,
    finished,
    runs: {
      startRun: (input) => {
        started.push(input);
        return Promise.resolve("run-1");
      },
      finishRun: (runId, input) => {
        finished.push({ runId, input });
        return Promise.resolve();
      },
    },
  };
}

function stubFetch(responses: (Response | (() => never))[]): FetchLike {
  let index = 0;

  return () => {
    const next = responses[index];
    index += 1;

    if (next === undefined) throw new Error("stub ran out of responses");
    if (typeof next === "function") next();

    return Promise.resolve(next as Response);
  };
}

function gatewayWith(responses: (Response | (() => never))[]) {
  const recorded = recorder();
  const gateway = new OmniRouterGateway({
    config: CONFIG,
    runs: recorded.runs,
    fetch: stubFetch(responses),
    sleep: () => Promise.resolve(),
  });

  return { gateway, ...recorded };
}

describe("OmniRouterGateway.generateWorkoutPlan", () => {
  it("opens the run with what it asked for and closes it with what answered", async () => {
    const { gateway, started, finished } = gatewayWith([completion(validDraft())]);

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result.outcome).toBe("ok");
    expect(result.runId).toBe("run-1");
    expect(result.resolvedModel).toBe("anthropic/claude-fable-5");
    expect(result.repaired).toBe(false);

    // The role that was sent, not the constant "planner": comparing it with
    // resolved_model is the only reason both columns exist.
    expect(started[0]).toMatchObject({
      userId: "user-1",
      task: "plan_generation",
      requestedModel: "planner-role",
      promptVersion: PROMPT_VERSION,
      schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    });
    expect(started[0]?.inputHash).toMatch(/^[0-9a-f]{64}$/);

    expect(finished[0]?.runId).toBe("run-1");
    expect(finished[0]?.input).toMatchObject({
      status: "succeeded",
      resolvedModel: "anthropic/claude-fable-5",
      provider: "anthropic",
      latencyMs: 1873,
      repairAttempted: false,
      validationErrorCount: 0,
    });
    expect(finished[0]?.input.outputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(finished[0]?.input.costMetadata).toEqual({
      responseCost: "0.004821",
      requestId: "req_abc123",
      usage: { prompt_tokens: 900, completion_tokens: 200, total_tokens: 1150 },
    });
  });

  it("falls back to its own clock when the gateway reports no latency", async () => {
    const { gateway, finished } = gatewayWith([
      completion(validDraft(), { "x-omniroute-model": "some/model" }),
    ]);

    await gateway.generateWorkoutPlan(INPUT);

    expect(finished[0]?.input.provider).toBeNull();
    expect(finished[0]?.input.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("records both spends when a repair was needed", async () => {
    const { gateway, finished } = gatewayWith([
      completion("not json at all", { ...HEADERS, "x-omniroute-request-id": "req_1" }),
      completion(validDraft(), { ...HEADERS, "x-omniroute-request-id": "req_2" }),
    ]);

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(true);
    expect(finished[0]?.input.repairAttempted).toBe(true);
    // A repaired run cost twice; recording only the second would understate it.
    expect(finished[0]?.input.costMetadata).toMatchObject({
      requestId: "req_2",
      priorAttempts: [expect.objectContaining({ requestId: "req_1" })],
    });
  });

  it("closes the run as failed when the plan never parses", async () => {
    const { gateway, finished } = gatewayWith([
      completion("still prose"),
      completion("more prose"),
    ]);

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result).toMatchObject({ outcome: "failed_validation", data: null });
    expect(finished[0]?.input).toMatchObject({
      status: "failed_validation",
      repairAttempted: true,
    });
    expect(finished[0]?.input.validationErrorCount).toBeGreaterThan(0);
    // The refused answer is still fingerprinted. Two runs that produced byte
    // identical garbage say the prompt is wrong; two that differ say the model
    // is, and without the hash neither question can be asked.
    expect(finished[0]?.input.outputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("closes the run as a timeout when the deadline passes", async () => {
    const { gateway, finished } = gatewayWith([
      () => {
        throw new DOMException("timed out", "TimeoutError");
      },
    ]);

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result.outcome).toBe("timeout");
    expect(result.data).toBeNull();
    expect(finished[0]?.input.status).toBe("timeout");
    // A call that never answered has no model to attribute and no cost.
    expect(finished[0]?.input.resolvedModel).toBeNull();
    expect(finished[0]?.input.costMetadata).toBeNull();
  });

  it("keeps the key out of the run row and out of the failure it reports", async () => {
    const echoed = () => {
      throw new Error(`request failed: Authorization: Bearer ${API_KEY}`);
    };
    const { gateway, started, finished } = gatewayWith([echoed, echoed, echoed]);

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result.outcome).toBe("failed_error");

    const recorded = JSON.stringify({ started, finished, result });
    expect(recorded).not.toContain(API_KEY);
  });

  it("refuses the roles this slice does not implement", async () => {
    const { gateway } = gatewayWith([]);

    expect(() =>
      gateway.summarizeWorkout({ workoutSessionId: "x", metrics: {} }),
    ).toThrow(NotImplementedError);
    expect(() =>
      gateway.analyzeExerciseMedia({ mediaRef: "x", mimeType: "video/mp4" }),
    ).toThrow(/analyzeExerciseMedia/);
    expect(() => gateway.createEmbeddings({ texts: [] })).toThrow(/createEmbeddings/);
  });
});

describe("resolveOmniRouterConfig", () => {
  it("drops a trailing slash so the path never doubles up", () => {
    expect(
      resolveOmniRouterConfig({
        AI_GATEWAY_BASE_URL: "https://router.example.test/v1/",
        AI_GATEWAY_API_KEY: API_KEY,
        AI_PLANNER_MODEL: "planner-role",
      }).baseUrl,
    ).toBe("https://router.example.test/v1");
  });

  it("names what is missing without printing what is set", () => {
    expect(() =>
      resolveOmniRouterConfig({
        AI_GATEWAY_BASE_URL: "https://router.example.test/v1",
        AI_GATEWAY_API_KEY: API_KEY,
      }),
    ).toThrow(/AI_PLANNER_MODEL/);

    try {
      resolveOmniRouterConfig({ AI_GATEWAY_API_KEY: API_KEY });
      expect.unreachable("expected a configuration error");
    } catch (error) {
      expect((error as Error).message).not.toContain(API_KEY);
    }
  });
});
