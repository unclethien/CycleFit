import { describe, expect, it, vi } from "vitest";

/**
 * A route segment that is not a uuid cannot name a row. Handed to Postgres it
 * becomes a 500; checked at the boundary it is the same 404 as a well-formed id
 * nobody owns.
 */

vi.mock("@/server/env", () => ({ env: {} }));

const { uuidParams } = await import("@/server/http/route-params");

const ID = "0193c0de-0000-7000-8000-000000000001";
const OTHER = "0193c0de-0000-7000-8000-000000000002";

describe("uuidParams", () => {
  it("passes uuid segments through", async () => {
    const result = await uuidParams(Promise.resolve({ cycleId: ID }));

    expect(result).toEqual({ ok: true, value: { cycleId: ID } });
  });

  it("checks every segment of a route with several", async () => {
    const good = await uuidParams(Promise.resolve({ cycleId: ID, runId: OTHER }));
    const bad = await uuidParams(Promise.resolve({ cycleId: ID, runId: "nope" }));

    expect(good.ok).toBe(true);
    expect(bad.ok).toBe(false);
  });

  it("answers 404 for anything else, with no hint of why", async () => {
    for (const segment of ["nope", "123", "", "../etc/passwd", `${ID}x`, "null"]) {
      const result = await uuidParams(Promise.resolve({ cycleId: segment }));

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(404);
        await expect(result.response.json()).resolves.toEqual({
          error: { code: "not_found", message: "Not found." },
        });
      }
    }
  });
});
