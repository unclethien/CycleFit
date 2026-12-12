import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { painWarningOf, withLeadingWarning } from "@/domain/planning/pain-warning";
import { GeneratedDraftBanner } from "@/features/cycles/generated-draft-banner";
import {
  MAX_PLAN_DRAFT_WARNINGS,
  MAX_WARNING_LENGTH,
} from "@/server/ai/schemas/plan-draft";

/**
 * The review of a drafted plan is the one place the user learns that the plan
 * brings back an exercise they flagged pain on. The warning travels as the first
 * of the draft's ordinary warnings, so what is pinned here is that the screen
 * shows it first and does not cut the list short before it, even when the list
 * is full.
 */

const SQUAT = "01936b3c-0000-7000-8000-0000000000c1";

const painWarning = painWarningOf(
  [SQUAT],
  [
    {
      exerciseId: SQUAT,
      sessionId: "01936b3c-0000-7000-8000-0000000000d1",
      startedAt: new Date("2026-12-09T17:00:00Z"),
      painFlag: true,
    },
  ],
  () => "Back Squat",
  MAX_WARNING_LENGTH,
);

describe("a draft that includes an exercise pain was flagged on", () => {
  it("shows the pain warning first, above a full list of general warnings", () => {
    if (painWarning === null) throw new Error("expected a pain warning");
    const general = Array.from(
      { length: MAX_PLAN_DRAFT_WARNINGS },
      (_unused, index) => `General planning note ${String(index + 1)}.`,
    );
    const warnings = withLeadingWarning(general, painWarning, MAX_PLAN_DRAFT_WARNINGS);

    render(
      <GeneratedDraftBanner
        source="ai"
        draft={{ summary: "A replacement plan.", warnings }}
        aiEnabled
        onRegenerate={() => undefined}
      />,
    );

    const items = within(screen.getByTestId("draft-warnings")).getAllByRole("listitem");
    expect(items).toHaveLength(MAX_PLAN_DRAFT_WARNINGS);
    expect(items[0]?.textContent).toBe(painWarning);
    expect(items[0]?.textContent).toContain("Back Squat");
    expect(items[1]?.textContent).toBe("General planning note 1.");
  });
});
