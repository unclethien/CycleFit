import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  callForJson,
  redactKey,
  REQUEST_TIMEOUT_MS,
  TRANSPORT_RETRY_DELAYS_MS,
  type FetchLike,
  type StructuredRequest,
} from "@/server/ai/gateway/structured-output";

/**
 * The transport, one layer below anything that knows what a training plan is.
 *
 * Every case here is a way a real provider has been observed to answer badly:
 * streaming when told not to, returning prose where JSON was demanded, dying
 * mid-request, refusing the key. The pipeline's contract is that none of them
 * throw and each maps to exactly one outcome, because the whole fallback ladder
 * above it is written against those four values.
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
  it("returns the parsed object and asks for a non-streamed strict schema", async () => {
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
    // Both flags come from the live probe: without them the body arrives as an
    // event stream and the schema is advisory.
    expect(sent["stream"]).toBe(false);
    expect(sent["response_format"]).toMatchObject({
      type: "json_schema",
      json_schema: { name: "thing_v1", strict: true },
    });
  });

  it("reports a streamed body rather than trying to parse one", async () => {
    const sse = new Response('data: {"choices":[]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const { fetch } = stubFetch([sse]);

    const result = await callForJson(request, schema, deps(fetch));

    expect(result.outcome).toBe("failed_validation");
    expect(result.message).toMatch(/server-sent events/);
    // Nothing to repair: the provider did not answer in the protocol.
    expect(result.repairAttempted).toBe(false);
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
