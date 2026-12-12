import "server-only";

import { createHash } from "node:crypto";

import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import { mirrorWeek } from "@/domain/planning/mirror-week";
import {
  COACH_OUTPUT_TOKEN_CAP,
  COACH_REQUEST_DEADLINE_MS,
} from "@/lib/coach/contracts";
import {
  buildCoachMessages,
  coachInputBytes,
  COACH_PROMPT_VERSION,
} from "@/server/ai/prompts/coach-v1";
import {
  buildFirstCycleMessages,
  firstCycleProfileData,
  PROMPT_VERSION,
} from "@/server/ai/prompts/first-cycle-v1";
import { buildMediaMessages, MEDIA_PROMPT_VERSION } from "@/server/ai/prompts/media-v1";
import {
  buildNextCycleMessages,
  NEXT_CYCLE_PROMPT_VERSION,
} from "@/server/ai/prompts/next-cycle-v2";
import {
  COACH_RESPONSE_SCHEMA_VERSION,
  coachResponseJsonSchema,
  coachResponseSchema,
} from "@/server/ai/schemas/coach-response";
import {
  EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
  exerciseMediaAnalysisJsonSchema,
  exerciseMediaAnalysisSchema,
  MEDIA_ANALYSIS_SCHEMA_NAME,
} from "@/server/ai/schemas/media-analysis";
import { planWeekJsonSchema, planWeekSchema } from "@/server/ai/schemas/plan-draft";
import type { AiRunWriter, FinishRunInput } from "@/server/repositories/ai-runs";

