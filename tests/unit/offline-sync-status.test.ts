import { describe, expect, it } from "vitest";

import type { PendingOp, PendingOpStatus } from "@/lib/offline/db";
import {
  deriveSyncStatus,
  SYNC_STATUS_LABELS,
  type SyncStatus,
} from "@/lib/offline/sync-status";

/**
 * The state table in docs/OFFLINE_SYNC.md §8.
 *
 * Worth a table-driven test rather than prose assertions because the states are
 * not independent: several can be true of one queue at once, and which one a user
 * is shown is entirely a question of precedence. The rule that must never break is
 * PRODUCT_SPEC §14's — nothing may report "Saved" while unsent work exists.
 */

let seq = 0;

function op(status: PendingOpStatus, queueGroup = "session-a"): PendingOp {
  seq += 1;
  return {
    seq,
    opId: `op-${seq}`,
    kind: "complete_set",
    queueGroup,
    entityId: `set-${seq}`,
    payload: {},
    createdAt: 1_700_000_000_000 + seq,
    status,
    attempts: 0,
    lastError: null,
    lastAttemptAt: null,
  };
}

describe("deriveSyncStatus", () => {
  const cases: {
    name: string;
    ops: PendingOpStatus[];
    reachable: boolean;
    expected: SyncStatus;
  }[] = [
    { name: "an empty queue online", ops: [], reachable: true, expected: "saved" },
    {
      name: "an empty queue offline — nothing is waiting, so nothing is unsaved",
      ops: [],
      reachable: false,
      expected: "saved",
    },
    {
      name: "one operation in flight",
      ops: ["sending"],
      reachable: true,
      expected: "saving",
    },
    {
      name: "work waiting with a connection",
      ops: ["pending"],
      reachable: true,
      expected: "pending",
    },
    {
      name: "work waiting with no connection",
      ops: ["pending"],
      reachable: false,
      expected: "offline",
    },
    {
      name: "a parked operation outranks the ones still waiting behind it",
      ops: ["failed", "pending"],
      reachable: true,
      expected: "failed",
    },
    {
      name: "a parked operation outranks one in flight — the group is stuck regardless",
      ops: ["sending", "failed"],
      reachable: true,
      expected: "failed",
    },
    {
      name: "a parked operation outranks being offline, because it needs a person",
      ops: ["failed"],
      reachable: false,
      expected: "failed",
    },
    {
      name: "something on the wire outranks work merely waiting",
      ops: ["pending", "sending"],
      reachable: true,
      expected: "saving",
    },
    {
      name: "something on the wire is reported as such even if onLine went false mid-request",
      ops: ["sending", "pending"],
      reachable: false,
      expected: "saving",
    },
  ];

  for (const testCase of cases) {
    it(`reports ${testCase.expected} for ${testCase.name}`, () => {
      expect(
        deriveSyncStatus({
          ops: testCase.ops.map((status) => op(status)),
          reachable: testCase.reachable,
        }),
      ).toBe(testCase.expected);
    });
  }

  it("never reports saved while any operation is queued", () => {
    const statuses: PendingOpStatus[] = ["pending", "sending", "failed"];

    for (const status of statuses) {
      for (const reachable of [true, false]) {
        expect(deriveSyncStatus({ ops: [op(status)], reachable })).not.toBe("saved");
      }
    }
  });

  it("ignores which group the work belongs to", () => {
    // The aggregate badge spans every session (§8). A queue holding one pending
    // operation per session is in the same state as one holding two in one.
    expect(
      deriveSyncStatus({
        ops: [op("pending", "session-a"), op("pending", "checkin")],
        reachable: true,
      }),
    ).toBe("pending");
  });
});

describe("labels", () => {
  it("names every state exactly once", () => {
    const labels = Object.values(SYNC_STATUS_LABELS);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toHaveLength(5);
  });
});
