import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SessionDetailScreen } from "@/features/history/session-detail";
import type { SessionDetail } from "@/server/repositories/session-history";

/**
 * A workout read back as a record: one row per set with what was done and the
 * target beside it, in the lifter's words (DESIGN.md Vocabulary: "target",
 * never "prescription"), and a swap shown as two labelled parts.
 */

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const exerciseLogId = "01936b3c-0000-7000-8000-0000000000a1";
const squatId = "01936b3c-0000-7000-8000-0000000000b1";
const legPressId = "01936b3c-0000-7000-8000-0000000000c1";

type Snapshot = NonNullable<SessionDetail["exercises"][number]["targetSnapshot"]>;
type LoggedSet = SessionDetail["exercises"][number]["sets"][number];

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
        id: exerciseLogId,
        targetSnapshot: null,
        exerciseId: squatId,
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

const emptyValues: Record<string, number | null> = {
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
const unknownSources = Object.fromEntries(
  Object.keys(emptyValues).map((key) => [key, "unknown"]),
);

function snapshot(
  exerciseId: string,
  values: Partial<typeof emptyValues>,
  source = "individual",
  sides: ("both" | "left" | "right")[] = ["both"],
): Snapshot {
  return {
    version: 1,
    exerciseId,
    plannedExerciseId: null,
    modality: "strength",
    manual: false,
    reason: null,
    previousSessionId: null,
    sets: [1, 2].flatMap((setNumber) =>
      sides.map((side) => ({
        setNumber,
        side,
        isWarmup: false,
        values: { ...emptyValues, ...values },
        sources: {
          ...unknownSources,
          ...Object.fromEntries(Object.keys(values).map((key) => [key, source])),
        },
      })),
    ),
  } as unknown as Snapshot;
}

function logged(
  setNumber: number,
  measured: Partial<LoggedSet>,
  side: LoggedSet["side"] = "both",
): LoggedSet {
  return {
    id: `01936b3c-0000-7000-8000-00000000${String(setNumber)}${side[0]}00`.slice(0, 36),
    setNumber,
    isWarmup: false,
    completed: true,
    side,
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    reps: null,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    effortScale: null,
    entryUnit: "kg",
    completedAt: null,
    ...measured,
  };
}

describe("the history detail of a workout with no frozen targets", () => {
  it("says its targets were not recorded, without the word prescription", () => {
    render(<SessionDetailScreen session={detail()} unitSystem="metric" />);

    const note =
      screen.getByTestId(`detail-target-provenance-${exerciseLogId}`).textContent ?? "";
    expect(note).toBe(
      "Historical targets unknown. This workout did not record its targets.",
    );
    expect(note.toLowerCase()).not.toContain("prescription");
  });
});

describe("the history detail of an exercise done as planned", () => {
  const renderPlanned = () => {
    const session = detail();
    const exercise = session.exercises[0]!;
    exercise.targetSnapshot = snapshot(squatId, { reps: 8, loadKg: 60 });
    exercise.sets = [logged(1, { reps: 8, loadKg: "60" }), logged(2, { reps: 6 })];
    render(<SessionDetailScreen session={session} unitSystem="metric" />);
    return exercise;
  };

  it("puts each set's target on the same row as its result", () => {
    const exercise = renderPlanned();

    for (const [index, set] of exercise.sets.entries()) {
      const result = screen.getByTestId(`detail-set-${set.id}`);
      const goal = screen.getByTestId(
        `detail-target-${exerciseLogId}-${String(index + 1)}-both`,
      );
      expect(result.closest("li")).toBe(goal.closest("li"));
      expect(goal.textContent).toBe("Target 8 reps · 60 kg");
    }
    expect(screen.getByTestId(`detail-set-${exercise.sets[0]!.id}`).textContent).toBe(
      "8 reps · 60 kg",
    );
  });

  it("names no source of a target and needs no note to say where the result is", () => {
    renderPlanned();

    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/individual|Unknown values/);
    expect(text).not.toContain("shown beside them");
    expect(
      screen.queryByTestId(`detail-target-provenance-${exerciseLogId}`),
    ).toBeNull();
  });

  it("says No weight for a done set of a loaded lift that recorded none", () => {
    const exercise = renderPlanned();

    expect(screen.getByTestId(`detail-set-${exercise.sets[1]!.id}`).textContent).toBe(
      "6 reps · No weight",
    );
  });

  it("says nothing about weight for an assisted lift or one that takes no load", () => {
    for (const shape of [
      { assisted: true, takesLoad: true },
      { assisted: false, takesLoad: false },
    ]) {
      const session = detail();
      const exercise = session.exercises[0]!;
      Object.assign(exercise, shape, {
        targetSnapshot: snapshot(squatId, { reps: 10 }, "plan"),
        sets: [logged(1, { reps: 10 })],
      });
      const { unmount } = render(
        <SessionDetailScreen session={session} unitSystem="metric" />,
      );

      expect(screen.getByTestId(`detail-set-${exercise.sets[0]!.id}`).textContent).toBe(
        "10 reps",
      );
      unmount();
    }
  });

  it("names the side in the set's label and pairs each side with its own target", () => {
    const session = detail();
    const exercise = session.exercises[0]!;
    exercise.targetSnapshot = snapshot(squatId, { reps: 10 }, "plan", [
      "left",
      "right",
    ]);
    exercise.sets = [
      logged(1, { reps: 10, loadKg: "20" }, "left"),
      logged(1, { reps: 9, loadKg: "20" }, "right"),
    ];
    render(<SessionDetailScreen session={session} unitSystem="metric" />);

    const right = screen
      .getByTestId(`detail-set-${exercise.sets[1]!.id}`)
      .closest("li");
    expect(right?.textContent).toContain("Set 1 · Right");
    expect(right?.textContent).toContain("9 reps · 20 kg");
    expect(right).toBe(
      screen.getByTestId(`detail-target-${exerciseLogId}-1-right`).closest("li"),
    );
    // A planned set that never happened still has its row.
    expect(
      screen.getByTestId(`detail-target-${exerciseLogId}-2-left`).closest("li")
        ?.textContent,
    ).toContain("Not logged");
  });
});

