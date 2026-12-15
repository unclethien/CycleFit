import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { PlanDiffPanel } from "@/features/cycles/plan-diff-panel";
import type { DiffTargets, PlanDiff } from "@/lib/cycles/plan-diff";

/**
 * The panel above a drafted next cycle.
 *
 * What is asserted here is that every number on screen came out of the stored
 * diff and that the only thing the component did to it was choose words and a
 * unit. A panel that recomputed a comparison could disagree with the plan the
 * user is about to approve, so a test that let it derive anything would be
 * testing the wrong component.
 */

const BENCH = "01936b3c-0000-7000-8000-0000000000b1";
const SQUAT = "01936b3c-0000-7000-8000-0000000000b2";
const ROW = "01936b3c-0000-7000-8000-0000000000b3";
const PLANK = "01936b3c-0000-7000-8000-0000000000b4";
const CURL = "01936b3c-0000-7000-8000-0000000000b5";

function targets(overrides: Partial<DiffTargets> = {}): DiffTargets {
  return {
    sets: 3,
    repMin: 8,
    repMax: 8,
    targetDurationSeconds: null,
    targetLoadKg: 60,
    targetRir: 2,
    targetRpe: null,
    progressionStrategy: "linear",
    ...overrides,
  };
}

function diff(): PlanDiff {
  return {
    schemaVersion: 1,
    summary: { added: 1, removed: 1, changed: 1, kept: 2, moved: 1 },
    days: [
      {
        dayOffset: 0,
        kind: "changed",
        changes: [
          {
            kind: "targets",
            exerciseId: BENCH,
            name: "Bench press",
            before: targets(),
            after: targets({ targetLoadKg: 62.5, sets: 4 }),
            fields: ["sets", "targetLoadKg"],
            allowedActionKind: "increase_weight",
            explanation: "Every set hit its target, so the load goes up.",
          },
          {
            kind: "added",
            exerciseId: SQUAT,
            name: "Back squat",
            after: targets({ targetLoadKg: 80, targetDurationSeconds: null }),
            explanation: "It replaces the row you could not load.",
          },
          {
            kind: "removed",
            exerciseId: ROW,
            name: "Barbell row",
            before: targets({ targetLoadKg: 40 }),
          },
          {
            kind: "kept",
            exerciseId: PLANK,
            name: "Plank",
            allowedActionKind: "keep",
            explanation: "Two sessions is not enough to move it yet.",
          },
        ],
      },
      {
        dayOffset: 3,
        kind: "changed",
        changes: [
          {
            kind: "moved",
            exerciseId: CURL,
            name: "Biceps curl",
            fromDayOffset: 2,
            toDayOffset: 3,
            explanation: "It moved off the day your pressing lives on.",
          },
        ],
      },
      {
        dayOffset: 7,
        kind: "kept",
        changes: [
          {
            kind: "kept",
            exerciseId: BENCH,
            name: "Bench press",
            allowedActionKind: null,
            explanation: "Nothing was offered for it this cycle.",
          },
        ],
      },
    ],
  };
}

function renderPanel(
  overrides: Partial<Parameters<typeof PlanDiffPanel>[0]> = {},
): void {
  render(
    <PlanDiffPanel diff={diff()} unit="kg" warnings={[]} source="ai" {...overrides} />,
  );
}

