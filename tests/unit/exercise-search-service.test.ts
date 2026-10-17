import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  exerciseListParamsSchema,
  type ExerciseListParams,
} from "@/lib/exercises/list-params";

/** A viewer with no private exercises: only the shared catalog is visible. */
const VIEWER = "019e0000-0000-7000-8000-00000000c0de";

/**
 * The search service's decision logic, with every repository mocked.
 *
 * Two things are worth proving without a database. First, that the semantic
 * endpoint's capability check short-circuits before anything reaches for the
 * embedding host — ENABLE_EMBEDDINGS is false by default and pinned false for
 * e2e, so that is the common path, not the edge. Second, that the validated
 * params arrive at the repository byte-for-byte: this is the server half of
 * the guard against accidental client-side refiltering
 * (docs/FRONTEND_DATA_ARCHITECTURE.md §8, "table server-ops"). A filter that
 * parses correctly and is then quietly dropped between the handler and the
 * query produces a full unfiltered page, which looks like a working endpoint.
 */

vi.mock("@/server/repositories/exercises", () => ({
  listExercises: vi.fn(),
  findExercisesByIds: vi.fn(),
}));

vi.mock("@/server/repositories/taxonomy", () => ({
  countKnownSlugs: vi.fn(),
}));

vi.mock("@/server/repositories/embeddings", () => ({
  searchByEmbedding: vi.fn(),
}));

const BASE_ENV = {
  APP_URL: "https://cyclefit.example.com",
  AUTH_SECRET: "a".repeat(44),
  PASSKEY_RP_ID: "cyclefit.example.com",
  PASSKEY_RP_NAME: "CycleFit",
  PASSKEY_ORIGIN: "https://cyclefit.example.com",
  DATABASE_URL: "postgres://cyclefit:pw@postgres:5432/cyclefit",
  ENABLE_AI: "false",
} as const;

const originalEnv = process.env;

beforeEach(() => {
  vi.resetModules();
  // `resetModules` rebuilds the module graph but leaves the mock registry
  // intact, so call history would otherwise accumulate across cases.
  vi.clearAllMocks();
  // A bare object rather than a copy: host variables would change the subject.
  process.env = { NODE_ENV: "test", ...BASE_ENV } as NodeJS.ProcessEnv;
});

afterEach(() => {
  process.env = originalEnv;
  vi.unstubAllGlobals();
});

/**
 * `src/server/env.ts` validates at module evaluation, so the service has to be
 * imported after the environment is in place — hence the dynamic imports. The
 * repository mocks are re-instantiated by `resetModules`, so their handles are
 * fetched fresh alongside.
 */
async function loadService() {
  const service = await import("@/server/services/exercise-search");
  const exercises = await import("@/server/repositories/exercises");
  const taxonomy = await import("@/server/repositories/taxonomy");
  const embeddings = await import("@/server/repositories/embeddings");

  return {
    ...service,
    listExercises: vi.mocked(exercises.listExercises),
    findExercisesByIds: vi.mocked(exercises.findExercisesByIds),
    countKnownSlugs: vi.mocked(taxonomy.countKnownSlugs),
    searchByEmbedding: vi.mocked(embeddings.searchByEmbedding),
  };
}

function params(overrides: Partial<ExerciseListParams> = {}): ExerciseListParams {
  return { ...exerciseListParamsSchema.parse({}), ...overrides };
}

