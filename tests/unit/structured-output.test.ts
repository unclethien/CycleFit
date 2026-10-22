import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  callForJson,
  forgetRefusedSamplingForTests,
  redactKey,
  REQUEST_TIMEOUT_MS,
  TRANSPORT_RETRY_DELAYS_MS,
  type FetchLike,
  type StructuredRequest,
} from "@/server/ai/gateway/structured-output";

/**
 * The transport, one layer below anything that knows what a training plan is.
 *
 * Every case here is a way a real provider has been observed to answer:
 * streamed in a thousand pieces, wrapped in a code fence, as prose where JSON
 * was demanded, cut off mid-object, or not at all. The pipeline's contract is
 * that none of them throw and each maps to exactly one outcome, because the
 * whole fallback ladder above it is written against those four values.
 */

const API_KEY = "sk-secret-key-value";

const schema = z.strictObject({ name: z.string(), count: z.int() });

const request: StructuredRequest = {
  baseUrl: "https://router.example.test/v1",
  apiKey: API_KEY,
  model: "planner-role",
  messages: [{ role: "user", content: "plan it" }],
  schemaName: "thing_v1",
  jsonSchema: { type: "object", properties: {}, additionalProperties: false },
  temperature: 0.4,
};

/** The same request with frames attached, as the media analysis sends it. */
const multimodalRequest: StructuredRequest = {
  ...request,
  messages: [
    {
      role: "user",
      content: [
        { type: "text", text: "Frame 1: at 0 seconds." },
        {
          type: "image_url",
          image_url: { url: "data:image/jpeg;base64,ZmFrZQ", detail: "low" },
        },
      ],
    },
  ],
};

/** A chat completion carrying `content` verbatim. */
function completion(content: string, init: ResponseInit = {}): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { total_tokens: 12 },
    }),
    { status: 200, ...init },
  );
}

/** One `data:` frame, terminated as the event-stream spec wants it. */
function frame(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/** A content fragment, in the chunk shape the live capture holds. */
function deltaFrame(content: string): string {
  return frame({
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    model: "claude-opus-5",
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  });
}

/** The opening chunk: a role and nothing else. */
const ROLE_FRAME = frame({
  id: "chatcmpl-1",
  object: "chat.completion.chunk",
  model: "claude-opus-5",
  choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
});

/** What the router sends every 15 seconds while the model is still thinking. */
const KEEPALIVE_FRAME = frame({
  id: "chatcmpl-keepalive",
  object: "chat.completion.chunk",
  model: "keepalive",
  choices: [{ index: 0, delta: {}, finish_reason: null }],
});

const DONE_FRAME = "data: [DONE]\n\n";

/** The closing chunk: why it stopped, and what the whole answer cost. */
function finalFrame(finishReason: string): string {
  return frame({
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    model: "claude-opus-5",
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage: { prompt_tokens: 31_133, completion_tokens: 7_573, total_tokens: 38_706 },
  });
}

function eventStream(...frames: string[]): Response {
  return new Response(frames.join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

const ENCODER = new TextEncoder();

function streamResponse(body: ReadableStream<Uint8Array>): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

/**
 * A fetch whose body behaves like a real one: it belongs to the request.
 *
 * `fetch` errors the body it owns the moment the request signal aborts, so the
 * pending read rejects rather than hanging — which is the path a ceiling or a
 * caller's cancel actually takes through the transport. A fixture that only
 * lets the timer fire proves nothing about it.
 */
function streamingFetch(
  open: (controller: ReadableStreamDefaultController<Uint8Array>) => void,
): {
  fetch: FetchLike;
  calls: RequestInit[];
} {
  const calls: RequestInit[] = [];

  const fetch: FetchLike = (_url, init) => {
    calls.push(init);

    return Promise.resolve(
      streamResponse(
        new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () => {
              controller.error(init.signal?.reason ?? new Error("aborted"));
            });
            open(controller);
          },
        }),
      ),
    );
  };

  return { fetch, calls };
}

/** Headers, one keepalive, then silence: a connection nobody closed. */
function stalledFetch() {
  return streamingFetch((controller) => {
    controller.enqueue(ENCODER.encode(KEEPALIVE_FRAME));
  });
}

/** Answers each call with the next response, and records what was sent. */
function stubFetch(responses: (Response | (() => never))[]): {
  fetch: FetchLike;
  calls: { url: string; init: RequestInit }[];
} {
  const calls: { url: string; init: RequestInit }[] = [];
  let index = 0;

  const fetch: FetchLike = (url, init) => {
    calls.push({ url, init });
    const next = responses[index];
    index += 1;

    if (next === undefined) throw new Error(`stub ran out of responses at ${url}`);
    if (typeof next === "function") next();

    return Promise.resolve(next as Response);
  };

  return { fetch, calls };
}

function deps(fetch: FetchLike, delays: number[] = []) {
  return {
    fetch,
    now: () => 0,
    sleep: (ms: number) => {
      delays.push(ms);
      return Promise.resolve();
    },
  };
}

