import { describe, expect, it } from "vitest";

import {
  editCheckinDraft,
  emptyCheckinDraft,
  mergeCheckinDraft,
  projectCheckin,
  type CheckinBaseline,
  type CheckinProjectionInput,
} from "@/lib/checkins/projection";
import type { CheckinRead } from "@/lib/checkins/contract";
import type { PendingOp, PendingOpStatus } from "@/lib/offline/db";
import { CHECKIN_QUEUE_GROUP } from "@/lib/offline/queue";

/**
 * What a device believes one day's check-in holds, from the server's answer and
 * the check-ins still waiting in its own queue.
 *
 * The distinction everything here protects is between "known to be empty" and
 * "not known". A form that shows the second as the first invites the person to
 * leave it blank, and a whole-form save would then write the blank over an
 * answer the device simply never loaded.
 */

const OWNER = "01936b3c-0000-7000-8000-0000000000a1";
const OTHER_OWNER = "01936b3c-0000-7000-8000-0000000000b1";
const DATE = "2026-09-23";

function id(n: number): string {
  return `01936b3c-0000-7000-8000-${n.toString().padStart(12, "0")}`;
}

function op(
  seq: number,
  payload: Record<string, unknown>,
  status: PendingOpStatus = "pending",
): PendingOp {
  return {
    seq,
    opId: id(1000 + seq),
    kind: "checkin",
    queueGroup: CHECKIN_QUEUE_GROUP,
    entityId: id(2000 + seq),
    payload,
    createdAt: seq,
    status,
    attempts: status === "failed" ? 1 : 0,
    lastError: status === "failed" ? "Refused" : null,
    lastAttemptAt: null,
  };
}

function baseline(
  read: Partial<CheckinRead> = {},
  overrides: Partial<Omit<CheckinBaseline, "read">> = {},
): CheckinBaseline {
  return {
    ownerId: OWNER,
    date: DATE,
    requestedAt: 100,
    read: { date: DATE, checkin: null, bodyweightKg: null, ...read },
    ...overrides,
  };
}

function project(input: Partial<CheckinProjectionInput> = {}) {
  return projectCheckin({
    ownerId: OWNER,
    date: DATE,
    baseline: null,
    queue: { ownerId: OWNER, ops: [] },
    ...input,
  });
}

const STORED: CheckinRead = {
  date: DATE,
  checkin: { energy: 4, soreness: 2, sleepQuality: 3, notes: "Stiff" },
  bodyweightKg: 81.5,
};

describe("the server baseline", () => {
  it("reports every field as unknown when no answer could be loaded", () => {
    const projection = project();

    expect(projection.baseline).toBe("missing");
    for (const field of Object.values(projection.fields)) {
      expect(field.confirmed).toEqual({ kind: "unknown" });
      expect(field.projected).toEqual({ kind: "unknown" });
      expect(field.queued).toBeNull();
    }
  });

  it("reports a day with nothing stored as known-empty, not unknown", () => {
    const projection = project({ baseline: baseline() });

    expect(projection.baseline).toBe("loaded");
    for (const field of Object.values(projection.fields)) {
      expect(field.confirmed).toEqual({ kind: "empty" });
      expect(field.projected).toEqual({ kind: "empty" });
    }
  });

  it("carries stored answers and a stored null apart", () => {
    const projection = project({
      baseline: baseline({
        checkin: { energy: 4, soreness: null, sleepQuality: 3, notes: null },
        bodyweightKg: 81.5,
      }),
    });

    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 4 });
    expect(projection.fields.soreness.projected).toEqual({ kind: "empty" });
    expect(projection.fields.sleepQuality.projected).toEqual({
      kind: "value",
      value: 3,
    });
    expect(projection.fields.notes.projected).toEqual({ kind: "empty" });
    expect(projection.fields.bodyweightKg.projected).toEqual({
      kind: "value",
      value: 81.5,
    });
  });

  it("ignores a baseline read for another date", () => {
    const projection = project({
      baseline: baseline({ ...STORED, date: "2026-09-22" }, { date: "2026-09-22" }),
    });

    expect(projection.baseline).toBe("missing");
    expect(projection.fields.energy.projected).toEqual({ kind: "unknown" });
  });

  it("ignores a baseline whose body names another date than its key", () => {
    // Belt and braces: the fetch refuses this already, but the projection must
    // not trust a baseline because of who built it.
    const projection = project({
      baseline: baseline({ ...STORED, date: "2026-09-22" }),
    });

    expect(projection.baseline).toBe("missing");
  });

  it("ignores a baseline read for another owner", () => {
    const projection = project({
      baseline: baseline(STORED, { ownerId: OTHER_OWNER }),
    });

    expect(projection.baseline).toBe("missing");
    expect(projection.fields.notes.projected).toEqual({ kind: "unknown" });
  });
});

