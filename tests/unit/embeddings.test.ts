import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildEmbeddingText,
  createEmbeddings,
  EmbeddingConfigError,
  embeddingContentHash,
  EmbeddingRequestError,
  resolveEmbeddingConfig,
  type EmbeddingConfig,
} from "@/server/ai/embeddings";
import { EMBEDDING_DIMENSIONS } from "@/server/db/schema/exercises";

/**
 * The embedding client (docs/DECISIONS/0007).
 *
 * `fetch` is stubbed rather than hitting a real endpoint: the behaviour worth
 * pinning down is what happens when a request goes wrong — a dead primary, a
 * short batch, the wrong vector width — and those are awkward to provoke against
 * a working server and slow to run against a real model.
 */

const config: EmbeddingConfig = {
  baseUrl: "http://primary.invalid/v1",
  fallbackBaseUrl: "http://fallback.invalid/v1",
  model: "test-embedding",
};

function vector(seed: number, length = EMBEDDING_DIMENSIONS): number[] {
  return Array.from({ length }, (_, index) => (seed + index) % 7);
}

function okResponse(count: number, length = EMBEDDING_DIMENSIONS): Response {
  return new Response(
    JSON.stringify({
      data: Array.from({ length: count }, (_, index) => ({
        embedding: vector(index, length),
        index,
      })),
      model: config.model,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function indexedResponse(
  rows: readonly { seed: number; index?: number }[],
  model: string | undefined = config.model,
): Response {
  return new Response(
    JSON.stringify({
      data: rows.map((row) => ({
        embedding: vector(row.seed),
        ...(row.index === undefined ? {} : { index: row.index }),
      })),
      ...(model === undefined ? {} : { model }),
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function pendingUntilAborted<T = Response>(
  signal: AbortSignal | null | undefined,
): Promise<T> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener(
      "abort",
      () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")),
      { once: true },
    );
  });
}

function responseWithPendingJson(
  signal: AbortSignal | null | undefined,
  onJsonStarted: () => void,
): Response {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: () => {
      onJsonStarted();
      return pendingUntilAborted<unknown>(signal);
    },
  } as Response;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("resolveEmbeddingConfig", () => {
  it("accepts a minimal configuration and strips trailing slashes", () => {
    const resolved = resolveEmbeddingConfig({
      AI_EMBEDDING_BASE_URL: "http://host.invalid/v1/",
      AI_EMBEDDING_MODEL: "m",
    });

    // A trailing slash would produce `//embeddings` on some servers.
    expect(resolved.baseUrl).toBe("http://host.invalid/v1");
    expect(resolved.fallbackBaseUrl).toBeUndefined();
    expect(resolved.apiKey).toBeUndefined();
    expect(resolved.timeoutMs).toBe(30_000);
  });

  it("validates the CLI embedding timeout with the same bounds as app env", () => {
    expect(
      resolveEmbeddingConfig({
        AI_EMBEDDING_BASE_URL: "http://host.invalid/v1",
        AI_EMBEDDING_MODEL: "m",
        AI_EMBEDDING_TIMEOUT_MS: "4500",
      }).timeoutMs,
    ).toBe(4_500);

    for (const timeout of ["99", "300001", "100.5", "soon"]) {
      expect(() =>
        resolveEmbeddingConfig({
          AI_EMBEDDING_BASE_URL: "http://host.invalid/v1",
          AI_EMBEDDING_MODEL: "m",
          AI_EMBEDDING_TIMEOUT_MS: timeout,
        }),
      ).toThrow(EmbeddingConfigError);
    }
  });

  it("rejects a missing endpoint or model without echoing values", () => {
    expect(() => resolveEmbeddingConfig({ AI_EMBEDDING_MODEL: "m" })).toThrow(
      EmbeddingConfigError,
    );

    try {
      resolveEmbeddingConfig({
        AI_EMBEDDING_BASE_URL: "http://host.invalid/v1",
        AI_EMBEDDING_API_KEY: "super-secret-value",
      });
      expect.unreachable("expected a config error");
    } catch (error) {
      expect(error).toBeInstanceOf(EmbeddingConfigError);
      // One of these variables is a secret; the message must not repeat any.
      expect((error as Error).message).not.toContain("super-secret-value");
    }
  });
});

describe("buildEmbeddingText", () => {
  it("includes every populated facet in a fixed order", () => {
    expect(
      buildEmbeddingText({
        name: "  Barbell Back Squat  ",
        muscles: ["Quadriceps", " Glutes "],
        equipment: ["Barbell"],
        movementPatterns: ["Squat"],
        description: "A knee-dominant pattern.",
      }),
    ).toBe(
      "Barbell Back Squat. Muscles: Quadriceps, Glutes. Equipment: Barbell. " +
        "Movement pattern: Squat. A knee-dominant pattern..",
    );
  });

  it("omits facets that are empty rather than emitting empty labels", () => {
    expect(buildEmbeddingText({ name: "Plank", muscles: [], equipment: ["  "] })).toBe(
      "Plank.",
    );
  });

  it("is stable, because the content hash is taken over it", () => {
    const exercise = { name: "Row", muscles: ["Back"] };

    // Reordering this template would silently invalidate every stored vector.
    expect(buildEmbeddingText(exercise)).toBe(buildEmbeddingText(exercise));
  });
});

describe("embeddingContentHash", () => {
  it("changes when the text changes and when the model changes", () => {
    const a = embeddingContentHash("text", "model-a");

    expect(embeddingContentHash("text", "model-a")).toBe(a);
    expect(embeddingContentHash("other", "model-a")).not.toBe(a);
    // Vectors are never compared across models, so the model is part of identity.
    expect(embeddingContentHash("text", "model-b")).not.toBe(a);
  });
});

describe("createEmbeddings", () => {
  it("returns early for an empty batch without touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await createEmbeddings(config, []);

    expect(result.embeddings).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the model and texts to the primary and reports who served it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(2));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createEmbeddings(config, ["a", "b"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://primary.invalid/v1/embeddings");
    expect(JSON.parse(String(init.body))).toEqual({
      model: "test-embedding",
      input: ["a", "b"],
    });
    expect(result.servedBy).toBe("http://primary.invalid/v1");
    expect(result.embeddings).toHaveLength(2);
  });

  it("reorders an exact indexed permutation into input order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        indexedResponse([
          { seed: 22, index: 1 },
          { seed: 11, index: 0 },
        ]),
      ),
    );

    const result = await createEmbeddings(config, ["first", "second"]);

    expect(result.embeddings).toEqual([vector(11), vector(22)]);
  });

  it("accepts an entirely unindexed response in provider response order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(indexedResponse([{ seed: 22 }, { seed: 11 }])),
    );

    const result = await createEmbeddings(config, ["first", "second"]);

    expect(result.embeddings).toEqual([vector(22), vector(11)]);
  });

  it.each([
    ["mixed indexed and unindexed rows", [{ seed: 1, index: 0 }, { seed: 2 }]],
    [
      "duplicate indexes",
      [
        { seed: 1, index: 0 },
        { seed: 2, index: 0 },
      ],
    ],
    [
      "an index above the input range",
      [
        { seed: 1, index: 0 },
        { seed: 2, index: 2 },
      ],
    ],
    [
      "a negative index",
      [
        { seed: 1, index: -1 },
        { seed: 2, index: 1 },
      ],
    ],
    [
      "a noninteger index",
      [
        { seed: 1, index: 0 },
        { seed: 2, index: 1.5 },
      ],
    ],
  ] as const)("rejects %s", async (_label, rows) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(indexedResponse(rows)));

    await expect(createEmbeddings(config, ["first", "second"])).rejects.toThrow(
      EmbeddingRequestError,
    );
  });

  it("rejects a nonempty provider model that differs from configuration", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(indexedResponse([{ seed: 1, index: 0 }], "other-model")),
    );

    await expect(createEmbeddings(config, ["a"])).rejects.toThrow(/model/i);
  });

  it.each([
    ["empty", ""],
    ["omitted", undefined],
  ] as const)("accepts an %s provider model identity", async (_label, model) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(indexedResponse([{ seed: 1, index: 0 }], model)),
    );

    await expect(createEmbeddings(config, ["a"])).resolves.toMatchObject({
      embeddings: [vector(1)],
    });
  });

  it("omits the Authorization header when no key is configured", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    await createEmbeddings(config, ["a"]);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty("Authorization");
  });

  it("sends a bearer token when a key is configured", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    await createEmbeddings({ ...config, apiKey: "k" }, ["a"]);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({ Authorization: "Bearer k" });
  });

  it("falls back to the second endpoint when the primary is unreachable", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createEmbeddings(config, ["a"]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.servedBy).toBe("http://fallback.invalid/v1");
  });

  it("falls back on an HTTP error, not only a transport failure", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("upstream is down", { status: 502 }))
      .mockResolvedValueOnce(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    // The observed failure mode for the public host was a 502 from its proxy.
    const result = await createEmbeddings(config, ["a"]);

    expect(result.servedBy).toBe("http://fallback.invalid/v1");
  });

  it("bounds each endpoint so a stalled primary can fall back", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockImplementationOnce((_url: string, init: RequestInit) =>
        pendingUntilAborted(init.signal),
      )
      .mockResolvedValueOnce(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    const request = createEmbeddings(config, ["a"]);
    const deadline = new Promise<{ servedBy: string }>((resolve) => {
      setTimeout(() => resolve({ servedBy: "timeout-was-never-armed" }), 300_000);
    });

    await vi.advanceTimersByTimeAsync(300_000);

    await expect(Promise.race([request, deadline])).resolves.toMatchObject({
      servedBy: config.fallbackBaseUrl,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps timeout and caller cancellation active while response JSON is pending", async () => {
    vi.useFakeTimers();
    let startTimedBody!: () => void;
    let startCallerBody!: () => void;
    const timedBodyStarted = new Promise<void>((resolve) => {
      startTimedBody = resolve;
    });
    const callerBodyStarted = new Promise<void>((resolve) => {
      startCallerBody = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockImplementationOnce((_url: string, init: RequestInit) =>
        Promise.resolve(responseWithPendingJson(init.signal, startTimedBody)),
      )
      .mockResolvedValueOnce(okResponse(1))
      .mockImplementationOnce((_url: string, init: RequestInit) =>
        Promise.resolve(responseWithPendingJson(init.signal, startCallerBody)),
      )
      .mockResolvedValueOnce(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    const timedRequest = createEmbeddings({ ...config, timeoutMs: 100 }, ["a"]);
    await timedBodyStarted;
    const timedDeadline = new Promise<{ servedBy: string }>((resolve) => {
      setTimeout(() => resolve({ servedBy: "body-timeout-was-cleared" }), 1_000);
    });
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(Promise.race([timedRequest, timedDeadline])).resolves.toMatchObject({
      servedBy: config.fallbackBaseUrl,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const controller = new AbortController();
    const callerRequest = createEmbeddings({ ...config, timeoutMs: 100 }, ["a"], {
      signal: controller.signal,
    });
    await callerBodyStarted;
    const callerOutcome = callerRequest.then(
      () => ({ status: "resolved" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const callerDeadline = new Promise<{ status: "hung" }>((resolve) => {
      setTimeout(() => resolve({ status: "hung" }), 1_000);
    });
    controller.abort(new DOMException("Caller stopped body parsing", "AbortError"));
    await vi.advanceTimersByTimeAsync(1_000);

    const outcome = await Promise.race([callerOutcome, callerDeadline]);
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.error).toBeInstanceOf(DOMException);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not try the fallback after the caller aborts", async () => {
    const controller = new AbortController();
    const fetchMock = vi
      .fn()
      .mockImplementationOnce((_url: string, init: RequestInit) =>
        pendingUntilAborted(init.signal),
      )
      .mockResolvedValueOnce(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    const request = createEmbeddings(config, ["a"], { signal: controller.signal });
    controller.abort(new DOMException("Caller stopped the request", "AbortError"));

    await expect(request).rejects.toThrow(/abort|stopped/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports every endpoint it tried when all of them fail", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(createEmbeddings(config, ["a"])).rejects.toThrow(
      /primary\.invalid[\s\S]*fallback\.invalid/,
    );
  });

  it("does not retry a wrong vector width on the fallback", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(1, 1024));
    vi.stubGlobal("fetch", fetchMock);

    // The column width is fixed, so the fallback would return the same wrong
    // answer — this is a misconfiguration, not a transport problem.
    await expect(createEmbeddings(config, ["a"])).rejects.toThrow(/1024-dimension/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a response with fewer vectors than texts", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    // Silently dropping the tail would misalign vectors against exercises.
    await expect(createEmbeddings(config, ["a", "b"])).rejects.toThrow(
      EmbeddingRequestError,
    );
  });

  it("rejects a body that is not an embeddings response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ oops: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(createEmbeddings(config, ["a"])).rejects.toThrow(/OpenAI-compatible/);
  });

  it("treats malformed JSON as a response contract failure without fallback", async () => {
    const malformed = {
      ok: true,
      status: 200,
      statusText: "OK",
      json: vi.fn().mockRejectedValue(new SyntaxError("Unexpected token")),
    } as unknown as Response;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(malformed)
      .mockResolvedValueOnce(okResponse(1));
    vi.stubGlobal("fetch", fetchMock);

    await expect(createEmbeddings(config, ["a"])).rejects.toBeInstanceOf(
      EmbeddingRequestError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("works with no fallback configured", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);

    // `exactOptionalPropertyTypes` makes this a present-but-undefined key, which
    // is exactly what resolveEmbeddingConfig produces when no fallback is set.
    const single: EmbeddingConfig = {
      baseUrl: config.baseUrl,
      fallbackBaseUrl: undefined,
      model: "m",
    };

    await expect(createEmbeddings(single, ["a"])).rejects.toThrow(
      EmbeddingRequestError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
