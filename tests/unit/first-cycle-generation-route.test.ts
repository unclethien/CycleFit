import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/cycles/generate/route";

const stubs = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("@/server/services/first-cycle-generation", () => ({
  generateFirstCycle: stubs.generate,
}));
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
    expect(stubs.generate).toHaveBeenCalledWith("user-id", { regenerate: true });
  });

  it("does not mislabel an unexpected application failure as a schedule conflict", async () => {
    const error = new Error("The deterministic first cycle failed its own gates");
    stubs.generate.mockRejectedValue(error);
    await expect(POST(request())).rejects.toBe(error);
  });
});