describe("searchExercises", () => {
  it("hands the validated params to the repository unchanged", async () => {
    const { searchExercises, listExercises, countKnownSlugs } = await loadService();

    countKnownSlugs.mockResolvedValue(1);
    listExercises.mockResolvedValue({
      rows: [],
      totalCount: 0,
      pageIndex: 2,
      pageSize: 50,
    });

    const requested = params({
      q: "front squat",
      modality: ["strength"],
      muscle: ["quadriceps"],
      difficulty: ["advanced"],
      pageIndex: 2,
      pageSize: 50,
      sortKey: "difficulty",
      sortDirection: "desc",
      active: "all",
    });

    await searchExercises(requested, VIEWER);

    expect(listExercises).toHaveBeenCalledTimes(1);
    // toEqual, not toMatchObject: an extra or missing key here is exactly the
    // kind of drift that silently drops a filter.
    expect(listExercises.mock.calls[0]?.[0]).toEqual(requested);
  });

  it("rejects an unknown taxonomy slug instead of returning an empty page", async () => {
    const { searchExercises, listExercises, countKnownSlugs } = await loadService();

    // One slug requested, none found.
    countKnownSlugs.mockResolvedValue(0);

    const result = await searchExercises(params({ muscle: ["not-a-muscle"] }), VIEWER);

    expect(result).toEqual({
      ok: false,
      reason: "unknown_filter",
      message: "Unknown muscle filter value.",
    });
    // An empty page would be indistinguishable from a real no-match result.
    expect(listExercises).not.toHaveBeenCalled();
  });

  it("rejects when only some of the requested slugs exist", async () => {
    const { searchExercises, listExercises, countKnownSlugs } = await loadService();

    countKnownSlugs.mockResolvedValue(1);

    const result = await searchExercises(
      params({ equipment: ["barbell", "not-real"] }),
      VIEWER,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("equipment");
    expect(listExercises).not.toHaveBeenCalled();
  });

  it("skips the slug check entirely when no taxonomy filter is set", async () => {
    const { searchExercises, listExercises, countKnownSlugs } = await loadService();

    listExercises.mockResolvedValue({
      rows: [],
      totalCount: 0,
      pageIndex: 0,
      pageSize: 25,
    });

    await searchExercises(params({ modality: ["strength"] }), VIEWER);

    expect(countKnownSlugs).not.toHaveBeenCalled();
    expect(listExercises).toHaveBeenCalledTimes(1);
  });
});

describe("semanticSearchExercises", () => {
  it("reports the capability as disabled without touching the network", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { semanticSearchExercises, searchByEmbedding } = await loadService();

    const result = await semanticSearchExercises({
      viewerId: VIEWER,
      query: "core",
      limit: 10,
    });

    expect(result).toEqual({
      ok: false,
      reason: "disabled",
      message: "Semantic search is not enabled on this deployment.",
    });
    // The whole point of the check: no embedding call, no vector query.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(searchByEmbedding).not.toHaveBeenCalled();
  });

  it("reports an upstream failure rather than throwing", async () => {
    process.env.ENABLE_EMBEDDINGS = "true";
    process.env.AI_EMBEDDING_BASE_URL = "http://embeddings.invalid/v1";
    process.env.AI_EMBEDDING_MODEL = "qwen3-embedding:8b";

    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED")),
    );

    const { semanticSearchExercises, searchByEmbedding } = await loadService();

    const result = await semanticSearchExercises({
      viewerId: VIEWER,
      query: "core",
      limit: 10,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("upstream");
      // The cause is kept for the operator...
      expect(result.detail).toContain("ECONNREFUSED");
      // ...but the client-facing message says nothing about it. The upstream
      // error names every base URL that was tried, one of which is a LAN
      // address, so passing it through would repeat the defect this repo
      // already fixed once for a raw driver message.
      expect(result.message).toBe("Semantic search is temporarily unavailable.");
      expect(result.message).not.toContain("ECONNREFUSED");
      expect(result.message).not.toContain("embeddings.invalid");
    }
    // A failed embedding must never reach the vector query with a bad vector.
    expect(searchByEmbedding).not.toHaveBeenCalled();
  });

  it("filters the vector query on the configured model and reapplies its ranking", async () => {
    process.env.ENABLE_EMBEDDINGS = "true";
    process.env.AI_EMBEDDING_BASE_URL = "http://embeddings.test/v1";
    process.env.AI_EMBEDDING_MODEL = "qwen3-embedding:8b";

    const vector = Array.from({ length: 4096 }, () => 0.01);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () =>
          Promise.resolve({
            data: [{ embedding: vector }],
            model: "qwen3-embedding:8b",
          }),
      }),
    );

    const { semanticSearchExercises, searchByEmbedding, findExercisesByIds } =
      await loadService();

    searchByEmbedding.mockResolvedValue([
      { exerciseId: "id-a", score: 0.91 },
      { exerciseId: "id-b", score: 0.72 },
    ]);
    // Deliberately returned in the opposite order to the ranking.
    findExercisesByIds.mockResolvedValue([
      { id: "id-a", name: "A" },
      { id: "id-b", name: "B" },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ] as any);

    const result = await semanticSearchExercises({
      viewerId: VIEWER,
      query: "core",
      limit: 5,
    });

    expect(searchByEmbedding).toHaveBeenCalledWith({
      embedding: vector,
      // This is also the identity the endpoint reported; a mismatch is rejected
      // before a vector can reach this query.
      model: "qwen3-embedding:8b",
      limit: 5,
      viewerId: VIEWER,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.model).toBe("qwen3-embedding:8b");
      expect(result.rows.map((row) => row.score)).toEqual([0.91, 0.72]);
    }
  });
});
