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
      model: "served-model",
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

afterEach(() => {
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
    expect(
      buildEmbeddingText({ name: "Plank", muscles: [], equipment: ["  "] }),
    ).toBe("Plank.");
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
    await expect(createEmbeddings(config, ["a"])).rejects.toThrow(
      /1024-dimension/,
    );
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

    await expect(createEmbeddings(config, ["a"])).rejects.toThrow(
      /OpenAI-compatible/,
    );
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
