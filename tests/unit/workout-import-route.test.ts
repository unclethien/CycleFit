import { beforeEach, describe, expect, it, vi } from "vitest";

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
 * The importer's endpoints, at their boundary.
 *
 * The service is stubbed and the wire schemas are the real ones, so what is
 * under test is exactly what the routes decide: which refusal becomes which
 * status, that an oversized upload is refused while it streams rather than
 * after it was buffered, that a stated unit overrides the profile's, and that
 * another user's run is a 404 rather than a 403. Uploads are real multipart
 * bytes on a stream that counts its pulls. What the service itself
 * decides is proved against a real database in
 * `tests/integration/workout-import.test.ts`.
 */

const stubs = vi.hoisted(() => ({
  start: vi.fn(),
  list: vi.fn(),
  read: vi.fn(),
  resolve: vi.fn(),
  resolveWeight: vi.fn(),
  remove: vi.fn(),
  settings: vi.fn(),
  auth: vi.fn(),
}));

vi.mock("@/server/services/workout-import", () => ({
  startWorkoutImport: stubs.start,
  listWorkoutImports: stubs.list,
  readWorkoutImport: stubs.read,
  resolveMapping: stubs.resolve,
  resolveAssistedWeight: stubs.resolveWeight,
  deleteWorkoutImport: stubs.remove,
}));

vi.mock("@/server/repositories/profile", () => ({
  findProfileSnapshotSettings: stubs.settings,
}));

vi.mock("@/server/auth/middleware", () => ({ requireApiUser: stubs.auth }));
vi.mock("@/server/env", () => ({
  env: { TRUSTED_PROXY_HOPS: 0, DEFAULT_TIMEZONE: "America/Chicago" },
}));
// The real repositories reach the database; the pool would be built at import.
vi.mock("@/server/db/client", () => ({ db: {} }));

const { GET: listRoute, POST: uploadRoute } =
  await import("@/app/api/imports/workouts/route");
const { GET: runRoute, DELETE: deleteRoute } =
  await import("@/app/api/imports/[runId]/route");
const { POST: mappingRoute } = await import("@/app/api/imports/[runId]/mappings/route");
const { POST: assistedWeightRoute } =
  await import("@/app/api/imports/[runId]/assisted-weight/route");

const RUN_ID = "0192f2f0-0000-7000-8000-00000000000a";
const EXERCISE_ID = "0192f2f0-0000-7000-8000-00000000000b";
const FIVE_MB = 5 * 1024 * 1024;

const RUN = {
  id: RUN_ID,
  fileName: "strong.csv",
  status: "completed",
  startedAt: "2026-09-08T10:00:00.000Z",
  counts: { rowsSeen: 3, imported: 2, pending: 1, skipped: 0, failed: 0 },
  pendingNames: [],
  pendingAssisted: [],
  problems: [],
  sessions: [],
};

const UPLOAD_URL = "https://cyclefit.test/api/imports/workouts";
const CSV = "Date,Workout Name\n";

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

function csvPart(
  body: PartSpec["body"] = CSV,
  contentType: string | undefined = "text/csv",
  filename = "strong.csv",
): PartSpec {
  return {
    name: "file",
    filename,
    body,
    ...(contentType === undefined ? {} : { contentType }),
  };
}

function upload(parts: PartSpec[]): Request {
  return uploadRequest(multipartChunks(parts)).request;
}

function runRequest(method = "GET"): Request {
  return new Request(`https://cyclefit.test/api/imports/${RUN_ID}`, { method });
}