import {
  callForJson,
  redactKey,
  type FetchLike,
  type ReasoningEffort,
  type ResponseMetadata,
  type StructuredResult,
  type TransportPolicy,
} from "./structured-output";
import {
  PlannerContractError,
  type AiGateway,
  type AiResult,
  type CoachReply,
  type CoachReplyInput,
  type CoachReplyOptions,
  type EmbeddingInput,
  type EmbeddingResult,
  type ExerciseMediaAnalysis,
  type MediaAnalysisInput,
  type PlanDraftPayload,
  type PlanGenerationInput,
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
  /** Sent as `reasoning_effort` on plan requests; omitted when unset. */
  plannerReasoningEffort?: ReasoningEffort | undefined;
  /** The `video` role: it must be vision-capable, since it is sent frames. */
  videoModel: string;
  /** The `fast` role: the coach answers inside a 45-second budget. */
  fastModel: string;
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

/**
 * The `json_schema.name` the strict response format is registered under. Named
 * for what the model answers with — one week — rather than for the fortnight
 * this gateway mirrors it into.
 */
const PLAN_WEEK_SCHEMA_NAME = "plan_week_v1";
const COACH_RESPONSE_SCHEMA_NAME = "coach_response_v1";

/** Conversational, but a proposal must still pick the same option twice. */
const COACH_TEMPERATURE = 0.5;

/**
 * Cool: naming what is in a frame is recognition, not composition, and the same
 * clip re-analysed should not produce a different exercise.
 */
const MEDIA_TEMPERATURE = 0.2;

/**
 * The analysis's generation cap. Six exercises with their labels and one note
 * fit several times over; a model that wants more has started narrating.
 */
export const MEDIA_OUTPUT_TOKEN_CAP = 4_000;

/**
 * The planner's whole exchange, bounded by what the client above it will wait.
 *
 * The tunnel in front of this app answers 524 at 100 seconds, so onboarding
 * stops waiting on the response and polls the cycle list for two minutes
 * instead (`src/lib/cycles/await-written-cycle.ts`). Three and a half minutes
 * of server time is everything inside that window: a 150-second first request
 * plus a repair, or a retry. A repair starts only while the clock still has
 * something left on it, which is not the same as enough to finish.
 * The per-request ceiling stays the transport's own default.
 */
export const PLANNER_TOTAL_DEADLINE_MS = 210_000;

/** The planner's transport: the deadline above, a transport retry, one repair. */
export const PLANNER_TRANSPORT_POLICY: Omit<TransportPolicy, "signal"> = {
  totalDeadlineMs: PLANNER_TOTAL_DEADLINE_MS,
  retryTransport: true,
  repair: true,
};

/**
 * One request, no transport retry, one repair only if the 45 seconds allow it.
 *
 * An inference POST that failed is not replayed: the user sees the failure and
 * chooses to retry with a new request id, so a slow provider cannot be billed
 * twice for one press of Send. The planner keeps its own retries.
 */
export const COACH_TRANSPORT_POLICY: Omit<TransportPolicy, "signal"> = {
  requestTimeoutMs: COACH_REQUEST_DEADLINE_MS,
  totalDeadlineMs: COACH_REQUEST_DEADLINE_MS,
  retryTransport: false,
  repair: true,
};

/**
 * A clip's whole analysis: four minutes, however many requests it takes.
 *
 * The inbox claims an entry for `PROCESSING_RECLAIM_MINUTES` (ten) before
 * another drain may take it back, and with no deadline of its own an analysis
 * could run three 150-second requests and a repair — past the lease, so a
 * second drain would claim the entry while the first was still writing to it.
 * Four minutes leaves the lease more than half its length for frame extraction
 * and the writes after the answer.
 */
export const MEDIA_ANALYSIS_DEADLINE_MS = 240_000;

/** Later requests get what is left of the deadline; a repair starts only while time remains. */
export const MEDIA_TRANSPORT_POLICY: Omit<TransportPolicy, "signal"> = {
  totalDeadlineMs: MEDIA_ANALYSIS_DEADLINE_MS,
  retryTransport: true,
  repair: true,
};

/**
 * A method this gateway will implement in a later slice.
 *
 * Named rather than a bare `Error` so the remaining stubs cannot be mistaken
 * for a runtime fault in the planner path: reaching one means a caller used a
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

    /*
     * Which prompt this is, decided before the run row is opened.
     *
     * A review to adapt from and no `review` block is a caller that assembled
     * half an input: the model would be asked to progress a cycle it was never
     * shown, and every draft it returned would fail the action gates. Thrown
     * rather than returned as a failure outcome — a fallback is the answer to a
     * model that misbehaved, not to a bug on this side of the call.
     */
    const reviewMode = input.cycleReviewId !== null;

    if (reviewMode && input.review === undefined) {
      throw new PlannerContractError(
        "generateWorkoutPlan was given a cycleReviewId with no `review` block; the next-cycle prompt cannot be built without it.",
      );
    }

    const messages = reviewMode
      ? buildNextCycleMessages(input)
      : buildFirstCycleMessages(input);

    const runId = await runs.startRun({
      userId: input.userId,
      task: "plan_generation",
      requestedModel: config.plannerModel,
      promptVersion: reviewMode ? NEXT_CYCLE_PROMPT_VERSION : PROMPT_VERSION,
      schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
      inputHash: hashInput(input),
      // One planner call per user at a time: a second is refused here, before
      // any request is sent, so a double tap or a second tab is one model call.
      exclusive: true,
      requestId: input.requestId,
    });

    // The run was opened as the in-flight marker; a call that throws must close
    // it, or the user could not plan again until the lease ran out.
    const result = await closeRunOnThrow(runs, runId, () =>
      callForJson(
        {
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: config.plannerModel,
          messages,
          schemaName: PLAN_WEEK_SCHEMA_NAME,
          jsonSchema: planWeekJsonSchema,
          temperature: PLANNER_TEMPERATURE,
          ...(config.plannerReasoningEffort === undefined
            ? {}
            : { reasoningEffort: config.plannerReasoningEffort }),
        },
        planWeekSchema,
        {
          fetch: this.deps.fetch ?? ((url, init) => fetch(url, init)),
          ...(this.deps.now ? { now: this.deps.now } : {}),
          ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
          policy: PLANNER_TRANSPORT_POLICY,
        },
        // The caller's own question about the finished plan, asked of the week
        // laid across the cycle exactly as the caller will read it.
        input.semanticIssues === undefined
          ? undefined
          : {
              semanticIssues: (week) =>
                input.semanticIssues?.(mirrorWeek(week, input.dayCount)) ?? [],
            },
      ),
    );

    await runs.finishRun(runId, finishInput(result));

    /*
     * The model writes one week; the cycle's other dates are the app's own
     * doing — the fortnight, or a first cycle's days through Sunday.
     *
     * Laid out here, before the envelope leaves this method, because this is
     * the last place a seven-day payload exists: both planning services store
     * the answer as an `invalid` draft when a gate refuses it, and every
     * `plan_drafts` row is read back as a whole cycle.
     */
    const week = envelope(result, runId, "plan_generation", config.apiKey);

    return week.outcome === "ok"
      ? { ...week, data: mirrorWeek(week.data, input.dayCount) }
      : week;
  }

  async coachReply(
    input: CoachReplyInput,
    options: CoachReplyOptions = {},
  ): Promise<AiResult<CoachReply>> {
    const { config, runs } = this.deps;

    const runId = await runs.startRun({
      userId: input.userId,
      task: "coach_conversation",
      requestedModel: config.fastModel,
      promptVersion: COACH_PROMPT_VERSION,
      schemaVersion: COACH_RESPONSE_SCHEMA_VERSION,
      inputHash: hashCoachInput(input),
    });

    // The prompt is built inside, so a turn whose prompt cannot be built still
    // closes the run it opened.
    const result = await closeRunOnThrow(runs, runId, () =>
      callForJson(
        {
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: config.fastModel,
          messages: buildCoachMessages(input),
          schemaName: COACH_RESPONSE_SCHEMA_NAME,
          jsonSchema: coachResponseJsonSchema,
          temperature: COACH_TEMPERATURE,
          maxOutputTokens: COACH_OUTPUT_TOKEN_CAP,
        },
        coachResponseSchema,
        {
          fetch: this.deps.fetch ?? ((url, init) => fetch(url, init)),
          ...(this.deps.now ? { now: this.deps.now } : {}),
          ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
          policy: { ...COACH_TRANSPORT_POLICY, signal: options.signal },
        },
      ),
    );

    await runs.finishRun(runId, finishInput(result, coachInputBytes(input)));

    const wrapped = envelope(result, runId, "coach_conversation", config.apiKey);
    if (wrapped.outcome !== "ok") return wrapped;

    const { schemaVersion: _version, ...reply } = wrapped.data;
    return { ...wrapped, data: reply };
  }

  /**
   * One media analysis: the sampled frames as image parts, the caption as
   * fenced data, and a strict schema of raw labels back.
   *
   * The frames are already sampled and sized by the caller
   * (`@/server/media/processing`), so this method decides nothing about the
   * media — it names the role, records the run and hands the answer on for the
   * matching ladder and the user to judge.
   */
  async analyzeExerciseMedia(
    input: MediaAnalysisInput,
  ): Promise<AiResult<ExerciseMediaAnalysis>> {
    const { config, runs } = this.deps;

    const runId = await runs.startRun({
      userId: input.userId,
      task: "media_analysis",
      requestedModel: config.videoModel,
      promptVersion: MEDIA_PROMPT_VERSION,
      schemaVersion: EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
      inputHash: hashMediaInput(input),
    });

    const result = await closeRunOnThrow(runs, runId, () =>
      callForJson(
        {
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: config.videoModel,
          messages: buildMediaMessages(input),
          schemaName: MEDIA_ANALYSIS_SCHEMA_NAME,
          jsonSchema: exerciseMediaAnalysisJsonSchema,
          temperature: MEDIA_TEMPERATURE,
          maxOutputTokens: MEDIA_OUTPUT_TOKEN_CAP,
        },
        exerciseMediaAnalysisSchema,
        {
          fetch: this.deps.fetch ?? ((url, init) => fetch(url, init)),
          ...(this.deps.now ? { now: this.deps.now } : {}),
          ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
          policy: MEDIA_TRANSPORT_POLICY,
        },
      ),
    );

    await runs.finishRun(runId, finishInput(result));

    return envelope(result, runId, "media_analysis", config.apiKey);
  }

  createEmbeddings(_input: EmbeddingInput): Promise<AiResult<EmbeddingResult>> {
    throw new NotImplementedError("createEmbeddings");
  }
}

