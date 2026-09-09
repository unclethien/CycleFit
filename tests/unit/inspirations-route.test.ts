import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as InspirationService from "@/server/services/inspirations";

/**
 * The inbox endpoints' status codes.
 *
 * The service is stubbed and its schemas are the real ones, so what is under
 * test is the boundary: which refusal becomes which status, that the size check
 * happens before a byte is read, and that another user's entry is a 404 rather
 * than a 403. What the service decides is proved against a real database in
 * `tests/integration/inspirations.test.ts`.
 */

const stubs = vi.hoisted(() => ({
  list: vi.fn(),
  submit: vi.fn(),
  upload: vi.fn(),
  drain: vi.fn(),
  detail: vi.fn(),
  remove: vi.fn(),
  name: vi.fn(),
  decide: vi.fn(),
}));

vi.mock("@/server/services/inspirations", async (importOriginal) => ({
  ...(await importOriginal<typeof InspirationService>()),
  getInspirationList: stubs.list,
  submitInspirationUrl: stubs.submit,
  uploadInspirationMedia: stubs.upload,
  drainInspirations: stubs.drain,
  getInspirationDetail: stubs.detail,
  deleteInspiration: stubs.remove,
  nameCandidate: stubs.name,
  decideCandidate: stubs.decide,
}));

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: async () => ({ ok: true, user: { id: "user-id" } }),
}));
vi.mock("@/server/env", () => ({
  env: { TRUSTED_PROXY_HOPS: 0, MEDIA_STORAGE_PATH: "/tmp/cyclefit-media" },
}));
// The real service reaches the database; the pool would be built at import.
vi.mock("@/server/db/client", () => ({ db: {} }));

const { GET: listRoute, POST: submitRoute } =
  await import("@/app/api/inspirations/route");
const { POST: uploadRoute } = await import("@/app/api/inspirations/upload/route");
const { POST: drainRoute } = await import("@/app/api/inspirations/drain/route");
const { GET: detailRoute, DELETE: deleteRoute } =
  await import("@/app/api/inspirations/[id]/route");
const { POST: nameRoute } =
  await import("@/app/api/inspirations/[id]/candidates/route");
const { POST: decisionRoute } =
  await import("@/app/api/inspirations/candidates/[candidateId]/decision/route");

const ID = "0192f2f0-0000-7000-8000-00000000000a";
const CANDIDATE_ID = "0192f2f0-0000-7000-8000-00000000000b";
const EXERCISE_ID = "0192f2f0-0000-7000-8000-00000000000c";

const LIST_ITEM = {
  id: ID,
  status: "pending",
  title: "Air squat",
  sourceUrl: null,
  resolver: "upload",
  needsUpload: false,
  failureReason: null,
  createdAt: "2026-09-08T10:00:00.000Z",
  media: null,
  candidates: { total: 0, pendingReview: 0 },
};

const DETAIL = { ...LIST_ITEM, notes: null, candidates: [] };