function deleteRequest(body?: unknown): Request {
  return new Request(`https://cyclefit.test/api/imports/${RUN_ID}`, {
    method: "DELETE",
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
}

function runParams() {
  return { params: Promise.resolve({ runId: RUN_ID }) };
}

function mappingRequest(body: unknown): Request {
  return new Request(`https://cyclefit.test/api/imports/${RUN_ID}/mappings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function assistedWeightRequest(body: unknown): Request {
  return new Request(`https://cyclefit.test/api/imports/${RUN_ID}/assisted-weight`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  stubs.auth.mockResolvedValue({ ok: true, user: { id: "user-id" } });
  stubs.settings.mockResolvedValue({ unitSystem: "imperial", timezone: "UTC" });
});

describe("POST /api/imports/workouts", () => {
  it("answers the new run a browser form started with a 201", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);
    const form = new FormData();
    form.set("file", new File([CSV], "strong.csv", { type: "text/csv" }));
    form.set("unit", "kg");
    const { chunks, contentType } = await formDataBody(form);

    const response = await uploadRoute(
      uploadRequest(chunks, { "content-type": contentType }).request,
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ run: RUN });
    expect(stubs.start).toHaveBeenCalledWith("user-id", {
      fileName: "strong.csv",
      text: CSV,
      unit: "kg",
      timeZone: "UTC",
    });
  });

  it("reads the unit whether it comes before the file or after it", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);
    const unit: PartSpec = { name: "unit", body: "kg" };

    await uploadRoute(upload([csvPart(), unit]));
    await uploadRoute(upload([unit, csvPart()]));

    expect(stubs.start.mock.calls[0]).toEqual(stubs.start.mock.calls[1]);
    expect(stubs.start.mock.calls[0]?.[1]).toMatchObject({ unit: "kg" });
  });

  it("refuses an oversized file while it streams, before reading the rest", async () => {
    const chunks = multipartChunks([csvPart(filledChunks(FIVE_MB + 1))]);
    const { request, state } = uploadRequest(chunks);

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      reason: "too_large",
      error: { code: "payload_too_large" },
    });
    expect(response.headers.get("connection")).toBe("close");
    // The header chunk and 80 full 64 KiB chunks fit; the one-byte chunk after
    // them crosses, and the close delimiter is never pulled.
    expect(state.pulls).toBe(chunks.length - 1);
    expect(state.cancelled).toBe(true);
    expect(stubs.start).not.toHaveBeenCalled();
    expect(stubs.settings).not.toHaveBeenCalled();
  });

  it("refuses a declared oversize without reading it and keeps the connection", async () => {
    const { request, state } = uploadRequest(multipartChunks([csvPart()]), {
      "content-length": String(FIVE_MB + 64 * 1024 + 1),
    });

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(413);
    expect(response.headers.get("connection")).toBeNull();
    expect(state.pulls).toBe(0);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("accepts a file exactly at the limit", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    const response = await uploadRoute(upload([csvPart(filledChunks(FIVE_MB))]));

    expect(response.status).toBe(201);
    expect(stubs.start.mock.calls[0]?.[1].text).toHaveLength(FIVE_MB);
  });

  it("refuses a request with no file", async () => {
    const response = await uploadRoute(upload([{ name: "unit", body: "kg" }]));

    expect(response.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("refuses a field that is not a file", async () => {
    const response = await uploadRoute(upload([{ name: "file", body: CSV }]));

    expect(response.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("refuses a type that is not a CSV before reading its bytes", async () => {
    const { request, state } = uploadRequest(
      multipartChunks([csvPart(filledChunks(FIVE_MB), "image/png", "export.png")]),
    );

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: "unsupported_type" });
    // The part's headers, completed by its first body chunk; none of it kept.
    expect(state.pulls).toBe(2);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("accepts an unhelpful type when the name says CSV", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    const response = await uploadRoute(
      upload([csvPart(CSV, "application/octet-stream", "strong.csv")]),
    );

    expect(response.status).toBe(201);
  });

  it("accepts a part with no type at all, which arrives as text/plain", async () => {
    // A browser that knew no type for the file sent none; `File.type` read
    // that as "" and the parser reports it as text/plain. Both were accepted
    // before, so the name does not have to say CSV.
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    const response = await uploadRoute(upload([csvPart(CSV, undefined, "export")]));

    expect(response.status).toBe(201);
  });

  it("refuses a part it does not know, and a second file", async () => {
    const unknown = await uploadRoute(upload([csvPart(), { name: "note", body: "x" }]));
    const twice = await uploadRoute(upload([csvPart(), csvPart()]));

    expect(unknown.status).toBe(400);
    expect(twice.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("reads the file in the unit the uploader stated", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    await uploadRoute(upload([csvPart(), { name: "unit", body: "kg" }]));

    expect(stubs.start).toHaveBeenCalledWith(
      "user-id",
      expect.objectContaining({ unit: "kg" }),
    );
  });

  it("falls back to the unit the profile works in", async () => {
    stubs.settings.mockResolvedValue({ unitSystem: "metric", timezone: "UTC" });
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    await uploadRoute(upload([csvPart()]));

    expect(stubs.start).toHaveBeenCalledWith(
      "user-id",
      expect.objectContaining({ unit: "kg" }),
    );
  });

  it("refuses a stated unit that is neither kilograms nor pounds", async () => {
    const response = await uploadRoute(
      upload([csvPart(), { name: "unit", body: "stone" }]),
    );

    expect(response.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("refuses a unit past its byte cap before reading the rest of it", async () => {
    const unit: PartSpec = { name: "unit", body: filledChunks(64 * 1024, 8) };
    const { request, state } = uploadRequest(multipartChunks([unit, csvPart()]));

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(400);
    expect(response.headers.get("connection")).toBe("close");
    // The header chunk, then 8-byte chunks: the third crosses 16 bytes.
    expect(state.pulls).toBe(4);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("reads the file in the profile's own zone, and refuses a zone sent with it", async () => {
    stubs.settings.mockResolvedValue({
      unitSystem: "imperial",
      timezone: "Europe/Berlin",
    });
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    await uploadRoute(upload([csvPart()]));
    const sentZone = await uploadRoute(
      upload([csvPart(), { name: "timeZone", body: "Pacific/Auckland" }]),
    );

    expect(stubs.start).toHaveBeenCalledOnce();
    expect(stubs.start).toHaveBeenCalledWith(
      "user-id",
      expect.objectContaining({ timeZone: "Europe/Berlin" }),
    );
    expect(sentZone.status).toBe(400);
  });

  it("names the reason a file was refused", async () => {
    const expected = [
      ["unknown_format", 400],
      ["empty", 400],
      ["already_imported", 409],
      ["too_many_rows", 409],
    ] as const;

    for (const [reason, status] of expected) {
      stubs.start.mockResolvedValue({ ok: false, reason });

      const response = await uploadRoute(upload([csvPart()]));

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ reason });
    }
  });

  it("refuses a body that is not a file upload at all", async () => {
    const response = await uploadRoute(
      new Request(UPLOAD_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ file: CSV }),
      }),
    );

    expect(response.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("refuses an upload whose client went away and imports nothing", async () => {
    const counted = countingStream(
      multipartChunks([csvPart(filledChunks(1024 * 1024))]),
      {
        failAt: 3,
      },
    );
    const request = streamedRequest(
      counted.stream,
      { "content-type": MULTIPART_TYPE },
      UPLOAD_URL,
    );

    const response = await uploadRoute(request);

    expect(response.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });
});

describe("GET /api/imports/workouts", () => {
  const SUMMARY = {
    id: RUN_ID,
    fileName: "strong.csv",
    startedAt: "2026-09-08T10:00:00.000Z",
    status: "completed",
    counts: { rowsSeen: 3, imported: 2, pending: 1, skipped: 0, failed: 0 },
    workouts: 1,
    sets: 2,
  };

  function listRequest(query: string): Request {
    return new Request(`${UPLOAD_URL}${query}`);
  }

  it("answers a page of the owner's runs and the cursor for the next", async () => {
    stubs.list.mockResolvedValue({
      ok: true,
      page: { runs: [SUMMARY], nextCursor: "next.page" },
    });

    const response = await listRoute(listRequest("?filter=pending"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ runs: [SUMMARY], nextCursor: "next.page" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(stubs.list).toHaveBeenCalledWith("user-id", { filter: "pending" });
  });

  it("passes the cursor of the page before", async () => {
    stubs.list.mockResolvedValue({ ok: true, page: { runs: [], nextCursor: null } });

    await listRoute(listRequest("?filter=recent&cursor=abc.def"));

    expect(stubs.list).toHaveBeenCalledWith("user-id", {
      filter: "recent",
      cursor: "abc.def",
    });
  });

  it.each([
    ["no filter", ""],
    ["an unknown filter", "?filter=running"],
    ["a repeated filter", "?filter=pending&filter=recent"],
    ["a repeated cursor", "?filter=pending&cursor=a.b&cursor=c.d"],
  ])("refuses %s before asking the service", async (_label, query) => {
    const response = await listRoute(listRequest(query));

    expect(response.status).toBe(400);
    expect(stubs.list).not.toHaveBeenCalled();
  });

  it("answers a cursor the service cannot verify with a 400", async () => {
    stubs.list.mockResolvedValue({ ok: false, reason: "invalid_cursor" });

    const response = await listRoute(listRequest("?filter=pending&cursor=forged.x"));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "bad_request" } });
  });

  it("answers the guard's refusal and lists nothing", async () => {
    stubs.auth.mockResolvedValueOnce({
      ok: false,
      response: apiError("unauthorized", "Sign in required."),
    });
    stubs.auth.mockResolvedValueOnce({
      ok: false,
      response: apiError("forbidden", "A different account is signed in now."),
    });

    const signedOut = await listRoute(listRequest("?filter=pending"));
    const otherAccount = await listRoute(listRequest("?filter=pending"));

    expect(signedOut.status).toBe(401);
    expect(otherAccount.status).toBe(403);
    expect(stubs.list).not.toHaveBeenCalled();
  });
});

describe("GET /api/imports/[runId]", () => {
  it("answers the run", async () => {
    stubs.read.mockResolvedValue(RUN);

    const response = await runRoute(runRequest(), runParams());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ run: RUN });
    expect(stubs.read).toHaveBeenCalledWith("user-id", RUN_ID);
  });

  it("answers 404 for a run that is not this user's", async () => {
    // The same answer a missing run gets: telling the two apart would confirm
    // that an id exists.
    stubs.read.mockResolvedValue(null);

    const response = await runRoute(runRequest(), runParams());

    expect(response.status).toBe(404);
  });
});

describe("DELETE /api/imports/[runId]", () => {
  it("answers 204 with no body", async () => {
    stubs.remove.mockResolvedValue({ ok: true });

    const response = await deleteRoute(runRequest("DELETE"), runParams());

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(stubs.remove).toHaveBeenCalledWith("user-id", RUN_ID, null);
  });

  it("answers 404 for a run that is not this user's", async () => {
    stubs.remove.mockResolvedValue({ ok: false, reason: "not_found" });

    const response = await deleteRoute(runRequest("DELETE"), runParams());

    expect(response.status).toBe(404);
  });

  it("passes an expectation through to the service", async () => {
    stubs.remove.mockResolvedValue({ ok: true });

    const response = await deleteRoute(
      deleteRequest({ expected: { workouts: 2, sets: 5 } }),
      runParams(),
    );

    expect(response.status).toBe(204);
    expect(stubs.remove).toHaveBeenCalledWith("user-id", RUN_ID, {
      workouts: 2,
      sets: 5,
    });
  });

  it("answers 409 with the changed reason when the service finds a mismatch", async () => {
    stubs.remove.mockResolvedValue({ ok: false, reason: "changed" });

    const response = await deleteRoute(
      deleteRequest({ expected: { workouts: 2, sets: 5 } }),
      runParams(),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "changed" });
  });

  it.each([
    ["a negative count", { expected: { workouts: -1, sets: 0 } }],
    ["a fractional count", { expected: { workouts: 1.5, sets: 0 } }],
    ["a count missing its pair", { expected: { workouts: 2 } }],
    ["an expectation that is not an object", { expected: "two" }],
  ])("refuses %s with a 400 before asking the service", async (_label, body) => {
    const response = await deleteRoute(deleteRequest(body), runParams());

    expect(response.status).toBe(400);
    expect(stubs.remove).not.toHaveBeenCalled();
  });
});

describe("POST /api/imports/[runId]/mappings", () => {
  it("answers the refreshed run", async () => {
    stubs.resolve.mockResolvedValue({ ok: true, run: RUN });

    const response = await mappingRoute(
      mappingRequest({ sourceName: "Cable Woodchopper Pro", exerciseId: EXERCISE_ID }),
      runParams(),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ run: RUN });
    expect(stubs.resolve).toHaveBeenCalledWith("user-id", RUN_ID, {
      sourceName: "Cable Woodchopper Pro",
      exerciseId: EXERCISE_ID,
    });
  });

  it("accepts a decision that creates the exercise instead", async () => {
    stubs.resolve.mockResolvedValue({ ok: true, run: RUN });

    const response = await mappingRoute(
      mappingRequest({
        sourceName: "Cable Woodchopper Pro",
        createNew: {
          name: "Cable Woodchopper Pro",
          modality: "strength",
          muscleSlugs: ["abs"],
          equipmentSlugs: ["cable-machine"],
        },
      }),
      runParams(),
    );

    expect(response.status).toBe(200);
  });

  it("refuses a decision that names neither an exercise nor a new one", async () => {
    const response = await mappingRoute(
      mappingRequest({ sourceName: "Cable Woodchopper Pro" }),
      runParams(),
    );

    expect(response.status).toBe(400);
    expect(stubs.resolve).not.toHaveBeenCalled();
  });

  it("refuses a decision naming an exercise that is not a uuid", async () => {
    const response = await mappingRoute(
      mappingRequest({ sourceName: "Cable Woodchopper Pro", exerciseId: "bench" }),
      runParams(),
    );

    expect(response.status).toBe(400);
    expect(stubs.resolve).not.toHaveBeenCalled();
  });

  it("refuses a decision with an empty source name", async () => {
    const response = await mappingRoute(
      mappingRequest({ sourceName: "   ", exerciseId: EXERCISE_ID }),
      runParams(),
    );

    expect(response.status).toBe(400);
    expect(stubs.resolve).not.toHaveBeenCalled();
  });

  it("names the reason a mapping was refused", async () => {
    const expected = [
      ["not_found", 404],
      ["unknown_exercise", 400],
      ["unknown_taxonomy", 400],
      ["slug_taken", 409],
      ["run_failed", 409],
    ] as const;

    for (const [reason, status] of expected) {
      stubs.resolve.mockResolvedValue({ ok: false, reason });

      const response = await mappingRoute(
        mappingRequest({
          sourceName: "Cable Woodchopper Pro",
          exerciseId: EXERCISE_ID,
        }),
        runParams(),
      );

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ reason });
    }
  });
});

describe("POST /api/imports/[runId]/assisted-weight", () => {
  it("answers the refreshed run", async () => {
    stubs.resolveWeight.mockResolvedValue({ ok: true, run: RUN });

    const response = await assistedWeightRoute(
      assistedWeightRequest({ sourceName: "Band Assisted Pull Up", answer: "help" }),
      runParams(),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ run: RUN });
    expect(stubs.resolveWeight).toHaveBeenCalledWith("user-id", RUN_ID, {
      sourceName: "Band Assisted Pull Up",
      answer: "help",
    });
  });

  it("accepts the answer that leaves the weight out", async () => {
    stubs.resolveWeight.mockResolvedValue({ ok: true, run: RUN });

    const response = await assistedWeightRoute(
      assistedWeightRequest({ sourceName: "Band Assisted Pull Up", answer: "omit" }),
      runParams(),
    );

    expect(response.status).toBe(200);
  });

  it("refuses an answer that is neither of the two, or has a stray field", async () => {
    for (const body of [
      { sourceName: "Band Assisted Pull Up", answer: "load" },
      { sourceName: "Band Assisted Pull Up" },
      { answer: "help" },
      { sourceName: "   ", answer: "help" },
      { sourceName: "Band Assisted Pull Up", answer: "help", exerciseId: EXERCISE_ID },
    ]) {
      const response = await assistedWeightRoute(
        assistedWeightRequest(body),
        runParams(),
      );

      expect(response.status).toBe(400);
    }
    expect(stubs.resolveWeight).not.toHaveBeenCalled();
  });

  it("names the reason an answer was refused", async () => {
    const expected = [
      ["not_found", 404],
      ["unknown_name", 400],
      ["answered_differently", 409],
      ["run_failed", 409],
    ] as const;

    for (const [reason, status] of expected) {
      stubs.resolveWeight.mockResolvedValue({ ok: false, reason });

      const response = await assistedWeightRoute(
        assistedWeightRequest({ sourceName: "Band Assisted Pull Up", answer: "help" }),
        runParams(),
      );

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ reason });
    }
  });

  it("words a different answer to a weight already answered as its own refusal", async () => {
    stubs.resolveWeight.mockResolvedValue({
      ok: false,
      reason: "answered_differently",
    });

    const response = await assistedWeightRoute(
      assistedWeightRequest({ sourceName: "Band Assisted Pull Up", answer: "omit" }),
      runParams(),
    );

    const body = (await response.json()) as { error: { message: string } };
    expect(response.status).toBe(409);
    expect(body.error.message).toBe(
      "That weight was already answered another way. Reading this import again.",
    );
    expect(body.error.message).not.toContain("confirm again");
  });

  it("is refused for a request from another account before the service runs", async () => {
    stubs.auth.mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 401 }),
    });

    const response = await assistedWeightRoute(
      assistedWeightRequest({ sourceName: "Band Assisted Pull Up", answer: "help" }),
      runParams(),
    );

    expect(response.status).toBe(401);
    expect(stubs.resolveWeight).not.toHaveBeenCalled();
  });
});

