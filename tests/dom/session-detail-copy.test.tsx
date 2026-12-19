import { cleanup, render, screen } from "@testing-library/react";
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

/** A moment `minutes` into the workout, on the clock sets and swaps share. */
const at = (minutes: number): Date => new Date(Date.UTC(2026, 8, 13, 15, minutes));

/** Each set's label and result, in the order a part lists them. */
const rowsOf = (part: Element): string[] =>
  [...part.querySelectorAll(".nx-setrecord")].map((row) => row.textContent ?? "");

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

describe("the history detail of a hold", () => {
  const renderHold = (sets: LoggedSet[]) => {
    const session = detail();
    const exercise = session.exercises[0]!;
    Object.assign(exercise, {
      name: "Forearm Plank",
      slug: "forearm-plank",
      modality: "isometric",
      targetSnapshot: {
        ...snapshot(squatId, { durationSeconds: 45 }, "plan"),
        modality: "isometric",
      },
      sets,
    });
    render(<SessionDetailScreen session={session} unitSystem="metric" />);
    return exercise;
  };

  it("shows the planned seconds beside the seconds held with their added weight", () => {
    const exercise = renderHold([
      logged(1, { durationSeconds: 45, addedLoadKg: "10" }),
      logged(2, { durationSeconds: 40 }),
    ]);

    expect(screen.getByTestId(`detail-set-${exercise.sets[0]!.id}`).textContent).toBe(
      "+10 kg · 45s",
    );
    expect(
      screen.getByTestId(`detail-target-${exerciseLogId}-1-both`).textContent,
    ).toBe("Target 45 s");
  });

  it("says nothing about weight for a hold done without any", () => {
    const exercise = renderHold([
      logged(1, { durationSeconds: 45, addedLoadKg: "10" }),
      logged(2, { durationSeconds: 40 }),
    ]);

    expect(screen.getByTestId(`detail-set-${exercise.sets[1]!.id}`).textContent).toBe(
      "40s",
    );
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
      substitutedAt: at(5),
      sets: [
        logged(1, { reps: 12, loadKg: "140", completedAt: at(10) }),
        logged(2, { reps: 10, completedAt: at(15) }),
      ],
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
      substitutedAt: at(0),
      sets: [
        logged(1, { reps: 12, loadKg: "140", completedAt: at(10) }),
        untouched,
        { ...warmUp, completedAt: at(5) },
      ],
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
      substitutedAt: at(0),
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

describe("the history detail of a swap made part-way through", () => {
  /**
   * A planned Back Squat swapped for a Leg Press at `swappedAt`, with the
   * sets given. One stored moment is all a log keeps of its swaps: a later
   * swap moves it forward, and a swap back to the plan keeps it.
   */
  const renderSwapAt = (
    swappedAt: Date | null,
    sets: LoggedSet[],
    performedId = legPressId,
    performedName = "Leg Press",
  ) => {
    const session = detail();
    Object.assign(session.exercises[0]!, {
      exerciseId: performedId,
      name: performedName,
      substituted: true,
      // The read names the planned exercise only when another one is in its
      // place; after a swap back, the name in the slot is the plan's.
      plannedExerciseName: performedId === squatId ? null : "Back Squat",
      targetSnapshot: snapshot(squatId, { reps: 5, loadKg: 100 }),
      substitutedAt: swappedAt,
      sets,
    });
    render(<SessionDetailScreen session={session} unitSystem="metric" />);
  };

  const squatSets = (): LoggedSet[] => [
    logged(1, { reps: 5, loadKg: "100", completedAt: at(5) }),
    logged(2, { reps: 5, loadKg: "100", completedAt: at(10) }),
  ];

  it("keeps the sets done on the replaced exercise apart, under its name", () => {
    renderSwapAt(at(12), [
      ...squatSets(),
      logged(3, { reps: 12, loadKg: "140", completedAt: at(20) }),
    ]);

    const before = screen.getByTestId(`detail-before-${exerciseLogId}`);
    expect(before.querySelector("h3")?.textContent).toBe("Before the swap Back Squat");
    expect(rowsOf(before)).toEqual(["Set 15 reps · 100 kg", "Set 25 reps · 100 kg"]);

    const performed = screen.getByTestId(`detail-performed-${exerciseLogId}`);
    expect(performed.querySelector("h3")?.textContent).toBe("Performed Leg Press");
    // A set done on the squat is never shown as a leg press set.
    expect(rowsOf(performed)).toEqual(["Set 312 reps · 140 kg"]);
    expect(performed.textContent).not.toContain("100 kg");
    expect(document.querySelector('[data-state="missed"]')).toBeNull();
  });

  it("counts a set ticked at the very moment of the swap as the replaced exercise's, as the logger does", () => {
    renderSwapAt(at(10), [
      ...squatSets(),
      logged(3, { reps: 12, loadKg: "140", completedAt: at(20) }),
    ]);

    expect(rowsOf(screen.getByTestId(`detail-before-${exerciseLogId}`))).toEqual([
      "Set 15 reps · 100 kg",
      "Set 25 reps · 100 kg",
    ]);
    expect(rowsOf(screen.getByTestId(`detail-performed-${exerciseLogId}`))).toEqual([
      "Set 312 reps · 140 kg",
    ]);
  });

  it("shows every set as the replaced exercise's when the swap came after them all", () => {
    renderSwapAt(at(30), squatSets());

    expect(rowsOf(screen.getByTestId(`detail-before-${exerciseLogId}`))).toHaveLength(
      2,
    );
    expect(
      screen.getByTestId(`detail-performed-${exerciseLogId}`).textContent,
    ).toContain("No sets logged.");
  });

  it("has no before part when the swap came before any set", () => {
    renderSwapAt(at(0), [
      logged(1, { reps: 12, loadKg: "140", completedAt: at(5) }),
      logged(2, { reps: 12, loadKg: "140", completedAt: at(10) }),
    ]);

    expect(screen.queryByTestId(`detail-before-${exerciseLogId}`)).toBeNull();
    expect(
      rowsOf(screen.getByTestId(`detail-performed-${exerciseLogId}`)),
    ).toHaveLength(2);
  });

  it("names no exercise for the sets before a swap back to the plan", () => {
    // Back Squat, then Leg Press, then Back Squat again: the moment is the swap
    // back, and a set before it may have been either lift.
    renderSwapAt(
      at(12),
      [...squatSets(), logged(3, { reps: 5, loadKg: "100", completedAt: at(20) })],
      squatId,
      "Back Squat",
    );

    const before = screen.getByTestId(`detail-before-${exerciseLogId}`);
    expect(before.querySelector("h3")?.textContent).toBe("Before the swap back");
    expect(before.textContent).toContain(
      "Which exercise these were done on was not recorded.",
    );
    expect(before.textContent).not.toMatch(/Squat|Leg Press/);
    expect(rowsOf(before)).toHaveLength(2);

    const performed = screen.getByTestId(`detail-performed-${exerciseLogId}`);
    expect(performed.querySelector("h3")?.textContent).toBe("Performed Back Squat");
    expect(rowsOf(performed)).toEqual(["Set 35 reps · 100 kg"]);
    // The plan's targets are still shown as the plan, under the plan's own
    // exercise, and nothing reads as missed.
    expect(
      screen.getByTestId(`detail-planned-${exerciseLogId}`).querySelector("h3")
        ?.textContent,
    ).toBe("Planned Back Squat");
    expect(document.querySelector('[data-state="missed"]')).toBeNull();
  });

  it("keeps one list for a swap saved without its moment, naming no exercise", () => {
    renderSwapAt(null, [
      ...squatSets(),
      logged(3, { reps: 12, loadKg: "140", completedAt: at(20) }),
    ]);

    const done = screen.getByTestId(`detail-done-${exerciseLogId}`);
    expect(done.querySelector("h3")?.textContent).toBe("Sets done");
    expect(done.textContent).toContain(
      "This swap was saved without its time, so these may include sets done before it.",
    );
    expect(rowsOf(done)).toHaveLength(3);
    expect(screen.queryByTestId(`detail-before-${exerciseLogId}`)).toBeNull();
    expect(screen.queryByTestId(`detail-performed-${exerciseLogId}`)).toBeNull();
    expect(done.querySelector("h3")?.textContent).not.toMatch(/Squat|Leg Press/);
  });

  it("splits warm-ups and both sides of a one-sided lift at the swap, each part in order", () => {
    const warmUp = (setNumber: number, minute: number): LoggedSet => ({
      ...logged(setNumber, { reps: 8, loadKg: "20", completedAt: at(minute) }),
      isWarmup: true,
    });
    renderSwapAt(at(20), [
      logged(1, { reps: 10, loadKg: "30", completedAt: at(10) }, "right"),
      logged(1, { reps: 10, loadKg: "30", completedAt: at(8) }, "left"),
      warmUp(9, 2),
      logged(2, { reps: 12, loadKg: "40", completedAt: at(30) }, "right"),
      warmUp(8, 22),
      logged(2, { reps: 12, loadKg: "40", completedAt: at(28) }, "left"),
    ]);

    expect(rowsOf(screen.getByTestId(`detail-before-${exerciseLogId}`))).toEqual([
      "Warm-up8 reps · 20 kg",
      "Set 1 · Left10 reps · 30 kg",
      "Set 1 · Right10 reps · 30 kg",
    ]);
    expect(rowsOf(screen.getByTestId(`detail-performed-${exerciseLogId}`))).toEqual([
      "Warm-up8 reps · 20 kg",
      "Set 2 · Left12 reps · 40 kg",
      "Set 2 · Right12 reps · 40 kg",
    ]);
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

  it("says a distance beside a time in words, and one rep in the singular", () => {
    renderDetail({ durationSeconds: 1200, distanceM: 4000 }, "plan");
    const timed = screen.getByTestId(`detail-target-${exerciseLogId}-1-both`);
    expect(timed.textContent).toContain("4000 m");
    expect(timed.querySelector('[role="img"]')?.getAttribute("aria-label")).toMatch(
      /, 4000 metres$/,
    );
    cleanup();

    renderDetail({ reps: 1, loadKg: 140 }, "plan");
    expect(
      screen.getByTestId(`detail-target-${exerciseLogId}-1-both`).textContent,
    ).toBe("Target 1 rep · 140 kg");
  });

  it("still shows the target rows once a target carries a value", () => {
    renderDetail({ reps: 8 }, "plan");

    expect(
      screen.getAllByTestId(new RegExp(`^detail-target-${exerciseLogId}-`)),
    ).toHaveLength(2);
  });
});

describe("the history detail's status", () => {
  it("calls a workout cut short with only one side of a set ticked discarded, as the list does", () => {
    const base = detail();
    const session: SessionDetail = {
      ...base,
      status: "abandoned",
      completedAt: null,
      exercises: [
        {
          ...base.exercises[0]!,
          laterality: "unilateral",
          sets: [
            logged(1, { reps: 8 }, "left"),
            logged(1, { completed: false }, "right"),
          ],
        },
      ],
    };

    render(<SessionDetailScreen session={session} unitSystem="metric" />);

    expect(screen.getByTestId("detail-meta").textContent).toContain("Discarded");
  });

  it("calls it abandoned once both sides of a set are in", () => {
    const base = detail();
    const session: SessionDetail = {
      ...base,
      status: "abandoned",
      completedAt: null,
      exercises: [
        {
          ...base.exercises[0]!,
          laterality: "unilateral",
          sets: [logged(1, { reps: 8 }, "left"), logged(1, { reps: 8 }, "right")],
        },
      ],
    };

    render(<SessionDetailScreen session={session} unitSystem="metric" />);

    expect(screen.getByTestId("detail-meta").textContent).toContain("Abandoned");
  });
});