function bodyOf(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("callForJson", () => {
  it("returns the parsed object and asks for a streamed strict schema", async () => {
    const { fetch, calls } = stubFetch([
      completion(JSON.stringify({ name: "ok", count: 2 })),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "ok", count: 2 });
    expect(result.repaired).toBe(false);
    expect(result.repairAttempted).toBe(false);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.usage).toEqual({ total_tokens: 12 });

    const sent = bodyOf(calls[0]?.init as RequestInit);
    expect(calls[0]?.url).toBe("https://router.example.test/v1/chat/completions");
    // Both flags come from the live probe: without the strict schema the shape
    // is advisory, and without the stream the relay kills the request at about
    // two minutes on a full prompt.
    expect(sent["stream"]).toBe(true);
    expect(sent["response_format"]).toMatchObject({
      type: "json_schema",
      json_schema: { name: "thing_v1", strict: true },
    });
  });

  it("still parses a gateway that answers one JSON envelope anyway", async () => {
    const { fetch } = stubFetch([
      completion(JSON.stringify({ name: "enveloped", count: 4 })),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "enveloped", count: 4 });
    expect(result.attempts[0]?.usage).toEqual({ total_tokens: 12 });
  });

  it("repairs one malformed answer and keeps the corrected one", async () => {
    const { fetch, calls } = stubFetch([
      completion("here is your plan, boss"),
      completion(JSON.stringify({ name: "fixed", count: 3 })),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "fixed", count: 3 });
    expect(result.repaired).toBe(true);
    expect(result.repairAttempted).toBe(true);
    expect(result.attempts).toHaveLength(2);

    // The repair carries the original answer and the complaints about it.
    const repair = bodyOf(calls[1]?.init as RequestInit);
    const messages = repair["messages"] as { role: string; content: string }[];
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(messages[1]?.content).toBe("here is your plan, boss");
    expect(messages[2]?.content).toMatch(/<schema-errors>/);
  });

  it("serialises a multimodal turn as it was built, parts and all", async () => {
    const { fetch, calls } = stubFetch([
      completion(JSON.stringify({ name: "ok", count: 1 })),
    ]);

    await callForJson(multimodalRequest, schema, deps(fetch));

    const sent = bodyOf(calls[0]?.init as RequestInit);
    expect(sent["messages"]).toEqual(multimodalRequest.messages);
  });

  it("re-sends a multimodal first turn intact when it asks for a repair", async () => {
    const { fetch, calls } = stubFetch([
      completion("I see a person exercising."),
      completion(JSON.stringify({ name: "fixed", count: 1 })),
    ]);

    const result = await callForJson(multimodalRequest, schema, deps(fetch));

    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(true);

    // The images go back with the complaint. A repair that dropped them would
    // ask a vision model to correct a description of frames it cannot see.
    const repair = bodyOf(calls[1]?.init as RequestInit);
    const messages = repair["messages"] as { role: string; content: unknown }[];
    expect(messages).toHaveLength(3);
    expect(messages.slice(0, 1)).toEqual(multimodalRequest.messages);
    expect(messages[1]).toEqual({
      role: "assistant",
      content: "I see a person exercising.",
    });
    expect(String(messages[2]?.content)).toMatch(/<schema-errors>/);
  });

  it("gives up after one repair and counts what was still wrong", async () => {
    const { fetch } = stubFetch([
      completion(JSON.stringify({ name: 1, count: "two" })),
      completion(JSON.stringify({ name: 1, count: "two", extra: true })),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("failed_validation");
    expect(result.data).toBeNull();
    expect(result.repaired).toBe(false);
    expect(result.repairAttempted).toBe(true);
    // Three: two wrong types plus the key the strict object did not invite.
    expect(result.validationErrorCount).toBe(3);
  });

  it("retries a failing server and takes the answer when it recovers", async () => {
    const delays: number[] = [];
    const { fetch, calls } = stubFetch([
      new Response("upstream unavailable", { status: 503 }),
      new Response("upstream unavailable", { status: 503 }),
      completion(JSON.stringify({ name: "third time", count: 1 })),
    ]);

    const result = await callForJson(request, schema, deps(fetch, delays));

    expect(result.outcome).toBe("ok");
    expect(calls).toHaveLength(3);
    expect(delays).toEqual([...TRANSPORT_RETRY_DELAYS_MS]);
  });

  it("stops once the retries are spent", async () => {
    const delays: number[] = [];
    const { fetch, calls } = stubFetch([
      new Response("nope", { status: 503 }),
      new Response("nope", { status: 503 }),
      new Response("nope", { status: 503 }),
    ]);

    const result = await callForJson(request, schema, deps(fetch, delays));

    expect(result.outcome).toBe("failed_error");
    expect(result.message).toMatch(/503/);
    expect(calls).toHaveLength(TRANSPORT_RETRY_DELAYS_MS.length + 1);
  });

  it("does not retry a request the gateway refused", async () => {
    const delays: number[] = [];
    const { fetch, calls } = stubFetch([
      new Response("invalid api key", { status: 401 }),
    ]);

    const result = await callForJson(request, schema, deps(fetch, delays));

    expect(result.outcome).toBe("failed_error");
    // Sending a rejected key twice more only spends the user's patience.
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  describe("a model that refuses reasoning_effort", () => {
    const withEffort = { ...request, reasoningEffort: "low" as const };
    const refusal = (setting: string) =>
      new Response(
        JSON.stringify({
          error: { message: `[400]: \`${setting}\` is not supported for this model.` },
        }),
        { status: 400, statusText: "Bad Request" },
      );
    const answer = () => completion(JSON.stringify({ name: "ok", count: 1 }));

    beforeEach(() => {
      forgetRefusedSamplingForTests();
      vi.restoreAllMocks();
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("sends it when set and resends once without it when refused", async () => {
      const { fetch, calls } = stubFetch([refusal("reasoning_effort"), answer()]);

      const result = await callForJson(withEffort, schema, deps(fetch));

      expect(result.outcome).toBe("ok");
      expect(calls).toHaveLength(2);
      expect(bodyOf(calls[0]?.init as RequestInit)["reasoning_effort"]).toBe("low");
      const resent = bodyOf(calls[1]?.init as RequestInit);
      expect(resent).not.toHaveProperty("reasoning_effort");
      expect(resent["temperature"]).toBe(0.4);
    });

    it("drops each refused setting once in the same request", async () => {
      const { fetch, calls } = stubFetch([
        refusal("temperature"),
        refusal("reasoning_effort"),
        answer(),
      ]);

      const result = await callForJson(withEffort, schema, deps(fetch));

      expect(result.outcome).toBe("ok");
      expect(calls).toHaveLength(3);
      const last = bodyOf(calls[2]?.init as RequestInit);
      expect(last).not.toHaveProperty("temperature");
      expect(last).not.toHaveProperty("reasoning_effort");
    });

    it("remembers the refusal for later requests to the same model", async () => {
      await callForJson(
        withEffort,
        schema,
        deps(stubFetch([refusal("reasoning_effort"), answer()]).fetch),
      );

      const second = stubFetch([answer()]);
      await callForJson(withEffort, schema, deps(second.fetch));

      expect(second.calls).toHaveLength(1);
      expect(bodyOf(second.calls[0]?.init as RequestInit)).not.toHaveProperty(
        "reasoning_effort",
      );
    });

    it("is never sent when no effort is set", async () => {
      const { fetch, calls } = stubFetch([answer()]);

      await callForJson(request, schema, deps(fetch));

      expect(bodyOf(calls[0]?.init as RequestInit)).not.toHaveProperty(
        "reasoning_effort",
      );
    });
  });

  describe("a model that refuses temperature", () => {
    const refusal = () =>
      new Response(
        JSON.stringify({
          error: {
            message: "[400]: `temperature` is deprecated for this model.",
            type: "invalid_request_error",
            code: "bad_request",
          },
        }),
        { status: 400, statusText: "Bad Request" },
      );
    const answer = () => completion(JSON.stringify({ name: "ok", count: 1 }));

    beforeEach(() => {
      forgetRefusedSamplingForTests();
      vi.restoreAllMocks();
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    it("resends once without it and succeeds", async () => {
      const delays: number[] = [];
      const { fetch, calls } = stubFetch([refusal(), answer()]);

      const result = await callForJson(request, schema, deps(fetch, delays));

      expect(result.outcome).toBe("ok");
      expect(calls).toHaveLength(2);
      expect(bodyOf(calls[0]?.init as RequestInit)["temperature"]).toBe(0.4);
      const resent = bodyOf(calls[1]?.init as RequestInit);
      expect(resent).not.toHaveProperty("temperature");
      // The correction is not a transport retry: nothing waited.
      expect(delays).toEqual([]);
      // Everything else about the request is unchanged.
      expect(resent["messages"]).toEqual(
        bodyOf(calls[0]?.init as RequestInit)["messages"],
      );
      expect(resent["response_format"]).toEqual(
        bodyOf(calls[0]?.init as RequestInit)["response_format"],
      );
    });

    it("remembers the refusal for later requests to the same model", async () => {
      const first = stubFetch([refusal(), answer()]);
      await callForJson(request, schema, deps(first.fetch));

      const second = stubFetch([answer()]);
      const result = await callForJson(request, schema, deps(second.fetch));

      expect(result.outcome).toBe("ok");
      expect(second.calls).toHaveLength(1);
      expect(bodyOf(second.calls[0]?.init as RequestInit)).not.toHaveProperty(
        "temperature",
      );
    });

    it("keeps sending it to a different model", async () => {
      const first = stubFetch([refusal(), answer()]);
      await callForJson(request, schema, deps(first.fetch));

      const other = stubFetch([answer()]);
      await callForJson({ ...request, model: "media-role" }, schema, deps(other.fetch));

      expect(bodyOf(other.calls[0]?.init as RequestInit)["temperature"]).toBe(0.4);
    });

    it("also corrects a request that must not be retried over the transport", async () => {
      const { fetch, calls } = stubFetch([refusal(), answer()]);

      const result = await callForJson(request, schema, {
        ...deps(fetch),
        policy: { retryTransport: false, repair: false },
      });

      expect(result.outcome).toBe("ok");
      expect(calls).toHaveLength(2);
    });

    it("warns once per model, naming the setting and the model", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      await callForJson(request, schema, deps(stubFetch([refusal(), answer()]).fetch));
      await callForJson(request, schema, deps(stubFetch([answer()]).fetch));

      expect(warn).toHaveBeenCalledTimes(1);
      const text = String(warn.mock.calls[0]?.[0]);
      expect(text).toContain("temperature");
      expect(text).toContain("planner-role");
    });

    it("is terminal when the corrected request is refused too", async () => {
      const { fetch, calls } = stubFetch([refusal(), refusal()]);

      const result = await callForJson(request, schema, deps(fetch));

      expect(result.outcome).toBe("failed_error");
      expect(result.message).toMatch(/400/);
      expect(calls).toHaveLength(2);
    });

    it("does not correct a 400 about something else", async () => {
      const { fetch, calls } = stubFetch([
        new Response('{"error":{"message":"`max_tokens` is not supported"}}', {
          status: 400,
        }),
      ]);

      const result = await callForJson(request, schema, deps(fetch));

      expect(result.outcome).toBe("failed_error");
      expect(calls).toHaveLength(1);
    });

    it("does not correct a temperature complaint that is not a refusal of the setting", async () => {
      const { fetch, calls } = stubFetch([
        new Response('{"error":{"message":"temperature must be at most 1"}}', {
          status: 400,
        }),
      ]);

      const result = await callForJson(request, schema, deps(fetch));

      expect(result.outcome).toBe("failed_error");
      expect(calls).toHaveLength(1);
    });

    it("does not correct the same wording on another status", async () => {
      const { fetch, calls } = stubFetch([
        new Response("`temperature` is deprecated for this model.", { status: 422 }),
      ]);

      const result = await callForJson(request, schema, deps(fetch));

      expect(result.outcome).toBe("failed_error");
      expect(calls).toHaveLength(1);
    });

    it("does not resend once the budget is spent", async () => {
      let clock = 0;
      const calls: RequestInit[] = [];
      const fetch: FetchLike = (_url, init) => {
        calls.push(init);
        // The refusal arrives after the whole allowance has gone.
        clock = 10_000;
        return Promise.resolve(refusal());
      };

      const result = await callForJson(request, schema, {
        fetch,
        now: () => clock,
        sleep: () => Promise.resolve(),
        policy: { totalDeadlineMs: 5_000 },
      });

      expect(result.outcome).toBe("failed_error");
      expect(result.message).toMatch(/400/);
      expect(calls).toHaveLength(1);
    });

    it("corrects a refusal that first shows up on the repair turn", async () => {
      const { fetch, calls } = stubFetch([completion("not json"), refusal(), answer()]);

      const result = await callForJson(request, schema, deps(fetch));

      expect(result.outcome).toBe("ok");
      expect(result.repaired).toBe(true);
      expect(calls).toHaveLength(3);
      expect(bodyOf(calls[2]?.init as RequestInit)).not.toHaveProperty("temperature");
    });
  });

  it("treats the deadline as terminal", async () => {
    const delays: number[] = [];
    const { fetch, calls } = stubFetch([
      () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    ]);

    const result = await callForJson(request, schema, deps(fetch, delays));

    expect(result.outcome).toBe("timeout");
    expect(result.message).toContain(String(REQUEST_TIMEOUT_MS / 1_000));
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it("retries a refused connection", async () => {
    const delays: number[] = [];
    const { fetch, calls } = stubFetch([
      () => {
        throw new TypeError("fetch failed");
      },
      completion(JSON.stringify({ name: "back", count: 0 })),
    ]);

    const result = await callForJson(request, schema, deps(fetch, delays));

    expect(result.outcome).toBe("ok");
    expect(calls).toHaveLength(2);
    expect(delays).toEqual([TRANSPORT_RETRY_DELAYS_MS[0]]);
  });

  it("never lets the key reach the reported message", async () => {
    const { fetch } = stubFetch([
      () => {
        // Some fetch implementations put the whole failed request in the error.
        throw new Error(
          `connect ECONNREFUSED (Authorization: Bearer ${API_KEY}, model: planner-role)`,
        );
      },
      () => {
        throw new Error(`still refused with Bearer ${API_KEY}`);
      },
      () => {
        throw new Error(`still refused with Bearer ${API_KEY}`);
      },
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("failed_error");
    expect(result.message).not.toContain(API_KEY);
    expect(result.message).toContain("[redacted]");
  });

  it("reports a body that is not a chat completion at all", async () => {
    const { fetch } = stubFetch([
      new Response(JSON.stringify({ error: "model not found" }), { status: 200 }),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("failed_validation");
    expect(result.message).toMatch(/chat completion/);
  });
});

/**
 * The streamed answer, chunk for chunk as the 2026-09-18 capture recorded it.
 *
 * A stream is how the strongest planner model answers at all: the relay in
 * front of it drops a quiet connection long before a full plan is written. So
 * every one of these is the transport doing its only job — turning a thousand
 * fragments back into the one object the pipeline was promised.
 */
describe("callForJson over an event stream", () => {
  it("reassembles the answer from its deltas and reads the final chunk", async () => {
    const { fetch, calls } = stubFetch([
      eventStream(
        ROLE_FRAME,
        KEEPALIVE_FRAME,
        deltaFrame('{"name": "st'),
        deltaFrame('reamed", "co'),
        deltaFrame('unt": 7}'),
        finalFrame("stop"),
        DONE_FRAME,
      ),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "streamed", count: 7 });
    expect(result.raw).toBe('{"name": "streamed", "count": 7}');
    expect(result.repairAttempted).toBe(false);
    expect(result.attempts).toHaveLength(1);
    // Usage arrives in the last chunk, which is the only reason `ai_runs` can
    // still report what a streamed generation cost.
    expect(result.attempts[0]?.usage).toMatchObject({ total_tokens: 38_706 });
    expect(calls).toHaveLength(1);
  });

  it("takes nothing from keepalives and the answer from what follows them", async () => {
    const { fetch } = stubFetch([
      eventStream(
        KEEPALIVE_FRAME,
        KEEPALIVE_FRAME,
        KEEPALIVE_FRAME,
        deltaFrame(JSON.stringify({ name: "patient", count: 1 })),
        finalFrame("stop"),
        DONE_FRAME,
      ),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "patient", count: 1 });
  });

  it("accepts a stream that ends without the done marker", async () => {
    const { fetch } = stubFetch([
      eventStream(
        ROLE_FRAME,
        deltaFrame(JSON.stringify({ name: "unterminated", count: 2 })),
        finalFrame("stop"),
      ),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "unterminated", count: 2 });
  });

  it("unwraps a fenced answer instead of spending a repair on it", async () => {
    const { fetch, calls } = stubFetch([
      eventStream(
        deltaFrame("```json\n"),
        deltaFrame(JSON.stringify({ name: "fenced", count: 3 })),
        deltaFrame("\n```"),
        finalFrame("stop"),
        DONE_FRAME,
      ),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "fenced", count: 3 });
    expect(result.repaired).toBe(false);
    expect(result.repairAttempted).toBe(false);
    expect(result.attempts).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("rejects a stream the provider cut at its ceiling without repairing it", async () => {
    const { fetch, calls } = stubFetch([
      eventStream(deltaFrame('{"name":"ok","cou'), finalFrame("length"), DONE_FRAME),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("failed_validation");
    expect(result.message).toMatch(/cut off/);
    expect(result.repairAttempted).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("reports an error chunk without the key and without a repair", async () => {
    const { fetch, calls } = stubFetch([
      eventStream(
        ROLE_FRAME,
        frame({
          error: {
            message: `upstream refused Bearer ${API_KEY}`,
            type: "provider_error",
          },
        }),
      ),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("failed_validation");
    expect(result.repairAttempted).toBe(false);
    expect(result.message).toMatch(/error mid-stream/);
    expect(result.message).not.toContain(API_KEY);
    expect(result.message).toContain("[redacted]");
    expect(calls).toHaveLength(1);
  });

  it("keeps a stream alive across keepalives spaced over several idle windows", async () => {
    const { fetch } = streamingFetch((controller) => {
      let sent = 0;

      const tick = () => {
        if (sent < 10) {
          controller.enqueue(ENCODER.encode(KEEPALIVE_FRAME));
          sent += 1;
          setTimeout(tick, 10);
          return;
        }

        controller.enqueue(
          ENCODER.encode(deltaFrame(JSON.stringify({ name: "patient", count: 1 }))),
        );
        controller.enqueue(ENCODER.encode(finalFrame("stop")));
        controller.enqueue(ENCODER.encode(DONE_FRAME));
        controller.close();
      };

      setTimeout(tick, 10);
    });

    const result = await callForJson(request, schema, {
      fetch,
      policy: {
        requestTimeoutMs: 5_000,
        totalDeadlineMs: 5_000,
        streamIdleTimeoutMs: 50,
      },
    });

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "patient", count: 1 });
    // Longer than the idle window several times over: the clock was re-armed by
    // chunks that carried nothing, which is the only thing a keepalive is for.
    expect(result.measuredLatencyMs).toBeGreaterThanOrEqual(100);
  });

  it("times out a stream that stops sending between chunks", async () => {
    const { fetch, calls } = stalledFetch();

    const result = await callForJson(request, schema, {
      fetch,
      // A ceiling the idle clock reaches first, which is the point: a socket
      // that went quiet is not worth the two and a half minutes above it.
      policy: {
        requestTimeoutMs: 30_000,
        totalDeadlineMs: 30_000,
        streamIdleTimeoutMs: 20,
      },
    });

    expect(result.outcome).toBe("timeout");
    // Which of the two clocks ran out, so a run row names the constant to
    // change rather than the other one.
    expect(result.message).toContain("stopped arriving for 0.02 seconds");
    expect(result.attempts).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });

  it("reports the request ceiling when it expires before the idle clock", async () => {
    const { fetch } = stalledFetch();

    const result = await callForJson(request, schema, {
      fetch,
      policy: {
        requestTimeoutMs: 20,
        totalDeadlineMs: 20,
        streamIdleTimeoutMs: 30_000,
      },
    });

    expect(result.outcome).toBe("timeout");
    expect(result.message).toContain("did not answer within 0.02 seconds");
  });

  it("reports the caller's abort during a stream as a cancellation", async () => {
    const controller = new AbortController();
    const { fetch } = stalledFetch();

    const pending = callForJson(request, schema, {
      fetch,
      policy: { signal: controller.signal, streamIdleTimeoutMs: 30_000 },
    });
    controller.abort();
    const result = await pending;

    expect(result.outcome).toBe("failed_error");
    expect(result.cancelled).toBe(true);
    expect(result.message).toMatch(/cancelled/);
  });

  it("reports a stream the connection dropped mid-answer", async () => {
    const calls: RequestInit[] = [];
    let delivered = false;
    const fetch: FetchLike = (_url, init) => {
      calls.push(init);

      return Promise.resolve(
        streamResponse(
          new ReadableStream({
            pull(controller) {
              if (delivered) {
                // What undici throws when the socket goes away mid-body, key and
                // all: some failures quote the request that caused them.
                controller.error(new TypeError(`terminated (Bearer ${API_KEY})`));
                return;
              }

              delivered = true;
              controller.enqueue(ENCODER.encode(deltaFrame('{"name":"half')));
            },
          }),
        ),
      );
    };

    const result = await callForJson(request, schema, deps(fetch));

    // An outcome, not a throw: above this call sit a run row to close and a
    // deterministic plan to fall back to, and neither happens through a stack.
    expect(result.outcome).toBe("failed_error");
    expect(result.cancelled).toBe(false);
    expect(result.attempts).toHaveLength(0);
    expect(result.message).toMatch(/broke off/);
    expect(result.message).not.toContain(API_KEY);
    expect(result.message).toContain("[redacted]");
    // Half a generation is not replayed into a window it already half spent.
    expect(calls).toHaveLength(1);
  });
});

describe("redactKey", () => {
  it("removes every occurrence and leaves an empty key alone", () => {
    expect(redactKey(`a ${API_KEY} b ${API_KEY}`, API_KEY)).toBe(
      "a [redacted] b [redacted]",
    );
    expect(redactKey("nothing to hide", "")).toBe("nothing to hide");
  });
});

/**
 * The coach's policy: one request, no retry, a total deadline the repair and
 * every body read must fit inside, an output ceiling the provider enforces, and
 * a caller that can walk away. None of it may change what the planner gets when
 * it passes no policy, which the cases above already pin.
 */
describe("callForJson transport policy", () => {
  function truncatedCompletion(content: string): Response {
    return new Response(
      JSON.stringify({
        choices: [{ message: { content }, finish_reason: "length" }],
        usage: { total_tokens: 12 },
      }),
      { status: 200 },
    );
  }

  it("sends the output ceiling and leaves it out when none is set", async () => {
    const { fetch, calls } = stubFetch([
      completion(JSON.stringify({ name: "ok", count: 1 })),
      completion(JSON.stringify({ name: "ok", count: 1 })),
    ]);

    await callForJson({ ...request, maxOutputTokens: 2_000 }, schema, deps(fetch));
    await callForJson(request, schema, deps(fetch));

    expect(bodyOf(calls[0]?.init as RequestInit)["max_tokens"]).toBe(2_000);
    expect("max_tokens" in bodyOf(calls[1]?.init as RequestInit)).toBe(false);
  });

  it("rejects an answer the provider cut off and does not ask for a repair", async () => {
    const { fetch, calls } = stubFetch([truncatedCompletion('{"name":"ok","cou')]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("failed_validation");
    expect(result.message).toMatch(/cut off/);
    expect(result.repairAttempted).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("rejects a repaired answer that was cut off even when it happens to parse", async () => {
    const { fetch } = stubFetch([
      completion("not json"),
      truncatedCompletion(JSON.stringify({ name: "ok", count: 1 })),
    ]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("failed_validation");
    expect(result.repaired).toBe(false);
    expect(result.data).toBeNull();
  });

  it("does not retry a failed POST when the policy forbids it", async () => {
    const delays: number[] = [];
    const { fetch, calls } = stubFetch([new Response("down", { status: 503 })]);

    const result = await callForJson(request, schema, {
      ...deps(fetch, delays),
      policy: { retryTransport: false },
    });

    expect(result.outcome).toBe("failed_error");
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it("skips the repair when the policy forbids it", async () => {
    const { fetch, calls } = stubFetch([completion("prose")]);

    const result = await callForJson(request, schema, {
      ...deps(fetch),
      policy: { repair: false },
    });

    expect(result.outcome).toBe("failed_validation");
    expect(result.repairAttempted).toBe(false);
    expect(result.validationErrorCount).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it("bounds the repair by what is left of the total deadline, not a fresh one", async () => {
    let clock = 0;
    const timeouts: number[] = [];
    const { fetch } = stubFetch([completion("prose"), completion("still prose")]);
    const recordingFetch: FetchLike = (url, init) => {
      // `AbortSignal.timeout` gives no way to read its delay back, so the clock
      // is advanced per call and the allowance inferred from the next one.
      clock += 10_000;
      timeouts.push(clock);
      return fetch(url, init);
    };

    const result = await callForJson(request, schema, {
      fetch: recordingFetch,
      now: () => clock,
      sleep: () => Promise.resolve(),
      policy: { totalDeadlineMs: 45_000, requestTimeoutMs: 45_000 },
    });

    expect(result.outcome).toBe("failed_validation");
    expect(result.repairAttempted).toBe(true);
    expect(timeouts).toEqual([10_000, 20_000]);
    expect(result.measuredLatencyMs).toBe(20_000);
  });

  it("reports the first failure instead of starting a repair the deadline cannot fit", async () => {
    let clock = 0;
    const { fetch, calls } = stubFetch([completion("prose"), completion("prose")]);
    const slowFetch: FetchLike = (url, init) => {
      clock += 45_000;
      return fetch(url, init);
    };

    const result = await callForJson(request, schema, {
      fetch: slowFetch,
      now: () => clock,
      sleep: () => Promise.resolve(),
      policy: { totalDeadlineMs: 45_000 },
    });

    expect(result.outcome).toBe("failed_validation");
    expect(result.repairAttempted).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("does not spend a retry delay the deadline cannot cover", async () => {
    let clock = 0;
    const delays: number[] = [];
    const { fetch, calls } = stubFetch([
      new Response("down", { status: 503 }),
      new Response("down", { status: 503 }),
    ]);
    const slowFetch: FetchLike = (url, init) => {
      clock += 44_800;
      return fetch(url, init);
    };

    const result = await callForJson(request, schema, {
      fetch: slowFetch,
      now: () => clock,
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
      policy: { totalDeadlineMs: 45_000 },
    });

    expect(result.outcome).toBe("failed_error");
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it("reports the caller's abort as a cancellation, not a provider fault", async () => {
    const controller = new AbortController();
    const fetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });

    const pending = callForJson(request, schema, {
      fetch,
      policy: { signal: controller.signal, retryTransport: true },
    });
    controller.abort();
    const result = await pending;

    expect(result.outcome).toBe("failed_error");
    expect(result.cancelled).toBe(true);
    expect(result.message).toMatch(/cancelled/);
  });

  it("refuses to send anything on a signal that is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetch, calls } = stubFetch([]);

    const result = await callForJson(request, schema, {
      fetch,
      policy: { signal: controller.signal },
    });

    expect(result.cancelled).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("times out a body that never finishes arriving", async () => {
    const neverEnding = new Response(
      new ReadableStream({
        start() {
          // Headers arrive, the body does not.
        },
      }),
      { status: 200 },
    );
    const { fetch } = stubFetch([neverEnding]);

    const result = await callForJson(request, schema, {
      fetch,
      policy: { requestTimeoutMs: 20, totalDeadlineMs: 20 },
    });

    expect(result.outcome).toBe("timeout");
    expect(result.attempts).toHaveLength(0);
  });

  it("leaves the planner's defaults alone when no policy is given", async () => {
    const delays: number[] = [];
    const { fetch, calls } = stubFetch([
      new Response("down", { status: 503 }),
      completion("prose"),
      completion(JSON.stringify({ name: "fixed", count: 1 })),
    ]);

    const result = await callForJson(request, schema, deps(fetch, delays));

    expect(result.outcome).toBe("ok");
    expect(result.repaired).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(calls).toHaveLength(3);
    expect(delays).toEqual([TRANSPORT_RETRY_DELAYS_MS[0]]);
  });
});

describe("callForJson with a semantic check", () => {
  const valid = (name: string) => completion(JSON.stringify({ name, count: 1 }));
  const truncated = (name: string) =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: { content: JSON.stringify({ name, count: 1 }) },
            finish_reason: "length",
          },
        ],
        usage: { total_tokens: 12 },
      }),
      { status: 200 },
    );

  /** Complains about every answer named "gappy". */
  const check = {
    semanticIssues: (data: { name: string }) =>
      data.name === "gappy" ? ["Push A has no triceps."] : [],
  };

  it("sends no second request when the answer has nothing to complain about", async () => {
    const { fetch, calls } = stubFetch([valid("whole")]);

    const result = await callForJson(request, schema, deps(fetch), check);

    expect(result.data).toEqual({ name: "whole", count: 1 });
    expect(result.repairAttempted).toBe(false);
    expect(result.repairKind).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("hands the model its own answer and the gaps, and keeps the corrected one", async () => {
    const { fetch, calls } = stubFetch([valid("gappy"), valid("fixed")]);

    const result = await callForJson(request, schema, deps(fetch), check);

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "fixed", count: 1 });
    expect(result.repaired).toBe(true);
    expect(result.repairAttempted).toBe(true);
    expect(result.repairKind).toBe("coverage");
    expect(result.validationErrorCount).toBe(0);
    expect(result.attempts).toHaveLength(2);

    const messages = bodyOf(calls[1]?.init as RequestInit)["messages"] as {
      role: string;
      content: string;
    }[];
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(messages[1]?.content).toBe(JSON.stringify({ name: "gappy", count: 1 }));
    expect(messages[2]?.content).toContain(
      "<plan-gaps>\n- Push A has no triceps.\n</plan-gaps>",
    );
    expect(messages[2]?.content).not.toContain("<schema-errors>");
  });

  it("never sends a third request: a second answer that is still gappy is returned as it is", async () => {
    const { fetch, calls } = stubFetch([valid("gappy"), valid("gappy")]);

    const result = await callForJson(request, schema, deps(fetch), check);

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "gappy", count: 1 });
    expect(result.repaired).toBe(true);
    expect(result.validationErrorCount).toBe(1);
    expect(calls).toHaveLength(2);
  });

  it("keeps the first answer when the repair never answers", async () => {
    const { fetch } = stubFetch([
      valid("gappy"),
      new Response("down", { status: 400 }),
    ]);

    const result = await callForJson(request, schema, deps(fetch), check);

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "gappy", count: 1 });
    expect(result.repaired).toBe(false);
    expect(result.repairAttempted).toBe(true);
    expect(result.repairKind).toBe("coverage");
    expect(result.validationErrorCount).toBe(1);
    expect(result.message).not.toBeNull();
  });

  it("keeps the first answer when the corrected one does not match the schema", async () => {
    const { fetch } = stubFetch([valid("gappy"), completion("sorry, here is prose")]);

    const result = await callForJson(request, schema, deps(fetch), check);

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "gappy", count: 1 });
    expect(result.repaired).toBe(false);
    expect(result.message).toMatch(/corrected answer did not match the schema/);
  });

  it("keeps the first answer when the corrected one was cut off, even if it parses", async () => {
    const { fetch } = stubFetch([valid("gappy"), truncated("fixed")]);

    const result = await callForJson(request, schema, deps(fetch), check);

    expect(result.data).toEqual({ name: "gappy", count: 1 });
    expect(result.repaired).toBe(false);
    expect(result.message).toMatch(/cut off/);
  });

  it("asks for no repair of an answer the provider cut off", async () => {
    const { fetch, calls } = stubFetch([truncated("gappy")]);

    const result = await callForJson(request, schema, deps(fetch), check);

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "gappy", count: 1 });
    expect(result.repairAttempted).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("asks for no repair when the policy forbids one", async () => {
    const { fetch, calls } = stubFetch([valid("gappy")]);

    const result = await callForJson(
      request,
      schema,
      { ...deps(fetch), policy: { repair: false } },
      check,
    );

    expect(result.data).toEqual({ name: "gappy", count: 1 });
    expect(result.repairAttempted).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("asks for no repair when the time left is less than the first answer took", async () => {
    let clock = 0;
    const { fetch, calls } = stubFetch([valid("gappy"), valid("fixed")]);
    const slowFetch: FetchLike = (url, init) => {
      clock += 30_000;
      return fetch(url, init);
    };

    const result = await callForJson(
      request,
      schema,
      {
        fetch: slowFetch,
        now: () => clock,
        sleep: () => Promise.resolve(),
        policy: { totalDeadlineMs: 50_000, requestTimeoutMs: 50_000 },
      },
      check,
    );

    expect(result.outcome).toBe("ok");
    expect(result.data).toEqual({ name: "gappy", count: 1 });
    expect(result.repairAttempted).toBe(false);
    expect(result.validationErrorCount).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it("repairs when the time left covers another answer of the same length", async () => {
    let clock = 0;
    const { fetch, calls } = stubFetch([valid("gappy"), valid("fixed")]);
    const slowFetch: FetchLike = (url, init) => {
      clock += 20_000;
      return fetch(url, init);
    };

    const result = await callForJson(
      request,
      schema,
      {
        fetch: slowFetch,
        now: () => clock,
        sleep: () => Promise.resolve(),
        policy: { totalDeadlineMs: 50_000, requestTimeoutMs: 50_000 },
      },
      check,
    );

    expect(result.repaired).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("does not chain with the schema repair: a first answer that fails the schema is repaired for that and not judged", async () => {
    const seen: string[] = [];
    const { fetch, calls } = stubFetch([completion("prose"), valid("gappy")]);

    const result = await callForJson(request, schema, deps(fetch), {
      semanticIssues: (data) => {
        seen.push(data.name);
        return ["Push A has no triceps."];
      },
    });

    expect(result.repairKind).toBe("schema");
    expect(result.repaired).toBe(true);
    expect(result.data).toEqual({ name: "gappy", count: 1 });
    expect(calls).toHaveLength(2);
    // The corrected answer is not sent back for a second repair, and the check
    // was never asked about the answer that did not parse.
    expect(seen).toEqual([]);
  });

  it("reads a check that throws as no complaint", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { fetch, calls } = stubFetch([valid("whole")]);

    const result = await callForJson(request, schema, deps(fetch), {
      semanticIssues: () => {
        throw new Error("check broke");
      },
    });

    quiet.mockRestore();
    expect(result.data).toEqual({ name: "whole", count: 1 });
    expect(result.repairAttempted).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("records a schema repair as a schema repair", async () => {
    const { fetch } = stubFetch([completion("prose"), valid("fixed")]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.repairKind).toBe("schema");
  });
});
