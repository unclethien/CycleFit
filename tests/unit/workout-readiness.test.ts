import { describe, expect, it } from "vitest";

import type { ShellReadiness } from "@/lib/offline/shell-readiness";
import type { SnapshotRefreshMeta } from "@/lib/offline/db";
import {
  evaluateWorkoutReadiness,
  localDateInZone,
  msUntilNextLocalMidnight,
  type WorkoutReadinessInput,
} from "@/lib/offline/workout-readiness";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

/**
 * What "today's workout is on this device" is allowed to mean.
 *
 * Every case here is a combination the screen cannot produce on demand: a copy
 * saved for yesterday, a copy belonging to the account that used this browser
 * before, a profile zone the device does not share, a worker that answered
 * without the route the app boots from. The status is derived from those
 * inputs and never stored, so this is the whole of the decision.
 */

const OWNER = "01936b3c-0000-7000-8000-0000000000a1";
const OTHER_OWNER = "01936b3c-0000-7000-8000-0000000000b1";

/** 18:30 in Chicago and 08:30 the NEXT day in Tokyo, whatever this machine is. */
const NOW = new Date("2026-09-13T23:30:00.000Z");

const READY_SHELL: ShellReadiness = {
  status: "checked",
  buildId: "build-1",
  entries: [
    { url: "/today", kind: "route", cached: true },
    { url: "/workout", kind: "route", cached: true },
    { url: "/~offline", kind: "route", cached: true },
  ],
  missing: [],
  complete: true,
};

const META: SnapshotRefreshMeta = {
  issuedGeneration: 4,
  committedGeneration: 4,
  requestId: "01936b3c-0000-7000-8000-00000000c001",
  outcome: { kind: "committed", at: NOW.getTime() - 1_000 },
};

type PlanOverrides = {
  date?: string;
  isRest?: boolean;
};

function planFor(overrides: PlanOverrides = {}) {
  return {
    cycleId: "018f9c3a-0000-7000-8000-000000000002",
    planRevision: 3,
    cycleStartsOn: "2026-09-07",
    date: overrides.date ?? "2026-09-14",
    dayOffset: 7,
    workoutDayId: "018f9c3a-0000-7000-8000-000000000003",
    name: "Upper A",
    isRest: overrides.isRest ?? false,
    estimatedMinutes: 45,
    notes: null,
    groups: [],
    plannedExercises: [],
    progress: { sessionsDone: 2, streakWeeks: 1 },
  };
}

function activeSession() {
  return {
    id: "018f9c3a-0000-7000-8000-0000000000f1",
    cycleId: "018f9c3a-0000-7000-8000-000000000002",
    workoutDayId: "018f9c3a-0000-7000-8000-000000000003",
    startedAt: "2026-09-13T15:00:00.000Z",
    timezone: "Asia/Tokyo",
    energy: null,
    soreness: null,
    notes: null,
    exerciseLogs: [],
  };
}

/**
 * Parsed rather than cast, because that is how a snapshot reaches this check:
 * off the disk and through the same schema, defaults and all.
 */
function snapshotFor(
  overrides: {
    todayPlan?: ReturnType<typeof planFor> | null;
    timezone?: string | null | "absent";
    withActiveSession?: boolean;
  } = {},
) {
  const zone = overrides.timezone ?? "Asia/Tokyo";

  return workoutSnapshotSchema.parse({
    activeSession: overrides.withActiveSession ? activeSession() : null,
    todayPlan: overrides.todayPlan === undefined ? planFor() : overrides.todayPlan,
    exerciseNames: [],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      ...(zone === "absent" ? {} : { timezone: zone }),
    },
  });
}

function evaluate(overrides: Partial<WorkoutReadinessInput> = {}) {
  return evaluateWorkoutReadiness({
    snapshot: snapshotFor(),
    meta: META,
    ownerId: OWNER,
    expectedOwnerId: OWNER,
    shell: READY_SHELL,
    now: NOW,
    production: true,
    ...overrides,
  });
}

function codes(readiness: ReturnType<typeof evaluate>): string[] {
  return readiness.reasons.map((reason) => reason.code);
}

