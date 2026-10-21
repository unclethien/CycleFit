import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as PlanReplacement from "@/server/services/plan-replacement";

import { resetRateLimits } from "@/server/http/rate-limit";

/**
 * The replacement endpoint spends the same per-person planning budget as every
 * other route that asks the model for a plan. The service is stubbed; what is
 * under test is the boundary: whether a request that would plan is counted, and
 * whether one over the limit is refused before anything is planned.
 */

const stubs = vi.hoisted(() => ({
  generate: vi.fn(),
  env: { AI_USER_HOURLY_LIMIT: 2, AI_USER_DAILY_LIMIT: 10, TRUSTED_PROXY_HOPS: 0 },
}));

vi.mock("@/server/services/plan-replacement", async (importOriginal) => ({
  ...(await importOriginal<typeof PlanReplacement>()),
  generateReplacementCycle: stubs.generate,
}));
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: async () => ({ ok: true, user: { id: "user-id" } }),
}));
vi.mock("@/server/env", () => ({ env: stubs.env }));
// The real service reaches the database; the pool would be built at import.
vi.mock("@/server/db/client", () => ({ db: {} }));

const { POST } = await import("@/app/api/cycles/[cycleId]/changes/replacement/route");

const CYCLE_ID = "0192f2f0-0000-7000-8000-00000000000a";
const REQUEST_ID = "0192f2f0-0000-7000-8000-00000000000b";
const REPLACEMENT_ID = "0192f2f0-0000-7000-8000-00000000000c";

function request(body: unknown = { requestId: REQUEST_ID }) {
  return new Request(
    `https://cyclefit.test/api/cycles/${CYCLE_ID}/changes/replacement`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function params(cycleId = CYCLE_ID) {
  return { params: Promise.resolve({ cycleId }) };
}

beforeEach(() => {
  vi.resetAllMocks();
  resetRateLimits();
  stubs.env.AI_USER_HOURLY_LIMIT = 2;
  stubs.env.AI_USER_DAILY_LIMIT = 10;
  stubs.generate.mockResolvedValue({ ok: true, cycleId: REPLACEMENT_ID });
});

describe("replacement endpoint planning budget", () => {
  it("plans while the budget lasts and refuses the next request unplanned", async () => {
    expect((await POST(request(), params())).status).toBe(200);
    expect((await POST(request(), params())).status).toBe(200);
    expect(stubs.generate).toHaveBeenCalledTimes(2);

    const refused = await POST(request(), params());

    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    await expect(refused.json()).resolves.toMatchObject({
      error: { code: "rate_limited" },
    });
    expect(stubs.generate).toHaveBeenCalledTimes(2);
  });

  it("spends no budget on a request refused as unreadable", async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await POST(request({ requestId: "nope" }), params());
      expect(response.status).toBe(400);
    }

    expect((await POST(request(), params())).status).toBe(200);
    expect(stubs.generate).toHaveBeenCalledTimes(1);
  });

  it("spends no budget on a cycle id that is not a uuid", async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await POST(request(), params("not-a-uuid"));
      expect(response.status).toBe(404);
    }

    expect((await POST(request(), params())).status).toBe(200);
  });
});
