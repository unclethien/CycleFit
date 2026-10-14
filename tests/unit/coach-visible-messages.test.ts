import { describe, expect, it } from "vitest";

import { visibleCoachMessages } from "@/features/coach/visible-messages";
import type { CoachMessage } from "@/lib/coach/coach-client";

/**
 * A turn the coach could not answer is an event, and a later answer settles it.
 * Both rows of the turn go once one exists, because a question that was asked
 * again and answered is only noise above the answer; a turn nothing has
 * superseded stays, since it is the only account of what went wrong.
 */

let counter = 0;
const uuid = (): string =>
  `0192f2c2-9f3a-7000-8000-${String(++counter).padStart(12, "0")}`;

function turn(
  requestId: string,
  status: CoachMessage["status"],
  text: string,
): CoachMessage[] {
  const row = (role: CoachMessage["role"], rowStatus: CoachMessage["status"]) => ({
    id: uuid(),
    threadId: "0192f2c2-9f3a-7000-8000-00000000f000",
    requestId,
    role,
    text: role === "user" ? text : `reply to ${text}`,
    status: rowStatus,
    deadlineAt: null,
    aiRunId: null,
    proposalId: null,
    createdAt: "2026-10-14T10:00:00.000Z",
    completedAt: null,
  });
  return [row("user", "completed"), row("assistant", status)];
}

const texts = (rows: CoachMessage[]): string[] => rows.map((row) => row.text);

describe("visibleCoachMessages", () => {
  it("hides a failed turn once a later turn was answered, both of its rows", () => {
    const rows = [
      ...turn(uuid(), "failed", "first try"),
      ...turn(uuid(), "completed", "second try"),
    ];

    expect(texts(visibleCoachMessages(rows))).toEqual([
      "second try",
      "reply to second try",
    ]);
  });

  it("hides a timed-out turn the same way", () => {
    const rows = [
      ...turn(uuid(), "timeout", "slow one"),
      ...turn(uuid(), "completed", "quick one"),
    ];

    expect(texts(visibleCoachMessages(rows))).toEqual([
      "quick one",
      "reply to quick one",
    ]);
  });

  it("keeps a cancelled turn, which the user chose and may want to see", () => {
    const rows = [
      ...turn(uuid(), "cancelled", "never mind"),
      ...turn(uuid(), "completed", "actually"),
    ];

    expect(visibleCoachMessages(rows)).toEqual(rows);
  });

  it("shows a failed turn that nothing answered afterwards", () => {
    const rows = [
      ...turn(uuid(), "completed", "all good"),
      ...turn(uuid(), "failed", "this one broke"),
    ];

    expect(visibleCoachMessages(rows)).toEqual(rows);
  });

  it("does not let an earlier answer settle a later failure", () => {
    const rows = [
      ...turn(uuid(), "completed", "answered first"),
      ...turn(uuid(), "failed", "then it broke"),
      ...turn(uuid(), "pending", "and now waiting"),
    ];

    expect(visibleCoachMessages(rows)).toEqual(rows);
  });

  it("hides every superseded failure, and leaves the answered turns in order", () => {
    const rows = [
      ...turn(uuid(), "completed", "one"),
      ...turn(uuid(), "failed", "two"),
      ...turn(uuid(), "timeout", "three"),
      ...turn(uuid(), "completed", "four"),
      ...turn(uuid(), "failed", "five"),
    ];

    expect(texts(visibleCoachMessages(rows))).toEqual([
      "one",
      "reply to one",
      "four",
      "reply to four",
      "five",
      "reply to five",
    ]);
  });
});