/**
 * Runs one exchange against an opened run and closes the run if it throws.
 *
 * The transport reports every failure it expects as an outcome, so a throw is a
 * fault: a prompt that could not be built, a check that broke, a clock that
 * failed. The row is closed as `failed_error` and the same error goes on to the
 * caller. A run left `running` reads as a call still in flight, which for the
 * planner blocks the next one until the lease runs out. A failure to close the
 * row is swallowed so it cannot replace the error that explains the fault.
 *
 * `call` is a function rather than a promise so that a synchronous throw while
 * its arguments are built lands here too.
 */
async function closeRunOnThrow<T>(
  runs: AiRunWriter,
  runId: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    await runs.finishRun(runId, { status: "failed_error" }).catch(() => undefined);
    throw error;
  }
}

/** What a finished exchange writes to its run row, success or failure. */
function finishInput(
  result: StructuredResult<unknown>,
  inputBytes?: number,
): FinishRunInput {
  const answered = result.attempts.at(-1) ?? null;

  return {
    status: result.outcome === "ok" ? "succeeded" : result.outcome,
    resolvedModel: answered?.resolvedModel ?? null,
    provider: answered?.provider ?? null,
    // The gateway's own number when it reports one, because it excludes the
    // time this process spent waiting on its own event loop.
    latencyMs: answered?.reportedLatencyMs ?? result.measuredLatencyMs,
    validationErrorCount: result.validationErrorCount,
    repairAttempted: result.repairAttempted,
    outputHash: result.raw === null ? null : sha256(result.raw),
    costMetadata: costMetadata(result, inputBytes),
  };
}

