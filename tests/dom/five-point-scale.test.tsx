import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  FivePointScaleField,
  scaleStep,
  type FivePointScore,
  type ScalePolarity,
} from "@/features/forms/five-point-scale";

/**
 * The five-button scale on its own.
 *
 * Two things carry weight here. Nothing is selected until a tap, and tapping
 * the selected button clears it — both are what keep "unanswered" a real,
 * reachable answer, which the payload tests depend on. And colour follows each
 * scale's own polarity, with end labels so the meaning does not depend on it.
 */

function Harness({
  polarity = "higher-is-better",
  onChange = () => undefined,
}: {
  polarity?: ScalePolarity;
  onChange?: (next: FivePointScore | null) => void;
}) {
  const [value, setValue] = useState<number | null>(null);

  return (
    <FivePointScaleField
      label="Energy"
      testId="scale"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
      lowLabel="Drained"
      highLabel="Fresh"
      polarity={polarity}
    />
  );
}

function scoreButtons(): HTMLElement[] {
  return screen.getAllByRole("button", { name: /^[1-5]$/ });
}

function pressed(): string[] {
  return scoreButtons()
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent ?? "");
}

describe("five-point scale", () => {
  it("starts with nothing selected and the end labels showing", () => {
    render(<Harness />);

    expect(scoreButtons()).toHaveLength(5);
    expect(
      scoreButtons().every((button) => button.getAttribute("aria-pressed") === "false"),
    ).toBe(true);
    expect(pressed()).toEqual([]);
    expect(screen.getByText("Drained")).toBeDefined();
    expect(screen.getByText("Fresh")).toBeDefined();
  });

  it("selects one button per tap and reports the score", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByTestId("scale-4"));
    expect(pressed()).toEqual(["4"]);
    expect(onChange).toHaveBeenLastCalledWith(4);

    await user.click(screen.getByTestId("scale-2"));
    expect(pressed()).toEqual(["2"]);
    expect(onChange).toHaveBeenLastCalledWith(2);
  });

  it("clears the answer when the selected button is tapped again", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.click(screen.getByTestId("scale-3"));
    await user.click(screen.getByTestId("scale-3"));

    // Null, not zero and not undefined: the caller omits null from the payload.
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(pressed()).toEqual([]);
  });

  it("runs the colour along the scale's own polarity", () => {
    // The step is what the stylesheet colours by, so it is the whole of the
    // contract here: `.scale button[data-scale-step="1"]` is always the red end.
    const { unmount } = render(<Harness polarity="higher-is-better" />);
    expect(screen.getByTestId("scale-1").getAttribute("data-scale-step")).toBe("1");
    expect(screen.getByTestId("scale-5").getAttribute("data-scale-step")).toBe("5");
    unmount();

    // Soreness: a high score is the bad end, so it takes the red step.
    render(<Harness polarity="higher-is-worse" />);
    expect(screen.getByTestId("scale-1").getAttribute("data-scale-step")).toBe("5");
    expect(screen.getByTestId("scale-5").getAttribute("data-scale-step")).toBe("1");
  });

  it("fills only the selected cell", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("scale-4"));

    expect(screen.getByTestId("scale-4").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("scale-3").getAttribute("aria-pressed")).toBe("false");
  });

  it("maps every score to a distinct step under both polarities", () => {
    for (const polarity of ["higher-is-better", "higher-is-worse"] as const) {
      const steps = ([1, 2, 3, 4, 5] as const).map((score) =>
        scaleStep(score, polarity),
      );
      expect([...steps].sort()).toEqual([1, 2, 3, 4, 5]);
    }
  });
});
