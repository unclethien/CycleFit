import "server-only";

import { z } from "zod";

/**
 * One structured-output exchange with an OpenAI-compatible chat endpoint:
 * ask, parse, repair once, report.
 *
 * Generic over the Zod schema because every model role in this app wants the
 * same conversation — send a strict JSON schema, get one object back, prove it
 * is the shape that was asked for — and differs only in what that shape is.
 *
 * Nothing here throws for a failure the caller has a plan for. A provider that
 * refused the connection, a model that wrote prose, a response that arrived
 * after the deadline: all of them come back as an outcome, because the caller's
 * answer to each is the same deterministic fallback, and a `catch` block that
 * also swallows programming errors is a poor place to keep it.
 *
 * The one object can arrive two ways. The request asks for a stream, so the
 * usual answer is server-sent events that this module reassembles; a gateway
 * that ignores the flag and sends one JSON envelope is read as it always was.
 * Everything above the transport sees the same content string either way.
 *
 * It deliberately shares no helper with `@/server/ai/embeddings`, whose
 * `withEndpointDeadline` looks like what this needs and is not: that module
 * throws where this returns, never retries the same URL on purpose (it runs
 * hundreds of times in a backfill), and falls back across two base URLs, which
 * has no meaning here. The resemblance is shape, not knowledge.
 */

/**
 * OmniRouter reports what it actually did in response headers rather than in
 * the body (live probe, 2026-08-25: the body carries only `usage`, and
 * `usage.total_tokens` is not the sum of the other two, so it is persisted as
 * received and never derived).
 */
export const OMNIROUTER_HEADERS = {
  model: "x-omniroute-model",
  provider: "x-omniroute-provider",
  latencyMs: "x-omniroute-latency-ms",
  responseCost: "x-omniroute-response-cost",
  requestId: "x-omniroute-request-id",
} as const;

/**
 * One request's deadline.
 *
 * A first cycle is generated inside the onboarding submit while the user
 * watches a spinner. The selected subscription planner takes about a minute
 * for the full candidate pool and the strongest one took 82 seconds streamed
 * on the 2026-09-18 probe, so allow two and a half minutes before using the
 * template. This applies to each request, including the optional schema
 * repair; it is not a deadline for the whole generation flow.
 */
export const REQUEST_TIMEOUT_MS = 150_000;

/**
 * How long a streamed answer may go without delivering a byte.
 *
 * The router sends a keepalive chunk every 15 seconds while a model is still
 * thinking, so a whole minute of silence is a connection that died rather than
 * an answer still being written. Without this clock a half-open socket would
 * hold the request until the ceiling above, which is most of the time the
 * person waiting on an onboarding spinner has.
 */
export const STREAM_IDLE_TIMEOUT_MS = 60_000;

/** Backoff before each retry. Two entries means three attempts at most. */
export const TRANSPORT_RETRY_DELAYS_MS = [500, 1_500] as const;

/** How many schema complaints are worth sending back in a repair request. */
const MAX_REPORTED_ISSUES = 25;

/**
 * One piece of a multimodal turn, in the shape the OpenAI-compatible chat API
 * defines: a text part, or an image given as a URL.
 *
 * Sampled frames travel as `data:` URLs in an `image_url` part, which is the
 * only input shape every vision-capable model behind the router accepts. The
 * transport does not care which it is — parts are serialised into the request
 * body exactly as the prompt built them.
 */
export type ContentPart =
  | { type: "text"; text: string }
  | {
      type: "image_url";
      image_url: {
        /** An `https:` URL or a `data:<mime>;base64,<bytes>` URL. */
        url: string;
        /** How much of the provider's token budget the image may spend. */
        detail?: "low" | "high" | "auto";
      };
    };

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  /** A plain string for a text-only turn; parts for a multimodal one. */
  content: string | ContentPart[];
};

/** How hard a reasoning model thinks before it answers. */
export type ReasoningEffort = "low" | "medium" | "high";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type StructuredRequest = {
  /** Without a trailing slash; `/chat/completions` is appended. */
  baseUrl: string;
  apiKey: string;
  /** The configured role value; OmniRouter resolves it to a provider model. */
  model: string;
  messages: ChatMessage[];
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  temperature: number;
  /**
   * Provider-side ceiling on generated tokens, sent as `max_tokens`. Omitted
   * for the planner, whose output is a whole fortnight and whose provider
   * default has been enough. An answer the provider cut at this ceiling is
   * rejected rather than parsed: a truncated JSON object never validates, and
   * asking for a repair would only spend the budget a second time.
   */
  maxOutputTokens?: number | undefined;
  /**
   * Sent as `reasoning_effort` when set. The router passes it to the provider,
   * which spends fewer thinking tokens before the answer at `low`.
   */
  reasoningEffort?: ReasoningEffort | undefined;
};

