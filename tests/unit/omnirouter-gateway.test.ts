import { describe, expect, it, vi } from "vitest";

import type { PlanCandidate, PlanGenerationInput } from "@/domain/planning/contract";
import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import {
  COACH_TRANSPORT_POLICY,
  MEDIA_ANALYSIS_DEADLINE_MS,
  MEDIA_OUTPUT_TOKEN_CAP,
  MEDIA_TRANSPORT_POLICY,
  NotImplementedError,
  OmniRouterGateway,
  PLANNER_TRANSPORT_POLICY,
  resolveOmniRouterConfig,
} from "@/server/ai/gateway/omnirouter-gateway";
import type { FetchLike } from "@/server/ai/gateway/structured-output";
import {
  COACH_OUTPUT_TOKEN_CAP,
  COACH_REQUEST_DEADLINE_MS,
} from "@/lib/coach/contracts";
import { coachInputBytes, COACH_PROMPT_VERSION } from "@/server/ai/prompts/coach-v1";
import { PROMPT_VERSION } from "@/server/ai/prompts/first-cycle-v1";
import { MEDIA_PROMPT_VERSION } from "@/server/ai/prompts/media-v1";
import { NEXT_CYCLE_PROMPT_VERSION } from "@/server/ai/prompts/next-cycle-v2";
import { COACH_RESPONSE_SCHEMA_VERSION } from "@/server/ai/schemas/coach-response";
import {
  EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
  MEDIA_ANALYSIS_SCHEMA_NAME,
} from "@/server/ai/schemas/media-analysis";
import {
  isPlannerDefect,
  PlannerContractError,
  type MediaAnalysisInput,
} from "@/server/ai/gateway/types";
import type {
  AiRunWriter,
  FinishRunInput,
  StartRunInput,
} from "@/server/repositories/ai-runs";
import { coachReplyInput } from "../fixtures/coach-reply-input";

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
  videoModel: "video-role",
  fastModel: "fast-role",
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

/** The same user, one review later: one day, one exercise, one offered move. */
const REVIEW_ACTION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

const REVIEW_INPUT: PlanGenerationInput = {
  ...INPUT,
  cycleReviewId: "review-1",
  allowedActions: [
    {
      id: REVIEW_ACTION_ID,
      exerciseId: CANDIDATE.exerciseId,
      kind: "increase_repetitions",
      description: "Add a rep",
    },
  ],
  review: {
    window: { startsOn: "2026-08-22", endsOn: "2026-09-04" },
    adherencePct: 80,
    setCompletionPct: 90,
    completedWorkouts: 4,
    scheduledWorkouts: 5,
    records: 1,
    missingData: [],
    /** Nothing approved in the inbox: the planner path is the same as before. */
    inspiration: [],
    /** And nothing to rotate, so the prompt carries no refresh block either. */
    refresh: [],
    previousCycle: {
      days: [
        {
          dayOffset: 0,
          name: "Lower",
          isRest: false,
          groups: [],
          exercises: [
            {
              exerciseId: CANDIDATE.exerciseId,
              name: CANDIDATE.name,
              sets: 3,
              repMin: 5,
              repMax: 8,
              targetDurationSeconds: null,
              targetRir: 2,
              targetRpe: null,
              restSeconds: 150,
              progressionStrategy: "double_progression",
              groupId: null,
              status: "up",
              offeredActions: [
                {
                  id: REVIEW_ACTION_ID,
                  kind: "increase_repetitions",
                  proposed: {
                    sets: 3,
                    repMin: 6,
                    repMax: 9,
                    targetDurationSeconds: null,
                  },
                },
              ],
            },
          ],
        },
      ],
    },
    previousWeeksDiffer: false,
  },
};

/** A schema-valid answer: seven rest days is the cheapest week that parses. */
function validDraft(title = "Two easy weeks"): string {
  return JSON.stringify(week(title));
}

function week(title: string, days?: unknown[]): Record<string, unknown> {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: title,
    summary: "Rest, then rest some more.",
    warnings: [],
    days:
      days ??
      Array.from({ length: 7 }, (_unused, dayOffset) => ({
        dayOffset,
        name: "Rest",
        isRest: true,
        exercises: [],
      })),
  };
}

