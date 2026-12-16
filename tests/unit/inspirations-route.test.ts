import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as InspirationService from "@/server/services/inspirations";

import { apiError } from "@/server/http/request";
import {
  MUTATION_RATE_LIMIT,
  checkRateLimit,
  clientKey,
  resetRateLimits,
  ruleForKey,
} from "@/server/http/rate-limit";

import { countingStream, settle, streamedRequest } from "../fixtures/counting-stream";
import {
  MULTIPART_TYPE,
  filledChunks,
  formDataBody,
  multipartChunks,
  refusedFramingBodies,
  type PartSpec,
} from "../fixtures/multipart-body";

/**
 * The inbox endpoints' status codes.
 *
 * The service is stubbed and its schemas are the real ones, so what is under
 * test is the boundary: which refusal becomes which status, that an upload is
 * refused while it streams rather than after it was buffered, and that another
 * user's entry is a 404 rather than a 403. Uploads are real multipart bytes on
 * a stream that counts its pulls. What the service decides is proved against a real database in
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
  auth: vi.fn(),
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

vi.mock("@/server/auth/middleware", () => ({ requireApiUser: stubs.auth }));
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

const UPLOAD_URL = "https://cyclefit.test/api/inspirations/upload";
const MIB = 1024 * 1024;

/** A multipart upload on a counting stream, with the boundary's Content-Type. */
function uploadRequest(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  const counted = countingStream(chunks);
  const request = streamedRequest(
    counted.stream,
    { "content-type": MULTIPART_TYPE, ...headers },
    UPLOAD_URL,
  );
  return { request, state: counted.state };
}

function imagePart(bytes: number, type = "image/png"): PartSpec {
  return {
    name: "file",
    filename: "frame.png",
    contentType: type,
    body: filledChunks(bytes),
  };
}