/**
 * The caller's envelope, and the one place a failure is said out loud.
 *
 * `ai_runs` records that a run failed and the envelope records that the caller
 * got nothing, but neither carries why — so a provider that objected to the
 * request would otherwise be invisible short of reproducing the call by hand.
 * One line: the role, the run and the gateway's own explanation, with no prompt
 * and nothing the user wrote. The message is redacted where it is built; it is
 * redacted again here because this one goes to a log.
 */
function envelope<T>(
  result: StructuredResult<T>,
  runId: string,
  task: string,
  apiKey: string,
): AiResult<T> {
  const resolvedModel = result.attempts.at(-1)?.resolvedModel ?? null;

  if (result.outcome !== "ok") {
    console.warn(
      `AI ${task} run ${runId} ended as ${result.outcome}: ` +
        redactKey(result.message ?? "no reason reported", apiKey),
    );
  }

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

/**
 * Builds the gateway's configuration, naming what is missing and echoing
 * nothing — one of these values is a credential.
 *
 * `env.ts` already refuses to boot with `ENABLE_AI=true` and any of them unset,
 * so this should be unreachable. It exists because "should be unreachable" is
 * not a type, and the alternative is three non-null assertions at the binding.
 */
export function resolveOmniRouterConfig(source: {
  AI_GATEWAY_BASE_URL?: string | undefined;
  AI_GATEWAY_API_KEY?: string | undefined;
  AI_PLANNER_MODEL?: string | undefined;
  AI_VIDEO_MODEL?: string | undefined;
  AI_FAST_MODEL?: string | undefined;
  AI_PLANNER_REASONING_EFFORT?: ReasoningEffort | undefined;
}): OmniRouterConfig {
  const missing = (
    [
      "AI_GATEWAY_BASE_URL",
      "AI_GATEWAY_API_KEY",
      "AI_PLANNER_MODEL",
      "AI_VIDEO_MODEL",
      "AI_FAST_MODEL",
    ] as const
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
    videoModel: source.AI_VIDEO_MODEL ?? "",
    fastModel: source.AI_FAST_MODEL ?? "",
    ...(source.AI_PLANNER_REASONING_EFFORT === undefined
      ? {}
      : { plannerReasoningEffort: source.AI_PLANNER_REASONING_EFFORT }),
  };
}

/**
 * What a run cost and what it was told, kept as received.
 *
 * A repaired run spent twice, so the earlier attempt is recorded beside the
 * final one rather than replaced by it; a cost column that quietly dropped half
 * the spend would be worse than no column.
 */
function costMetadata(
  { attempts, repairKind }: Pick<StructuredResult<unknown>, "attempts" | "repairKind">,
  inputBytes?: number,
): unknown {
  const answered = attempts.at(-1);

  if (answered === undefined) return null;

  const spend = (attempt: ResponseMetadata) => ({
    responseCost: attempt.responseCost,
    requestId: attempt.requestId,
    usage: attempt.usage,
  });

  const earlier = attempts.slice(0, -1).map(spend);

  const recorded =
    earlier.length === 0
      ? spend(answered)
      : { ...spend(answered), priorAttempts: earlier };

  // Which repair the second request was, so a run history can tell a schema
  // complaint from a missing muscle group without reading the prompt.
  const withKind = repairKind === null ? recorded : { ...recorded, repairKind };

  // What the caller's own budget counted, kept beside what the provider billed
  // so the bytes-per-token rate the budget assumes can be checked against it.
  return inputBytes === undefined ? withKind : { ...withKind, inputBytes };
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
      // Only when it is not the fortnight, so every existing run keeps its hash.
      ...(input.dayCount === undefined ? {} : { dayCount: input.dayCount }),
      // Likewise: a run with no wish keeps the hash it always had.
      ...(input.scheduleWish === undefined ? {} : { scheduleWish: input.scheduleWish }),
      ...(input.rewrite === undefined ? {} : { rewrite: input.rewrite }),
      ...(input.rewriteFromOffset === undefined
        ? {}
        : { rewriteFromOffset: input.rewriteFromOffset }),
      profile: firstCycleProfileData(input.profile),
      candidateIds: input.candidates.map((candidate) => candidate.exerciseId),
    }),
  );
}