/**
 * How patient one exchange is allowed to be.
 *
 * Every field defaults to the planner's behaviour — a 150-second request, up
 * to two transport retries, one schema repair, no caller abort — so a call that
 * passes no policy runs exactly as it did before the policy existed. The coach
 * passes a tighter one: one request, no retry, and a total deadline that the
 * optional repair and every body read must fit inside.
 */
export type TransportPolicy = {
  /** Deadline for one request, including reading its body. */
  requestTimeoutMs?: number | undefined;
  /**
   * How long a streamed body may stall before the request is called late.
   * Defaults to `STREAM_IDLE_TIMEOUT_MS`; only a test has reason to shorten it.
   */
  streamIdleTimeoutMs?: number | undefined;
  /**
   * Wall clock for the whole exchange. Later requests get what is left of it,
   * never a fresh allowance, and an exchange with no time left for a repair
   * reports the first answer's failure instead of starting one.
   */
  totalDeadlineMs?: number | undefined;
  /** Retry a failed POST (5xx, refused connection) while budget remains. */
  retryTransport?: boolean | undefined;
  /** Send the model its own malformed answer once and ask for a corrected one. */
  repair?: boolean | undefined;
  /**
   * The caller's abort. A cancellation is reported as `failed_error` with
   * `cancelled: true`, so the run row records a failure and the caller can
   * tell it from one the provider caused.
   */
  signal?: AbortSignal | undefined;
};

export type StructuredDeps = {
  fetch: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  policy?: TransportPolicy | undefined;
};

/** What one answered request reported about itself. */
export type ResponseMetadata = {
  resolvedModel: string | null;
  provider: string | null;
  /** What the gateway says it spent; null when the header is missing or junk. */
  reportedLatencyMs: number | null;
  /** Text, not a number: it is a decimal amount and a float would round money. */
  responseCost: string | null;
  requestId: string | null;
  /** The body's `usage` object, stored exactly as received. */
  usage: unknown;
};

/**
 * What a caller may add to one exchange beyond the schema.
 *
 * `semanticIssues` reads an answer that already parsed and says what is wrong
 * with it that no schema can, as sentences for the model. A non-empty answer
 * spends the exchange's one repair, once, and only while it is affordable: the
 * first answer parsed whole, no schema repair was used, and the time left is
 * at least what the first request took. The repair never replaces a good answer
 * with a worse one: any way it fails, the first parse is what comes back, and
 * the caller's own gates decide what to do with it.
 */
export type SemanticCheck<T> = {
  semanticIssues: (data: T) => string[];
};

/** Which kind of repair the second request was: a schema complaint or a semantic one. */
export type RepairKind = "schema" | "coverage";

export type StructuredOutcome = "ok" | "failed_validation" | "failed_error" | "timeout";

export type StructuredResult<T> = {
  outcome: StructuredOutcome;
  data: T | null;
  /** The accepted content, or the last content that failed to become one. */
  raw: string | null;
  /**
   * Whether a second request was sent. True even when that request never
   * answered: `ai_runs.repair_attempted` records what was tried, and a repair
   * that died in transport is still a repair the user paid the wait for.
   */
  repairAttempted: boolean;
  /** Whether the repair worked. Implies `repairAttempted`. */
  repaired: boolean;
  /** What the second request asked for, or null when none was sent. */
  repairKind: RepairKind | null;
  validationErrorCount: number;
  /** Every request that came back as a chat completion, oldest first. */
  attempts: ResponseMetadata[];
  /** Wall clock across the whole exchange, including any repair. */
  measuredLatencyMs: number;
  /** Why it failed, safe to log — the key is stripped. Null on success. */
  message: string | null;
  /** The caller's own signal ended it. Only ever true with `failed_error`. */
  cancelled: boolean;
};

/**
 * One streamed chunk, read for the three things a chunk can carry.
 *
 * Deliberately forgiving: a keepalive is this shape with an empty delta, and a
 * provider is free to add fields. Only `delta.content`, `finish_reason` and
 * `usage` mean anything here, and every one of them is optional in some chunk.
 */
const chatCompletionChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({ content: z.string().nullable().optional() })
          .loose()
          .optional(),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .optional(),
  usage: z.unknown().optional(),
});

const chatCompletionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string() }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: z.unknown().optional(),
});

/**
 * The per-request clock and the exchange's overall one, resolved once.
 *
 * `remaining()` is what a request may still spend: the smaller of its own
 * timeout and whatever the total deadline has left. Zero or less means the
 * exchange is over before the request starts.
 */
type Budget = {
  remaining: () => number;
  retryTransport: boolean;
  repair: boolean;
  signal: AbortSignal | undefined;
  requestTimeoutMs: number;
  streamIdleTimeoutMs: number;
};