describe("queued check-ins on top of the baseline", () => {
  it("lets an old sparse operation change only the fields it names", () => {
    // Queued by a build that only ever sent answered fields.
    const projection = project({
      baseline: baseline(STORED),
      queue: { ownerId: OWNER, ops: [op(1, { date: DATE, energy: 1 })] },
    });

    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 1 });
    expect(projection.fields.energy.confirmed).toEqual({ kind: "value", value: 4 });
    expect(projection.fields.energy.queued).toBe("pending");
    expect(projection.fields.soreness.projected).toEqual({ kind: "value", value: 2 });
    expect(projection.fields.sleepQuality.projected).toEqual({
      kind: "value",
      value: 3,
    });
    expect(projection.fields.notes.projected).toEqual({
      kind: "value",
      value: "Stiff",
    });
    expect(projection.fields.soreness.queued).toBeNull();
  });

  it("clears exactly the field an explicit null names", () => {
    const projection = project({
      baseline: baseline(STORED),
      queue: { ownerId: OWNER, ops: [op(1, { date: DATE, soreness: null })] },
    });

    expect(projection.fields.soreness.projected).toEqual({ kind: "empty" });
    expect(projection.fields.soreness.queued).toBe("pending");
    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 4 });
    expect(projection.fields.notes.projected).toEqual({
      kind: "value",
      value: "Stiff",
    });
  });

  it("keeps the weight when an operation omits it and replaces it when one sends it", () => {
    const kept = project({
      baseline: baseline(STORED),
      queue: { ownerId: OWNER, ops: [op(1, { date: DATE, energy: 3 })] },
    });
    expect(kept.fields.bodyweightKg.projected).toEqual({ kind: "value", value: 81.5 });
    expect(kept.fields.bodyweightKg.queued).toBeNull();

    const replaced = project({
      baseline: baseline(STORED),
      queue: { ownerId: OWNER, ops: [op(1, { date: DATE, bodyweightKg: 80.25 })] },
    });
    expect(replaced.fields.bodyweightKg.projected).toEqual({
      kind: "value",
      value: 80.25,
    });
    expect(replaced.fields.energy.projected).toEqual({ kind: "value", value: 4 });
  });

  it("applies several operations in queue order, not in the order handed in", () => {
    const projection = project({
      baseline: baseline(STORED),
      queue: {
        ownerId: OWNER,
        ops: [
          op(7, { date: DATE, energy: 2, notes: null }),
          op(3, { date: DATE, energy: 5, notes: "First" }),
          op(5, { date: DATE, notes: "Second" }),
        ],
      },
    });

    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 2 });
    expect(projection.fields.notes.projected).toEqual({ kind: "empty" });
    expect(projection.ops.map((entry) => entry.seq)).toEqual([3, 5, 7]);
    expect(projection.ops.map((entry) => entry.fields)).toEqual([
      ["energy", "notes"],
      ["notes"],
      ["energy", "notes"],
    ]);
  });

  it("ignores check-ins queued for another date and operations of other kinds", () => {
    const projection = project({
      baseline: baseline(STORED),
      queue: {
        ownerId: OWNER,
        ops: [
          op(1, { date: "2026-09-22", energy: 1 }),
          {
            ...op(2, { painFlag: true }),
            kind: "flag_pain",
            queueGroup: id(99),
          },
        ],
      },
    });

    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 4 });
    expect(projection.ops).toEqual([]);
  });

  it("ignores a queue that belongs to another owner", () => {
    const projection = project({
      baseline: baseline(STORED),
      queue: { ownerId: OTHER_OWNER, ops: [op(1, { date: DATE, energy: 1 })] },
    });

    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 4 });
    expect(projection.ops).toEqual([]);
  });

  it("skips a row that no longer parses rather than guessing what it meant", () => {
    const projection = project({
      baseline: baseline(STORED),
      queue: { ownerId: OWNER, ops: [op(1, { date: DATE, energy: 9 })] },
    });

    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 4 });
    expect(projection.ops).toEqual([]);
  });

  it("makes queued fields known with no baseline and leaves the rest unknown", () => {
    // Offline with nothing loaded: only what this device itself queued is known,
    // which is what lets an editor offer a partial edit and nothing more.
    const projection = project({
      queue: {
        ownerId: OWNER,
        ops: [op(1, { date: DATE, energy: 3, soreness: null })],
      },
    });

    expect(projection.baseline).toBe("missing");
    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 3 });
    expect(projection.fields.soreness.projected).toEqual({ kind: "empty" });
    expect(projection.fields.energy.confirmed).toEqual({ kind: "unknown" });
    expect(projection.fields.sleepQuality.projected).toEqual({ kind: "unknown" });
    expect(projection.fields.notes.projected).toEqual({ kind: "unknown" });
    expect(projection.fields.bodyweightKg.projected).toEqual({ kind: "unknown" });
  });
});

