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

describe("the history detail of a workout with frozen targets", () => {
  // Only the exercise the targets were set for matters to the note.
  type Frozen = NonNullable<SessionDetail["exercises"][number]["targetSnapshot"]>;
  const frozen = (exerciseId: string): Frozen =>
    ({ exerciseId, sets: [] }) as unknown as Frozen;
  const note = (exerciseId: string) => {
    const session = detail();
    session.exercises[0]!.targetSnapshot = frozen(exerciseId);
    render(<SessionDetailScreen session={session} unitSystem="metric" />);
    return (
      screen.getByTestId(
        "detail-target-provenance-01936b3c-0000-7000-8000-0000000000a1",
      ).textContent ?? ""
    );
  };

  it("says the targets were the ones set at the start, in the lifter's words", () => {
    const text = note("01936b3c-0000-7000-8000-0000000000b1");
    expect(text).toBe(
      "Targets as set when the workout started. What you did is shown beside them.",
    );
    expect(text.toLowerCase()).not.toMatch(/captured|graded|grading/);
  });

  it("says a swapped-in exercise is not counted against the targets it inherited", () => {
    const text = note("01936b3c-0000-7000-8000-0000000000c1");
    expect(text).toBe(
      "These targets were set for the exercise you swapped out, so this one is not counted against them.",
    );
    expect(text.toLowerCase()).not.toMatch(/inherited|grading|replacement/);
  });
});

describe("the history detail of a workout logged outside the plan", () => {
  const empty: Record<string, number | null> = {
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
  };
  const unknown = Object.fromEntries(Object.keys(empty).map((key) => [key, "unknown"]));

  const renderDetail = (values: Partial<typeof empty> = {}, source = "unknown") => {
    const session = detail();
    session.exercises[0]!.targetSnapshot = {
      version: 1,
      exerciseId: "01936b3c-0000-7000-8000-0000000000b1",
      plannedExerciseId: null,
      modality: "strength",
      manual: false,
      reason: null,
      previousSessionId: null,
      sets: [1, 2].map((setNumber) => ({
        setNumber,
        side: "both",
        isWarmup: false,
        values: { ...empty, ...values },
        sources: {
          ...unknown,
          ...Object.fromEntries(Object.keys(values).map((key) => [key, source])),
        },
      })),
    } as unknown as NonNullable<SessionDetail["exercises"][number]["targetSnapshot"]>;
    render(<SessionDetailScreen session={session} unitSystem="metric" />);
  };

  const id = "01936b3c-0000-7000-8000-0000000000a1";

  it("shows no target line and no target rows when every target is empty", () => {
    renderDetail();

    expect(screen.queryByTestId(`detail-target-provenance-${id}`)).toBeNull();
    expect(screen.queryAllByTestId(new RegExp(`^detail-target-${id}-`))).toHaveLength(
      0,
    );
    expect(screen.queryByText(/Unknown values/)).toBeNull();
  });

  it("still shows both once a target carries a value", () => {
    renderDetail({ reps: 8 }, "plan");

    expect(screen.getByTestId(`detail-target-provenance-${id}`)).toBeTruthy();
    expect(screen.getAllByTestId(new RegExp(`^detail-target-${id}-`))).toHaveLength(2);
  });
});