function resolveBudget(
  policy: TransportPolicy | undefined,
  now: () => number,
  startedAt: number,
): Budget {
  const requestTimeoutMs = policy?.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const deadlineAt =
    policy?.totalDeadlineMs === undefined
      ? Number.POSITIVE_INFINITY
      : startedAt + policy.totalDeadlineMs;

  return {
    remaining: () => Math.min(requestTimeoutMs, deadlineAt - now()),
    retryTransport: policy?.retryTransport ?? true,
    repair: policy?.repair ?? true,
    signal: policy?.signal,
    requestTimeoutMs,
    streamIdleTimeoutMs: policy?.streamIdleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS,
  };
}

export async function callForJson<T>(
  request: StructuredRequest,
  schema: z.ZodType<T>,
  deps: StructuredDeps,
  check?: SemanticCheck<T>,
): Promise<StructuredResult<T>> {
  const now = deps.now ?? (() => Date.now());
  const startedAt = now();
  const budget = resolveBudget(deps.policy, now, startedAt);
  const attempts: ResponseMetadata[] = [];
  let repairAttempted = false;
  let repairKind: RepairKind | null = null;

  const finish = (
    partial: Omit<
      StructuredResult<T>,
      "attempts" | "measuredLatencyMs" | "repairAttempted" | "repairKind" | "cancelled"
    > & { cancelled?: boolean },
  ): StructuredResult<T> => ({
    ...partial,
    cancelled: partial.cancelled ?? false,
    attempts,
    repairAttempted,
    repairKind,
    measuredLatencyMs: now() - startedAt,
  });

  /**
   * The one repair for an answer that parsed and said something wrong. The
   * model is handed its own answer and the sentences, and whatever comes back
   * is judged by the caller: a second answer that does not parse, was cut off,
   * or never arrived leaves the first one standing.
   */
  const repairMeaning = async (
    keptData: T,
    keptContent: string,
    issues: string[],
  ): Promise<StructuredResult<T>> => {
    repairAttempted = true;
    repairKind = "coverage";

    const kept = (stillWrong: number, message: string | null) =>
      finish({
        outcome: "ok",
        data: keptData,
        raw: keptContent,
        repaired: false,
        validationErrorCount: stillWrong,
        message,
      });

    const second = await post(
      request,
      [
        ...request.messages,
        { role: "assistant", content: keptContent },
        { role: "user", content: semanticRepairInstruction(issues) },
      ],
      deps,
      budget,
    );

    if (!second.ok) return kept(issues.length, second.message);
    attempts.push(second.metadata);
    if (second.content === null) return kept(issues.length, second.envelopeError);
    if (second.truncated) {
      return kept(
        issues.length,
        "The model's corrected answer was cut off at the output limit.",
      );
    }

    const secondParse = parseContent(second.content, schema);
    if (!secondParse.ok) {
      return kept(
        issues.length,
        `The model's corrected answer did not match the schema: ${secondParse.issues[0] ?? "no issue reported"}`,
      );
    }

    return finish({
      outcome: "ok",
      data: secondParse.data,
      raw: second.content,
      repaired: true,
      validationErrorCount: check
        ? semanticIssuesOf(check, secondParse.data).length
        : 0,
      message: null,
    });
  };

  const first = await post(request, request.messages, deps, budget);

  if (!first.ok) {
    return finish({
      outcome: first.outcome,
      data: null,
      raw: null,
      repaired: false,
      validationErrorCount: 0,
      message: first.message,
      cancelled: first.cancelled,
    });
  }

  attempts.push(first.metadata);

  // The envelope itself was not a chat completion. A repair pass asks a model to
  // rewrite its answer, and there is no answer here to rewrite — the provider
  // did not speak the protocol.
  if (first.content === null) {
    return finish({
      outcome: "failed_validation",
      data: null,
      raw: null,
      repaired: false,
      validationErrorCount: 0,
      message: first.envelopeError,
    });
  }

  const firstParse = parseContent(first.content, schema);

  if (firstParse.ok) {
    const issues = check ? semanticIssuesOf(check, firstParse.data) : [];
    const firstAnswered = now() - startedAt;

    // Only an answer that parsed whole and was not cut off is worth a repair,
    // and only one the clock can still pay for twice.
    if (
      issues.length === 0 ||
      !budget.repair ||
      first.truncated ||
      budget.remaining() < firstAnswered
    ) {
      return finish({
        outcome: "ok",
        data: firstParse.data,
        raw: first.content,
        repaired: false,
        validationErrorCount: issues.length,
        message: null,
      });
    }

    return repairMeaning(firstParse.data, first.content, issues);
  }

  // A truncated answer is the provider's ceiling speaking, not the model
  // misunderstanding the schema; a repair would be cut at the same place.
  if (!budget.repair || first.truncated || budget.remaining() <= 0) {
    return finish({
      outcome: "failed_validation",
      data: null,
      raw: first.content,
      repaired: false,
      validationErrorCount: firstParse.issues.length,
      message: first.truncated
        ? "The model's answer was cut off at the output limit."
        : `The model's output did not match the schema: ${
            firstParse.issues[0] ?? "no issue reported"
          }`,
    });
  }

  // One repair, never two. A model that cannot produce the shape when handed its
  // own output and the exact complaints will not find it on a third pass, and
  // the user is waiting for a deterministic plan that already exists.
  //
  // The original turns go back untouched, parts and all: a repair that dropped
  // the frames would ask a vision model to correct a description of images it
  // can no longer see.
  repairAttempted = true;
  repairKind = "schema";

  const second = await post(
    request,
    [
      ...request.messages,
      { role: "assistant", content: first.content },
      { role: "user", content: repairInstruction(firstParse.issues) },
    ],
    deps,
    budget,
  );

  if (!second.ok) {
    return finish({
      outcome: second.outcome,
      data: null,
      raw: first.content,
      repaired: false,
      validationErrorCount: firstParse.issues.length,
      message: second.message,
      cancelled: second.cancelled,
    });
  }

  attempts.push(second.metadata);

  if (second.content === null) {
    return finish({
      outcome: "failed_validation",
      data: null,
      raw: first.content,
      repaired: false,
      validationErrorCount: firstParse.issues.length,
      message: second.envelopeError,
    });
  }

  const secondParse = parseContent(second.content, schema);

  if (secondParse.ok && !second.truncated) {
    return finish({
      outcome: "ok",
      data: secondParse.data,
      raw: second.content,
      repaired: true,
      validationErrorCount: 0,
      message: null,
    });
  }

  return finish({
    outcome: "failed_validation",
    data: null,
    raw: second.content,
    repaired: false,
    // The count that matters is what is still wrong, not what was wrong before
    // the repair: this is the number a reader compares across runs to see
    // whether a prompt change is helping.
    validationErrorCount: secondParse.ok ? 0 : secondParse.issues.length,
    message: second.truncated
      ? "The model's repaired answer was cut off at the output limit."
      : `The model's output still did not match the schema after one repair: ${
          (secondParse.ok ? undefined : secondParse.issues[0]) ?? "no issue reported"
        }`,
  });
}

