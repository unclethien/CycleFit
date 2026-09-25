import { describe, expect, it } from "vitest";

import type { CheckinRead } from "@/lib/checkins/contract";
import {
  editCheckinDraft,
  emptyCheckinDraft,
  mergeCheckinDraft,
  projectCheckin,
  type CheckinDraft,
  type CheckinProjection,
} from "@/lib/checkins/projection";
import { nullableNumber } from "@/lib/forms/numbers";
import type { PendingOp } from "@/lib/offline/db";
import { CHECKIN_QUEUE_GROUP } from "@/lib/offline/queue";
import {
  BODYWEIGHT_RANGE,
  editCheckinAnswer,
  emptyCheckinEdits,
  isBodyweightInRange,
  isHumanBodyweight,
  toCheckinPatch,
  type CheckinEdits,
} from "@/lib/workouts/checkin-form";
import { toKilograms } from "@/lib/workouts/load-units";
import { workoutOperationSchema } from "@/lib/workouts/operations";

/**
 * What the person changed becoming what the queue carries.
 *
 * A check-in is a patch (OFFLINE_SYNC.md §2): an absent field leaves the stored
 * answer standing, a null clears it, a value replaces it. The editor is opened
 * over answers it may or may not have been able to load, so the one thing the
 * payload builder must never do is turn "I did not touch this" — or "I could
 * not see this" — into a write. Every test here is some version of that.
 */

const OWNER = "01936b3c-0000-7000-8000-0000000000c1";
const DATE = "2026-09-07";

const ANSWERED: CheckinRead = {
  date: DATE,
  checkin: { energy: 2, soreness: 3, sleepQuality: 4, notes: "Tight hips" },
  bodyweightKg: 80,
};

/** The projection an editor would hold with this server answer and no queue. */
function loaded(read: CheckinRead): CheckinProjection {
  return projectCheckin({
    ownerId: OWNER,
    date: DATE,
    baseline: { ownerId: OWNER, date: DATE, requestedAt: 1, read },
    queue: { ownerId: OWNER, ops: [] },
  });
}

/** Offline with nothing loaded and nothing queued: every field unknown. */
function unknown(): CheckinProjection {
  return projectCheckin({
    ownerId: OWNER,
    date: DATE,
    baseline: null,
    queue: { ownerId: OWNER, ops: [] },
  });
}

/** A draft seeded the way the editor seeds one: merged from the projection. */
function seeded(projection: CheckinProjection): CheckinDraft {
  return mergeCheckinDraft(emptyCheckinDraft(OWNER, DATE), projection);
}

