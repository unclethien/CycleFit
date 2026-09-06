import "server-only";

import { createHash } from "node:crypto";

import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import {
  buildFirstCycleMessages,
  firstCycleProfileData,
  PROMPT_VERSION,
} from "@/server/ai/prompts/first-cycle-v1";
import { planDraftJsonSchema, planDraftSchema } from "@/server/ai/schemas/plan-draft";
import type { AiRunWriter } from "@/server/repositories/ai-runs";

import {
  callForJson,
  type FetchLike,
  type ResponseMetadata,
} from "./structured-output";
import type {
  AiGateway,
  AiResult,
  EmbeddingInput,
  EmbeddingResult,
  ExerciseMediaAnalysis,
  MediaAnalysisInput,
  PlanDraftPayload,
  PlanGenerationInput,
  SummaryInput,
  WorkoutSummary,
} from "./types";

/**
 * The real planner: an OpenAI-compatible call to the user's own OmniRouter.
 *
 * Its whole job is to turn one model call into one honest `ai_runs` row and one
 * envelope. It decides nothing about training — the candidate pool bounds what
 * may be named, the gates decide what may be stored, and the user decides what
 * goes live — and it never falls back, because the ladder above it
 * (`first-cycle-generation.ts`) owns that decision for every rung.
 *
 * Configuration is injected rather than read from `env` here, for two reasons
 * that both bite. `env.ts` types the three AI values optional and only
 * guarantees them through the `ENABLE_AI` refinement, so a module reading them
 * directly sees `string | undefined`. And the integration suite pins
 * `ENABLE_AI=false`, so a gateway that read `env` at construction could not be
 * built in a test at all.
 */

/** OmniRouter resolves the role; a fixed name here would be a lie in `ai_runs`. */
export type OmniRouterConfig = {
  /** Without a trailing slash. */
  baseUrl: string;
  apiKey: string;
  plannerModel: string;
};