type PostResult =
  | {
      ok: true;
      metadata: ResponseMetadata;
      /** Null when the response was not a chat completion at all. */
      content: string | null;
      /** The provider stopped generating at its output ceiling. */
      truncated: boolean;
      /** Only meaningful when `content` is null. */
      envelopeError: string;
    }
  | {
      ok: false;
      outcome: "failed_error" | "timeout";
      message: string;
      cancelled: boolean;
    };

/**
 * One chat request, retried while the failure looks like the network's fault.
 *
 * 5xx and a refused connection are retried because they say nothing about the
 * request. 4xx is terminal because it says everything about it, and sending a
 * malformed request three times only spends the user's patience; the one
 * exception, an optional setting the model refuses (`temperature`,
 * `reasoning_effort`), is dropped and the request sent once more. A timeout is
 * terminal for a reason the status codes do not cover: three attempts at a
 * 150-second deadline is seven and a half minutes of someone watching a spinner
 * when a deterministic plan was available the whole time.
 */
async function post(
  request: StructuredRequest,
  messages: ChatMessage[],
  deps: StructuredDeps,
  budget: Budget,
): Promise<PostResult> {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  const refused = refusedSettingsOf(request.model);
  const bodyWith = () =>
    JSON.stringify({
      model: request.model,
      // Streamed on purpose. The relay in front of the strongest planner model
      // drops a non-streamed request at about two minutes, which the full
      // 22k-token prompt always exceeds (11 of 11 on the 2026-09-18 probe); the
      // identical request streams to completion because the router emits a
      // keepalive chunk every 15 seconds. The pieces are put back together below.
      stream: true,
      ...(refused.has("temperature") ? {} : { temperature: request.temperature }),
      ...(request.maxOutputTokens === undefined
        ? {}
        : { max_tokens: request.maxOutputTokens }),
      ...(request.reasoningEffort === undefined || refused.has("reasoning_effort")
        ? {}
        : { reasoning_effort: request.reasoningEffort }),
      messages,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: request.schemaName,
          strict: true,
          schema: request.jsonSchema,
        },
      },
    });

  let body = bodyWith();
  let attempt = 0;

  for (;;) {
    const sent = await sendOnce(request, body, deps.fetch, budget);

    // A model that refuses an optional setting is sent the request again
    // without it, once per setting. This is allowed even when `retryTransport`
    // is off: that switch forbids replaying a delivery that failed, and this is
    // not a replay. The gateway read the request and said which field it
    // objected to; what goes out next is a different, corrected request. It
    // still spends the same budget, and a setting already dropped cannot be
    // dropped again, so a second refusal of it is final.
    const setting =
      sent.rejection === undefined ? null : refusedSetting(sent.rejection, body);
    if (setting !== null && !refused.has(setting)) {
      rememberRefusal(request.model, setting);

      if (budget.remaining() > 0) {
        body = bodyWith();
        continue;
      }
    }

    if (!sent.retryable || !budget.retryTransport) return sent.result;

    const delay = TRANSPORT_RETRY_DELAYS_MS[attempt];

    // Retries exhausted, or no time left to spend on another attempt: the last
    // failure is the one worth reporting.
    if (delay === undefined || budget.remaining() <= delay) return sent.result;

    attempt += 1;
    await sleep(delay);
  }
}

