import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Per-user ceilings on the routes that reach the model gateway.
 *
 * They exist for the bill, not for rationing: generous by default, counted per
 * kind so a long coach conversation never spends the planning budget, and a
 * refusal spends nothing.
 */

const stubs = vi.hoisted(() => ({
  env: { AI_USER_HOURLY_LIMIT: 3, AI_USER_DAILY_LIMIT: 5, TRUSTED_PROXY_HOPS: 0 },
}));

vi.mock("@/server/env", () => ({ env: stubs.env }));

const { acquireAiSlot, enforceAiQuota, resetAiSlots } =
  await import("@/server/http/ai-quota");
const { checkRateLimit, MUTATION_RATE_LIMIT, resetRateLimits } =
  await import("@/server/http/rate-limit");

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  stubs.env.AI_USER_HOURLY_LIMIT = 3;
  stubs.env.AI_USER_DAILY_LIMIT = 5;
  resetRateLimits();
  resetAiSlots();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("enforceAiQuota", () => {
  it("allows the hourly limit and refuses the next call with a wait", async () => {
    for (let index = 0; index < 3; index += 1) {
      expect(enforceAiQuota("user-a", "planner")).toBeNull();
    }

    const refused = enforceAiQuota("user-a", "planner");

    expect(refused?.status).toBe(429);
    expect(Number(refused?.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await refused?.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.message).toContain("planning requests");
    expect(body.error.message).toContain("this hour");
  });

  it("counts each user separately", () => {
    for (let index = 0; index < 3; index += 1) enforceAiQuota("user-a", "planner");

    expect(enforceAiQuota("user-a", "planner")?.status).toBe(429);
    expect(enforceAiQuota("user-b", "planner")).toBeNull();
  });

  it("counts each kind separately", () => {
    for (let index = 0; index < 3; index += 1) enforceAiQuota("user-a", "coach");

    expect(enforceAiQuota("user-a", "coach")?.status).toBe(429);
    expect(enforceAiQuota("user-a", "planner")).toBeNull();
    expect(enforceAiQuota("user-a", "analysis")).toBeNull();
  });

  it("opens again when the hour has passed", () => {
    vi.useFakeTimers();
    for (let index = 0; index < 3; index += 1) enforceAiQuota("user-a", "coach");
    expect(enforceAiQuota("user-a", "coach")?.status).toBe(429);

    vi.advanceTimersByTime(HOUR + 1_000);

    expect(enforceAiQuota("user-a", "coach")).toBeNull();
  });

  it("enforces the daily limit across hours", async () => {
    vi.useFakeTimers();

    // Three in hour one, two in hour two: five spent, the daily limit.
    for (let index = 0; index < 3; index += 1) enforceAiQuota("user-a", "coach");
    vi.advanceTimersByTime(HOUR + 1_000);
    for (let index = 0; index < 2; index += 1) {
      expect(enforceAiQuota("user-a", "coach")).toBeNull();
    }

    const refused = enforceAiQuota("user-a", "coach");

    expect(refused?.status).toBe(429);
    const body = (await refused?.json()) as { error: { message: string } };
    expect(body.error.message).toContain("today");
  });

  it("spends nothing on a refused call, so the wait does not grow", () => {
    vi.useFakeTimers();
    for (let index = 0; index < 3; index += 1) enforceAiQuota("user-a", "coach");

    const first = Number(enforceAiQuota("user-a", "coach")?.headers.get("retry-after"));
    vi.advanceTimersByTime(60_000);
    for (let index = 0; index < 10; index += 1) enforceAiQuota("user-a", "coach");
    const later = Number(enforceAiQuota("user-a", "coach")?.headers.get("retry-after"));

    expect(later).toBeLessThanOrEqual(first - 59);
  });

  it("reads the limits from the environment each time", () => {
    stubs.env.AI_USER_HOURLY_LIMIT = 1;

    expect(enforceAiQuota("user-a", "coach")).toBeNull();
    expect(enforceAiQuota("user-a", "coach")?.status).toBe(429);
  });

  it("keeps a spent budget however many client addresses the limiter sees", () => {
    for (let index = 0; index < 3; index += 1) enforceAiQuota("user-a", "planner");
    expect(enforceAiQuota("user-a", "planner")?.status).toBe(429);

    // More distinct addresses than the per-address map holds: before the quota
    // had a store of its own, this churn evicted it and the budget came back.
    for (let index = 0; index <= 10_000; index += 1) {
      checkRateLimit(
        `mutation:10.${String(index >> 8)}.${String(index & 0xff)}.1`,
        MUTATION_RATE_LIMIT,
      );
    }

    expect(enforceAiQuota("user-a", "planner")?.status).toBe(429);
  });
});

describe("acquireAiSlot", () => {
  it("hands out one slot per user and kind", () => {
    const release = acquireAiSlot("user-a", "coach");

    expect(release).not.toBeNull();
    expect(acquireAiSlot("user-a", "coach")).toBeNull();
    expect(acquireAiSlot("user-b", "coach")).not.toBeNull();
    expect(acquireAiSlot("user-a", "planner")).not.toBeNull();
  });

  it("gives the slot back on release, once", () => {
    const release = acquireAiSlot("user-a", "coach");
    release?.();
    const second = acquireAiSlot("user-a", "coach");

    // A second release of the first handle must not free the second holder.
    release?.();

    expect(second).not.toBeNull();
    expect(acquireAiSlot("user-a", "coach")).toBeNull();
  });
});
