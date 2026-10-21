import { describe, expect, it } from "vitest";

import { PLAN_MOVED_NOTE, currentCoachText } from "@/server/services/coach-notes";

describe("currentCoachText", () => {
  it("words the plan-moved note a stored reply ends with as it is worded today", () => {
    expect(PLAN_MOVED_NOTE).not.toContain("—");
    expect(
      currentCoachText(
        "Here is the swap.\n\nThe plan changed while I was answering — ask me again.",
      ),
    ).toBe(`Here is the swap.\n\n${PLAN_MOVED_NOTE}`);
  });

  it("leaves a reply with the current note, or none, alone", () => {
    for (const text of [
      `Here is the swap.\n\n${PLAN_MOVED_NOTE}`,
      "No note here.",
      "A reply of its own — with a dash, ask me again.",
    ]) {
      expect(currentCoachText(text)).toBe(text);
    }
  });
});