describe("queue status", () => {
  it("keeps a failed operation visible without counting it as confirmed", () => {
    const projection = project({
      baseline: baseline(STORED),
      queue: { ownerId: OWNER, ops: [op(1, { date: DATE, energy: 1 }, "failed")] },
    });

    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 1 });
    expect(projection.fields.energy.confirmed).toEqual({ kind: "value", value: 4 });
    expect(projection.fields.energy.queued).toBe("failed");
    expect(projection.ops).toEqual([
      {
        opId: id(1001),
        seq: 1,
        status: "failed",
        blockedByFailure: false,
        lastError: "Refused",
        fields: ["energy"],
      },
    ]);
  });

  it("reports the most urgent status among the operations touching a field", () => {
    const projection = project({
      baseline: baseline(STORED),
      queue: {
        ownerId: OWNER,
        ops: [
          op(1, { date: DATE, energy: 1 }, "failed"),
          op(2, { date: DATE, energy: 2, soreness: 1 }, "pending"),
          op(3, { date: DATE, sleepQuality: 5 }, "sending"),
        ],
      },
    });

    // The later value is what the device will hold if the failure is retried,
    // but the field is still not on its way anywhere.
    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 2 });
    expect(projection.fields.energy.queued).toBe("failed");
    expect(projection.fields.soreness.queued).toBe("pending");
    expect(projection.fields.sleepQuality.queued).toBe("sending");
  });

  it("ranks failed above sending, and sending above pending, on one field", () => {
    const projection = project({
      baseline: baseline(STORED),
      queue: {
        ownerId: OWNER,
        ops: [
          op(1, { date: DATE, energy: 1, notes: "first" }, "sending"),
          op(2, { date: DATE, energy: 2 }, "failed"),
          op(3, { date: DATE, notes: "second" }, "pending"),
        ],
      },
    });

    // One row on its way does not make a field touched by a parked row safe.
    expect(projection.fields.energy.queued).toBe("failed");
    expect(projection.fields.notes.queued).toBe("sending");
  });

  it("marks work queued behind a parked check-in as blocked, whatever its date", () => {
    // Every check-in shares one queue group and a failure halts the group, so
    // yesterday's parked check-in holds today's back too.
    const projection = project({
      baseline: baseline(STORED),
      queue: {
        ownerId: OWNER,
        ops: [
          op(1, { date: "2026-09-22", energy: 1 }, "failed"),
          op(2, { date: DATE, energy: 2 }),
        ],
      },
    });

    expect(projection.ops).toEqual([
      expect.objectContaining({ seq: 2, status: "pending", blockedByFailure: true }),
    ]);
  });
});