/** One session inside an otherwise empty week, grouped so the re-keying shows. */
const WEEK_WITH_SESSION = week("One session a week", [
  {
    dayOffset: 0,
    name: "Lower",
    isRest: false,
    groups: [
      {
        id: "pair-a",
        kind: "superset",
        label: "A",
        rounds: 3,
        restSecondsAfter: 120,
      },
    ],
    exercises: [
      {
        groupId: "pair-a",
        plannedSets: null,
        exerciseId: CANDIDATE.exerciseId,
        allowedActionId: null,
        sets: 3,
        repMin: 5,
        repMax: 8,
        targetDurationSeconds: null,
        targetRir: 2,
        targetRpe: null,
        restSeconds: 150,
        progressionStrategy: "double_progression",
        sourceType: "established",
        explanation: "The main lift of the week.",
      },
    ],
  },
  ...Array.from({ length: 6 }, (_unused, index) => ({
    dayOffset: index + 1,
    name: "Rest",
    isRest: true,
    exercises: [],
  })),
]);

/** A model that answered with the fortnight rather than the week it was asked for. */
function fourteenDayAnswer(): string {
  return JSON.stringify({
    ...week("Two full weeks"),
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

/** The whole prompt of one recorded request, as the endpoint received it. */
function promptOf(body: Record<string, unknown> | undefined): string {
  const messages = body?.messages;
  if (!Array.isArray(messages)) throw new Error("the request carried no messages");

  return messages
    .map((message) => {
      const content = (message as { content?: unknown }).content;
      if (!Array.isArray(content)) return String(content ?? "");

      // A multimodal turn: only the text parts are prompt text, and an image
      // part is base64 nobody wants in an assertion message.
      return content
        .map((part) => {
          const typed = part as { type?: unknown; text?: unknown };
          return typed.type === "text" ? String(typed.text ?? "") : "";
        })
        .join("\n");
    })
    .join("\n");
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

/**
 * A gateway whose clock burns the coach's whole deadline on every answer.
 *
 * The two paths differ only in the budget they hand the transport, and a budget
 * is invisible until time passes: with `COACH_REQUEST_DEADLINE_MS` already
 * spent, a call that carries the coach's total deadline has nothing left for a
 * repair and one that carries the planner's own policy still does.
 */
function gatewayWithSpentClock(responses: (Response | (() => never))[]) {
  const recorded = recorder();
  let elapsed = 0;
  const answer = stubFetch(responses);
  let calls = 0;

  const gateway = new OmniRouterGateway({
    config: CONFIG,
    runs: recorded.runs,
    fetch: (url, init) => {
      calls += 1;
      elapsed += COACH_REQUEST_DEADLINE_MS;
      return answer(url, init);
    },
    now: () => elapsed,
    sleep: () => Promise.resolve(),
  });

  return { gateway, ...recorded, requests: () => calls };
}

/**
 * A gateway whose exchange throws instead of returning an outcome.
 *
 * The transport turns every failure it expects into an outcome, so the only way
 * to make the call itself throw is a fault outside that contract; a clock that
 * throws is one, and it stands for any bug between opening the run and closing
 * it.
 */
function gatewayWithBrokenClock(fault: Error) {
  const recorded = recorder();
  const gateway = new OmniRouterGateway({
    config: CONFIG,
    runs: recorded.runs,
    fetch: stubFetch([]),
    now: () => {
      throw fault;
    },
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

  it("sends the planner's temperature to a model that accepts it", async () => {
    const recorded = recorder();
    const { fetchImpl, bodies } = recordingFetch([completion(validDraft())]);
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result.outcome).toBe("ok");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: "planner-role", temperature: 0.4 });
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
  });

  it("asks the planner for the configured reasoning effort", async () => {
    const recorded = recorder();
    const { fetchImpl, bodies } = recordingFetch([completion(validDraft())]);
    const gateway = new OmniRouterGateway({
      config: { ...CONFIG, plannerReasoningEffort: "low" },
      runs: recorded.runs,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result.outcome).toBe("ok");
    expect(bodies[0]).toMatchObject({ model: "planner-role", reasoning_effort: "low" });
  });

  it("writes the second week itself from the one week the model answered", async () => {
    const { gateway } = gatewayWith([completion(JSON.stringify(WEEK_WITH_SESSION))]);

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;

    // Fourteen days reach the caller, because everything below this method —
    // the gates, the draft table, the diff — has always read a fortnight.
    expect(result.data.days).toHaveLength(14);
    expect(result.data.days.map((day) => day.dayOffset)).toEqual(
      Array.from({ length: 14 }, (_unused, index) => index),
    );

    const [first, second] = [result.data.days[0], result.data.days[7]];
    expect(second?.name).toBe(first?.name);
    expect(second?.isRest).toBe(first?.isRest);
    expect(second?.exercises.map((exercise) => exercise.exerciseId)).toEqual(
      first?.exercises.map((exercise) => exercise.exerciseId),
    );
    expect(second?.exercises[0]?.sets).toBe(first?.exercises[0]?.sets);

    // The one thing that cannot be copied: ids are unique across all fourteen
    // days, so week two's group is re-keyed and its member re-points at it.
    expect(first?.groups?.[0]?.id).toBe("pair-a");
    expect(second?.groups?.[0]?.id).toBe("pair-a~2");
    expect(second?.exercises[0]?.groupId).toBe("pair-a~2");
  });

  it("refuses a fourteen-day answer, including the one it repairs to", async () => {
    // Both requests are answered: `callForJson` re-prompts once, so a stub that
    // answered only the first would prove a transport failure instead.
    const { gateway, finished } = gatewayWith([
      completion(fourteenDayAnswer()),
      completion(fourteenDayAnswer()),
    ]);

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result).toMatchObject({ outcome: "failed_validation", data: null });
    expect(finished[0]?.input).toMatchObject({
      status: "failed_validation",
      repairAttempted: true,
    });
    expect(finished[0]?.input.validationErrorCount).toBeGreaterThan(0);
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

  it("keeps its own budget when the coach's deadline is already spent", async () => {
    const { gateway, requests } = gatewayWithSpentClock([
      completion("not json at all"),
      completion(validDraft()),
    ]);

    const result = await gateway.generateWorkoutPlan(INPUT);

    // Plan generation carries no coach deadline, so 45 seconds of chat time
    // gone does not cost it its repair.
    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(true);
    expect(requests()).toBe(2);
  });

  it("stops the exchange once its own deadline is spent", async () => {
    const recorded = recorder();
    const answer = stubFetch([completion("not json at all"), completion(validDraft())]);
    let elapsed = 0;
    let requests = 0;
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: (url, init) => {
        requests += 1;
        elapsed += PLANNER_TRANSPORT_POLICY.totalDeadlineMs ?? 0;
        return answer(url, init);
      },
      now: () => elapsed,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.generateWorkoutPlan(INPUT);

    // Three and a half minutes of server time is the whole window onboarding
    // waits through — the tunnel's 100 seconds plus the client's two minutes of
    // polling. A repair begun after it has passed answers into a closed screen.
    expect(PLANNER_TRANSPORT_POLICY.totalDeadlineMs).toBe(210_000);
    expect(result.outcome).toBe("failed_validation");
    expect(result.repaired).toBe(false);
    expect(requests).toBe(1);
  });

  it("hashes the body the plan was written for, weigh-in by weigh-in", async () => {
    const forBody = (weightKg: number, heightCm: number): PlanGenerationInput => ({
      ...INPUT,
      profile: {
        ...INPUT.profile,
        heightCm,
        bodyweightHistory: [{ measuredOn: "2026-09-04", weightKg }],
      },
    });

    const a = gatewayWith([completion(validDraft())]);
    const b = gatewayWith([completion(validDraft())]);
    const c = gatewayWith([completion(validDraft())]);

    await a.gateway.generateWorkoutPlan(forBody(82.4, 178));
    await b.gateway.generateWorkoutPlan(forBody(81.9, 178));
    await c.gateway.generateWorkoutPlan(forBody(82.4, 180));

    // Two runs that saw different numbers are two different inputs: the hash is
    // what a reader compares runs by, and a prompt that changed silently under
    // the same hash is a comparison nobody can trust.
    expect(a.started[0]?.inputHash).not.toBe(b.started[0]?.inputHash);
    expect(a.started[0]?.inputHash).not.toBe(c.started[0]?.inputHash);
    // And the weights themselves stay out of the row.
    expect(JSON.stringify(a.started)).not.toContain("82.4");
  });

  it("makes a schedule wish part of what the run was asked, without keeping its words", async () => {
    const run = async (scheduleWish?: string) => {
      const recorded = recorder();
      const { fetchImpl, bodies } = recordingFetch([completion(validDraft())]);
      const gateway = new OmniRouterGateway({
        config: CONFIG,
        runs: recorded.runs,
        fetch: fetchImpl,
        sleep: () => Promise.resolve(),
      });
      await gateway.generateWorkoutPlan({
        ...INPUT,
        ...(scheduleWish === undefined ? {} : { scheduleWish }),
      });
      return { started: recorded.started, prompt: promptOf(bodies[0]) };
    };

    const plain = await run();
    const wished = await run("start with Pull");
    const other = await run("start with Legs");
    const again = await run("start with Pull");

    // A plan written for a request is a different input from one written
    // without it, and the same request is the same input.
    expect(wished.started[0]?.inputHash).not.toBe(plain.started[0]?.inputHash);
    expect(wished.started[0]?.inputHash).not.toBe(other.started[0]?.inputHash);
    expect(wished.started[0]?.inputHash).toBe(again.started[0]?.inputHash);
    expect(JSON.stringify(wished.started)).not.toContain("Pull");
    // The prompt carried it, as data, in the request that left.
    expect(wished.prompt).toContain("start with Pull");
    expect(plain.prompt).not.toContain("schedule-request");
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

  it("sends the first-cycle prompt when there is no review behind the plan", async () => {
    const recorded = recorder();
    const { fetchImpl, bodies } = recordingFetch([completion(validDraft())]);
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.generateWorkoutPlan(INPUT);

    expect(result.outcome).toBe("ok");
    expect(recorded.started[0]?.promptVersion).toBe(PROMPT_VERSION);
    expect(promptOf(bodies[0])).toContain(
      "first training cycle, repeated week by week",
    );
  });

  it("sends the next-cycle prompt, and records it, when a review is being adapted", async () => {
    const recorded = recorder();
    const { fetchImpl, bodies } = recordingFetch([completion(validDraft())]);
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.generateWorkoutPlan(REVIEW_INPUT);
    const prompt = promptOf(bodies[0]);

    expect(result.outcome).toBe("ok");
    expect(recorded.started[0]?.promptVersion).toBe(NEXT_CYCLE_PROMPT_VERSION);
    // The prompt the review mode picked, carrying the cycle it adapts.
    expect(prompt).toContain('<user-data label="previous-cycle">');
    expect(prompt).toContain(REVIEW_ACTION_ID);
    expect(prompt).not.toContain("first training cycle, repeated week by week");
  });

  it("refuses a review it was given no review block for", async () => {
    const { gateway, started } = gatewayWith([]);
    const { review: _review, ...withoutReview } = REVIEW_INPUT;

    const refusal = await gateway
      .generateWorkoutPlan(withoutReview)
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(PlannerContractError);
    expect((refusal as Error).message).toMatch(/`review` block/);
    // The caller's planner ladder must not read this as a model that missed.
    expect(isPlannerDefect(refusal)).toBe(true);
    // And it refuses before opening a run, so there is no row left running.
    expect(started).toEqual([]);
  });

  it("closes the run as failed when the exchange throws, and rethrows the same error", async () => {
    const fault = new Error("clock broke");
    const { gateway, started, finished } = gatewayWithBrokenClock(fault);

    await expect(gateway.generateWorkoutPlan(INPUT)).rejects.toBe(fault);

    // The run is the one-planner-call-at-a-time marker; left open, it would
    // refuse the user's next plan until its lease ran out.
    expect(started).toHaveLength(1);
    expect(finished).toEqual([{ runId: "run-1", input: { status: "failed_error" } }]);
  });

  it("tells a defect from a gateway or database fault", () => {
    for (const defect of [
      new TypeError("x"),
      new ReferenceError("x"),
      new RangeError("x"),
    ])
      expect(isPlannerDefect(defect)).toBe(true);
    for (const fault of [new Error("connection reset"), "boom", null])
      expect(isPlannerDefect(fault)).toBe(false);
  });

  it("refuses the roles this slice does not implement", async () => {
    const { gateway } = gatewayWith([]);

    expect(() => gateway.createEmbeddings({ texts: [] })).toThrow(NotImplementedError);
    expect(() => gateway.createEmbeddings({ texts: [] })).toThrow(/createEmbeddings/);
  });
});

/** A schema-valid coach answer with no proposal. */
function validCoachAnswer(reply = "Today is a full-body day. No logs yet."): string {
  return JSON.stringify({
    schemaVersion: COACH_RESPONSE_SCHEMA_VERSION,
    reply,
    onTopic: true,
    proposal: null,
    proposalReason: null,
    unsupportedRequest: null,
  });
}

/** A fetch that records each request body and answers from a queue. */
function recordingFetch(responses: (Response | (() => never))[]) {
  const bodies: Record<string, unknown>[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const queued = stubFetch(responses);

  const fetchImpl: FetchLike = (url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    signals.push(init?.signal);
    return queued(url, init);
  };

  return { fetchImpl, bodies, signals };
}

describe("OmniRouterGateway.coachReply", () => {
  it("never sends the planner's reasoning effort", async () => {
    const recorded = recorder();
    const { fetchImpl, bodies } = recordingFetch([completion(validCoachAnswer())]);
    const gateway = new OmniRouterGateway({
      config: { ...CONFIG, plannerReasoningEffort: "low" },
      runs: recorded.runs,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.coachReply(coachReplyInput());

    expect(result.outcome).toBe("ok");
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
  });

  it("asks the fast role, caps the output and records the run under coach_conversation", async () => {
    const recorded = recorder();
    const { fetchImpl, bodies } = recordingFetch([completion(validCoachAnswer())]);
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.coachReply(coachReplyInput());

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({
      reply: "Today is a full-body day. No logs yet.",
      onTopic: true,
      proposal: null,
      proposalReason: null,
      unsupportedRequest: null,
    });
    expect(result.resolvedModel).toBe("anthropic/claude-fable-5");

    expect(bodies[0]).toMatchObject({
      model: "fast-role",
      temperature: 0.5,
      max_tokens: COACH_OUTPUT_TOKEN_CAP,
      response_format: { type: "json_schema" },
    });

    expect(recorded.started[0]).toMatchObject({
      userId: "user-1",
      task: "coach_conversation",
      requestedModel: "fast-role",
      promptVersion: COACH_PROMPT_VERSION,
      schemaVersion: COACH_RESPONSE_SCHEMA_VERSION,
    });
    expect(recorded.started[0]?.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(recorded.finished[0]?.input.status).toBe("succeeded");
  });

  it("records the bytes the budget counted beside what the provider billed", async () => {
    const recorded = recorder();
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: stubFetch([completion(validCoachAnswer())]),
      sleep: () => Promise.resolve(),
    });
    const input = coachReplyInput();

    await gateway.coachReply(input);

    // Bytes and billed tokens in one row is what lets the budget's bytes-per-
    // token rate be checked against what the provider really tokenized.
    expect(recorded.finished[0]?.input.costMetadata).toMatchObject({
      usage: { prompt_tokens: 900 },
      inputBytes: coachInputBytes(input),
    });
  });

  it("hashes the turn without storing it, and the hash follows the message", async () => {
    const a = recorder();
    const b = recorder();
    const answer = () => completion(validCoachAnswer());

    await new OmniRouterGateway({
      config: CONFIG,
      runs: a.runs,
      fetch: stubFetch([answer()]),
    }).coachReply(coachReplyInput({ message: "Can I rest today?" }));
    await new OmniRouterGateway({
      config: CONFIG,
      runs: b.runs,
      fetch: stubFetch([answer()]),
    }).coachReply(coachReplyInput({ message: "Can I rest tomorrow?" }));

    expect(a.started[0]?.inputHash).not.toBe(b.started[0]?.inputHash);
    expect(JSON.stringify(a.started)).not.toContain("rest today");
  });

  it("does not replay a failed POST: one press of Send is one inference request", async () => {
    let calls = 0;
    const { gateway, finished } = gatewayWith([
      () => {
        calls += 1;
        throw new Error("connection reset");
      },
      completion(validCoachAnswer()),
    ]);

    const result = await gateway.coachReply(coachReplyInput());

    expect(calls).toBe(1);
    expect(result.outcome).toBe("failed_error");
    expect(finished[0]?.input.status).toBe("failed_error");
  });

  it("repairs one invalid answer when the budget allows", async () => {
    const { gateway, finished } = gatewayWith([
      completion(JSON.stringify({ schemaVersion: 1, reply: "" })),
      completion(validCoachAnswer("Second try.")),
    ]);

    const result = await gateway.coachReply(coachReplyInput());

    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(true);
    expect(finished[0]?.input.repairAttempted).toBe(true);
  });

  it("rejects an answer the model cut off rather than repairing a fragment", async () => {
    const truncated = new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: '{"schemaVersion":1,"reply":"On' },
            finish_reason: "length",
          },
        ],
        usage: { prompt_tokens: 900, completion_tokens: 2000, total_tokens: 2900 },
      }),
      { status: 200, headers: HEADERS },
    );
    const { gateway, finished } = gatewayWith([
      truncated,
      completion(validCoachAnswer()),
    ]);

    const result = await gateway.coachReply(coachReplyInput());

    expect(result.outcome).toBe("failed_validation");
    expect(finished[0]?.input.repairAttempted).toBe(false);
  });

  it("hands the caller's signal to the request and reports an abort as a failure", async () => {
    const controller = new AbortController();
    const recorded = recorder();
    const { fetchImpl, signals } = recordingFetch([
      () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      },
    ]);
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: fetchImpl,
    });

    const result = await gateway.coachReply(coachReplyInput(), {
      signal: controller.signal,
    });

    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(result.outcome).toBe("failed_error");
    expect(recorded.finished[0]?.input.status).toBe("failed_error");
  });

  it("stops at its own deadline instead of borrowing the planner's", async () => {
    const { gateway, requests } = gatewayWithSpentClock([
      completion(JSON.stringify({ schemaVersion: 1, reply: "" })),
      completion(validCoachAnswer("Second try.")),
    ]);

    const result = await gateway.coachReply(coachReplyInput());

    // The same two answers the planner repairs. The coach's 45 seconds are
    // gone, so the repair it would otherwise send is never sent.
    expect(result.outcome).toBe("failed_validation");
    expect(result.repaired).toBe(false);
    expect(requests()).toBe(1);
  });

  it("keeps the tighter budget now that the planner carries a longer one", async () => {
    // The planner waits out a fortnight of generation; a chat reply the user is
    // watching for does not, and the two policies must not drift together.
    expect(COACH_TRANSPORT_POLICY).toMatchObject({
      requestTimeoutMs: COACH_REQUEST_DEADLINE_MS,
      totalDeadlineMs: COACH_REQUEST_DEADLINE_MS,
      retryTransport: false,
    });
    expect(PLANNER_TRANSPORT_POLICY.totalDeadlineMs ?? 0).toBeGreaterThan(
      COACH_REQUEST_DEADLINE_MS,
    );
  });

  it("strips the schema version from the reply the service receives", async () => {
    const { gateway } = gatewayWith([completion(validCoachAnswer())]);

    const result = await gateway.coachReply(coachReplyInput());

    expect(result.outcome === "ok" && "schemaVersion" in result.data).toBe(false);
  });

  it("closes the run as failed when the exchange throws, and rethrows the same error", async () => {
    const fault = new Error("clock broke");
    const { gateway, started, finished } = gatewayWithBrokenClock(fault);

    await expect(gateway.coachReply(coachReplyInput())).rejects.toBe(fault);

    // Left open, the row would read as a turn still in flight for good.
    expect(started).toHaveLength(1);
    expect(finished).toEqual([{ runId: "run-1", input: { status: "failed_error" } }]);
  });

  it("closes the run as failed when the prompt cannot be built", async () => {
    const { gateway, started, finished } = gatewayWith([]);
    const input = coachReplyInput();
    const profile = input.context.profile;
    if (profile === null) throw new Error("the fixture has no profile");
    // A caller that assembled half a profile: the prompt maps its restrictions.
    const broken = {
      ...input,
      context: {
        ...input.context,
        profile: { ...profile, restrictions: undefined as unknown as [] },
      },
    };

    await expect(gateway.coachReply(broken)).rejects.toThrow(TypeError);

    expect(started).toHaveLength(1);
    expect(finished).toEqual([{ runId: "run-1", input: { status: "failed_error" } }]);
  });
});

