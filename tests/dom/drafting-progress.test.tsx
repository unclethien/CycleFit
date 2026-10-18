import { act, cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DraftingProgress,
  draftingPercent,
  draftingStateOf,
  EXPECTED_DRAFT_SECONDS,
  type DraftingState,
} from "@/features/cycles/drafting-progress";

/**
 * The bar shown while a plan drafts. It is paced by time, since nothing reports
 * the planner's progress, so what is worth pinning is that it keeps moving, never
 * claims to be done before the draft arrives, says so in words when the wait runs
 * long, and gives assistive technology the elapsed time rather than a made-up
 * percentage.
 */

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderBar(state: DraftingState) {
  return render(<DraftingProgress state={state} />);
}

function wait(seconds: number) {
  act(() => {
    vi.advanceTimersByTime(seconds * 1_000);
  });
}

const bar = () => screen.getByTestId("drafting-progress-bar");
const widthOf = () =>
  Number.parseFloat(
    (bar().firstElementChild as HTMLElement).style.width.replace("%", ""),
  );
const textOf = () => screen.getByTestId("drafting-progress-text").textContent;

describe("DraftingProgress", () => {
  it("shows nothing until a draft is being waited for", () => {
    renderBar("idle");
    expect(screen.queryByTestId("drafting-progress")).toBeNull();
  });

  it("starts as soon as drafting does, saying what is happening and how long it takes", () => {
    renderBar("drafting");

    expect(textOf()).toBe("Drafting your plan · usually about a minute and a half");
    expect(widthOf()).toBe(0);
    expect(bar().getAttribute("role")).toBe("progressbar");
    expect(bar().getAttribute("aria-label")).toBe("Drafting your plan");
    expect(bar().getAttribute("aria-valuetext")).toBe("Just started");
    // Indeterminate to assistive technology: the elapsed time is the only value.
    for (const name of ["aria-valuenow", "aria-valuemin", "aria-valuemax"])
      expect(bar().hasAttribute(name)).toBe(false);
    // Busy sits on the bar, not on the region around the status line, so the
    // line's change to "taking longer" is still announced.
    expect(screen.getByTestId("drafting-progress").hasAttribute("aria-busy")).toBe(
      false,
    );
    expect(screen.getByTestId("drafting-progress-bar").getAttribute("aria-busy")).toBe(
      "true",
    );
  });

  it("fills along an easing curve to nine tenths at the expected time", () => {
    renderBar("drafting");

    wait(EXPECTED_DRAFT_SECONDS / 2);
    // Ahead of a straight line: the early seconds show the most movement.
    expect(widthOf()).toBeGreaterThan(45);
    expect(widthOf()).toBeLessThan(90);

    wait(EXPECTED_DRAFT_SECONDS / 2);
    expect(widthOf()).toBeCloseTo(90, 1);
  });

  it("never fills before the draft arrives, however long the planner takes", () => {
    renderBar("drafting");

    for (const minutes of [2, 1, 2, 5, 20]) {
      wait(minutes * 60);
      expect(widthOf()).toBeLessThan(100);
    }
    // Still creeping, never stalled at the expected-time mark.
    expect(widthOf()).toBeGreaterThan(90);
  });

  it("only ever moves forward", () => {
    renderBar("drafting");

    const seen: number[] = [];
    for (let step = 0; step < 40; step += 1) {
      wait(5);
      seen.push(widthOf());
    }
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it("says so in words once the wait outlasts the usual time", () => {
    renderBar("drafting");

    wait(EXPECTED_DRAFT_SECONDS - 1);
    expect(textOf()).toContain("usually about a minute and a half");

    wait(1);
    expect(textOf()).toBe("Taking a little longer than usual…");
  });

  it("gives assistive technology the elapsed time, not a percentage", () => {
    renderBar("drafting");

    wait(1);
    expect(bar().getAttribute("aria-valuetext")).toBe("Drafting for 1 second");
    wait(64);
    expect(bar().getAttribute("aria-valuetext")).toBe(
      "Drafting for 1 minute 5 seconds",
    );
    wait(55);
    expect(bar().getAttribute("aria-valuetext")).toBe("Drafting for 2 minutes");
    expect(bar().getAttribute("aria-valuetext")).not.toMatch(/%/);
  });

  it("fills and leaves once the draft has arrived", () => {
    const { rerender } = renderBar("drafting");
    wait(30);

    rerender(<DraftingProgress state="drafted" />);

    expect(widthOf()).toBe(100);
    expect(bar().getAttribute("aria-valuetext")).toBe("Plan drafted");
    expect(textOf()).toBe("Plan drafted");
    expect(screen.getByTestId("drafting-progress-bar").getAttribute("aria-busy")).toBe(
      "false",
    );

    wait(1);
    expect(screen.queryByTestId("drafting-progress")).toBeNull();
  });

  it("goes away without claiming a plan when the request fails", () => {
    const { rerender } = renderBar("drafting");
    wait(30);

    rerender(<DraftingProgress state="idle" />);

    expect(screen.queryByTestId("drafting-progress")).toBeNull();
  });

  it("starts again from the beginning for a second draft", () => {
    const { rerender } = renderBar("drafting");
    wait(60);
    rerender(<DraftingProgress state="idle" />);

    rerender(<DraftingProgress state="drafting" />);

    expect(widthOf()).toBe(0);
    expect(bar().getAttribute("aria-valuetext")).toBe("Just started");
  });

  it("moves only the width, so the reduced-motion rule can stop the movement", () => {
    renderBar("drafting");
    wait(10);

    const fill = bar().firstElementChild as HTMLElement;
    // No inline motion: the transition lives in the stylesheet, where the
    // world's reduced-motion rule switches every `nx-` class's off.
    expect(fill.style.transition).toBe("");
    expect(fill.style.animation).toBe("");
    expect(fill.className).toBe("nx-drafting-fill");

    const css = readFileSync("src/app/world.css", "utf8");
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\[class\*="nx-"\][^}]*transition: none !important;/,
    );
  });
});

describe("draftingPercent", () => {
  it("starts empty, reaches nine tenths at the expected time and stays under full", () => {
    expect(draftingPercent(0)).toBe(0);
    expect(draftingPercent(-5)).toBe(0);
    expect(draftingPercent(EXPECTED_DRAFT_SECONDS)).toBeCloseTo(90, 5);
    expect(draftingPercent(EXPECTED_DRAFT_SECONDS * 100)).toBeLessThan(100);
    expect(draftingPercent(EXPECTED_DRAFT_SECONDS * 100)).toBeGreaterThan(97);
  });
});

describe("draftingStateOf", () => {
  it("maps a request kept in a mutation onto the bar's state", () => {
    expect(draftingStateOf({ isPending: true, isSuccess: false })).toBe("drafting");
    expect(draftingStateOf({ isPending: false, isSuccess: true })).toBe("drafted");
    expect(draftingStateOf({ isPending: false, isSuccess: false })).toBe("idle");
  });
});