describe("plan diff panel", () => {
  it("counts the summary from the diff and names the author of the reasons", () => {
    renderPanel();

    const summary = screen.getByTestId("plan-diff-summary").textContent ?? "";
    expect(summary).toContain("1 changed");
    expect(summary).toContain("1 added");
    expect(summary).toContain("1 removed");
    expect(summary).toContain("1 moved");
    expect(summary).toContain("2 unchanged");
    expect(screen.getByTestId("plan-diff").textContent).toContain(
      "the model's own reason",
    );
  });

  it("never states an effort target, even in a diff stored with one", () => {
    const stored = diff();
    const first = stored.days[0]?.changes[0];
    if (first?.kind !== "targets") throw new Error("fixture changed");
    // A diff written before the effort targets left the screen still names them.
    first.fields = ["sets", "targetRir", "targetRpe", "targetLoadKg"];
    first.before = targets({ targetRir: null, targetRpe: 8 });
    first.after = targets({ targetRir: 2, targetRpe: null, sets: 4 });
    renderPanel({ diff: stored });

    const panel = screen.getByTestId("plan-diff").textContent ?? "";
    expect(panel).not.toMatch(/\bRIR\b|\bRPE\b|reps in reserve/i);
    // What did change is still stated, and so are the added and removed rows.
    expect(panel).toContain("Sets");
    expect(panel).toContain("Load");
  });

  it("calls a felt-hard weight cut a step down, not a deload", () => {
    const stored = diff();
    const first = stored.days[0]?.changes[0];
    if (first?.kind !== "targets") throw new Error("fixture changed");
    first.allowedActionKind = "decrease_weight";
    first.allowedActionReason = "felt_hard";
    first.fields = ["targetLoadKg"];
    first.after = targets({ targetLoadKg: 57.5 });
    renderPanel({ diff: stored });

    const row = within(screen.getByTestId("plan-diff-day-0")).getByTestId(
      `plan-diff-change-${BENCH}`,
    );
    expect(row.textContent).toContain("Down a step");
    expect(row.textContent).not.toContain("Deload");
  });

  it("keeps the deload label for a weight cut the engine made on a miss", () => {
    const stored = diff();
    const first = stored.days[0]?.changes[0];
    if (first?.kind !== "targets") throw new Error("fixture changed");
    first.allowedActionKind = "decrease_weight";
    first.allowedActionReason = "deload_due";
    renderPanel({ diff: stored });

    const row = within(screen.getByTestId("plan-diff-day-0")).getByTestId(
      `plan-diff-change-${BENCH}`,
    );
    expect(row.textContent).toContain("Deload");
    expect(row.textContent).not.toContain("Down a step");
  });

  it("reads a stored change with no reason as its kind's own label", () => {
    const stored = diff();
    const first = stored.days[0]?.changes[0];
    if (first?.kind !== "targets") throw new Error("fixture changed");
    first.allowedActionKind = "decrease_weight";
    delete first.allowedActionReason;
    renderPanel({ diff: stored });

    expect(
      within(screen.getByTestId("plan-diff-day-0")).getByTestId(
        `plan-diff-change-${BENCH}`,
      ).textContent,
    ).toContain("Deload");
  });

  it("leaves out a targets card whose only changes were effort targets", () => {
    const stored = diff();
    const first = stored.days[0]?.changes[0];
    if (first?.kind !== "targets") throw new Error("fixture changed");
    // Written when an effort target was still a plan field: nothing on it is shown.
    first.fields = ["targetRir", "targetRpe"];
    first.before = targets({ targetRir: null, targetRpe: 8 });
    first.after = targets({ targetRir: 2, targetRpe: null });
    renderPanel({ diff: stored });

    expect(screen.queryByTestId(`plan-diff-change-${BENCH}`)).toBeNull();
    // The rest of the day is untouched.
    expect(screen.getByTestId(`plan-diff-change-${SQUAT}`)).toBeTruthy();
  });

  it("drops a day whose only card was an effort-only change", () => {
    const stored: PlanDiff = {
      schemaVersion: 1,
      summary: { added: 0, removed: 0, changed: 1, kept: 0, moved: 0 },
      days: [
        {
          dayOffset: 2,
          kind: "changed",
          changes: [
            {
              kind: "targets",
              exerciseId: BENCH,
              name: "Bench press",
              before: targets({ targetRir: null, targetRpe: 8 }),
              after: targets({ targetRir: 2, targetRpe: null }),
              fields: ["targetRir", "targetRpe"],
              allowedActionKind: null,
              explanation: "Unchanged.",
            },
          ],
        },
      ],
    };
    renderPanel({ diff: stored });

    expect(screen.queryByTestId("plan-diff-day-2")).toBeNull();
  });

  it("names what it compares against and drops the source line when told to", () => {
    renderPanel({ heading: "Changes to the days ahead", note: null });

    const panel = screen.getByTestId("plan-diff");
    expect(panel.getAttribute("aria-label")).toBe("Changes to the days ahead");
    expect(panel.textContent).toContain("Changes to the days ahead");
    expect(panel.textContent).not.toContain("Changes from your last cycle");
    expect(panel.textContent).not.toContain("the model's own reason");
  });

  it("keeps the last-cycle heading and the source line by default", () => {
    renderPanel();

    const panel = screen.getByTestId("plan-diff");
    expect(panel.getAttribute("aria-label")).toBe("Changes from your last cycle");
    expect(panel.textContent).toContain("the model's own reason");
  });

  it("says so plainly when a diff records no change at all", () => {
    renderPanel({
      diff: {
        schemaVersion: 1,
        summary: { added: 0, removed: 0, changed: 0, kept: 0, moved: 0 },
        days: [],
      },
    });

    expect(screen.getByTestId("plan-diff-summary").textContent).toBe("Nothing changed");
    expect(screen.queryByTestId("plan-diff-kept-toggle")).toBeNull();
  });

  it("states a target change as before → after and only for the fields that moved", () => {
    renderPanel();

    const row = within(screen.getByTestId("plan-diff-day-0")).getByTestId(
      `plan-diff-change-${BENCH}`,
    );
    expect(row.textContent).toContain("Bench press");
    expect(row.textContent).toContain("Changed");
    // The action's own name, not its wire value.
    expect(row.textContent).toContain("Add weight");
    expect(row.textContent).toContain("Sets");
    expect(row.textContent).toContain("3 → 4");
    expect(row.textContent).toContain("60 kg → 62.5 kg");
    expect(row.textContent).toContain("Every set hit its target");
    // Reps did not change, so no row claims they did.
    expect(row.textContent).not.toContain("Min reps");
  });

  it("reads the stored kilograms in the unit the reader works in", () => {
    renderPanel({ unit: "lb" });

    expect(
      within(screen.getByTestId("plan-diff-day-0")).getByTestId(
        `plan-diff-change-${BENCH}`,
      ).textContent,
    ).toContain("132.3 lb → 137.8 lb");
  });

  it("renders an addition, a removal and a move with what each carries", () => {
    renderPanel();

    const day = within(screen.getByTestId("plan-diff-day-0"));

    const added = day.getByTestId(`plan-diff-change-${SQUAT}`);
    expect(added.textContent).toContain("Added");
    expect(added.textContent).toContain("80 kg");
    expect(added.textContent).toContain("It replaces the row you could not load.");

    // Nothing in the new plan speaks for an exercise that is not in it, so a
    // removal shows what it was and no reason.
    const removed = day.getByTestId(`plan-diff-change-${ROW}`);
    expect(removed.textContent).toContain("Removed");
    expect(removed.textContent).toContain("40 kg");

    const moved = within(screen.getByTestId("plan-diff-day-3")).getByTestId(
      `plan-diff-change-${CURL}`,
    );
    expect(moved.textContent).toContain("Moved");
    expect(moved.textContent).toContain("Day 3 → Day 4");
  });

  it("says an added exercise came from the inbox only when the diff says so", () => {
    renderPanel();

    const day = within(screen.getByTestId("plan-diff-day-0"));
    // The stored addition carries no source, so nothing claims one.
    expect(day.getByTestId(`plan-diff-change-${SQUAT}`).textContent).not.toContain(
      "From your inbox",
    );

    cleanup();
    const withSource = diff();
    const added = withSource.days[0]?.changes[1];
    if (added?.kind !== "added") throw new Error("fixture lost its addition");
    added.sourceType = "inspiration";
    renderPanel({ diff: withSource });

    const row = within(screen.getByTestId("plan-diff-day-0")).getByTestId(
      `plan-diff-change-${SQUAT}`,
    );
    expect(row.textContent).toContain("Added");
    expect(row.textContent).toContain("From your inbox");

    // A swap is an established pick, not an inbox one.
    cleanup();
    const established = diff();
    const swap = established.days[0]?.changes[1];
    if (swap?.kind !== "added") throw new Error("fixture lost its addition");
    swap.sourceType = "established";
    renderPanel({ diff: established });

    expect(
      within(screen.getByTestId("plan-diff-day-0")).getByTestId(
        `plan-diff-change-${SQUAT}`,
      ).textContent,
    ).not.toContain("From your inbox");
  });

  it("says an added exercise is a rotation only when the diff says so", () => {
    renderPanel();

    // Reading "Refreshed for variety" on a row the review never rotated would
    // explain the fortnight by a decision nobody made.
    expect(screen.queryByTestId("plan-diff-refreshed")).toBeNull();

    cleanup();
    const rotated = diff();
    const added = rotated.days[0]?.changes[1];
    if (added?.kind !== "added") throw new Error("fixture lost its addition");
    added.sourceType = "refresh";
    renderPanel({ diff: rotated });

    const row = within(screen.getByTestId("plan-diff-day-0")).getByTestId(
      `plan-diff-change-${SQUAT}`,
    );
    expect(row.textContent).toContain("Added");
    expect(within(row).getByTestId("plan-diff-refreshed")).toBeDefined();
    expect(row.textContent).not.toContain("From your inbox");
  });

  it("names the progression rule in words rather than its enum value", () => {
    renderPanel();

    expect(
      within(screen.getByTestId("plan-diff-day-0")).getByTestId(
        `plan-diff-change-${SQUAT}`,
      ).textContent,
    ).toContain("Add weight");
  });

  it("collapses the unchanged exercises behind their count until asked", async () => {
    const user = userEvent.setup();
    renderPanel();

    expect(screen.queryByTestId(`plan-diff-change-${PLANK}`)).toBeNull();
    // A day whose only line is an unchanged exercise has no card of its own yet.
    expect(screen.queryByTestId("plan-diff-day-7")).toBeNull();

    const toggle = screen.getByTestId("plan-diff-kept-toggle");
    expect(toggle.textContent).toBe("2 unchanged");
    await user.click(toggle);

    expect(screen.getByTestId(`plan-diff-change-${PLANK}`).textContent).toContain(
      "Two sessions is not enough",
    );
    expect(screen.getByTestId("plan-diff-day-7")).toBeDefined();
    expect(screen.getByTestId("plan-diff-kept-toggle").textContent).toBe(
      "Hide 2 unchanged",
    );

    await user.click(screen.getByTestId("plan-diff-kept-toggle"));
    expect(screen.queryByTestId(`plan-diff-change-${PLANK}`)).toBeNull();
  });

  it("lists the draft's warnings under the days", () => {
    renderPanel({ warnings: ["No hinge exercise fits your equipment."] });

    expect(screen.getByTestId("plan-diff-warnings").textContent).toContain(
      "No hinge exercise fits your equipment.",
    );
  });

  it("has no warnings block when the draft honoured everything", () => {
    renderPanel();

    expect(screen.queryByTestId("plan-diff-warnings")).toBeNull();
    expect(screen.queryByTestId("plan-diff-fallback")).toBeNull();
  });

  it("says why the engine answered when a model was asked", () => {
    for (const [reason, sentence] of [
      ["model_unavailable", "The model was unavailable, so this is the engine's plan."],
      [
        "invalid_output",
        "The model's answer did not parse, so this is the engine's plan.",
      ],
      [
        "failed_gates",
        "The model's plan failed the safety checks, so this is the engine's plan.",
      ],
    ] as const) {
      const { unmount } = render(
        <PlanDiffPanel
          diff={diff()}
          unit="kg"
          warnings={[]}
          source="deterministic"
          fallbackReason={reason}
        />,
      );

      expect(screen.getByTestId("plan-diff-fallback").textContent).toBe(sentence);
      expect(screen.getByTestId("plan-diff").textContent).toContain(
        "the standard plan's reason",
      );
      unmount();
    }
  });

  it("still gives a reason this build has no copy for a line", () => {
    renderPanel({ source: "deterministic", fallbackReason: "something_else" });

    expect(screen.getByTestId("plan-diff-fallback").textContent).toBe(
      "The model's plan could not be used, so this is the engine's plan.",
    );
  });
});