const MEDIA_INPUT: MediaAnalysisInput = {
  userId: "user-1",
  inspirationId: "inspiration-1",
  media: { kind: "video", mime: "video/mp4", durationSeconds: 18 },
  frames: [
    { mime: "image/jpeg", base64: "ZnJhbWUtb25l", atSeconds: 2 },
    { mime: "image/jpeg", base64: "ZnJhbWUtdHdv", atSeconds: 16 },
  ],
  title: "Air Squat Variation 01",
  notes: null,
};

/** A schema-valid analysis: one exercise, every field present. */
function validAnalysis(name = "Air Squat Variation 01"): string {
  return JSON.stringify({
    schemaVersion: EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
    exercises: [
      {
        proposedName: name,
        movementPatternRaw: "squat",
        primaryMusclesRaw: ["quadriceps"],
        secondaryMusclesRaw: [],
        equipmentRaw: ["bodyweight"],
        benefits: ["Leg strength"],
        suggestedRepMin: 8,
        suggestedRepMax: 12,
        confidence: 0.88,
        segment: { startSeconds: 2, endSeconds: 16 },
      },
    ],
    notes: "One person squatting, filmed from the front.",
  });
}

describe("OmniRouterGateway.analyzeExerciseMedia", () => {
  it("asks the video role with the frames attached and records the run", async () => {
    const recorded = recorder();
    const { fetchImpl, bodies } = recordingFetch([completion(validAnalysis())]);
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: fetchImpl,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.analyzeExerciseMedia(MEDIA_INPUT);

    expect(result.outcome).toBe("ok");
    expect(result.outcome === "ok" && result.data.exercises[0]?.proposedName).toBe(
      "Air Squat Variation 01",
    );
    expect(result.resolvedModel).toBe("anthropic/claude-fable-5");

    expect(bodies[0]).toMatchObject({
      model: "video-role",
      temperature: 0.2,
      max_tokens: MEDIA_OUTPUT_TOKEN_CAP,
      response_format: {
        type: "json_schema",
        json_schema: { name: MEDIA_ANALYSIS_SCHEMA_NAME, strict: true },
      },
    });

    // Every frame reaches the model as its own image part, and the timestamps
    // it may cite in a segment are in the text beside them.
    const messages = bodies[0]?.["messages"] as { role: string; content: unknown }[];
    const parts = messages[1]?.content as { type: string }[];
    expect(parts.filter((part) => part.type === "image_url")).toHaveLength(2);
    expect(promptOf(bodies[0])).toContain("Frame 2: at 16 seconds.");

    expect(recorded.started[0]).toMatchObject({
      userId: "user-1",
      task: "media_analysis",
      requestedModel: "video-role",
      promptVersion: MEDIA_PROMPT_VERSION,
      schemaVersion: EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
    });
    expect(recorded.finished[0]?.input.status).toBe("succeeded");
    expect(recorded.finished[0]?.input.latencyMs).toBe(1873);
  });

  it("hashes the frames rather than recording them, and the hash follows them", async () => {
    const a = recorder();
    const b = recorder();

    await new OmniRouterGateway({
      config: CONFIG,
      runs: a.runs,
      fetch: stubFetch([completion(validAnalysis())]),
    }).analyzeExerciseMedia(MEDIA_INPUT);
    await new OmniRouterGateway({
      config: CONFIG,
      runs: b.runs,
      fetch: stubFetch([completion(validAnalysis())]),
    }).analyzeExerciseMedia({
      ...MEDIA_INPUT,
      frames: [{ mime: "image/jpeg", base64: "c29tZXRoaW5nLWVsc2U", atSeconds: 2 }],
    });

    expect(a.started[0]?.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.started[0]?.inputHash).not.toBe(b.started[0]?.inputHash);
    expect(JSON.stringify(a.started)).not.toContain("ZnJhbWUtb25l");
  });

  it("reports a provider outage as a failure the caller can fall back from", async () => {
    const { gateway, finished } = gatewayWith([
      new Response("upstream unavailable", { status: 503 }),
      new Response("upstream unavailable", { status: 503 }),
      new Response("upstream unavailable", { status: 503 }),
    ]);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await gateway.analyzeExerciseMedia(MEDIA_INPUT);

    expect(result.outcome).toBe("failed_error");
    expect(result.data).toBeNull();
    expect(finished[0]?.input.status).toBe("failed_error");

    // The run row records that it failed and the envelope records that the
    // caller got nothing; what the provider objected to is only ever said here.
    expect(warned).toHaveBeenCalledTimes(1);
    const [line] = warned.mock.calls[0] as [string];
    expect(line).toContain("503");
    expect(line).toContain("media_analysis");
    expect(line).not.toContain(API_KEY);

    warned.mockRestore();
  });

  it("repairs one answer that is not an analysis, and keeps the corrected one", async () => {
    const { gateway, finished } = gatewayWith([
      completion("I can see someone exercising in these frames."),
      completion(validAnalysis("Goblet Squat")),
    ]);

    const result = await gateway.analyzeExerciseMedia(MEDIA_INPUT);

    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(true);
    expect(finished[0]?.input.repairAttempted).toBe(true);
    expect(finished[0]?.input.status).toBe("succeeded");
  });

  it("reports an answer that stays invalid as a validation failure", async () => {
    const { gateway, finished } = gatewayWith([
      completion(JSON.stringify({ schemaVersion: 1, exercises: [{}], notes: "" })),
      completion(JSON.stringify({ schemaVersion: 1, exercises: [{}], notes: "" })),
    ]);

    const result = await gateway.analyzeExerciseMedia(MEDIA_INPUT);

    expect(result.outcome).toBe("failed_validation");
    expect(finished[0]?.input.status).toBe("failed_validation");
    expect(finished[0]?.input.validationErrorCount).toBeGreaterThan(0);
  });

  it("stops the exchange well inside the ten minutes an analysis holds its entry", async () => {
    const recorded = recorder();
    const answer = stubFetch([
      completion("I can see someone exercising in these frames."),
      completion(validAnalysis("Goblet Squat")),
    ]);
    let elapsed = 0;
    let requests = 0;
    const gateway = new OmniRouterGateway({
      config: CONFIG,
      runs: recorded.runs,
      fetch: (url, init) => {
        requests += 1;
        elapsed += MEDIA_ANALYSIS_DEADLINE_MS;
        return answer(url, init);
      },
      now: () => elapsed,
      sleep: () => Promise.resolve(),
    });

    const result = await gateway.analyzeExerciseMedia(MEDIA_INPUT);

    // An entry left `processing` is handed to the next drain after ten minutes.
    // A retry or a repair begun past the deadline could still be writing its
    // candidates when that happens, so the whole exchange must end well before.
    expect(MEDIA_TRANSPORT_POLICY.totalDeadlineMs).toBe(MEDIA_ANALYSIS_DEADLINE_MS);
    expect(MEDIA_ANALYSIS_DEADLINE_MS).toBeLessThanOrEqual(5 * 60_000);
    expect(result.outcome).toBe("failed_validation");
    expect(result.repaired).toBe(false);
    expect(requests).toBe(1);
  });
  it("closes the run as failed when the exchange throws, and rethrows the same error", async () => {
    const fault = new Error("clock broke");
    const { gateway, started, finished } = gatewayWithBrokenClock(fault);

    await expect(gateway.analyzeExerciseMedia(MEDIA_INPUT)).rejects.toBe(fault);

    // Left open, the row would read as an analysis still running for good.
    expect(started).toHaveLength(1);
    expect(finished).toEqual([{ runId: "run-1", input: { status: "failed_error" } }]);
  });

  it("closes the run as failed when the prompt cannot be built", async () => {
    const { gateway, started, finished } = gatewayWith([]);
    // A caption that is not text: the prompt trims it before fencing it.
    const broken = { ...MEDIA_INPUT, title: 42 as unknown as string };

    await expect(gateway.analyzeExerciseMedia(broken)).rejects.toThrow(TypeError);

    expect(started).toHaveLength(1);
    expect(finished).toEqual([{ runId: "run-1", input: { status: "failed_error" } }]);
  });
});