/** The settings a request may go without when the model refuses them. */
type OptionalSetting = "temperature" | "reasoning_effort";

/**
 * The optional settings the gateway has refused, per model, for the life of the
 * process. Newer models deprecate `temperature`, and not every model takes a
 * `reasoning_effort`; remembering the refusal means one failed request per
 * model and setting per process rather than one per call. A restart forgets,
 * which is the right amount of memory for a provider that can change its mind
 * on a deploy.
 */
const refusedSettings = new Map<string, Set<OptionalSetting>>();

function refusedSettingsOf(model: string): Set<OptionalSetting> {
  let known = refusedSettings.get(model);
  if (known === undefined) {
    known = new Set();
    refusedSettings.set(model, known);
  }
  return known;
}

/** Test-only: a refusal remembered by one case must not leak into the next. */
export function forgetRefusedSamplingForTests(): void {
  refusedSettings.clear();
}

/** A rejected request, as much of it as the correction needs to read. */
type Rejection = { status: number; body: string };

/**
 * The optional setting a 400 objects to, when the request carried it; null when
 * the refusal is about anything else. The setting is matched in either spelling
 * ("reasoning_effort", "reasoning effort").
 */
function refusedSetting(
  rejection: Rejection,
  sentBody: string,
): OptionalSetting | null {
  if (rejection.status !== 400) return null;

  const text = rejection.body.toLowerCase();
  if (!/deprecated|not supported|unsupported|unknown|unrecognized|invalid/.test(text))
    return null;

  if (text.includes("temperature") && sentBody.includes('"temperature"'))
    return "temperature";
  if (/reasoning[_ ]effort/.test(text) && sentBody.includes('"reasoning_effort"'))
    return "reasoning_effort";
  return null;
}

function rememberRefusal(model: string, setting: OptionalSetting): void {
  const known = refusedSettingsOf(model);
  if (known.has(setting)) return;

  known.add(setting);
  console.warn(
    `The model gateway refuses "${setting}" for model "${model}"; requests to it omit the setting from now on.`,
  );
}

async function sendOnce(
  request: StructuredRequest,
  body: string,
  fetchImpl: FetchLike,
  budget: Budget,
): Promise<{ retryable: boolean; result: PostResult; rejection?: Rejection }> {
  const allowance = budget.remaining();

  if (budget.signal?.aborted) {
    return { retryable: false, result: cancelledResult() };
  }

  if (allowance <= 0) {
    return { retryable: false, result: timeoutResult(budget.requestTimeoutMs) };
  }

  const timeout = AbortSignal.timeout(allowance);
  const signal = budget.signal ? AbortSignal.any([timeout, budget.signal]) : timeout;

  let response: Response;

  try {
    response = await fetchImpl(`${request.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${request.apiKey}`,
      },
      body,
      signal,
    });
  } catch (error) {
    if (budget.signal?.aborted) {
      return { retryable: false, result: cancelledResult() };
    }

    if (isTimeout(error) || timeout.aborted) {
      return { retryable: false, result: timeoutResult(budget.requestTimeoutMs) };
    }

    return {
      retryable: true,
      result: {
        ok: false,
        outcome: "failed_error",
        message: `The model gateway could not be reached: ${safeMessage(error, request.apiKey)}`,
        cancelled: false,
      },
    };
  }

  /*
   * A streamed answer never reaches `readBody`.
   *
   * The whole point of asking for one is that it arrives in pieces over
   * minutes, and `response.text()` would wait for all of them with no clock of
   * its own. A failed response is read as text either way: gateways explain a
   * 4xx in one JSON body however they answer a successful request.
   */
  if (response.ok && isEventStream(response.headers)) {
    const metadata = readMetadata(response.headers);
    const streamed = await readEventStream(response, signal, budget, request.apiKey);

    if (streamed.kind === "failed") {
      return { retryable: false, result: streamed.result };
    }

    if (streamed.kind === "envelopeError") {
      return {
        retryable: false,
        result: {
          ok: true,
          metadata,
          content: null,
          truncated: false,
          envelopeError: streamed.message,
        },
      };
    }

    return {
      retryable: false,
      result: {
        ok: true,
        metadata: { ...metadata, usage: streamed.usage ?? null },
        content: streamed.content,
        truncated: streamed.finishReason === "length",
        envelopeError: "",
      },
    };
  }

  // The body read spends the same allowance as the request: a provider that
  // answers the headers promptly and then trickles the body is still late.
  const read = await readBody(response, signal, budget);

  if (!read.ok) return { retryable: false, result: read.result };

  if (!response.ok) {
    // The body carries the provider's own explanation, which is not a secret and
    // is usually the only thing that says which field it objected to.
    const detail = read.text;
    const result: PostResult = {
      ok: false,
      outcome: "failed_error",
      message: redactKey(
        `The model gateway returned ${String(response.status)} ${response.statusText}` +
          (detail === "" ? "" : `: ${detail.slice(0, 300)}`),
        request.apiKey,
      ),
      cancelled: false,
    };

    return {
      retryable: response.status >= 500,
      result,
      rejection: { status: response.status, body: detail },
    };
  }

  const metadata = readMetadata(response.headers);
  const text = read.text;

  let envelope: unknown;

  try {
    envelope = JSON.parse(text);
  } catch {
    return {
      retryable: false,
      result: {
        ok: true,
        metadata,
        content: null,
        truncated: false,
        envelopeError: text.trimStart().startsWith("data:")
          ? "The gateway sent server-sent events without announcing an event-stream content type."
          : "The gateway returned a body that is not JSON.",
      },
    };
  }

  const parsed = chatCompletionSchema.safeParse(envelope);

  if (!parsed.success) {
    return {
      retryable: false,
      result: {
        ok: true,
        metadata,
        content: null,
        truncated: false,
        envelopeError:
          "The gateway returned a body that is not an OpenAI-compatible chat completion.",
      },
    };
  }

  const choice = parsed.data.choices[0];

  return {
    retryable: false,
    result: {
      ok: true,
      metadata: { ...metadata, usage: parsed.data.usage ?? null },
      content: choice?.message.content ?? null,
      truncated: choice?.finish_reason === "length",
      envelopeError: "",
    },
  };
}

