import { afterEach, describe, expect, it, vi } from "vitest";

import {
  awaitWrittenCycle,
  mayHaveLandedAnyway,
  planOrAwaitDraft,
  type PlannerStatus,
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

describe("planOrAwaitDraft", () => {
  const pace = { attempts: 4, intervalMs: 0 };
  const idle = (cycleId: string | null): PlannerStatus => ({
    planning: false,
    cycleId,
  });

  it("returns the answer of a request that finished", async () => {
    const send = vi.fn().mockResolvedValue({ cycleId: "new", existing: false });
    const read = vi.fn();

    await expect(planOrAwaitDraft(send, read, null, pace)).resolves.toEqual({
      cycleId: "new",
      existing: false,
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("waits for the draft a cut request left behind", async () => {
    const send = vi.fn().mockRejectedValue(new HttpError(524, "timeout"));
    const read = vi
      .fn<() => Promise<PlannerStatus>>()
      .mockResolvedValueOnce({ planning: true, cycleId: null })
      .mockResolvedValueOnce(idle("written"));

    await expect(planOrAwaitDraft(send, read, null, pace)).resolves.toEqual({
      cycleId: "written",
      existing: false,
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it("does not take the draft being replaced for the answer", async () => {
    const send = vi.fn().mockRejectedValue(new HttpError(524, "timeout"));
    const read = vi
      .fn<() => Promise<PlannerStatus>>()
      .mockResolvedValueOnce({ planning: true, cycleId: "old" })
      .mockResolvedValueOnce(idle("old"))
      .mockResolvedValueOnce({ planning: true, cycleId: "old" })
      .mockResolvedValueOnce(idle("fresh"));

    await expect(planOrAwaitDraft(send, read, "old", pace)).resolves.toEqual({
      cycleId: "fresh",
      existing: false,
    });
  });

  it("reports the original failure when no draft ever shows up", async () => {
    const failure = new HttpError(524, "timeout");
    const send = vi.fn().mockRejectedValue(failure);
    const read = vi.fn<() => Promise<PlannerStatus>>().mockResolvedValue(idle(null));

    await expect(planOrAwaitDraft(send, read, null, pace)).rejects.toBe(failure);
    // Idle with nothing new, then one grace read, then the failure: not the whole budget.
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("takes a draft that lands on the grace read", async () => {
    const send = vi.fn().mockRejectedValue(new HttpError(524, "timeout"));
    const read = vi
      .fn<() => Promise<PlannerStatus>>()
      .mockResolvedValueOnce(idle(null))
      .mockResolvedValueOnce(idle("written"));

    await expect(planOrAwaitDraft(send, read, null, pace)).resolves.toEqual({
      cycleId: "written",
      existing: false,
    });
  });

  it("keeps waiting for as long as the planner is busy", async () => {
    const send = vi.fn().mockRejectedValue(new HttpError(524, "timeout"));
    const read = vi
      .fn<() => Promise<PlannerStatus>>()
      .mockResolvedValueOnce(idle(null))
      .mockResolvedValueOnce({ planning: true, cycleId: null })
      .mockResolvedValueOnce({ planning: true, cycleId: null })
      .mockResolvedValueOnce(idle("written"));

    await expect(planOrAwaitDraft(send, read, null, pace)).resolves.toEqual({
      cycleId: "written",
      existing: false,
    });
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("takes the draft of the run that finished between the conflict and the first read", async () => {
    const send = vi.fn().mockRejectedValue(new HttpError(409, "planning"));
    const read = vi
      .fn<() => Promise<PlannerStatus>>()
      .mockResolvedValue(idle("written"));

    await expect(planOrAwaitDraft(send, read, null, pace)).resolves.toEqual({
      cycleId: "written",
      existing: false,
    });
    expect(read).toHaveBeenCalledOnce();
  });

  it("does not take the draft being replaced for the answer to a conflict", async () => {
    const conflict = new HttpError(409, "planning");
    const send = vi.fn().mockRejectedValue(conflict);
    const read = vi.fn<() => Promise<PlannerStatus>>().mockResolvedValue(idle("old"));

    await expect(planOrAwaitDraft(send, read, "old", pace)).rejects.toBe(conflict);
  });

  it("waits through a conflict only while the planner is busy", async () => {
    const send = vi.fn().mockRejectedValue(new HttpError(409, "planning"));
    const read = vi
      .fn<() => Promise<PlannerStatus>>()
      .mockResolvedValueOnce({ planning: true, cycleId: null })
      .mockResolvedValueOnce(idle("written"));

    await expect(planOrAwaitDraft(send, read, null, pace)).resolves.toEqual({
      cycleId: "written",
      existing: false,
    });
  });

  it("lets a conflict stand when nothing is being planned and no new draft waits", async () => {
    const conflict = new HttpError(409, "already active");
    const send = vi.fn().mockRejectedValue(conflict);
    const read = vi.fn<() => Promise<PlannerStatus>>().mockResolvedValue(idle(null));

    await expect(planOrAwaitDraft(send, read, null, pace)).rejects.toBe(conflict);
    expect(read).toHaveBeenCalledOnce();
  });

  it("lets a conflict stand when the read fails", async () => {
    const conflict = new HttpError(409, "planning");
    const send = vi.fn().mockRejectedValue(conflict);
    const read = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(planOrAwaitDraft(send, read, null, pace)).rejects.toBe(conflict);
  });

  it("does not wait on a failure the server stated itself", async () => {
    const refused = new HttpError(400, "bad date");
    const send = vi.fn().mockRejectedValue(refused);
    const read = vi.fn();

    await expect(planOrAwaitDraft(send, read, null, pace)).rejects.toBe(refused);
    expect(read).not.toHaveBeenCalled();
  });

  it("stops reading once the caller has gone", async () => {
    const failure = new HttpError(524, "timeout");
    const send = vi.fn().mockRejectedValue(failure);
    const controller = new AbortController();
    const read = vi.fn<() => Promise<PlannerStatus>>().mockImplementation(async () => {
      controller.abort();
      return { planning: true, cycleId: null };
    });

    await expect(
      planOrAwaitDraft(
        send,
        read,
        null,
        { attempts: 10, intervalMs: 0 },
        controller.signal,
      ),
    ).rejects.toBe(failure);
    expect(read).toHaveBeenCalledOnce();
  });
});