describe("POST /api/imports/workouts before and around the parser", () => {
  it("refuses a caller who is not signed in before reading a byte", async () => {
    stubs.auth.mockResolvedValue({
      ok: false,
      response: apiError("unauthorized", "Sign in required."),
    });
    const { request, state } = uploadRequest(
      multipartChunks([csvPart(filledChunks(64 * 1024 * 1024))]),
    );

    const response = await uploadRoute(request);
    await settle();

    expect(response.status).toBe(401);
    expect(state.pulls).toBe(0);
    expect(stubs.start).not.toHaveBeenCalled();
    expect(stubs.settings).not.toHaveBeenCalled();
  });

  it("refuses a caller over the rate limit before asking who they are", async () => {
    const { request, state } = uploadRequest(
      multipartChunks([csvPart(filledChunks(64 * 1024 * 1024))]),
    );
    const key = clientKey(request, "workout-import", 0, false);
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
      expect(stubs.start).not.toHaveBeenCalled();
    } finally {
      resetRateLimits();
    }
  });

  it.each(Object.entries(refusedFramingBodies(csvPart())))(
    "answers %s with a 400 and never imports it",
    async (_label, chunks) => {
      const { request } = uploadRequest(chunks);

      const response = await uploadRoute(request);

      expect(response.status).toBe(400);
      expect(stubs.start).not.toHaveBeenCalled();
      expect(stubs.settings).not.toHaveBeenCalled();
    },
    // Settling at all is under test: a hung parser shows as this timeout.
    2000,
  );
});
