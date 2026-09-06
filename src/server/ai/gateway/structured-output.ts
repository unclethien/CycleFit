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
 * for the full candidate pool, so allow two minutes before using the template.
 * This applies to each request, including the optional schema repair; it is
 * not a deadline for the whole generation flow.
 */
export const REQUEST_TIMEOUT_MS = 120_000;

/** Backoff before each retry. Two entries means three attempts at most. */
export const TRANSPORT_RETRY_DELAYS_MS = [500, 1_500] as const;

/** How many schema complaints are worth sending back in a repair request. */
const MAX_REPORTED_ISSUES = 25;

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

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
};

export type StructuredDeps = {
  fetch: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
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
  validationErrorCount: number;
  /** Every request that came back as a chat completion, oldest first. */
  attempts: ResponseMetadata[];
  /** Wall clock across the whole exchange, including any repair. */
  measuredLatencyMs: number;
  /** Why it failed, safe to log — the key is stripped. Null on success. */
  message: string | null;
};

const chatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
  usage: z.unknown().optional(),
});

export async function callForJson<T>(
  request: StructuredRequest,
  schema: z.ZodType<T>,
  deps: StructuredDeps,
): Promise<StructuredResult<T>> {
  const now = deps.now ?? (() => Date.now());
  const startedAt = now();
  const attempts: ResponseMetadata[] = [];
  let repairAttempted = false;

  const finish = (
    partial: Omit<
      StructuredResult<T>,
      "attempts" | "measuredLatencyMs" | "repairAttempted"
    >,
  ): StructuredResult<T> => ({
    ...partial,
    attempts,
    repairAttempted,
    measuredLatencyMs: now() - startedAt,
  });

  const first = await post(request, request.messages, deps);

  if (!first.ok) {
    return finish({
      outcome: first.outcome,
      data: null,
      raw: null,
      repaired: false,
      validationErrorCount: 0,
      message: first.message,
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
    return finish({
      outcome: "ok",
      data: firstParse.data,
      raw: first.content,
      repaired: false,
      validationErrorCount: 0,
      message: null,
    });
  }

  // One repair, never two. A model that cannot produce the shape when handed its
  // own output and the exact complaints will not find it on a third pass, and
  // the user is waiting for a deterministic plan that already exists.
  repairAttempted = true;

  const second = await post(
    request,
    [
      ...request.messages,
      { role: "assistant", content: first.content },
      { role: "user", content: repairInstruction(firstParse.issues) },
    ],
    deps,
  );

  if (!second.ok) {
    return finish({
      outcome: second.outcome,
      data: null,
      raw: first.content,
      repaired: false,
      validationErrorCount: firstParse.issues.length,
      message: second.message,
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

  if (secondParse.ok) {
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
    validationErrorCount: secondParse.issues.length,
    message: `The model's output still did not match the schema after one repair: ${
      secondParse.issues[0] ?? "no issue reported"
    }`,
  });
}

type PostResult =
  | {
      ok: true;
      metadata: ResponseMetadata;
      /** Null when the response was not a chat completion at all. */
      content: string | null;
      /** Only meaningful when `content` is null. */
      envelopeError: string;
    }
  | { ok: false; outcome: "failed_error" | "timeout"; message: string };

/**
 * One chat request, retried while the failure looks like the network's fault.
 *
 * 5xx and a refused connection are retried because they say nothing about the
 * request. 4xx is terminal because it says everything about it, and sending a
 * malformed request three times only spends the user's patience. A timeout is
 * terminal for a reason the status codes do not cover: three attempts at a
 * two-minute deadline is six minutes of someone watching a spinner when a
 * deterministic plan was available the whole time.
 */
async function post(
  request: StructuredRequest,
  messages: ChatMessage[],
  deps: StructuredDeps,
): Promise<PostResult> {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  const body = JSON.stringify({
    model: request.model,
    // Explicit and non-negotiable: the live probe returned an event stream
    // without it, and a stream cannot be parsed as one JSON object.
    stream: false,
    temperature: request.temperature,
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

  let attempt = 0;

  for (;;) {
    const sent = await sendOnce(request, body, deps.fetch);

    if (!sent.retryable) return sent.result;

    const delay = TRANSPORT_RETRY_DELAYS_MS[attempt];

    // Retries exhausted: the last failure is the one worth reporting.
    if (delay === undefined) return sent.result;

    attempt += 1;
    await sleep(delay);
  }
}

async function sendOnce(
  request: StructuredRequest,
  body: string,
  fetchImpl: FetchLike,
): Promise<{ retryable: boolean; result: PostResult }> {
  let response: Response;

  try {
    response = await fetchImpl(`${request.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${request.apiKey}`,
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (isTimeout(error)) {
      return {
        retryable: false,
        result: {
          ok: false,
          outcome: "timeout",
          message: `The model did not answer within ${String(
            REQUEST_TIMEOUT_MS / 1_000,
          )} seconds.`,
        },
      };
    }

    return {
      retryable: true,
      result: {
        ok: false,
        outcome: "failed_error",
        message: `The model gateway could not be reached: ${safeMessage(error, request.apiKey)}`,
      },
    };
  }

  if (!response.ok) {
    // The body carries the provider's own explanation, which is not a secret and
    // is usually the only thing that says which field it objected to.
    const detail = await response.text().catch(() => "");
    const result: PostResult = {
      ok: false,
      outcome: "failed_error",
      message: redactKey(
        `The model gateway returned ${String(response.status)} ${response.statusText}` +
          (detail === "" ? "" : `: ${detail.slice(0, 300)}`),
        request.apiKey,
      ),
    };

    return { retryable: response.status >= 500, result };
  }

  const metadata = readMetadata(response.headers);
  const text = await response.text();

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
        envelopeError: text.trimStart().startsWith("data:")
          ? "The gateway streamed the response as server-sent events despite stream:false."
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
        envelopeError:
          "The gateway returned a body that is not an OpenAI-compatible chat completion.",
      },
    };
  }

  return {
    retryable: false,
    result: {
      ok: true,
      metadata: { ...metadata, usage: parsed.data.usage ?? null },
      content: parsed.data.choices[0]?.message.content ?? null,
      envelopeError: "",
    },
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
    json = JSON.parse(content);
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
