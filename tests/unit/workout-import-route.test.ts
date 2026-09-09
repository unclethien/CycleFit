import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The importer's endpoints, at their boundary.
 *
 * The service is stubbed and the wire schemas are the real ones, so what is
 * under test is exactly what the routes decide: which refusal becomes which
 * status, that an oversized upload is refused from the part's declared size
 * before a byte of it is read, that a stated unit overrides the profile's, and
 * that another user's run is a 404 rather than a 403. What the service itself
 * decides is proved against a real database in
 * `tests/integration/workout-import.test.ts`.
 */

const stubs = vi.hoisted(() => ({
  start: vi.fn(),
  read: vi.fn(),
  resolve: vi.fn(),
  remove: vi.fn(),
  settings: vi.fn(),
}));

vi.mock("@/server/services/workout-import", () => ({
  startWorkoutImport: stubs.start,
  readWorkoutImport: stubs.read,
  resolveMapping: stubs.resolve,
  deleteWorkoutImport: stubs.remove,
}));

vi.mock("@/server/repositories/profile", () => ({
  findProfileSnapshotSettings: stubs.settings,
}));

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: async () => ({ ok: true, user: { id: "user-id" } }),
}));
vi.mock("@/server/env", () => ({
  env: { TRUSTED_PROXY_HOPS: 0, DEFAULT_TIMEZONE: "America/Chicago" },
}));
// The real repositories reach the database; the pool would be built at import.
vi.mock("@/server/db/client", () => ({ db: {} }));

const { POST: uploadRoute } = await import("@/app/api/imports/workouts/route");
const { GET: runRoute, DELETE: deleteRoute } =
  await import("@/app/api/imports/[runId]/route");
const { POST: mappingRoute } = await import("@/app/api/imports/[runId]/mappings/route");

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
  problems: [],
  sessions: [],
};

/**
 * A part whose size is declared, not allocated: the point of the check is that
 * an oversized upload is refused from its metadata, and a test that really held
 * six megabytes would prove the opposite of what it asserts.
 */
class DeclaredPart extends Blob {
  readonly read = vi.fn(() => Promise.resolve("Date,Workout Name\n"));

  constructor(
    readonly name: string,
    type: string,
    private readonly declaredSize: number,
  ) {
    super([], { type });
  }

  override get size(): number {
    return this.declaredSize;
  }

  override text(): Promise<string> {
    return this.read();
  }
}

function csvPart(size = 128, type = "text/csv", name = "strong.csv"): DeclaredPart {
  return new DeclaredPart(name, type, size);
}

/** The upload route reads only `formData()` and the headers. */
function uploadRequest(
  part: Blob | string | null,
  fields: Record<string, string> = {},
): Request {
  const form = new Map<string, unknown>([
    ...(part === null ? [] : ([["file", part]] as [string, unknown][])),
    ...Object.entries(fields),
  ]);

  return {
    headers: new Headers(),
    url: "https://cyclefit.test/api/imports/workouts",
    formData: () => Promise.resolve({ get: (key: string) => form.get(key) ?? null }),
  } as unknown as Request;
}

function runRequest(method = "GET"): Request {
  return new Request(`https://cyclefit.test/api/imports/${RUN_ID}`, { method });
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

beforeEach(() => {
  vi.resetAllMocks();
  stubs.settings.mockResolvedValue({ unitSystem: "imperial", timezone: "UTC" });
});

describe("POST /api/imports/workouts", () => {
  it("answers the new run with a 201", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    const response = await uploadRoute(uploadRequest(csvPart()));

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ run: RUN });
  });

  it("refuses an oversized file before reading a byte of it", async () => {
    const part = csvPart(FIVE_MB + 1);

    const response = await uploadRoute(uploadRequest(part));

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ reason: "too_large" });
    expect(part.read).not.toHaveBeenCalled();
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("accepts a file exactly at the limit", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    const response = await uploadRoute(uploadRequest(csvPart(FIVE_MB)));

    expect(response.status).toBe(201);
  });

  it("refuses a request with no file", async () => {
    const response = await uploadRoute(uploadRequest(null));

    expect(response.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("refuses a field that is not a file", async () => {
    const response = await uploadRoute(uploadRequest("Date,Workout Name"));

    expect(response.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("refuses a type that is not a CSV", async () => {
    const response = await uploadRoute(
      uploadRequest(csvPart(128, "image/png", "export.png")),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: "unsupported_type" });
  });

  it("accepts an unhelpful type when the name says CSV", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    const response = await uploadRoute(
      uploadRequest(csvPart(128, "application/octet-stream", "strong.csv")),
    );

    expect(response.status).toBe(201);
  });

  it("reads the file in the unit the uploader stated", async () => {
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    await uploadRoute(uploadRequest(csvPart(), { unit: "kg" }));

    expect(stubs.start).toHaveBeenCalledWith(
      "user-id",
      expect.objectContaining({ unit: "kg" }),
    );
  });

  it("falls back to the unit the profile works in", async () => {
    stubs.settings.mockResolvedValue({ unitSystem: "metric", timezone: "UTC" });
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    await uploadRoute(uploadRequest(csvPart()));

    expect(stubs.start).toHaveBeenCalledWith(
      "user-id",
      expect.objectContaining({ unit: "kg" }),
    );
  });

  it("refuses a stated unit that is neither kilograms nor pounds", async () => {
    const response = await uploadRoute(uploadRequest(csvPart(), { unit: "stone" }));

    expect(response.status).toBe(400);
    expect(stubs.start).not.toHaveBeenCalled();
  });

  it("reads the file in the profile's own zone rather than anything sent", async () => {
    stubs.settings.mockResolvedValue({
      unitSystem: "imperial",
      timezone: "Europe/Berlin",
    });
    stubs.start.mockResolvedValue({ ok: true, runId: RUN_ID });
    stubs.read.mockResolvedValue(RUN);

    await uploadRoute(uploadRequest(csvPart(), { timeZone: "Pacific/Auckland" }));

    expect(stubs.start).toHaveBeenCalledWith(
      "user-id",
      expect.objectContaining({ timeZone: "Europe/Berlin" }),
    );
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

      const response = await uploadRoute(uploadRequest(csvPart()));

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ reason });
    }
  });

  it("refuses a body that is not a file upload at all", async () => {
    const response = await uploadRoute({
      headers: new Headers(),
      url: "https://cyclefit.test/api/imports/workouts",
      formData: () => Promise.reject(new Error("not multipart")),
    } as unknown as Request);

    expect(response.status).toBe(400);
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
  });

  it("answers 404 for a run that is not this user's", async () => {
    stubs.remove.mockResolvedValue({ ok: false, reason: "not_found" });

    const response = await deleteRoute(runRequest("DELETE"), runParams());

    expect(response.status).toBe(404);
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