/**
 * The identity of one coach turn, without the turn itself.
 *
 * The message and the conversation are hashed as a whole rather than stored:
 * `ai_runs` must let two turns be compared and must not become a second copy
 * of a private chat. Offers are named by id, which is what the model was
 * actually allowed to choose among.
 */
function hashCoachInput(input: CoachReplyInput): string {
  return sha256(
    JSON.stringify({
      today: input.context.today,
      cycleId: input.context.cycle?.id ?? null,
      revision: input.context.cycle?.revision ?? null,
      offers: input.offers.map((offer) =>
        offer.kind === "target_option"
          ? offer.optionId
          : offer.kind === "substitute"
            ? `${offer.kind}:${offer.plannedExerciseId}`
            : offer.kind === "day_edits"
              ? `${offer.kind}:${String(offer.rows.length)}:${String(offer.addDays.length)}`
              : `${offer.kind}:${String(offer.available)}`,
      ),
      conversation: sha256(
        JSON.stringify(input.history.map((turn) => [turn.role, turn.text])),
      ),
      message: sha256(input.message),
    }),
  );
}

/**
 * The identity of one analysis request, without the media.
 *
 * The frames are hashed rather than described: `ai_runs` must let two analyses
 * of the same clip be recognised as the same request and must never become a
 * second copy of what the user filmed. The caption travels into the digest so
 * that renaming the entry and re-running it reads as a different request,
 * which it is — the title is part of what the model was told.
 */
function hashMediaInput(input: MediaAnalysisInput): string {
  return sha256(
    JSON.stringify({
      kind: input.media.kind,
      mime: input.media.mime,
      title: input.title,
      frames: input.frames.map((frame) => sha256(frame.base64)),
    }),
  );
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
