import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimits } from "@/server/http/rate-limit";

/**
 * `/api/health` is what Docker, the proxy and the runbook probe, so its
 * contract is fixed: 200 `{status:"ok"}` or 503 `{status:"degraded"}`, and
 * nothing else about the instance. What this adds is the migration check behind
 * it, so the route is read against the journal this checkout actually ships.
 */

const stubs = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("@/server/env", () => ({ env: { TRUSTED_PROXY_HOPS: 0 } }));
vi.mock("@/server/db/client", () => ({ db: { execute: stubs.execute } }));

const SHIPPED = (
  JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
    entries: unknown[];
  }
).entries.length;

/** The probe's route is loaded fresh: it keeps a passing answer in memory. */
async function probe() {
  vi.resetModules();
  const { GET } = await import("@/app/api/health/route");
  return GET(new Request("https://cyclefit.test/api/health"));
}

/** `select 1` answers; the count query answers with how many are applied. */
function databaseWithApplied(applied: number): void {
  stubs.execute.mockResolvedValue({ rows: [{ applied }] });
}

beforeEach(() => {
  vi.resetAllMocks();
  resetRateLimits();
});

describe("the health endpoint", () => {
  it("is healthy when the database has every migration the image ships", async () => {
    databaseWithApplied(SHIPPED);

    const response = await probe();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });

  it("is degraded, with the same body, while a migration is pending", async () => {
    databaseWithApplied(SHIPPED - 1);

    const response = await probe();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ status: "degraded" });
  });

  it("is degraded on a database that was never migrated", async () => {
    stubs.execute
      .mockResolvedValueOnce({ rows: [{ "?column?": 1 }] })
      .mockRejectedValueOnce(new Error('relation "drizzle.__drizzle_migrations"'));

    const response = await probe();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ status: "degraded" });
  });

  it("stays healthy when the database is ahead of the image", async () => {
    databaseWithApplied(SHIPPED + 3);

    const response = await probe();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });

  it("is degraded when the database cannot be reached", async () => {
    stubs.execute.mockRejectedValue(new Error("connect ECONNREFUSED"));

    const response = await probe();

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ status: "degraded" });
  });
});
