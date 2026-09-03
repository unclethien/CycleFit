import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Button,
  Check,
  NumberField,
  Row,
  Section,
  Segmented,
  SelectRow,
  Slider,
  Stepper,
  Switch,
} from "@/components/controls";
import { Sheets } from "@/features/ui/sheets";
import { resetUi } from "@/features/ui/sheet-store";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/**
 * The control set replaces native widgets, so each one has to carry the role
 * and state a native widget would have given for free, and drive its value
 * from props alone. Behaviour that is openGym's (the comma decimal, the
 * stepper rounding) is pinned so a later "tidy" cannot lose it.
 */

afterEach(() => {
  resetUi();
});

describe("NumberField", () => {
  function Harness({ nullable = false }: { nullable?: boolean }) {
    const [value, setValue] = useState<number | null>(40);
    return (
      <>
        <NumberField
          value={value}
          onChange={setValue}
          nullable={nullable}
          aria-label="kg"
        />
        <output data-testid="out">{String(value)}</output>
      </>
    );
  }

  it("accepts a comma as the decimal separator and keeps the partial draft", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByLabelText<HTMLInputElement>("kg");

    await user.clear(input);
    await user.type(input, "33,");
    expect(input.value).toBe("33.");
    expect(screen.getByTestId("out").textContent).toBe("33");

    await user.type(input, "5");
    expect(screen.getByTestId("out").textContent).toBe("33.5");
  });

  it("snaps an emptied field to 0 unless it is nullable", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness />);
    await user.clear(screen.getByLabelText("kg"));
    expect(screen.getByTestId("out").textContent).toBe("0");
    unmount();

    render(<Harness nullable />);
    await user.clear(screen.getByLabelText("kg"));
    expect(screen.getByTestId("out").textContent).toBe("null");
  });
});

describe("Switch and Check", () => {
  it("report their state through the role a native control would have", async () => {
    const user = userEvent.setup();
    const onSwitch = vi.fn();
    const onCheck = vi.fn();
    render(
      <>
        <Switch checked={false} onChange={onSwitch} aria-label="Wake lock" />
        <Check checked onChange={onCheck} aria-label="Done" />
      </>,
    );

    const sw = screen.getByRole("switch", { name: "Wake lock" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await user.click(sw);
    expect(onSwitch).toHaveBeenCalledWith(true);

    const chk = screen.getByRole("checkbox", { name: "Done" });
    expect(chk.getAttribute("aria-checked")).toBe("true");
    expect(chk.classList.contains("on")).toBe(true);
    await user.click(chk);
    expect(onCheck).toHaveBeenCalledWith(false);
  });
});

describe("Segmented", () => {
  it("presses exactly the current cell and slides the thumb to it", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Segmented
        aria-label="Theme"
        testId="theme"
        options={[
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
        ]}
        value="light"
        onChange={onChange}
      />,
    );

    const group = screen.getByRole("group", { name: "Theme" });
    expect(group.style.getPropertyValue("--n")).toBe("2");
    expect(group.style.getPropertyValue("--i")).toBe("1");
    expect(screen.getByTestId("pick-theme-light").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByTestId("pick-theme-dark").getAttribute("aria-pressed")).toBe(
      "false",
    );

    await user.click(screen.getByTestId("pick-theme-dark"));
    expect(onChange).toHaveBeenCalledWith("dark");
  });

  it("moves the selection with the arrow keys, wrapping at the ends", () => {
    const onChange = vi.fn();
    render(
      <Segmented
        aria-label="Theme"
        testId="theme"
        options={[
          { value: "dark", label: "Dark" },
          { value: "light", label: "Light" },
        ]}
        value="light"
        onChange={onChange}
      />,
    );

    fireEvent.keyDown(screen.getByTestId("pick-theme-light"), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("dark");
    fireEvent.keyDown(screen.getByTestId("pick-theme-light"), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("dark");
    expect(document.activeElement).toBe(screen.getByTestId("pick-theme-dark"));
  });
});

describe("Stepper", () => {
  it("steps by the given amount, never below zero, rounded to two places", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Stepper value={0.1} step={0.1} onChange={onChange} label="Weight" unit="kg" />,
    );

    await user.click(screen.getByRole("button", { name: "Increase" }));
    expect(onChange).toHaveBeenLastCalledWith(0.2);

    await user.click(screen.getByRole("button", { name: "Decrease" }));
    expect(onChange).toHaveBeenLastCalledWith(0);

    await user.click(screen.getByRole("button", { name: "Decrease" }));
    expect(onChange).toHaveBeenLastCalledWith(0);
  });
});

describe("Slider", () => {
  it("is a keyboard slider that snaps to its step", () => {
    const onChange = vi.fn();
    render(
      <Slider
        value={5}
        min={0}
        max={10}
        step={0.5}
        onChange={onChange}
        aria-label="RPE"
      />,
    );

    const slider = screen.getByRole("slider", { name: "RPE" });
    expect(slider.getAttribute("aria-valuenow")).toBe("5");
    expect(slider.getAttribute("aria-valuemax")).toBe("10");
    // Opts out of the sheet's swipe-to-dismiss.
    expect(slider.hasAttribute("data-nodrag")).toBe(true);

    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith(5.5);
    fireEvent.keyDown(slider, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith(4.5);
  });
});

describe("Section and Row", () => {
  it("renders a tappable row as a button, a navigation row as a link, and a static row as neither", () => {
    render(
      <Section title="Appearance" footer="Applied everywhere.">
        <Row title="Theme" value="Dark" onClick={() => undefined} testId="tap" />
        <Row
          title="Passkeys"
          href="/settings/security"
          accessory="chevron"
          testId="link"
        />
        <Row title="Version" value="1.0" testId="static" danger />
      </Section>,
    );

    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();
    expect(screen.getByText("Applied everywhere.")).toBeTruthy();
    expect(screen.getByTestId("tap").tagName).toBe("BUTTON");
    expect(screen.getByTestId("link").tagName).toBe("A");
    expect(screen.getByTestId("link").getAttribute("href")).toBe("/settings/security");
    expect(screen.getByTestId("static").tagName).toBe("DIV");
    expect(screen.getByTestId("static").classList.contains("danger")).toBe(true);
  });
});

describe("SelectRow", () => {
  it("opens a sheet of options, ticks the current one, and closes on a pick", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <>
        <SelectRow
          title="Units"
          value="metric"
          testId="units"
          options={[
            { value: "metric", label: "Kilograms" },
            { value: "imperial", label: "Pounds" },
          ]}
          onChange={onChange}
        />
        <Sheets />
      </>,
    );

    expect(screen.getByTestId("units").textContent).toContain("Kilograms");
    await user.click(screen.getByTestId("units"));

    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("h3")?.textContent).toBe("Units");
    expect(screen.getByTestId("pick-units-metric").getAttribute("aria-pressed")).toBe(
      "true",
    );

    await user.click(screen.getByTestId("pick-units-imperial"));
    expect(onChange).toHaveBeenCalledWith("imperial");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Button", () => {
  it("never submits a form by accident and carries its variant classes", () => {
    render(
      <Button variant="primary" size="sm" icon="check" className="skip">
        Skip
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Skip" });
    expect(button.getAttribute("type")).toBe("button");
    expect(button.className).toBe("btn primary sm skip");
    expect(button.querySelector("svg.icn")).not.toBeNull();
  });
});