describe("a copy that passes every check", () => {
  it("is available, and says when it was checked rather than how fresh it is", () => {
    const readiness = evaluate();

    expect(readiness.status).toBe("available");
    expect(readiness.reasons).toEqual([]);
    expect(readiness.checkedAt).toBe(NOW.getTime());
    expect(readiness.snapshotDate).toBe("2026-09-14");
    expect(readiness.today).toBe("2026-09-14");
    expect(readiness.shellBuildId).toBe("build-1");
  });

  it("reads the date in the profile's zone, not the device's", () => {
    // The same instant is the 13th in Chicago and the 14th in Tokyo. A device
    // travelling with its owner must not decide the day for itself.
    expect(localDateInZone("America/Chicago", NOW)).toBe("2026-09-13");
    expect(localDateInZone("Asia/Tokyo", NOW)).toBe("2026-09-14");

    expect(evaluate({ snapshot: snapshotFor({ timezone: "Asia/Tokyo" }) }).status).toBe(
      "available",
    );
    expect(
      evaluate({
        snapshot: snapshotFor({
          timezone: "America/Chicago",
          todayPlan: planFor({ date: "2026-09-14" }),
        }),
      }).status,
    ).toBe("stale");
  });
});

describe("nothing planned", () => {
  it("reads a rest day as neutral rather than as a missing cache", () => {
    const readiness = evaluate({
      snapshot: snapshotFor({ todayPlan: planFor({ isRest: true }) }),
    });

    expect(readiness.status).toBe("rest");
    expect(codes(readiness)).toEqual(["rest-day"]);
  });

  it("reads no plan at all as neutral too", () => {
    const readiness = evaluate({ snapshot: snapshotFor({ todayPlan: null }) });

    expect(readiness.status).toBe("rest");
    expect(codes(readiness)).toEqual(["no-plan"]);
  });
});

describe("a copy for another day", () => {
  it("is stale even when it was read a moment ago, and names the saved date", () => {
    const readiness = evaluate({
      snapshot: snapshotFor({ todayPlan: planFor({ date: "2026-09-13" }) }),
    });

    expect(readiness.status).toBe("stale");
    expect(codes(readiness)).toContain("copy-for-another-day");
    expect(readiness.reasons[0]?.message).toContain("2026-09-13");
    // Stale is about the plan, never about the device's ability to log.
    expect(readiness.reasons[0]?.message).toContain("Logging still works");
  });

  it("still describes the workout already under way as resumable", () => {
    const readiness = evaluate({
      snapshot: snapshotFor({
        todayPlan: planFor({ date: "2026-09-13" }),
        withActiveSession: true,
      }),
    });

    expect(readiness.status).toBe("stale");
    expect(codes(readiness)).toContain("session-resumable");
    expect(readiness.resumableSessionId).toBe("018f9c3a-0000-7000-8000-0000000000f1");
  });

  it("crosses into stale at midnight in the profile's zone", () => {
    const untilMidnight = msUntilNextLocalMidnight("Asia/Tokyo", NOW);
    // 08:30 in Tokyo leaves fifteen and a half hours of the day.
    expect(untilMidnight).toBe(15.5 * 3_600_000);

    const afterRollover = new Date(NOW.getTime() + untilMidnight);
    expect(localDateInZone("Asia/Tokyo", afterRollover)).toBe("2026-09-15");
    expect(evaluate({ now: afterRollover }).status).toBe("stale");
  });
});

describe("a copy that is not this account's", () => {
  it("reads as missing rather than as somebody else's workout", () => {
    const readiness = evaluate({ ownerId: OTHER_OWNER, expectedOwnerId: OWNER });

    expect(readiness.status).toBe("missing");
    expect(codes(readiness)).toEqual(["owner-mismatch"]);
  });

  it("separates a store it could not attribute from somebody else's copy", () => {
    // Null is "this device's saved data could not be matched to an account",
    // which is not the same sentence as "this belongs to someone else" and
    // must not borrow it.
    const unattributed = evaluate({ ownerId: null, expectedOwnerId: OWNER });

    expect(unattributed.status).toBe("missing");
    expect(codes(unattributed)).toEqual(["database-not-this-owner"]);
    expect(unattributed.reasons[0]?.message).not.toContain("different account");
  });

  it("reads as missing when there is no copy at all", () => {
    const readiness = evaluate({ snapshot: null });

    expect(readiness.status).toBe("missing");
    expect(codes(readiness)).toEqual(["no-local-copy"]);
  });

  it("reads a copy that no longer validates as no copy", () => {
    // What `readSnapshot` hands back for a row this build cannot parse: null.
    const parsed = workoutSnapshotSchema.safeParse({
      activeSession: null,
      todayPlan: null,
      exerciseNames: "not an array",
      preferences: { unitSystem: "metric", effortScale: "rir" },
    });
    expect(parsed.success).toBe(false);

    expect(evaluate({ snapshot: null }).status).toBe("missing");
  });
});