function jsonRequest(path: string, body?: unknown): Request {
  return new Request(`https://cyclefit.test/api/inspirations${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/**
 * A part whose size is declared, not allocated: the point of the check is that
 * a 61 MB upload is refused from its metadata, and a test that really held
 * 61 MB would prove the opposite of what it asserts.
 */
class DeclaredPart extends Blob {
  readonly read = vi.fn(() => Promise.resolve(new ArrayBuffer(8)));

  constructor(
    type: string,
    private readonly declaredSize: number,
  ) {
    super([], { type });
  }

  override get size(): number {
    return this.declaredSize;
  }

  override arrayBuffer(): Promise<ArrayBuffer> {
    return this.read();
  }
}

/** The upload route reads only `formData()` and the headers. */
function uploadRequest(part: DeclaredPart, fields: Record<string, string> = {}) {
  const form = new Map<string, unknown>([["file", part], ...Object.entries(fields)]);

  return {
    headers: new Headers(),
    url: "https://cyclefit.test/api/inspirations/upload",
    formData: () => Promise.resolve({ get: (key: string) => form.get(key) ?? null }),
  } as unknown as Request;
}

function entryRequest(method = "GET"): Request {
  return new Request(`https://cyclefit.test/api/inspirations/${ID}`, { method });
}

function entryParams() {
  return { params: Promise.resolve({ id: ID }) };
}

function candidateParams() {
  return { params: Promise.resolve({ candidateId: CANDIDATE_ID }) };
}

beforeEach(() => vi.resetAllMocks());

describe("the inbox list and submit endpoints", () => {
  it("answers the inbox as a list", async () => {
    stubs.list.mockResolvedValue([LIST_ITEM]);

    const response = await listRoute();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ inspirations: [LIST_ITEM] });
  });

  it("stores a submitted link and answers with the new card", async () => {
    stubs.submit.mockResolvedValue({ ok: true, inspiration: LIST_ITEM });

    const response = await submitRoute(
      jsonRequest("", { url: "https://example.test/clip.mp4" }),
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ inspiration: LIST_ITEM });
    expect(stubs.submit).toHaveBeenCalledWith(
      "user-id",
      "https://example.test/clip.mp4",
    );
  });

  it("names the refused host so the screen can say why nothing was fetched", async () => {
    stubs.submit.mockResolvedValue({ ok: false, reason: "private_host" });

    const response = await submitRoute(
      jsonRequest("", { url: "http://10.0.0.1/a.mp4" }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      reason: "private_host",
      error: { code: "bad_request" },
    });
  });

  it("refuses a body that is not a link without touching the service", async () => {
    const response = await submitRoute(jsonRequest("", { link: "no" }));

    expect(response.status).toBe(400);
    expect(stubs.submit).not.toHaveBeenCalled();
  });
});

describe("the upload endpoint", () => {
  it("stores the file and answers with the new card", async () => {
    stubs.upload.mockResolvedValue({ ok: true, inspiration: LIST_ITEM });
    const part = new DeclaredPart("image/png", 1024);

    const response = await uploadRoute(
      uploadRequest(part, { title: "Air squat", inspirationId: ID }),
    );

    expect(response.status).toBe(201);
    expect(part.read).toHaveBeenCalled();
    expect(stubs.upload).toHaveBeenCalledWith(
      "user-id",
      expect.objectContaining({
        inspirationId: ID,
        mime: "image/png",
        title: "Air squat",
        notes: null,
      }),
    );
  });

  it("refuses a file over the cap without reading it", async () => {
    const part = new DeclaredPart("video/mp4", 61 * 1024 * 1024);

    const response = await uploadRoute(uploadRequest(part));

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ reason: "too_large" });
    expect(part.read).not.toHaveBeenCalled();
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("refuses a type the store has no extension for", async () => {
    const response = await uploadRoute(
      uploadRequest(new DeclaredPart("application/pdf", 10)),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: "unsupported_type" });
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("reports an entry that is not this user's as missing", async () => {
    stubs.upload.mockResolvedValue({ ok: false, reason: "not_found" });

    const response = await uploadRoute(
      uploadRequest(new DeclaredPart("image/png", 10), { inspirationId: ID }),
    );

    expect(response.status).toBe(404);
  });

  it("refuses a request that carries no file", async () => {
    const response = await uploadRoute(
      new Request("https://cyclefit.test/api/inspirations/upload", { method: "POST" }),
    );

    expect(response.status).toBe(400);
    expect(stubs.upload).not.toHaveBeenCalled();
  });
});

describe("the drain endpoint", () => {
  it("answers the ids it processed", async () => {
    stubs.drain.mockResolvedValue({ processed: [ID] });

    const response = await drainRoute(jsonRequest("/drain"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ processed: [ID] });
  });
});

describe("the entry endpoints", () => {
  it("answers one entry with its candidates", async () => {
    stubs.detail.mockResolvedValue(DETAIL);

    const response = await detailRoute(entryRequest(), entryParams());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ inspiration: DETAIL });
  });

  it("answers 404 for an entry that is not this user's", async () => {
    stubs.detail.mockResolvedValue(null);

    const response = await detailRoute(entryRequest(), entryParams());

    expect(response.status).toBe(404);
  });

  it("answers no content once the entry and its file are gone", async () => {
    stubs.remove.mockResolvedValue({ ok: true });

    const response = await deleteRoute(entryRequest("DELETE"), entryParams());

    expect(response.status).toBe(204);
    expect(stubs.remove).toHaveBeenCalledWith("user-id", ID);
  });

  it("answers 404 when there was nothing to delete", async () => {
    stubs.remove.mockResolvedValue({ ok: false, reason: "not_found" });

    const response = await deleteRoute(entryRequest("DELETE"), entryParams());

    expect(response.status).toBe(404);
  });
});

