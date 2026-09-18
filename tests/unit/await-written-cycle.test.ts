import { afterEach, describe, expect, it, vi } from "vitest";

import {
  awaitWrittenCycle,
  mayHaveLandedAnyway,
} from "@/lib/cycles/await-written-cycle";
import { HttpError } from "@/lib/query/client";

function listing(cycles: { id: string }[]): Response {
  return new Response(JSON.stringify({ cycles }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mayHaveLandedAnyway", () => {
  it("is true for the statuses a proxy answers while the server is still working", () => {
    for (const status of [502, 504, 524]) {
      expect(
        mayHaveLandedAnyway(new HttpError(status, `Request failed (${status})`)),
      ).toBe(true);
    }
  });

  it("is true when the connection itself was lost", () => {
    expect(mayHaveLandedAnyway(new TypeError("Failed to fetch"))).toBe(true);
  });

  it("is false for anything the server said itself", () => {
    for (const status of [400, 401, 409, 429, 500, 503]) {
      expect(mayHaveLandedAnyway(new HttpError(status, "refused"))).toBe(false);
    }
    expect(mayHaveLandedAnyway(new Error("unexpected"))).toBe(false);
    expect(mayHaveLandedAnyway("timeout")).toBe(false);
  });
});

describe("awaitWrittenCycle", () => {
  it("returns the first cycle listed as soon as one appears", async () => {
    const reads = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(listing([]))
      .mockResolvedValueOnce(listing([]))
      .mockResolvedValueOnce(listing([{ id: "written" }, { id: "later" }]));
    vi.stubGlobal("fetch", reads);

    await expect(awaitWrittenCycle({ attempts: 5, intervalMs: 0 })).resolves.toBe(
      "written",
    );
    // It stops reading once the plan is there rather than using up the budget.
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it("gives up with null after the attempts run out", async () => {
    const reads = vi.fn<() => Promise<Response>>().mockResolvedValue(listing([]));
    vi.stubGlobal("fetch", reads);

    await expect(awaitWrittenCycle({ attempts: 3, intervalMs: 0 })).resolves.toBeNull();
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it("ends with null once the caller has gone, reading nothing more", async () => {
    const reads = vi.fn<() => Promise<Response>>().mockResolvedValue(listing([]));
    vi.stubGlobal("fetch", reads);
    const controller = new AbortController();

    const waiting = awaitWrittenCycle(
      { attempts: 50, intervalMs: 10_000 },
      controller.signal,
    );
    // The first read is immediate; the abort lands during the pause after it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();

    await expect(waiting).resolves.toBeNull();
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("treats a read that fails as one more attempt, not as the answer", async () => {
    const reads = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response("gateway", { status: 502 }))
      .mockResolvedValueOnce(listing([{ id: "written" }]));
    vi.stubGlobal("fetch", reads);

    await expect(awaitWrittenCycle({ attempts: 3, intervalMs: 0 })).resolves.toBe(
      "written",
    );
  });
});
