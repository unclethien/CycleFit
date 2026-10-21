import { describe, expect, it } from "vitest";

import { currentDraftSummary } from "@/domain/planning/legacy-summary";
import { REST_CYCLE_SUMMARY } from "@/domain/planning/template-first-cycle";

describe("currentDraftSummary", () => {
  it("words a stored rest-cycle summary as the planner does today", () => {
    expect(REST_CYCLE_SUMMARY).not.toContain("—");
    expect(
      currentDraftSummary(
        "A cycle of rest — nothing could be scheduled from the answers given.",
      ),
    ).toBe(REST_CYCLE_SUMMARY);
  });

  it("leaves the current wording and every other summary alone", () => {
    for (const text of [
      REST_CYCLE_SUMMARY,
      "Your first cycle of upper and lower training, four sessions a week.",
      "A plan of the model's own — with a dash.",
    ]) {
      expect(currentDraftSummary(text)).toBe(text);
    }
  });
});
