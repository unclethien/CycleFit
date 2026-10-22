import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
  planRewrite,
} from "@/lib/cycles/plan-change-client";
import { HttpError } from "@/lib/query/client";

/**
 * The client-side gate in front of every plan control. Any queued row — not
 * only a failed one — keeps the controls closed, because a pending start or set
 * is written against the plan the control would move.
 */
const ready = {
  initialized: true,
  status: "saved" as const,
  pendingCount: 0,
  failedCount: 0,
  reauthRequired: false,
  reachable: true,
  snapshotStale: false,
  drainRefreshes: 0,
};

describe("planControlAvailability", () => {
  it("is ready only with an initialized, drained, reachable, signed-in queue", () => {
    expect(planControlAvailability(ready)).toBe("ready");
  });

  it("waits until the queue has been read at all", () => {
    expect(planControlAvailability({ ...ready, initialized: false })).toBe("unknown");
  });

  it("closes for any queued row, whatever its status", () => {
    for (const status of ["pending", "saving", "failed"] as const) {
      expect(planControlAvailability({ ...ready, status, pendingCount: 1 })).toBe(
        "syncing",
      );
    }
  });

  it("names the connection before the queue when both are missing", () => {
    expect(
      planControlAvailability({
        ...ready,
        status: "offline",
        pendingCount: 2,
        reachable: false,
      }),
    ).toBe("offline");
  });

  it("asks for a sign-in before anything else", () => {
    expect(
      planControlAvailability({
        ...ready,
        reauthRequired: true,
        pendingCount: 1,
        reachable: false,
      }),
    ).toBe("reauth");
  });

  it("has words for every closed state", () => {
    for (const state of ["unknown", "syncing", "offline", "reauth"] as const) {
      expect(PLAN_CONTROL_UNAVAILABLE[state].length).toBeGreaterThan(0);
    }
  });
});

/**
 * A regenerated rewrite that the connection gave up on. The server keeps
 * writing, and the draft already on screen must not be read back as the answer.
 */
describe("planRewrite", () => {
  const CYCLE = "0192f2c2-9f3a-7000-8000-000000000c01";
  const OLD = "0192f2c2-9f3a-7000-8000-000000000d01";
  const NEW = "0192f2c2-9f3a-7000-8000-000000000d02";
  const REQUEST = "0192f2c2-9f3a-7000-8000-000000000e01";
  const pace = { attempts: 4, intervalMs: 0 };

  const draft = (draftId: string) => ({
    ok: true,
    draftId,
    source: "trim",
    summary: "Ends a workout sooner.",
    warnings: [],
    fallbackReason: null,
    diff: {
      schemaVersion: 1,
      summary: { added: 0, removed: 0, changed: 0, kept: 0, moved: 0 },
      days: [],
    },
    changedExercises: [],
    dates: [],
  });
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  /** POST answers `postStatus`; each GET answers the next of `bound`. */
  function stubServer(postStatus: number, bound: (string | null)[]) {
    const reads = [...bound];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return Promise.resolve(
          postStatus === 200
            ? reply({ rewrite: draft(NEW) })
            : reply({ error: { message: "cut" } }, postStatus),
        );
      const id = reads.shift() ?? null;
      return Promise.resolve(reply({ rewrite: id === null ? null : draft(id) }));
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  const getsOf = (fetchMock: ReturnType<typeof stubServer>) =>
    fetchMock.mock.calls.filter(([, init]) => init?.method !== "POST");

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("waits for a different draft than the one it replaces after a cut request", async () => {
    const fetchMock = stubServer(524, [OLD, OLD, NEW]);

    const written = await planRewrite(
      CYCLE,
      { requestId: REQUEST, regenerate: true, replacing: OLD },
      undefined,
      pace,
    );

    expect(written.draftId).toBe(NEW);
    expect(getsOf(fetchMock)).toHaveLength(3);
  });

  it("reports the failure when only the replaced draft is ever bound", async () => {
    const fetchMock = stubServer(524, [OLD, OLD, OLD, OLD]);

    await expect(
      planRewrite(
        CYCLE,
        { requestId: REQUEST, regenerate: true, replacing: OLD },
        undefined,
        pace,
      ),
    ).rejects.toBeInstanceOf(HttpError);
    expect(getsOf(fetchMock)).toHaveLength(pace.attempts);
  });

  it("reads nothing back for a regenerate that names no draft it replaces", async () => {
    const fetchMock = stubServer(524, [NEW]);

    await expect(
      planRewrite(CYCLE, { requestId: REQUEST, regenerate: true }, undefined, pace),
    ).rejects.toBeInstanceOf(HttpError);
    expect(getsOf(fetchMock)).toHaveLength(0);
  });

  it("takes whatever is bound for a first rewrite whose request was cut", async () => {
    stubServer(524, [null, NEW]);

    const written = await planRewrite(
      CYCLE,
      { requestId: REQUEST, regenerate: false },
      undefined,
      pace,
    );

    expect(written.draftId).toBe(NEW);
  });

  it("does not read back a failure the server stated itself", async () => {
    const fetchMock = stubServer(409, [NEW]);

    await expect(
      planRewrite(
        CYCLE,
        { requestId: REQUEST, regenerate: true, replacing: OLD },
        undefined,
        pace,
      ),
    ).rejects.toBeInstanceOf(HttpError);
    expect(getsOf(fetchMock)).toHaveLength(0);
  });
});