export type OmniRouterDeps = {
  config: OmniRouterConfig;
  runs: AiRunWriter;
  /** Injected so tests never open a socket. */
  fetch?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Warm enough to write varied prose and pick between comparable exercises, cool
 * enough that the same profile does not get a wildly different fortnight on a
 * retry.
 */
const PLANNER_TEMPERATURE = 0.4;

/** The `json_schema.name` the strict response format is registered under. */
const PLAN_DRAFT_SCHEMA_NAME = "plan_draft_v1";

/**
 * A method this gateway will implement in a later slice.
 *
 * Named rather than a bare `Error` so the three stubs cannot be mistaken for a
 * runtime fault in the planner path: reaching one means a caller used a
 * capability this slice never claimed to ship.
 */
export class NotImplementedError extends Error {
  constructor(method: string) {
    super(`OmniRouterGateway.${method} is not implemented yet.`);
    this.name = "NotImplementedError";
  }
}

export class OmniRouterGateway implements AiGateway {
  constructor(private readonly deps: OmniRouterDeps) {}

  async generateWorkoutPlan(
    input: PlanGenerationInput,
  ): Promise<AiResult<PlanDraftPayload>> {
    const { config, runs } = this.deps;

    const runId = await runs.startRun({
      userId: input.userId,
      task: "plan_generation",
      requestedModel: config.plannerModel,
      promptVersion: PROMPT_VERSION,
      schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
      inputHash: hashInput(input),
    });

    const result = await callForJson(
      {
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.plannerModel,
        messages: buildFirstCycleMessages(input),
        schemaName: PLAN_DRAFT_SCHEMA_NAME,
        jsonSchema: planDraftJsonSchema,
        temperature: PLANNER_TEMPERATURE,
      },
      planDraftSchema,
      {
        fetch: this.deps.fetch ?? ((url, init) => fetch(url, init)),
        ...(this.deps.now ? { now: this.deps.now } : {}),
        ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
      },
    );

    const answered = result.attempts.at(-1) ?? null;

    await runs.finishRun(runId, {
      status: result.outcome === "ok" ? "succeeded" : result.outcome,
      resolvedModel: answered?.resolvedModel ?? null,
      provider: answered?.provider ?? null,
      // The gateway's own number when it reports one, because it excludes the
      // time this process spent waiting on its own event loop.
      latencyMs: answered?.reportedLatencyMs ?? result.measuredLatencyMs,
      validationErrorCount: result.validationErrorCount,
      repairAttempted: result.repairAttempted,
      outputHash: result.raw === null ? null : sha256(result.raw),
      costMetadata: costMetadata(result.attempts),
    });

    const resolvedModel = answered?.resolvedModel ?? null;

    if (result.outcome === "ok" && result.data !== null) {
      return {
        outcome: "ok",
        data: result.data,
        runId,
        resolvedModel,
        repaired: result.repaired,
      };
    }

    return {
      // `ok` with no data cannot happen, but the type allows it and a silent
      // success carrying null would be the worst of the possible readings.
      outcome: result.outcome === "ok" ? "failed_validation" : result.outcome,
      data: null,
      runId,
      resolvedModel,
      repaired: false,
    };
  }

  analyzeExerciseMedia(
    _input: MediaAnalysisInput,
  ): Promise<AiResult<ExerciseMediaAnalysis>> {
    throw new NotImplementedError("analyzeExerciseMedia");
  }

  summarizeWorkout(_input: SummaryInput): Promise<AiResult<WorkoutSummary>> {
    throw new NotImplementedError("summarizeWorkout");
  }

  createEmbeddings(_input: EmbeddingInput): Promise<AiResult<EmbeddingResult>> {
    throw new NotImplementedError("createEmbeddings");
  }
}

/**
 * Builds the gateway's configuration, naming what is missing and echoing
 * nothing — one of these three values is a credential.
 *
 * `env.ts` already refuses to boot with `ENABLE_AI=true` and any of them unset,
 * so this should be unreachable. It exists because "should be unreachable" is
 * not a type, and the alternative is three non-null assertions at the binding.
 */
export function resolveOmniRouterConfig(source: {
  AI_GATEWAY_BASE_URL?: string | undefined;
  AI_GATEWAY_API_KEY?: string | undefined;
  AI_PLANNER_MODEL?: string | undefined;
}): OmniRouterConfig {
  const missing = (
    ["AI_GATEWAY_BASE_URL", "AI_GATEWAY_API_KEY", "AI_PLANNER_MODEL"] as const
  ).filter((key) => {
    const value = source[key];
    return value === undefined || value.trim() === "";
  });

  if (missing.length > 0) {
    throw new Error(
      `ENABLE_AI=true but ${missing.join(", ")} is not set (see .env.example).`,
    );
  }

  return {
    // A trailing slash would produce `//chat/completions` on some servers.
    baseUrl: (source.AI_GATEWAY_BASE_URL ?? "").replace(/\/+$/, ""),
    apiKey: source.AI_GATEWAY_API_KEY ?? "",
    plannerModel: source.AI_PLANNER_MODEL ?? "",
  };
}

/**
 * What a run cost and what it was told, kept as received.
 *
 * A repaired run spent twice, so the earlier attempt is recorded beside the
 * final one rather than replaced by it; a cost column that quietly dropped half
 * the spend would be worse than no column.
 */
function costMetadata(attempts: ResponseMetadata[]): unknown {
  const answered = attempts.at(-1);

  if (answered === undefined) return null;

  const spend = (attempt: ResponseMetadata) => ({
    responseCost: attempt.responseCost,
    requestId: attempt.requestId,
    usage: attempt.usage,
  });

  const earlier = attempts.slice(0, -1).map(spend);

  return earlier.length === 0
    ? spend(answered)
    : { ...spend(answered), priorAttempts: earlier };
}

/**
 * The identity of what was asked, so two runs can be compared without `ai_runs`
 * becoming a copy of everything the user has told the app.
 *
 * Hashes the data that was actually sent — the allowlisted profile fields and
 * the candidate ids — rather than the rendered prompt, which `prompt_version`
 * already identifies.
 */
function hashInput(input: PlanGenerationInput): string {
  return sha256(
    JSON.stringify({
      startsOn: input.startsOn,
      profile: firstCycleProfileData(input.profile),
      candidateIds: input.candidates.map((candidate) => candidate.exerciseId),
    }),
  );
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
