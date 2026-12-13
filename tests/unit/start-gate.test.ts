import { describe, expect, it } from "vitest";

import { hasPlannedExercise, startBlockedBy } from "@/features/cycles/start-gate";

const RUNNING = {
  id: "running",
  startsOn: "2026-12-01",
  endsOn: "2026-12-14",
  goal: null,
};

describe("startBlockedBy", () => {
  it("lets a plan start when nothing else runs", () => {
    expect(
      startBlockedBy(null, { id: "draft", previousCycleId: null }, "2026-12-10"),
    ).toBeNull();
    expect(
      startBlockedBy(undefined, { id: null, previousCycleId: null }, "2026-12-10"),
    ).toBeNull();
  });

  it("blocks any other plan while one runs", () => {
    expect(
      startBlockedBy(RUNNING, { id: "draft", previousCycleId: null }, "2026-12-10"),
    ).toBe(RUNNING);
    expect(
      startBlockedBy(RUNNING, { id: null, previousCycleId: null }, "2026-12-20"),
    ).toBe(RUNNING);
  });

  it("blocks the successor until the running plan's last day has passed", () => {
    const successor = { id: "next", previousCycleId: "running" };
    expect(startBlockedBy(RUNNING, successor, "2026-12-10")).toBe(RUNNING);
    expect(startBlockedBy(RUNNING, successor, "2026-12-14")).toBe(RUNNING);
    expect(startBlockedBy(RUNNING, successor, "2026-12-15")).toBeNull();
  });

  it("never blocks the running plan itself", () => {
    expect(
      startBlockedBy(RUNNING, { id: "running", previousCycleId: null }, "2026-12-10"),
    ).toBeNull();
  });
});

describe("hasPlannedExercise", () => {
  it("needs a training day with an exercise", () => {
    expect(hasPlannedExercise([])).toBe(false);
    expect(hasPlannedExercise([{ exercises: [] }, { isRest: true }])).toBe(false);
    expect(hasPlannedExercise([{ isRest: true, exercises: [{}] }])).toBe(false);
    expect(
      hasPlannedExercise([{ exercises: [] }, { isRest: false, exercises: [{}] }]),
    ).toBe(true);
  });
});