describe("the history detail of a swapped exercise", () => {
  const renderSwap = (plannedExerciseName: string | null) => {
    const session = detail();
    const exercise = session.exercises[0]!;
    Object.assign(exercise, {
      exerciseId: legPressId,
      name: "Leg Press",
      substituted: true,
      substitutionReason: "Rack taken",
      plannedExerciseName,
      targetSnapshot: snapshot(squatId, { reps: 5, loadKg: 100 }),
      sets: [logged(1, { reps: 12, loadKg: "140" }), logged(2, { reps: 10 })],
    });
    render(<SessionDetailScreen session={session} unitSystem="metric" />);
    return exercise;
  };

  it("shows the planned exercise with its whole targets, labelled Planned", () => {
    renderSwap("Back Squat");

    const planned = screen.getByTestId(`detail-planned-${exerciseLogId}`);
    expect(planned.querySelector("h3")?.textContent).toBe("Planned Back Squat");
    // The captured loads stay: this is what the plan asked of the squat.
    expect(
      screen.getByTestId(`detail-target-${exerciseLogId}-1-both`).textContent,
    ).toBe("5 reps · 100 kg");
    expect(
      planned.contains(screen.getByTestId(`detail-target-${exerciseLogId}-2-both`)),
    ).toBe(true);
  });

  it("shows what was performed apart from the targets, labelled Performed", () => {
    const exercise = renderSwap("Back Squat");

    const performed = screen.getByTestId(`detail-performed-${exerciseLogId}`);
    expect(performed.querySelector("h3")?.textContent).toBe("Performed Leg Press");
    for (const set of exercise.sets) {
      const result = screen.getByTestId(`detail-set-${set.id}`);
      expect(performed.contains(result)).toBe(true);
      expect(result.closest("li")?.textContent).not.toContain("Target");
    }
    expect(performed.querySelector('[data-testid^="detail-target-"]')).toBeNull();
    expect(screen.getByTestId(`detail-substituted-${exerciseLogId}`).textContent).toBe(
      "Substituted: Rack taken",
    );
  });

  it("compares nothing between the two parts", () => {
    renderSwap("Back Squat");

    const text = (document.body.textContent ?? "").toLowerCase();
    expect(text).not.toMatch(/missed|short of|fell short|below target|not counted/);
    expect(document.querySelector('[data-state="missed"]')).toBeNull();
  });

  it("lists only the sets the substitute did, warm-ups first, and never as missed", () => {
    const session = detail();
    const exercise = session.exercises[0]!;
    const warmUp = { ...logged(4, { reps: 8, loadKg: "60" }), isWarmup: true };
    const untouched = { ...logged(3, {}), completed: false };
    Object.assign(exercise, {
      exerciseId: legPressId,
      name: "Leg Press",
      substituted: true,
      plannedExerciseName: "Back Squat",
      targetSnapshot: snapshot(squatId, { reps: 5, loadKg: 100 }),
      sets: [logged(1, { reps: 12, loadKg: "140" }), untouched, warmUp],
    });
    render(<SessionDetailScreen session={session} unitSystem="metric" />);

    const performed = screen.getByTestId(`detail-performed-${exerciseLogId}`);
    const labels = [...performed.querySelectorAll(".nx-setrecord-set")].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual(["Warm-up", "Set 1"]);
    // A row the replaced plan left behind is not a set the substitute missed.
    expect(screen.queryByTestId(`detail-set-${untouched.id}`)).toBeNull();
    expect(performed.textContent).not.toContain("Not logged");
    expect(document.querySelector('[data-state="missed"]')).toBeNull();
  });

  it("says no sets were logged when the substitute has none done", () => {
    const session = detail();
    const exercise = session.exercises[0]!;
    Object.assign(exercise, {
      exerciseId: legPressId,
      name: "Leg Press",
      substituted: true,
      plannedExerciseName: "Back Squat",
      targetSnapshot: snapshot(squatId, { reps: 5, loadKg: 100 }),
      sets: [{ ...logged(1, {}), completed: false }],
    });
    render(<SessionDetailScreen session={session} unitSystem="metric" />);

    expect(
      screen.getByTestId(`detail-performed-${exerciseLogId}`).textContent,
    ).toContain("No sets logged.");
    expect(document.querySelector('[data-state="missed"]')).toBeNull();
  });

  it("says the planned exercise when its name cannot be read", () => {
    renderSwap(null);

    expect(screen.getByTestId(`detail-planned-name-${exerciseLogId}`).textContent).toBe(
      "the planned exercise",
    );
  });
});

describe("the history detail of a workout logged outside the plan", () => {
  const renderDetail = (
    values: Partial<typeof emptyValues> = {},
    source = "unknown",
  ) => {
    const session = detail();
    session.exercises[0]!.targetSnapshot = snapshot(squatId, values, source);
    render(<SessionDetailScreen session={session} unitSystem="metric" />);
  };

  it("shows no target line and no target rows when every target is empty", () => {
    renderDetail();

    expect(
      screen.queryByTestId(`detail-target-provenance-${exerciseLogId}`),
    ).toBeNull();
    expect(
      screen.queryAllByTestId(new RegExp(`^detail-target-${exerciseLogId}-`)),
    ).toHaveLength(0);
    expect(screen.queryByText(/Unknown values/)).toBeNull();
  });

  it("still shows the target rows once a target carries a value", () => {
    renderDetail({ reps: 8 }, "plan");

    expect(
      screen.getAllByTestId(new RegExp(`^detail-target-${exerciseLogId}-`)),
    ).toHaveLength(2);
  });
});