function textPart(name: string, value: string): PartSpec {
  return { name, body: value };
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

beforeEach(() => {
  vi.resetAllMocks();
  stubs.auth.mockResolvedValue({ ok: true, user: { id: "user-id" } });
});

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
    expect(stubs.submit).toHaveBeenCalledWith("user-id", {
      url: "https://example.test/clip.mp4",
    });
  });

  it("passes a title typed for the link on, trimmed", async () => {
    stubs.submit.mockResolvedValue({ ok: true, inspiration: LIST_ITEM });

    const response = await submitRoute(
      jsonRequest("", { url: "https://example.test/clip.mp4", title: " Pull-apart " }),
    );

    expect(response.status).toBe(201);
    expect(stubs.submit).toHaveBeenCalledWith("user-id", {
      url: "https://example.test/clip.mp4",
      title: "Pull-apart",
    });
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
  it("stores the file a browser form sent and answers with the new card", async () => {
    stubs.upload.mockResolvedValue({ ok: true, inspiration: LIST_ITEM });
    const form = new FormData();
    form.set(
      "file",
      new File([new Uint8Array(1024).fill(9)], "frame.png", { type: "image/png" }),
    );
    form.set("inspirationId", ID);
    form.set("title", "Air squat");
    const { chunks, contentType } = await formDataBody(form);

    const { request } = uploadRequest(chunks, { "content-type": contentType });
    const response = await uploadRoute(request);

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ inspiration: LIST_ITEM });
    expect(stubs.upload).toHaveBeenCalledWith("user-id", {
      inspirationId: ID,
      bytes: new Uint8Array(1024).fill(9),
      mime: "image/png",
      title: "Air squat",
      notes: null,
    });
  });

  it("reads the fields whether they come before the file or after it", async () => {
    stubs.upload.mockResolvedValue({ ok: true, inspiration: LIST_ITEM });
    const fields = [textPart("title", " Air squat "), textPart("notes", "slow")];

    await uploadRoute(
      uploadRequest(multipartChunks([imagePart(10), ...fields])).request,
    );
    await uploadRoute(
      uploadRequest(multipartChunks([...fields, imagePart(10)])).request,
    );

    expect(stubs.upload).toHaveBeenCalledTimes(2);
    expect(stubs.upload.mock.calls[0]).toEqual(stubs.upload.mock.calls[1]);
    expect(stubs.upload.mock.calls[0]?.[1]).toMatchObject({
      title: "Air squat",
      notes: "slow",
    });
  });

  it("accepts an image of exactly its cap", async () => {
    stubs.upload.mockResolvedValue({ ok: true, inspiration: LIST_ITEM });

    const response = await uploadRoute(
      uploadRequest(multipartChunks([imagePart(12 * MIB)])).request,
    );

    expect(response.status).toBe(201);
    expect(stubs.upload.mock.calls[0]?.[1].bytes.byteLength).toBe(12 * MIB);
  });

  it("refuses an image one byte over its cap while it streams, under the video cap", async () => {
    const chunks = multipartChunks([imagePart(12 * MIB + 1)]);
    const { request, state } = uploadRequest(chunks);

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      reason: "too_large",
      error: { code: "payload_too_large" },
    });
    // Stopped partway, so the rest of the body is still on the connection.
    expect(response.headers.get("connection")).toBe("close");
    // The header chunk and 192 full 64 KiB chunks fit; the one-byte chunk
    // after them is the crossing one, and the close delimiter is never pulled.
    expect(state.pulls).toBe(chunks.length - 1);
    expect(state.cancelled).toBe(true);
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("refuses a declared oversize without reading it and keeps the connection", async () => {
    const { request, state } = uploadRequest(multipartChunks([imagePart(10)]), {
      "content-length": String(61 * MIB),
    });

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ reason: "too_large" });
    expect(response.headers.get("connection")).toBeNull();
    expect(state.pulls).toBe(0);
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("refuses a type the store has no extension for before reading its bytes", async () => {
    const { request, state } = uploadRequest(
      multipartChunks([imagePart(4 * MIB, "application/pdf")]),
    );

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: "unsupported_type" });
    // The part's headers, completed by its first body chunk; none of it kept.
    expect(state.pulls).toBe(2);
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("refuses a part it does not know, and a second file", async () => {
    const unknown = await uploadRoute(
      uploadRequest(multipartChunks([imagePart(10), textPart("extra", "x")])).request,
    );
    const twice = await uploadRoute(
      uploadRequest(multipartChunks([imagePart(10), imagePart(10)])).request,
    );

    expect(unknown.status).toBe(400);
    expect(twice.status).toBe(400);
    expect(await twice.json()).toMatchObject({ error: { code: "bad_request" } });
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("refuses notes past their byte cap before reading the rest of them", async () => {
    const notes: PartSpec = { name: "notes", body: filledChunks(4 * MIB, 1024) };
    const { request, state } = uploadRequest(multipartChunks([notes, imagePart(10)]));

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "bad_request" } });
    expect(response.headers.get("connection")).toBe("close");
    // The header chunk, then nine 1 KiB chunks: the ninth crosses 8 KiB.
    expect(state.pulls).toBe(10);
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("still holds notes inside the byte cap to the character limit", async () => {
    const response = await uploadRoute(
      uploadRequest(
        multipartChunks([textPart("notes", "n".repeat(2001)), imagePart(10)]),
      ).request,
    );

    expect(response.status).toBe(400);
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("reports an entry that is not this user's as missing", async () => {
    stubs.upload.mockResolvedValue({ ok: false, reason: "not_found" });

    const response = await uploadRoute(
      uploadRequest(multipartChunks([textPart("inspirationId", ID), imagePart(10)]))
        .request,
    );

    expect(response.status).toBe(404);
  });

  it("refuses a request that carries no file", async () => {
    const empty = await uploadRoute(new Request(UPLOAD_URL, { method: "POST" }));
    const fieldsOnly = await uploadRoute(
      uploadRequest(multipartChunks([textPart("title", "x")])).request,
    );

    expect(empty.status).toBe(400);
    expect(fieldsOnly.status).toBe(400);
    expect(await fieldsOnly.json()).toMatchObject({
      error: { message: "The upload is missing its file." },
    });
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("refuses an upload whose client went away and stores nothing", async () => {
    const counted = countingStream(multipartChunks([imagePart(MIB)]), { failAt: 3 });
    const request = streamedRequest(
      counted.stream,
      { "content-type": MULTIPART_TYPE },
      UPLOAD_URL,
    );

    const response = await uploadRoute(request);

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

  it("analyses one entry per call, the unit the analysis quota charges", async () => {
    stubs.drain.mockResolvedValue({ processed: [] });

    await drainRoute(jsonRequest("/drain"));

    expect(stubs.drain).toHaveBeenCalledWith("user-id", { limit: 1 });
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

describe("the upload endpoint before and around the parser", () => {
  it("refuses a caller who is not signed in before reading a byte", async () => {
    stubs.auth.mockResolvedValue({
      ok: false,
      response: apiError("unauthorized", "Sign in required."),
    });
    const { request, state } = uploadRequest(multipartChunks([imagePart(64 * MIB)]));

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(401);
    expect(state.pulls).toBe(0);
    expect(stubs.upload).not.toHaveBeenCalled();
  });

  it("refuses a caller over the rate limit before asking who they are", async () => {
    const { request, state } = uploadRequest(multipartChunks([imagePart(64 * MIB)]));
    const key = clientKey(request, "inspiration-upload", 0, false);
    // A caller with no usable address shares a wider bucket; spend that one.
    const rule = ruleForKey(key, MUTATION_RATE_LIMIT);
    for (let spent = 0; spent < rule.limit; spent += 1) {
      checkRateLimit(key, rule);
    }

    try {
      const response = await uploadRoute(request);
      await settle();

      expect(response.status).toBe(429);
      expect(state.pulls).toBe(0);
      expect(stubs.auth).not.toHaveBeenCalled();
      expect(stubs.upload).not.toHaveBeenCalled();
    } finally {
      resetRateLimits();
    }
  });

  it.each(Object.entries(refusedFramingBodies(imagePart(10))))(
    "answers %s with a 400 and never stores it",
    async (_label, chunks) => {
      const { request } = uploadRequest(chunks);

      const response = await uploadRoute(request);

      expect(response.status).toBe(400);
      expect(stubs.upload).not.toHaveBeenCalled();
    },
    // Settling at all is under test: a hung parser shows as this timeout.
    2000,
  );
});