describe("operations that left the queue after the baseline was requested", () => {
  it("makes the fields they touched unknown until a later read covers them", () => {
    // Delivered — or discarded — while a read that began before it was still
    // in flight. Either way the baseline cannot say what the field holds now.
    const projection = project({
      baseline: baseline(STORED, { requestedAt: 100 }),
      departed: [{ opId: id(1), fields: ["energy", "bodyweightKg"], goneAt: 200 }],
    });

    expect(projection.fields.energy.confirmed).toEqual({ kind: "unknown" });
    expect(projection.fields.energy.projected).toEqual({ kind: "unknown" });
    expect(projection.fields.bodyweightKg.projected).toEqual({ kind: "unknown" });
    expect(projection.fields.soreness.projected).toEqual({ kind: "value", value: 2 });
  });

  it("forgets a departure the baseline was requested after", () => {
    const projection = project({
      baseline: baseline(STORED, { requestedAt: 300 }),
      departed: [{ opId: id(1), fields: ["energy"], goneAt: 200 }],
    });

    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 4 });
  });

  it("still lets a later queued operation make the field known again", () => {
    const projection = project({
      baseline: baseline(STORED, { requestedAt: 100 }),
      departed: [{ opId: id(1), fields: ["energy"], goneAt: 200 }],
      queue: { ownerId: OWNER, ops: [op(4, { date: DATE, energy: 5 })] },
    });

    expect(projection.fields.energy.confirmed).toEqual({ kind: "unknown" });
    expect(projection.fields.energy.projected).toEqual({ kind: "value", value: 5 });
  });
});

describe("merging into an editor's draft", () => {
  const loaded = () =>
    project({
      baseline: baseline(STORED),
      queue: { ownerId: OWNER, ops: [op(1, { date: DATE, soreness: null })] },
    });

  it("fills every field the person has not touched from the projection", () => {
    const merged = mergeCheckinDraft(emptyCheckinDraft(OWNER, DATE), loaded());

    expect(merged.fields).toEqual({
      energy: { kind: "value", value: 4 },
      soreness: { kind: "empty" },
      sleepQuality: { kind: "value", value: 3 },
      notes: { kind: "value", value: "Stiff" },
      bodyweightKg: { kind: "value", value: 81.5 },
    });
    expect(merged.edited.size).toBe(0);
  });

  it("never replaces a field the person has edited", () => {
    let draft = emptyCheckinDraft(OWNER, DATE);
    draft = editCheckinDraft(draft, "energy", { kind: "value", value: 1 });
    draft = editCheckinDraft(draft, "notes", { kind: "empty" });

    const merged = mergeCheckinDraft(draft, loaded());

    expect(merged.fields.energy).toEqual({ kind: "value", value: 1 });
    expect(merged.fields.notes).toEqual({ kind: "empty" });
    expect(merged.fields.sleepQuality).toEqual({ kind: "value", value: 3 });
    expect([...merged.edited].sort()).toEqual(["energy", "notes"]);
  });

  it("refuses a projection for another date or owner", () => {
    const draft = emptyCheckinDraft(OWNER, "2026-09-24");
    expect(mergeCheckinDraft(draft, loaded())).toBe(draft);

    const foreign = emptyCheckinDraft(OTHER_OWNER, DATE);
    expect(mergeCheckinDraft(foreign, loaded())).toBe(foreign);
  });

  it("returns the same draft when nothing would change, so render-time merges settle", () => {
    const once = mergeCheckinDraft(emptyCheckinDraft(OWNER, DATE), loaded());
    expect(mergeCheckinDraft(once, loaded())).toBe(once);
  });
});
