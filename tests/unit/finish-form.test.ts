import { describe, expect, it } from "vitest";

import {
  finishFormSchema,
  MAX_SESSION_NOTE_LENGTH,
  toFinishPayload,
} from "@/lib/workouts/finish-form";
import { workoutOperationSchema } from "@/lib/workouts/operations";

/**
 * What a person answers at the end of a workout becoming what the queue carries.
 *
 * The distinction this payload builder exists to keep is sharper than the
 * check-in's. A check-in replaces its whole row, so "not answered" must not look
 * like "answered zero". A finish MERGES into a row `start_session` already
 * wrote: the applier strips undefined before handing the object to Drizzle, so
 * an absent field leaves the column alone and a null clears it. Energy and
 * soreness are asked twice in one workout — once at the start, once at the end —
 * and sending null for a question skipped the second time would erase the first
 * answer.
 */

const COMPLETED_AT = "2026-09-07T18:42:00.000Z";
const SESSION_ID = "01936b3c-0000-7000-8000-0000000000aa";
const OPERATION_ID = "01936b3c-0000-7000-8000-0000000000bb";

const BLANK = finishFormSchema.parse({});

describe("toFinishPayload", () => {
  it("carries nothing but the instant when nothing was answered", () => {
    const payload = toFinishPayload(BLANK, COMPLETED_AT);

    expect(payload).toEqual({ completedAt: COMPLETED_AT });
  });

  it("names no key at all for a skipped question", () => {
    // Stronger than the equality above, and the assertion that actually pins
    // the rule: `{ energy: undefined }` satisfies toEqual against an object
    // without the key, and would reach `stripUndefined` harmlessly — but
    // `{ energy: null }` would not, and only a key check tells the two apart.
    expect(Object.keys(toFinishPayload(BLANK, COMPLETED_AT))).toEqual(["completedAt"]);
  });

  it("carries the answers that were given", () => {
    const payload = toFinishPayload(
      { energy: 2, soreness: 4, notes: "Left knee tight throughout" },
      COMPLETED_AT,
    );

    expect(payload).toEqual({
      completedAt: COMPLETED_AT,
      energy: 2,
      soreness: 4,
      notes: "Left knee tight throughout",
    });
  });

  it("omits an empty note rather than blanking one the session already has", () => {
    expect(toFinishPayload({ ...BLANK, notes: "" }, COMPLETED_AT)).toEqual({
      completedAt: COMPLETED_AT,
    });
  });

  it("keeps a lone answer without inventing the other", () => {
    // The realistic case: someone rates how wiped they are and skips the rest.
    expect(toFinishPayload({ ...BLANK, soreness: 5 }, COMPLETED_AT)).toEqual({
      completedAt: COMPLETED_AT,
      soreness: 5,
    });
  });

  it("builds a payload the wire schema accepts", () => {
    // The form and the operation are separate contracts on purpose, so
    // something has to hold them together — otherwise a field could be added to
    // one and typecheck against the other for as long as it stayed optional.
    const parsed = workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "finish_session",
      entityId: SESSION_ID,
      payload: toFinishPayload(
        { energy: 3, soreness: 3, notes: "Solid" },
        COMPLETED_AT,
      ),
    });

    expect(parsed.success).toBe(true);
  });
});

describe("finishFormSchema", () => {
  it("defaults every field to unanswered", () => {
    expect(BLANK).toEqual({ energy: null, soreness: null, notes: "" });
  });

  it("rejects a score outside the five points", () => {
    expect(finishFormSchema.safeParse({ energy: 0 }).success).toBe(false);
    expect(finishFormSchema.safeParse({ energy: 6 }).success).toBe(false);
  });

  it("trims a note before measuring it, and refuses one over the column", () => {
    expect(finishFormSchema.parse({ notes: "  done  " }).notes).toBe("done");

    // Bounded to the same 2000 the operation's `noteText` allows, so an
    // over-long note is a form error the user can see rather than a 4xx that
    // parks their finished workout as failed.
    const tooLong = "x".repeat(MAX_SESSION_NOTE_LENGTH + 1);
    expect(finishFormSchema.safeParse({ notes: tooLong }).success).toBe(false);
  });
});