describe("toCheckinPatch", () => {
  it("sends nothing when nothing was touched", () => {
    const projection = loaded(ANSWERED);

    expect(toCheckinPatch({ draft: seeded(projection), projection })).toBeNull();
  });

  it("sends only the field that changed, over a complete known day", () => {
    const projection = loaded(ANSWERED);
    const draft = editCheckinDraft(seeded(projection), "energy", {
      kind: "value",
      value: 5,
    });

    // Not the other three answers echoed back: a stale copy of them written
    // alongside would overwrite a correction another surface made meanwhile.
    expect(toCheckinPatch({ draft, projection })).toEqual({ date: DATE, energy: 5 });
  });

  it("sends nothing for a field set back to the answer it already had", () => {
    const projection = loaded(ANSWERED);
    const draft = editCheckinDraft(seeded(projection), "soreness", {
      kind: "value",
      value: 3,
    });

    expect(toCheckinPatch({ draft, projection })).toBeNull();
  });

  it("sends a deliberate clear as null, for that field alone", () => {
    const projection = loaded(ANSWERED);
    const draft = editCheckinDraft(seeded(projection), "notes", { kind: "empty" });

    expect(toCheckinPatch({ draft, projection })).toEqual({ date: DATE, notes: null });
  });

  it("clears a scale the person deselected", () => {
    const projection = loaded(ANSWERED);
    const draft = editCheckinDraft(seeded(projection), "sleepQuality", {
      kind: "empty",
    });

    expect(toCheckinPatch({ draft, projection })).toEqual({
      date: DATE,
      sleepQuality: null,
    });
  });

  it("sends nothing for a blank that was already blank", () => {
    const projection = loaded({ date: DATE, checkin: null, bodyweightKg: null });
    const draft = editCheckinDraft(seeded(projection), "notes", { kind: "empty" });

    expect(toCheckinPatch({ draft, projection })).toBeNull();
  });

  it("sends only what was set when nothing could be loaded", () => {
    const projection = unknown();
    const draft = editCheckinDraft(seeded(projection), "energy", {
      kind: "value",
      value: 4,
    });

    // Soreness, sleep and the note are unknown, not blank: omitted, the server
    // keeps whatever they hold.
    expect(toCheckinPatch({ draft, projection })).toEqual({ date: DATE, energy: 4 });
  });

  it("never clears an answer the person could not see", () => {
    const projection = unknown();
    // Typed into and emptied again, or tapped and tapped off: the result is a
    // blank over a note nobody on this device has read.
    let draft = editCheckinDraft(seeded(projection), "notes", { kind: "empty" });
    draft = editCheckinDraft(draft, "soreness", { kind: "empty" });

    expect(toCheckinPatch({ draft, projection })).toBeNull();
  });

  it("trims a note, and treats a note of only spaces as a clear", () => {
    const projection = loaded(ANSWERED);

    const trimmed = editCheckinDraft(seeded(projection), "notes", {
      kind: "value",
      value: "  Slept badly  ",
    });
    expect(toCheckinPatch({ draft: trimmed, projection })).toEqual({
      date: DATE,
      notes: "Slept badly",
    });

    const spaces = editCheckinDraft(seeded(projection), "notes", {
      kind: "value",
      value: "   ",
    });
    expect(toCheckinPatch({ draft: spaces, projection })).toEqual({
      date: DATE,
      notes: null,
    });

    // The same note with a stray space is the same note.
    const same = editCheckinDraft(seeded(projection), "notes", {
      kind: "value",
      value: "Tight hips ",
    });
    expect(toCheckinPatch({ draft: same, projection })).toBeNull();
  });

  it("compares against queued answers, not only the server's", () => {
    const queued: PendingOp = {
      seq: 1,
      opId: "01936b3c-0000-7000-8000-000000000011",
      kind: "checkin",
      entityId: "01936b3c-0000-7000-8000-000000000012",
      queueGroup: CHECKIN_QUEUE_GROUP,
      payload: { date: DATE, energy: 4 },
      status: "pending",
      attempts: 0,
      lastError: null,
      lastAttemptAt: null,
      createdAt: 1,
    };
    const projection = projectCheckin({
      ownerId: OWNER,
      date: DATE,
      baseline: null,
      queue: { ownerId: OWNER, ops: [queued] },
    });

    const again = editCheckinDraft(seeded(projection), "energy", {
      kind: "value",
      value: 4,
    });
    expect(toCheckinPatch({ draft: again, projection })).toBeNull();

    // And the queued answer is known, so clearing it is a real clear.
    const cleared = editCheckinDraft(seeded(projection), "energy", { kind: "empty" });
    expect(toCheckinPatch({ draft: cleared, projection })).toEqual({
      date: DATE,
      energy: null,
    });
  });

  it("treats a projection for another day or owner as knowing nothing", () => {
    const elsewhere = projectCheckin({
      ownerId: OWNER,
      date: "2026-09-08",
      baseline: null,
      queue: null,
    });
    const draft = editCheckinDraft(emptyCheckinDraft(OWNER, DATE), "notes", {
      kind: "empty",
    });

    expect(toCheckinPatch({ draft, projection: elsewhere })).toBeNull();
    expect(toCheckinPatch({ draft, projection: null })).toBeNull();
  });

  describe("bodyweight", () => {
    it("leaves an untouched weight alone", () => {
      const projection = loaded(ANSWERED);
      const draft = editCheckinDraft(seeded(projection), "energy", {
        kind: "value",
        value: 1,
      });

      const patch = toCheckinPatch({ draft, projection, bodyweight: null });
      expect(patch).toEqual({ date: DATE, energy: 1 });
      expect(patch && "bodyweightKg" in patch).toBe(false);
    });

    it("keeps the recorded weight when the box is emptied", () => {
      const projection = loaded(ANSWERED);

      // There is no deleting a reading: absent means "not weighed", and the
      // wire format has no way to say "weighed as nothing".
      expect(
        toCheckinPatch({
          draft: seeded(projection),
          projection,
          bodyweight: { value: null, unit: "kg" },
        }),
      ).toBeNull();
    });

    it("converts a typed weight to kilograms", () => {
      const projection = unknown();

      expect(
        toCheckinPatch({
          draft: seeded(projection),
          projection,
          bodyweight: { value: 185, unit: "lb" },
        }),
      ).toEqual({ date: DATE, bodyweightKg: 83.91 });
    });

    it("sends nothing for a pound weight retyped exactly as it was shown", () => {
      // 80.5 kg shows as 177.45 lb, and 177.45 lb converts back to 80.49 kg:
      // retyping what the box said is not a new measurement.
      const projection = loaded({ ...ANSWERED, bodyweightKg: 80.5 });

      expect(
        toCheckinPatch({
          draft: seeded(projection),
          projection,
          bodyweight: { value: 177.45, unit: "lb" },
        }),
      ).toBeNull();
    });

    it("sends nothing for the weight already recorded", () => {
      const projection = loaded(ANSWERED);

      expect(
        toCheckinPatch({
          draft: seeded(projection),
          projection,
          bodyweight: { value: 80, unit: "kg" },
        }),
      ).toBeNull();
    });
  });

  it("produces payloads the wire contract accepts, clears included", () => {
    const projection = loaded(ANSWERED);
    let draft = editCheckinDraft(seeded(projection), "notes", { kind: "empty" });
    draft = editCheckinDraft(draft, "energy", { kind: "value", value: 3 });
    const payload = toCheckinPatch({
      draft,
      projection,
      bodyweight: { value: 185, unit: "lb" },
    });

    // The editor's builder and the wire schema are different code; nothing but
    // this test stops the first producing something the second rejects.
    expect(
      workoutOperationSchema.safeParse({
        operationId: "01936b3c-0000-7000-8000-000000000001",
        kind: "checkin",
        entityId: "01936b3c-0000-7000-8000-000000000002",
        payload,
      }).success,
    ).toBe(true);
    expect(payload).toEqual({
      date: DATE,
      energy: 3,
      notes: null,
      bodyweightKg: 83.91,
    });
  });
});

