import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as InspirationService from "@/server/services/inspirations";
import { MAX_JSON_BODY_BYTES } from "@/server/http/request";

import {
  countingStream,
  streamedRequest,
  utf8Chunks,
} from "../fixtures/counting-stream";

/**
 * Routes that phrase their own refusal for a body they cannot use.
 *
 * Each of these answers malformed input with a sentence about what it
 * expected, which is right for a body that is the wrong shape and wrong for one
 * that is too big: a 400 tells the client to fix the fields, and a 413 tells it
 * the request can never succeed at this size. So the size refusal passes
 * through untouched and every other refusal keeps the route's own wording.
 *
 * Nothing past the parse runs for either, so the services are stubs that must
 * never be called.
 */

const stubs = vi.hoisted(() => ({
  generate: vi.fn(),
  resolve: vi.fn(),
  resolveWeight: vi.fn(),
  submit: vi.fn(),
  name: vi.fn(),
  decide: vi.fn(),
  readPreference: vi.fn(),
  setFlags: vi.fn(),
  exerciseNames: vi.fn(),
}));

vi.mock("@/server/services/ai-next-cycle", () => ({
  generateNextCycle: stubs.generate,
}));
vi.mock("@/server/services/workout-import", () => ({
  resolveMapping: stubs.resolve,
  resolveAssistedWeight: stubs.resolveWeight,
}));
vi.mock("@/server/services/inspirations", async (importOriginal) => ({
  ...(await importOriginal<typeof InspirationService>()),
  submitInspirationUrl: stubs.submit,
  nameCandidate: stubs.name,
  decideCandidate: stubs.decide,
}));
vi.mock("@/server/repositories/user-exercise-preferences", () => ({
  readOne: stubs.readPreference,
  setFlags: stubs.setFlags,
}));
vi.mock("@/server/repositories/exercises", () => ({
  findExerciseNamesByIds: stubs.exerciseNames,
}));
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: async () => ({ ok: true, user: { id: "user-id" } }),
}));
vi.mock("@/server/env", () => ({
  env: {
    TRUSTED_PROXY_HOPS: 0,
    MEDIA_STORAGE_PATH: "/tmp/cyclefit-media",
    DEFAULT_TIMEZONE: "America/Chicago",
  },
}));
// The real repositories reach the database; the pool would be built at import.
vi.mock("@/server/db/client", () => ({ db: {} }));

const { POST: aiPlanRoute } =
  await import("@/app/api/cycles/[cycleId]/review/ai-plan/route");
const { POST: mappingRoute } = await import("@/app/api/imports/[runId]/mappings/route");
const { POST: assistedWeightRoute } =
  await import("@/app/api/imports/[runId]/assisted-weight/route");
const { PUT: preferenceRoute } =
  await import("@/app/api/exercises/[exerciseId]/preference/route");
const { POST: submitRoute } = await import("@/app/api/inspirations/route");
const { POST: nameRoute } =
  await import("@/app/api/inspirations/[id]/candidates/route");
const { POST: decisionRoute } =
  await import("@/app/api/inspirations/candidates/[candidateId]/decision/route");

const ID = "0192f2f0-0000-7000-8000-00000000000a";

const params = <T>(value: T) => ({ params: Promise.resolve(value) });

const ROUTES: ReadonlyArray<{
  name: string;
  call: (request: Request) => Promise<Response>;
  malformedMessage: string;
}> = [
  {
    name: "ai next-cycle plan",
    call: (request) => aiPlanRoute(request, params({ cycleId: ID })),
    malformedMessage: "That is not a request this endpoint accepts.",
  },
  {
    name: "import mapping",
    call: (request) => mappingRoute(request, params({ runId: ID })),
    malformedMessage: "That is not a mapping this endpoint accepts.",
  },
  {
    name: "import assisted weight",
    call: (request) => assistedWeightRoute(request, params({ runId: ID })),
    malformedMessage: "That is not an answer this endpoint accepts.",
  },
  {
    name: "exercise preference",
    call: (request) => preferenceRoute(request, params({ exerciseId: ID })),
    malformedMessage: "That is not a preference this endpoint accepts.",
  },
  {
    name: "inspiration link",
    call: (request) => submitRoute(request),
    malformedMessage: "That is not a link this endpoint accepts.",
  },
  {
    name: "inspiration candidate name",
    call: (request) => nameRoute(request, params({ id: ID })),
    malformedMessage: "That is not a name this endpoint accepts.",
  },
  {
    name: "inspiration candidate decision",
    call: (request) => decisionRoute(request, params({ candidateId: ID })),
    malformedMessage: "That is not a decision this endpoint accepts.",
  },
];

beforeEach(() => vi.resetAllMocks());

describe.each(ROUTES)("$name", ({ call, malformedMessage }) => {
  it("passes the size refusal through instead of calling it malformed", async () => {
    const body = JSON.stringify({ padding: "a".repeat(MAX_JSON_BODY_BYTES) });
    const { stream, state } = countingStream(utf8Chunks(body, 16 * 1024));

    const response = await call(
      streamedRequest(stream, { "content-type": "application/json" }),
    );

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      error: { code: "payload_too_large", message: "Request body is too large." },
    });
    expect(state.cancelled).toBe(true);
    for (const stub of Object.values(stubs)) expect(stub).not.toHaveBeenCalled();
  });

  it("keeps its own sentence for a body that is merely malformed", async () => {
    const { stream } = countingStream(utf8Chunks("{not json", 4));

    const response = await call(
      streamedRequest(stream, { "content-type": "application/json" }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "bad_request", message: malformedMessage },
    });
  });
});