describe("the candidate endpoints", () => {
  it("stores the name the user typed", async () => {
    stubs.name.mockResolvedValue({ ok: true, inspiration: DETAIL });

    const response = await nameRoute(
      jsonRequest(`/${ID}/candidates`, { name: "Air squat" }),
      entryParams(),
    );

    expect(response.status).toBe(201);
    expect(stubs.name).toHaveBeenCalledWith("user-id", ID, { name: "Air squat" });
  });

  it("refuses a blank name", async () => {
    const response = await nameRoute(
      jsonRequest(`/${ID}/candidates`, { name: "  " }),
      entryParams(),
    );

    expect(response.status).toBe(400);
    expect(stubs.name).not.toHaveBeenCalled();
  });

  it("reports a full entry as a conflict", async () => {
    stubs.name.mockResolvedValue({ ok: false, reason: "too_many_candidates" });

    const response = await nameRoute(
      jsonRequest(`/${ID}/candidates`, { name: "Air squat" }),
      entryParams(),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "too_many_candidates" });
  });

  it("links a candidate to an existing exercise", async () => {
    stubs.decide.mockResolvedValue({
      ok: true,
      inspiration: DETAIL,
      exerciseId: EXERCISE_ID,
    });

    const response = await decisionRoute(
      jsonRequest(`/candidates/${CANDIDATE_ID}/decision`, {
        outcome: "link",
        exerciseId: EXERCISE_ID,
      }),
      candidateParams(),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ exerciseId: EXERCISE_ID });
  });

  it("answers a name the library already holds with a conflict", async () => {
    stubs.decide.mockResolvedValue({ ok: false, reason: "slug_taken" });

    const response = await decisionRoute(
      jsonRequest(`/candidates/${CANDIDATE_ID}/decision`, {
        outcome: "create_new",
        modality: "bodyweight",
        movementPatternSlug: "squat",
        muscleSlugs: ["quadriceps"],
        equipmentSlugs: [],
      }),
      candidateParams(),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "slug_taken" });
  });

  it("answers a candidate somebody already decided with a conflict", async () => {
    stubs.decide.mockResolvedValue({ ok: false, reason: "already_decided" });

    const response = await decisionRoute(
      jsonRequest(`/candidates/${CANDIDATE_ID}/decision`, { outcome: "reject" }),
      candidateParams(),
    );

    expect(response.status).toBe(409);
  });

  it("refuses a create that names no movement pattern", async () => {
    const response = await decisionRoute(
      jsonRequest(`/candidates/${CANDIDATE_ID}/decision`, {
        outcome: "create_new",
        modality: "bodyweight",
        muscleSlugs: ["quadriceps"],
        equipmentSlugs: [],
      }),
      candidateParams(),
    );

    // Without a pattern the exercise could never be planned, so the boundary
    // refuses it rather than creating one the planner cannot offer.
    expect(response.status).toBe(400);
    expect(stubs.decide).not.toHaveBeenCalled();
  });

  it("refuses an outcome nothing offered", async () => {
    const response = await decisionRoute(
      jsonRequest(`/candidates/${CANDIDATE_ID}/decision`, { outcome: "approve" }),
      candidateParams(),
    );

    expect(response.status).toBe(400);
    expect(stubs.decide).not.toHaveBeenCalled();
  });

  it("does not dress an unexpected failure as a refusal", async () => {
    const failure = new Error("the service threw");
    stubs.decide.mockRejectedValue(failure);

    await expect(
      decisionRoute(
        jsonRequest(`/candidates/${CANDIDATE_ID}/decision`, { outcome: "reject" }),
        candidateParams(),
      ),
    ).rejects.toBe(failure);
  });
});