describe("editCheckinAnswer", () => {
  /** An editor seeded the way the form seeds one, with nothing touched yet. */
  function opened(projection: CheckinProjection): CheckinEdits {
    return { draft: seeded(projection), blind: new Set() };
  }

  /** What the form does when a newer projection arrives mid-edit. */
  function arrive(edits: CheckinEdits, projection: CheckinProjection): CheckinEdits {
    return { ...edits, draft: mergeCheckinDraft(edits.draft, projection) };
  }

  const LATE_ENERGY = loaded({
    ...ANSWERED,
    checkin: { energy: 4, soreness: 3, sleepQuality: 4, notes: "Tight hips" },
  });

  it("records a blank over a known answer as an edit", () => {
    const projection = loaded(ANSWERED);
    const { draft } = editCheckinAnswer(
      opened(projection),
      "notes",
      { kind: "empty" },
      projection,
    );

    expect(draft.edited.has("notes")).toBe(true);
    expect(draft.fields.notes).toEqual({ kind: "empty" });
    expect(toCheckinPatch({ draft, projection })).toEqual({ date: DATE, notes: null });
  });

  it("forgets a blank over an answer nobody here has seen", () => {
    const projection = unknown();
    const typed = editCheckinAnswer(
      opened(projection),
      "notes",
      { kind: "value", value: "x" },
      projection,
    );
    const emptied = editCheckinAnswer(typed, "notes", { kind: "empty" }, projection);

    // Back to untouched and unknown, so a late read fills it rather than a
    // save turning the blank into a clear.
    expect(emptied.draft.edited.has("notes")).toBe(false);
    expect(emptied.draft.fields.notes).toEqual({ kind: "unknown" });

    const late = loaded(ANSWERED);
    const merged = mergeCheckinDraft(emptied.draft, late);
    expect(merged.fields.notes).toEqual({ kind: "value", value: "Tight hips" });
    expect(toCheckinPatch({ draft: merged, projection: late })).toBeNull();
  });

  it("forgets a blank when there is no projection at all", () => {
    const { draft } = editCheckinAnswer(
      emptyCheckinEdits(OWNER, DATE),
      "soreness",
      { kind: "empty" },
      null,
    );

    expect(draft.edited.has("soreness")).toBe(false);
    expect(draft.fields.soreness).toEqual({ kind: "unknown" });
  });

  it("forgets a blank over a scale whose answer arrived behind the person's own tap", () => {
    const offline = unknown();
    const tapped = editCheckinAnswer(
      opened(offline),
      "energy",
      { kind: "value", value: 3 },
      offline,
    );
    // The read lands with 4 while the 3 is still showing, so the 4 is never
    // seen: the merge rightly leaves a touched field alone.
    const shown = arrive(tapped, LATE_ENERGY);
    expect(shown.draft.fields.energy).toEqual({ kind: "value", value: 3 });

    const untapped = editCheckinAnswer(shown, "energy", { kind: "empty" }, LATE_ENERGY);

    // Untapping over an answer nobody saw is not a clear: the 4 comes back.
    expect(untapped.draft.fields.energy).toEqual({ kind: "value", value: 4 });
    expect(
      toCheckinPatch({ draft: untapped.draft, projection: LATE_ENERGY }),
    ).toBeNull();

    // Now it has been seen, so clearing it is a second, knowing tap.
    const cleared = editCheckinAnswer(
      untapped,
      "energy",
      { kind: "empty" },
      LATE_ENERGY,
    );
    expect(toCheckinPatch({ draft: cleared.draft, projection: LATE_ENERGY })).toEqual({
      date: DATE,
      energy: null,
    });
  });

  it("forgets a deleted note that had hidden the one the read brought", () => {
    const offline = unknown();
    const typed = editCheckinAnswer(
      opened(offline),
      "notes",
      { kind: "value", value: "Knee" },
      offline,
    );
    const late = loaded(ANSWERED);
    const shown = arrive(typed, late);

    // Retyped, then deleted, after the read: still the edit that began blind.
    const retyped = editCheckinAnswer(
      shown,
      "notes",
      { kind: "value", value: "Kne" },
      late,
    );
    const deleted = editCheckinAnswer(retyped, "notes", { kind: "empty" }, late);

    expect(deleted.draft.fields.notes).toEqual({ kind: "value", value: "Tight hips" });
    expect(toCheckinPatch({ draft: deleted.draft, projection: late })).toBeNull();
  });

  it("treats a note of nothing but spaces as the blank it will be stored as", () => {
    const offline = unknown();
    const spaces = editCheckinAnswer(
      opened(offline),
      "notes",
      { kind: "value", value: "   " },
      offline,
    );

    const late = loaded(ANSWERED);
    const merged = mergeCheckinDraft(spaces.draft, late);

    expect(merged.fields.notes).toEqual({ kind: "value", value: "Tight hips" });
    expect(toCheckinPatch({ draft: merged, projection: late })).toBeNull();
  });

  it("still clears a known note emptied down to spaces", () => {
    const projection = loaded(ANSWERED);
    const { draft } = editCheckinAnswer(
      opened(projection),
      "notes",
      { kind: "value", value: "  " },
      projection,
    );

    expect(toCheckinPatch({ draft, projection })).toEqual({ date: DATE, notes: null });
  });

  it("keeps a value typed over an unknown answer, even once the answer is known", () => {
    const offline = unknown();
    const tapped = editCheckinAnswer(
      opened(offline),
      "energy",
      { kind: "value", value: 5 },
      offline,
    );

    expect(tapped.draft.edited.has("energy")).toBe(true);
    const shown = arrive(tapped, LATE_ENERGY);
    expect(toCheckinPatch({ draft: shown.draft, projection: LATE_ENERGY })).toEqual({
      date: DATE,
      energy: 5,
    });
  });
});