/** Which of the two ways the answer arrived. */
function isEventStream(headers: Headers): boolean {
  return (headers.get("content-type") ?? "")
    .trimStart()
    .toLowerCase()
    .startsWith("text/event-stream");
}

type StreamRead =
  | { kind: "content"; content: string; finishReason: string | null; usage: unknown }
  | { kind: "envelopeError"; message: string }
  | { kind: "failed"; result: PostResult };

/**
 * Reassembles a server-sent event stream into the single answer above it.
 *
 * Two clocks bound the read. The request's own signal is the ceiling it always
 * was, and an idle timer, re-armed after every read that resolves, catches the
 * case the ceiling is too generous for: a socket that goes quiet mid-answer
 * while the caller upstream waits out a deadline measured in minutes. One
 * `settled` flag decides between them, because both can expire in the same tick
 * and only the first one there is worth reporting.
 *
 * Framing follows the event-stream spec: an event ends at a blank line, several
 * `data:` lines in one event are joined with a newline, a line opening with `:`
 * is a comment, and every other field name is ignored. Decoding is incremental
 * so a multi-byte character split across two reads is not corrupted.
 */
async function readEventStream(
  response: Response,
  signal: AbortSignal,
  budget: Budget,
  apiKey: string,
): Promise<StreamRead> {
  const body = response.body;

  if (body === null) {
    return {
      kind: "envelopeError",
      message: "The gateway announced an event stream and sent no body.",
    };
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  // Fragments, joined once: an answer is thousands of chunks and repeated
  // string concatenation would copy the whole plan on every one of them.
  const fragments: string[] = [];
  let finishReason: string | null = null;
  let usage: unknown = null;
  let buffer = "";
  let envelopeError: string | null = null;
  let ended = false;

  let settled = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let stop: (result: PostResult) => void = () => undefined;

  const interrupted = new Promise<PostResult>((resolve) => {
    stop = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
  });

  // Exactly as `readBody` maps it: the caller's own signal is a cancellation,
  // anything else on this signal is the deadline.
  const onAbort = () => {
    stop(
      budget.signal?.aborted
        ? cancelledResult()
        : timeoutResult(budget.requestTimeoutMs),
    );
  };

  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();

  try {
    while (!ended) {
      idleTimer = setTimeout(() => {
        stop(stalledResult(budget.streamIdleTimeoutMs));
      }, budget.streamIdleTimeoutMs);

      const step = await Promise.race([
        reader.read().then(
          (read) => ({ read }) as const,
          (error: unknown) => ({ broke: error }) as const,
        ),
        interrupted.then((result) => ({ stopped: result }) as const),
      ]);

      clearTimeout(idleTimer);

      if ("stopped" in step) {
        await reader.cancel().catch(() => undefined);
        return { kind: "failed", result: step.stopped };
      }

      /*
       * The read itself failed, which is how an abort usually reaches this loop:
       * `fetch` errors the body it owns before this module's own abort listener
       * runs, so the rejection wins the race above. Every branch here returns an
       * outcome, because a `throw` from the transport reaches `generateWorkoutPlan`
       * with no catch between, leaves the `ai_runs` row open and costs onboarding
       * the deterministic plan the whole ladder exists to provide.
       *
       * Not retried, for the reason a broken body is not retried on the
       * non-streamed path: the attempt that died may have been most of a
       * two-minute generation, and replaying it spends a window the caller above
       * has already half spent.
       */
      if ("broke" in step) {
        await reader.cancel().catch(() => undefined);

        if (budget.signal?.aborted)
          return { kind: "failed", result: cancelledResult() };

        if (signal.aborted) {
          return { kind: "failed", result: timeoutResult(budget.requestTimeoutMs) };
        }

        return {
          kind: "failed",
          result: {
            ok: false,
            outcome: "failed_error",
            message: `The gateway's event stream broke off: ${safeMessage(step.broke, apiKey)}`,
            cancelled: false,
          },
        };
      }

      if (step.read.done) {
        buffer += decoder.decode();
        ended = true;
      } else {
        buffer += decoder.decode(step.read.value, { stream: true });
      }

      buffer = buffer.replace(/\r\n/g, "\n");

      // An event is complete once its blank line has arrived. What is left over
      // is the start of the next one — unless the stream just ended, in which
      // case it is an event nobody terminated and worth reading anyway.
      const events = buffer.split("\n\n");
      buffer = ended ? "" : (events.pop() ?? "");

      for (const event of events) {
        const payload = eventData(event);

        if (payload === null) continue;

        if (payload === "[DONE]") {
          ended = true;
          break;
        }

        let chunk: unknown;

        try {
          chunk = JSON.parse(payload);
        } catch {
          // Not JSON, so not a chat chunk. Routers put notices on the wire that
          // are none of this module's business.
          continue;
        }

        const failure = errorMessage(chunk);

        if (failure !== null) {
          envelopeError = `The gateway reported an error mid-stream: ${redactKey(failure, apiKey)}`;
          ended = true;
          break;
        }

        const parsed = chatCompletionChunkSchema.safeParse(chunk);

        if (!parsed.success) continue;

        const choice = parsed.data.choices?.[0];
        const delta = choice?.delta?.content;

        if (typeof delta === "string" && delta !== "") fragments.push(delta);
        if (choice?.finish_reason != null) finishReason = choice.finish_reason;
        if (parsed.data.usage !== undefined && parsed.data.usage !== null) {
          usage = parsed.data.usage;
        }
      }
    }

    await reader.cancel().catch(() => undefined);

    if (envelopeError !== null) {
      return { kind: "envelopeError", message: envelopeError };
    }

    // A stream that stopped without `[DONE]` still answered if content arrived:
    // the marker is the router's courtesy, not the model's answer. Nothing at
    // all is a protocol failure, and no repair can rewrite an answer nobody gave.
    if (fragments.length === 0) {
      return {
        kind: "envelopeError",
        message: "The gateway's event stream carried no answer.",
      };
    }

    return { kind: "content", content: fragments.join(""), finishReason, usage };
  } finally {
    clearTimeout(idleTimer);
    settled = true;
    signal.removeEventListener("abort", onAbort);
  }
}

/** The `data:` payload of one event, or null when it carries none. */
function eventData(event: string): string | null {
  const data: string[] = [];

  for (const line of event.split("\n")) {
    // A comment, or a field this transport has no use for (`event:`, `id:`).
    if (line.startsWith(":") || !line.startsWith("data:")) continue;
    data.push(line.slice("data:".length).replace(/^ /, ""));
  }

  return data.length === 0 ? null : data.join("\n");
}

/** The message from a chunk that is an error report rather than an answer. */
function errorMessage(chunk: unknown): string | null {
  if (typeof chunk !== "object" || chunk === null || !("error" in chunk)) return null;

  const error = (chunk as { error: unknown }).error;

  // Some relays carry the key on every chunk and leave it null; that is a shape,
  // not a report.
  if (error === null || error === undefined) return null;

  if (typeof error === "string") return error;

  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message: unknown }).message;
    if (typeof message === "string") return message;
  }

  return JSON.stringify(error);
}

