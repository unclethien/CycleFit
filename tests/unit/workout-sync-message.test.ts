import { describe, expect, it } from "vitest";

import { workoutSyncMessage } from "@/lib/workouts/sync-message";

/**
 * What the logger header says about sync. One line, in the five sync words,
 * counted in changes; a failure is never hidden by being offline too.
 */

describe("the logger header's sync line", () => {
  it("says nothing when connected with nothing waiting", () => {
    expect(
      workoutSyncMessage({ reachable: true, status: "saved", queued: 0, failed: 0 }),
    ).toBeNull();
  });

  it("counts changes on their way", () => {
    expect(
      workoutSyncMessage({ reachable: true, status: "saving", queued: 3, failed: 0 }),
    ).toEqual({ message: "Saving · 3 changes", tone: "now" });
    expect(
      workoutSyncMessage({ reachable: true, status: "pending", queued: 1, failed: 0 }),
    ).toEqual({ message: "Pending sync · 1 change", tone: "warn" });
  });

  it("says offline, with what is on the phone", () => {
    expect(
      workoutSyncMessage({ reachable: false, status: "offline", queued: 0, failed: 0 }),
    ).toEqual({ message: "Offline", tone: "warn" });
    expect(
      workoutSyncMessage({ reachable: false, status: "offline", queued: 1, failed: 0 }),
    ).toEqual({ message: "Offline · 1 change on this phone", tone: "warn" });
    expect(
      workoutSyncMessage({ reachable: false, status: "offline", queued: 4, failed: 0 }),
    ).toEqual({ message: "Offline · 4 changes on this phone", tone: "warn" });
  });

  it("says a failure alone while connected", () => {
    expect(
      workoutSyncMessage({ reachable: true, status: "pending", queued: 2, failed: 1 }),
    ).toEqual({ message: "Sync failed · 1 change", tone: "failed" });
  });

  it("says the failure first and then that the phone is offline, in one line", () => {
    expect(
      workoutSyncMessage({ reachable: false, status: "offline", queued: 0, failed: 1 }),
    ).toEqual({ message: "Sync failed · 1 change · Offline", tone: "failed" });
    expect(
      workoutSyncMessage({ reachable: false, status: "offline", queued: 2, failed: 3 }),
    ).toEqual({
      message: "Sync failed · 3 changes · Offline · 2 changes on this phone",
      tone: "failed",
    });
  });
});