describe("toKilograms", () => {
  it("rounds to the two decimals the column stores", () => {
    // Rounded here so the queue holds what the server will persist; otherwise
    // the value shown offline and the value read back afterwards differ in the
    // last digit for no reason the user could explain.
    expect(toKilograms(185, "lb")).toBe(83.91);
    expect(toKilograms(100.006, "kg")).toBe(100.01);
  });
});

describe("isBodyweightInRange", () => {
  it("accepts ordinary weights in either unit", () => {
    expect(isBodyweightInRange(82.5, "kg")).toBe(true);
    expect(isBodyweightInRange(185, "lb")).toBe(true);
  });

  it("rejects a weight numeric(5,2) could not hold", () => {
    // Without the bound Postgres raises a numeric overflow, which the drain
    // maps to a 5xx and retries forever on a value that will never be accepted.
    expect(isBodyweightInRange(1000, "kg")).toBe(false);
    expect(isBodyweightInRange(3000, "lb")).toBe(false);
  });

  it("rejects zero and negatives", () => {
    expect(isBodyweightInRange(0, "kg")).toBe(false);
    expect(isBodyweightInRange(-5, "kg")).toBe(false);
  });

  it("bounds pounds by what the column holds once converted, not by the raw number", () => {
    // 1500 lb is 680 kg, which the column takes; 2500 lb is 1134 kg, which it
    // does not. Bounding the typed number instead would refuse the first and
    // accept neither for the right reason.
    expect(isBodyweightInRange(1500, "lb")).toBe(true);
    expect(isBodyweightInRange(2500, "lb")).toBe(false);
  });
});