/**
 * Reads the body under the request's own signal.
 *
 * `fetch` resolves once the headers arrive, so a deadline on the request alone
 * would let the body take as long as it liked. The read is raced against the
 * signal that bounded the request, and a body that never finishes reports as
 * the timeout or cancellation it is rather than hanging the caller.
 */
async function readBody(
  response: Response,
  signal: AbortSignal,
  budget: Budget,
): Promise<{ ok: true; text: string } | { ok: false; result: PostResult }> {
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

  try {
    return { ok: true, text: await Promise.race([response.text(), aborted]) };
  } catch {
    if (budget.signal?.aborted) return { ok: false, result: cancelledResult() };
    if (signal.aborted) {
      return { ok: false, result: timeoutResult(budget.requestTimeoutMs) };
    }
    return { ok: true, text: "" };
  }
}

function timeoutResult(requestTimeoutMs: number): PostResult {
  return {
    ok: false,
    outcome: "timeout",
    message: `The model did not answer within ${String(requestTimeoutMs / 1_000)} seconds.`,
    cancelled: false,
  };
}

/**
 * The idle clock, reported apart from the ceiling.
 *
 * Both are `timeout`, and the answer to each is a different constant, so the
 * `ai_runs` row has to say which one ran out or a reader cannot tell a dead
 * socket from a model that was merely slow.
 */
