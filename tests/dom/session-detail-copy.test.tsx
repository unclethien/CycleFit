import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SessionDetailScreen } from "@/features/history/session-detail";
import type { SessionDetail } from "@/server/repositories/session-history";

/**
 * A workout that predates frozen targets says so in the lifter's words (DESIGN.md
 * Vocabulary: "target", never "prescription").
 */

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

function detail(): SessionDetail {
  return {
    id: "01936b3c-0000-7000-8000-0000000000f1",
    status: "completed",
    startedAt: new Date("2026-09-13T15:00:00.000Z"),
    completedAt: new Date("2026-09-13T15:40:00.000Z"),
    timezone: "America/Chicago",
    energy: null,
    soreness: null,
    notes: null,
    dayName: "Full body A",
    startContext: null,
    exercises: [
      {
        id: "01936b3c-0000-7000-8000-0000000000a1",
        targetSnapshot: null,
        exerciseId: "01936b3c-0000-7000-8000-0000000000b1",
        name: "Back Squat",
        slug: "back-squat",
        modality: "strength",
        laterality: null,
        position: 0,
        substituted: false,
        substitutionReason: null,
        painFlag: false,
        notes: null,
        sets: [],
      },
    ],
  };
}

describe("the history detail of a workout with no frozen targets", () => {
  it("says its targets were not recorded, without the word prescription", () => {
    render(<SessionDetailScreen session={detail()} unitSystem="metric" />);

    const note =
      screen.getByTestId(
        "detail-target-provenance-01936b3c-0000-7000-8000-0000000000a1",
      ).textContent ?? "";
    expect(note).toBe(
      "Historical targets unknown. This workout did not record its targets.",
    );
    expect(note.toLowerCase()).not.toContain("prescription");
  });
});
