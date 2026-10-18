import { describe, expect, it } from "vitest";
import {
  PLAN_CONTROL_UNAVAILABLE,
  planControlAvailability,
} from "@/lib/cycles/plan-change-client";

/**
 * The client-side gate in front of every plan control. Any queued row — not
 * only a failed one — keeps the controls closed, because a pending start or set
 * is written against the plan the control would move.
 */
const ready = {
  initialized: true,
  status: "saved" as const,
  pendingCount: 0,
  reauthRequired: false,
  reachable: true,
  snapshotStale: false,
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