function stalledResult(streamIdleTimeoutMs: number): PostResult {
  return {
    ok: false,
    outcome: "timeout",
    message: `The model's answer stopped arriving for ${String(streamIdleTimeoutMs / 1_000)} seconds.`,
    cancelled: false,
  };
}

function cancelledResult(): PostResult {
  return {
    ok: false,
    outcome: "failed_error",
    message: "The request was cancelled before the model answered.",
    cancelled: true,
  };
}

function readMetadata(headers: Headers): ResponseMetadata {
  const reported = headers.get(OMNIROUTER_HEADERS.latencyMs);
  const latency = reported === null ? Number.NaN : Number(reported);

  return {
    resolvedModel: headers.get(OMNIROUTER_HEADERS.model),
    provider: headers.get(OMNIROUTER_HEADERS.provider),
    reportedLatencyMs: Number.isFinite(latency) ? Math.round(latency) : null,
    responseCost: headers.get(OMNIROUTER_HEADERS.responseCost),
    requestId: headers.get(OMNIROUTER_HEADERS.requestId),
    usage: null,
  };
}

function parseContent<T>(
  content: string,
  schema: z.ZodType<T>,
): { ok: true; data: T } | { ok: false; issues: string[] } {
  let json: unknown;

  try {
    json = JSON.parse(unfence(content));
  } catch {
    return { ok: false, issues: ["(root): the answer was not JSON."] };
  }

  const parsed = schema.safeParse(json);

  if (parsed.success) return { ok: true, data: parsed.data };

  return {
    ok: false,
    issues: parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    ),
  };
}

/**
 * Takes one Markdown fence off an answer.
 *
 * A strict response format does not stop every model from presenting its object
 * as a code block, and a fenced answer is the right shape wearing a coat:
 * cheaper to take the coat off here than to spend a whole repair request on it.
 */
function unfence(text: string): string {
  const trimmed = text.trim();

  if (!trimmed.startsWith("```")) return text;

  return trimmed
    .replace(/^```[a-zA-Z]*[ \t]*\r?\n?/, "")
    .replace(/\r?\n?[ \t]*```$/, "");
}

/**
 * A check that throws is a bug in the caller's check, not in the answer: it is
 * logged and read as no complaint, so a fault there costs the user a repair they
 * did not need rather than a plan they could have had.
 */
function semanticIssuesOf<T>(check: SemanticCheck<T>, data: T): string[] {
  try {
    return check.semanticIssues(data);
  } catch (error) {
    console.error("[planner] the semantic check threw; sending no repair", error);
    return [];
  }
}

function semanticRepairInstruction(issues: string[]): string {
  return [
    "Your previous answer matched the schema, but the plan is missing muscle groups on these days.",
    "Add the missing work to those days without breaking any other rule, keep every other day as it is, and return the corrected week in full. Do not explain it or wrap it in prose.",
    "",
    "<plan-gaps>",
    ...issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => `- ${issue}`),
    "</plan-gaps>",
  ].join("\n");
}

function repairInstruction(issues: string[]): string {
  return [
    "Your previous answer did not match the required JSON schema.",
    "Return the corrected object in full. Do not explain it or wrap it in prose.",
    "",
    "<schema-errors>",
    ...issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => `- ${issue}`),
    "</schema-errors>",
  ].join("\n");
}

/** `AbortSignal.timeout` aborts with a `TimeoutError`; a caller abort would not. */
function isTimeout(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name: unknown }).name === "TimeoutError"
  );
}

function safeMessage(error: unknown, apiKey: string): string {
  return redactKey(error instanceof Error ? error.message : String(error), apiKey);
}

/**
 * Strips the key from anything on its way to a log, an error or `ai_runs`.
 *
 * A `fetch` implementation is free to put the request it failed on into the
 * error it throws, headers included, and that message is the one this module
 * would otherwise report verbatim.
 */
export function redactKey(text: string, apiKey: string): string {
  if (apiKey === "") return text;
  return text.split(apiKey).join("[redacted]");
}
