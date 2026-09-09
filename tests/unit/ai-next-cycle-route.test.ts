import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/cycles/[cycleId]/review/ai-plan/route";

const stubs = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("@/server/services/ai-next-cycle", () => ({
  generateNextCycle: stubs.generate,
}));
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: async () => ({ ok: true, user: { id: "user-id" } }),
}));
vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));

const CYCLE_ID = "0192f2f0-0000-7000-8000-00000000000a";
const NEXT_ID = "0192f2f0-0000-7000-8000-00000000000b";

function request(body?: unknown) {
  return new Request(`https://cyclefit.test/api/cycles/${CYCLE_ID}/review/ai-plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function params() {
  return { params: Promise.resolve({ cycleId: CYCLE_ID }) };
}

beforeEach(() => vi.resetAllMocks());

describe("ai next-cycle route", () => {
  it("hands back the planned cycle and says which planner wrote it", async () => {
    stubs.generate.mockResolvedValue({
      ok: true,
      cycleId: NEXT_ID,
      existing: false,
      source: "ai",
      summary: "Two more sets on the pull day.",
      warnings: [],
      fallbackReason: null,
    });

    const response = await POST(request({ regenerate: true }), params());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      cycleId: NEXT_ID,
      existing: false,
      source: "ai",
      summary: "Two more sets on the pull day.",
      warnings: [],
      fallbackReason: null,
    });
    expect(stubs.generate).toHaveBeenCalledWith("user-id", CYCLE_ID, {
      regenerate: true,
    });
  });

  it("admits when the engine's plan stood in for the model's", async () => {
    stubs.generate.mockResolvedValue({
      ok: true,
      cycleId: NEXT_ID,
      existing: false,
      source: "deterministic",
      summary: "Progressed from your review.",
      warnings: ["The AI planner was unavailable, so this is the engine's plan."],
      fallbackReason: "model_unavailable",
    });

    const response = await POST(request(), params());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      source: "deterministic",
      fallbackReason: "model_unavailable",
    });
    // An absent body plans without discarding anything.
    expect(stubs.generate).toHaveBeenCalledWith("user-id", CYCLE_ID, {
      regenerate: false,
    });
  });

  it("names the refusal so the screen knows which next step to offer", async () => {
    stubs.generate.mockResolvedValue({ ok: false, reason: "stale_review" });

    const response = await POST(request(), params());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      reason: "stale_review",
      error: { code: "conflict" },
    });
  });

  it("answers a deployment without an AI planner with a conflict, not a fault", async () => {
    stubs.generate.mockResolvedValue({ ok: false, reason: "ai_disabled" });

    const response = await POST(request(), params());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ reason: "ai_disabled" });
  });

  it("reports an unknown cycle as missing rather than as a conflict", async () => {
    stubs.generate.mockResolvedValue({ ok: false, reason: "not_found" });

    const response = await POST(request(), params());

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      reason: "not_found",
      error: { code: "not_found" },
    });
  });

  it("refuses an unreadable request without planning anything", async () => {
    const response = await POST(request({ regenerate: "yes" }), params());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      reason: "invalid",
      error: { code: "bad_request" },
    });
    expect(stubs.generate).not.toHaveBeenCalled();
  });

  it("does not dress an unexpected application failure as a refusal", async () => {
    const error = new Error("The planner threw");
    stubs.generate.mockRejectedValue(error);

    await expect(POST(request(), params())).rejects.toBe(error);
  });
});
