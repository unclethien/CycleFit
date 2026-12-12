import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/cycles/generate/route";
import { WrongCycleLengthError } from "@/server/repositories/cycle-editor";

const stubs = vi.hoisted(() => ({ generate: vi.fn(), quota: vi.fn() }));
vi.mock("@/server/services/first-cycle-generation", () => ({
  generateFirstCycle: stubs.generate,
}));
vi.mock("@/server/http/ai-quota", () => ({ enforceAiQuota: stubs.quota }));
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: async () => ({ ok: true, user: { id: "user-id" } }),
}));
vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));

function request() {
  return new Request("https://cyclefit.test/api/cycles/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ regenerate: true }),
  });
}

beforeEach(() => vi.resetAllMocks());

describe("first-cycle generation route", () => {
  it("returns a readable schedule adjustment conflict instead of an internal error", async () => {
    const message =
      "The current template cannot fill 3 workouts. Review session time or frequency in Settings, then generate again.";
    stubs.generate.mockResolvedValue({
      ok: false,
      reason: "unsupported_schedule",
      message,
    });
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: { code: "conflict", message } });
    expect(stubs.generate).toHaveBeenCalledWith("user-id", {
      regenerate: true,
      chargeModelCall: expect.any(Function),
    });
  });

  it("answers with the quota's own refusal when the plan would have needed the model", async () => {
    const refusal = new Response(null, { status: 429 });
    stubs.generate.mockResolvedValue({
      ok: false,
      reason: "model_call_refused",
      refusal,
    });

    expect(await POST(request())).toBe(refusal);
  });

  it("charges the planning budget only through the service, never up front", async () => {
    stubs.generate.mockResolvedValue({ ok: true, existing: true, cycleId: "cycle-1" });

    const response = await POST(request());

    // The service spends it when the request needs the model; a draft already
    // waiting is handed back without asking for the callback at all.
    expect(response.status).toBe(200);
    expect(stubs.quota).not.toHaveBeenCalled();
  });

  it("answers a first cycle whose length went stale before the write as a bad request", async () => {
    stubs.generate.mockRejectedValue(new WrongCycleLengthError(14, 12));
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: {
        code: "bad_request",
        details: { reason: "wrong_cycle_length", expectedDays: 14 },
      },
    });
  });

  it("does not mislabel an unexpected application failure as a schedule conflict", async () => {
    const error = new Error("The deterministic first cycle failed its own gates");
    stubs.generate.mockRejectedValue(error);
    await expect(POST(request())).rejects.toBe(error);
  });
});