describe("isHumanBodyweight", () => {
  it("accepts weights people have", () => {
    expect(isHumanBodyweight(30, "kg")).toBe(true);
    expect(isHumanBodyweight(70, "kg")).toBe(true);
    expect(isHumanBodyweight(250, "kg")).toBe(true);
    expect(isHumanBodyweight(185, "lb")).toBe(true);
  });

  it("refuses what no person weighs", () => {
    expect(isHumanBodyweight(3, "kg")).toBe(false);
    expect(isHumanBodyweight(29, "kg")).toBe(false);
    expect(isHumanBodyweight(251, "kg")).toBe(false);
    expect(isHumanBodyweight(900, "kg")).toBe(false);
  });

  it("asks a different question from the column bound", () => {
    // The two exist side by side on purpose: this one is whether a person
    // weighs that, and `isBodyweightInRange` is whether numeric(5,2) holds it.
    // A form that reused the column bound would take 3 kg and 900 kg.
    expect(isBodyweightInRange(900, "kg")).toBe(true);
    expect(isHumanBodyweight(900, "kg")).toBe(false);
  });

  it("is the range the weigh-in sheet's slider runs over", () => {
    expect(BODYWEIGHT_RANGE.kg).toEqual({ min: 30, max: 250 });
    expect(BODYWEIGHT_RANGE.lb).toEqual({ min: 66, max: 550 });
  });
});

describe("nullableNumber", () => {
  it("reads an untouched or emptied input as absent", () => {
    // The three shapes react-hook-form actually hands a registered field.
    expect(nullableNumber("")).toBeNull();
    expect(nullableNumber(undefined)).toBeNull();
    expect(nullableNumber(null)).toBeNull();
  });

  it("does not turn a blank box into zero", () => {
    // `Number("")` is 0, which a positive-number schema reports as "too small"
    // — an error about a field the user deliberately left alone.
    expect(nullableNumber("")).not.toBe(0);
  });

  it("reads a typed number", () => {
    expect(nullableNumber("82.5")).toBe(82.5);
    expect(nullableNumber(0)).toBe(0);
  });

  it("reads unparseable text as absent rather than NaN", () => {
    expect(nullableNumber("abc")).toBeNull();
    expect(nullableNumber(Number.NaN)).toBeNull();
  });
});