describe("resolveOmniRouterConfig", () => {
  it("drops a trailing slash so the path never doubles up", () => {
    expect(
      resolveOmniRouterConfig({
        AI_GATEWAY_BASE_URL: "https://router.example.test/v1/",
        AI_GATEWAY_API_KEY: API_KEY,
        AI_PLANNER_MODEL: "planner-role",
        AI_VIDEO_MODEL: "video-role",
        AI_FAST_MODEL: "fast-role",
      }).baseUrl,
    ).toBe("https://router.example.test/v1");
  });

  it("carries the video role, which the media analysis is sent to", () => {
    expect(
      resolveOmniRouterConfig({
        AI_GATEWAY_BASE_URL: "https://router.example.test/v1",
        AI_GATEWAY_API_KEY: API_KEY,
        AI_PLANNER_MODEL: "planner-role",
        AI_VIDEO_MODEL: "video-role",
        AI_FAST_MODEL: "fast-role",
      }).videoModel,
    ).toBe("video-role");
  });

  it("carries the planner's reasoning effort only when one is set", () => {
    const base = {
      AI_GATEWAY_BASE_URL: "https://router.example.test/v1",
      AI_GATEWAY_API_KEY: API_KEY,
      AI_PLANNER_MODEL: "planner-role",
      AI_VIDEO_MODEL: "video-role",
      AI_FAST_MODEL: "fast-role",
    };

    expect(
      resolveOmniRouterConfig({ ...base, AI_PLANNER_REASONING_EFFORT: "low" })
        .plannerReasoningEffort,
    ).toBe("low");
    expect(resolveOmniRouterConfig(base)).not.toHaveProperty("plannerReasoningEffort");
  });

  it("refuses to build a gateway with no video role", () => {
    expect(() =>
      resolveOmniRouterConfig({
        AI_GATEWAY_BASE_URL: "https://router.example.test/v1",
        AI_GATEWAY_API_KEY: API_KEY,
        AI_PLANNER_MODEL: "planner-role",
        AI_FAST_MODEL: "fast-role",
      }),
    ).toThrow(/AI_VIDEO_MODEL/);
  });

  it("names what is missing without printing what is set", () => {
    expect(() =>
      resolveOmniRouterConfig({
        AI_GATEWAY_BASE_URL: "https://router.example.test/v1",
        AI_GATEWAY_API_KEY: API_KEY,
      }),
    ).toThrow(/AI_PLANNER_MODEL.*AI_FAST_MODEL|AI_FAST_MODEL.*AI_PLANNER_MODEL/);

    try {
      resolveOmniRouterConfig({ AI_GATEWAY_API_KEY: API_KEY });
      expect.unreachable("expected a configuration error");
    } catch (error) {
      expect((error as Error).message).not.toContain(API_KEY);
    }
  });
});