describe("a copy cached before the zone was carried", () => {
  it("cannot claim the date, and says so without blocking logging", () => {
    const readiness = evaluate({ snapshot: snapshotFor({ timezone: "absent" }) });

    expect(readiness.status).toBe("partial");
    expect(codes(readiness)).toEqual(["unknown-zone"]);
    expect(readiness.today).toBeNull();
    expect(readiness.profileTimeZone).toBeNull();
    expect(readiness.reasons[0]?.message).toContain("Logging still works");
  });

  it("treats a stored zone this runtime cannot use as no zone", () => {
    const readiness = evaluate({
      snapshot: snapshotFor({ timezone: "Mars/Olympus_Mons" }),
    });

    expect(readiness.status).toBe("partial");
    expect(codes(readiness)).toEqual(["unknown-zone"]);
  });
});

describe("the app files the shell boots from", () => {
  it("is partial, naming what is missing, when the worker is short an entry", () => {
    const readiness = evaluate({
      shell: {
        status: "checked",
        buildId: "build-2",
        entries: [{ url: "/today", kind: "route", cached: true }],
        missing: ["/~offline"],
        complete: false,
      },
    });

    expect(readiness.status).toBe("partial");
    expect(codes(readiness)).toEqual(["shell-incomplete"]);
    expect(readiness.reasons[0]?.message).toContain("/~offline");
    expect(readiness.missingShellEntries).toEqual(["/~offline"]);
  });

  it("never reads as available without a controlling worker's answer", () => {
    for (const status of [
      "no-controller",
      "timeout",
      "invalid",
      "unsupported",
    ] as const) {
      const readiness = evaluate({ shell: { status } });
      expect(readiness.status).toBe("partial");
      expect(codes(readiness)).toEqual(["shell-unavailable"]);
    }
  });

  it("explains itself instead of blaming the device outside production", () => {
    const readiness = evaluate({
      shell: { status: "no-controller" },
      production: false,
    });

    expect(readiness.status).toBe("partial");
    expect(codes(readiness)).toEqual(["shell-checks-unavailable"]);
    expect(readiness.reasons[0]?.message).toContain("development");
  });

  it("is still checking while the worker has not answered", () => {
    const readiness = evaluate({ shell: "pending" });

    expect(readiness.status).toBe("checking");
    expect(readiness.reasons).toEqual([]);
  });
});

describe("storage that cannot be read", () => {
  it("is an error with the failure named, not a missing copy", () => {
    const readiness = evaluate({ storageError: "QuotaExceededError" });

    expect(readiness.status).toBe("error");
    expect(codes(readiness)).toEqual(["storage-unreadable"]);
    expect(readiness.reasons[0]?.message).toContain("QuotaExceededError");
  });
});

describe("a refresh that did not reach the server", () => {
  const FAILED_META: SnapshotRefreshMeta = {
    ...META,
    outcome: {
      kind: "failed",
      at: NOW.getTime() - 5_000,
      error: "Failed to fetch",
    },
  };

  it("says the newer copy never arrived, without unsaying what is on the device", () => {
    const readiness = evaluate({ meta: FAILED_META });

    // The copy on this device is still today's and still passed every check;
    // what failed was the attempt to find out whether a newer one exists.
    expect(readiness.status).toBe("available");
    expect(codes(readiness)).toEqual(["last-refresh-failed"]);
    expect(readiness.reasons[0]?.message).toContain("this copy was kept");
  });

  it("says nothing extra once a later refresh has committed", () => {
    expect(codes(evaluate())).toEqual([]);
  });

  it("keeps saying it beside a copy that is already out of date", () => {
    const readiness = evaluate({
      meta: FAILED_META,
      snapshot: snapshotFor({ todayPlan: planFor({ date: "2026-09-13" }) }),
    });

    expect(readiness.status).toBe("stale");
    expect(codes(readiness)).toContain("last-refresh-failed");
  });
});
