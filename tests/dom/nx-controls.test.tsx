import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Button,
  Check,
  FieldError,
  Media,
  NumberField,
  Row,
  SearchField,
  Section,
  Segmented,
  SelectRow,
  Slider,
  Stepper,
  Switch,
  TextArea,
  TextField,
  cleanNumberText,
} from "@/components/nx";
import { Sheets } from "@/features/ui/sheets";
import { resetUi } from "@/features/ui/sheet-store";

/**
 * The Contribution log control set.
 *
 * What is pinned here is behaviour the screens rely on: the roles and states
 * assistive tech reads, the keys that move a choice, the number parsing a set
 * logger depends on, and which element a row becomes. Sizes and contrast are
 * CSS, measured in the browser by e2e/world-stylesheet.spec.ts.
 */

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

afterEach(() => {
  resetUi();
  window.localStorage.clear();
});

describe("Button", () => {
  it("never submits a form unless asked, and states its variant and size", async () => {
    const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        <Button variant="primary" size="sm" icon="plus">
          Add
        </Button>
        <Button type="submit">Save</Button>
      </form>,
    );
    const add = screen.getByRole("button", { name: "Add" });
    expect(add.getAttribute("type")).toBe("button");
    expect(add.getAttribute("data-variant")).toBe("primary");
    expect(add.getAttribute("data-size")).toBe("sm");
    expect(add.className).toBe("nx-btn");

    await userEvent.click(add);
    expect(submit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("does nothing while disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Busy
      </Button>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Busy" }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("Check and Switch", () => {
  function Toggles() {
    const [done, setDone] = useState(false);
    const [on, setOn] = useState(true);
    return (
      <>
        <Check checked={done} onChange={setDone} aria-label="Set 1 done" />
        <Switch checked={on} onChange={setOn} aria-label="Sounds" />
      </>
    );
  }

  it("flip their checked state from a tap and from the keyboard", async () => {
    render(<Toggles />);
    const check = screen.getByRole("checkbox", { name: "Set 1 done" });
    const toggle = screen.getByRole("switch", { name: "Sounds" });
    expect(check.getAttribute("aria-checked")).toBe("false");
    expect(check.querySelector("svg")).toBeNull();
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    await userEvent.click(check);
    expect(check.getAttribute("aria-checked")).toBe("true");
    expect(check.querySelector("svg")).not.toBeNull();

    toggle.focus();
    await userEvent.keyboard(" ");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });
});

describe("Segmented", () => {
  function Period() {
    const [value, setValue] = useState<"7" | "14" | "28">("14");
    return (
      <Segmented
        aria-label="Period"
        testId="period"
        value={value}
        onChange={setValue}
        options={[
          { value: "7", label: "7 d" },
          { value: "14", label: "14 d" },
          { value: "28", label: "28 d" },
        ]}
      />
    );
  }

  it("marks the chosen cell pressed and moves the choice with the arrow keys", async () => {
    render(<Period />);
    const pressed = () =>
      screen
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true")
        .map((b) => b.textContent);
    expect(screen.getByRole("group", { name: "Period" })).toBeTruthy();
    expect(pressed()).toEqual(["14 d"]);

    screen.getByTestId("pick-period-14").focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(pressed()).toEqual(["28 d"]);
    expect(document.activeElement).toBe(screen.getByTestId("pick-period-28"));

    // It wraps.
    await userEvent.keyboard("{ArrowRight}");
    expect(pressed()).toEqual(["7 d"]);
    await userEvent.keyboard("{ArrowLeft}");
    expect(pressed()).toEqual(["28 d"]);
  });
});

describe("NumberField", () => {
  it("reads a comma as the decimal point and keeps only the first separator", () => {
    expect(cleanNumberText("32,5", true)).toBe("32.5");
    expect(cleanNumberText("1.2.3", true)).toBe("1.23");
    expect(cleanNumberText("7.5", false)).toBe("7");
    expect(cleanNumberText("-4 kg", true)).toBe("4");
  });

  function Weight({ nullable = false }: { nullable?: boolean }) {
    const [value, setValue] = useState<number | null>(30);
    return (
      <>
        <NumberField
          aria-label="Weight"
          value={value}
          onChange={setValue}
          nullable={nullable}
        />
        <output data-testid="committed">{String(value)}</output>
      </>
    );
  }

  it("keeps a half-typed number on screen while committing its value", () => {
    render(<Weight />);
    const field = screen.getByRole("textbox", { name: "Weight" });
    expect(field.getAttribute("inputmode")).toBe("decimal");

    fireEvent.change(field, { target: { value: "33," } });
    expect((field as HTMLInputElement).value).toBe("33.");
    expect(screen.getByTestId("committed").textContent).toBe("33");

    fireEvent.blur(field);
    expect((field as HTMLInputElement).value).toBe("33");
  });

  it("clears to 0, or to nothing when empty means something else", () => {
    const { unmount } = render(<Weight />);
    fireEvent.change(screen.getByRole("textbox", { name: "Weight" }), {
      target: { value: "" },
    });
    expect(screen.getByTestId("committed").textContent).toBe("0");
    unmount();

    render(<Weight nullable />);
    fireEvent.change(screen.getByRole("textbox", { name: "Weight" }), {
      target: { value: "" },
    });
    expect(screen.getByTestId("committed").textContent).toBe("null");
  });
});

describe("Stepper", () => {
  function Reps({ label }: { label?: string }) {
    const [value, setValue] = useState<number | null>(8);
    return (
      <Stepper
        value={value}
        onChange={setValue}
        step={2.5}
        unit="kg"
        testId="load"
        {...(label ? { label } : { ariaLabel: "Load" })}
      />
    );
  }

  it("steps by its increment, never below zero, and names its field and buttons", async () => {
    render(<Reps />);
    const value = () => (screen.getByTestId("load-value") as HTMLInputElement).value;
    expect(screen.getByRole("textbox", { name: "Load" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Increase load" }));
    expect(value()).toBe("10.5");
    for (let i = 0; i < 6; i += 1) {
      await userEvent.click(screen.getByRole("button", { name: "Decrease load" }));
    }
    expect(value()).toBe("0");
  });

  it("names the field and buttons after its visible caption", () => {
    render(<Reps label="Reps" />);
    expect(screen.getByRole("textbox", { name: "Reps" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Decrease reps" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Increase reps" })).toBeTruthy();
  });

  it("falls back to generic button names when neither label nor ariaLabel is given", () => {
    render(<Stepper value={1} onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Decrease" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Increase" })).toBeTruthy();
  });
});

describe("Slider", () => {
  function Effort() {
    const [value, setValue] = useState(5);
    return (
      <Slider
        aria-label="Effort"
        value={value}
        onChange={setValue}
        min={0}
        max={10}
        step={0.5}
      />
    );
  }

  it("exposes its range and moves one step per arrow key, inside the range", async () => {
    render(<Effort />);
    const slider = screen.getByRole("slider", { name: "Effort" });
    expect(slider.getAttribute("aria-valuemin")).toBe("0");
    expect(slider.getAttribute("aria-valuemax")).toBe("10");
    expect(slider.hasAttribute("data-nodrag")).toBe(true);

    slider.focus();
    await userEvent.keyboard("{ArrowUp}{ArrowRight}");
    expect(slider.getAttribute("aria-valuenow")).toBe("6");
    await userEvent.keyboard("{ArrowLeft}".repeat(20));
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    await userEvent.keyboard("{End}");
    expect(slider.getAttribute("aria-valuenow")).toBe("10");
    await userEvent.keyboard("{Home}");
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
  });
});

describe("Section and Row", () => {
  it("renders the element that matches what a tap does", () => {
    const onClick = vi.fn();
    render(
      <Section title="Account" footer="Signed in on this device." testId="account">
        <Row
          title="Profile"
          href="/settings/profile"
          accessory="chevron"
          testId="to-profile"
        />
        <Row title="Sign out" onClick={onClick} danger testId="sign-out" />
        <Row
          title="Picker"
          onClick={onClick}
          aria-haspopup="dialog"
          aria-expanded={false}
          testId="picker-row"
        />
        <Row title="Version" value="1.0" testId="version" />
      </Section>,
    );
    expect(screen.getByRole("heading", { name: "Account" })).toBeTruthy();
    expect(screen.getByText("Signed in on this device.")).toBeTruthy();

    expect(screen.getByTestId("to-profile").tagName).toBe("A");
    expect(screen.getByTestId("to-profile").getAttribute("href")).toBe(
      "/settings/profile",
    );
    expect(screen.getByTestId("sign-out").tagName).toBe("BUTTON");
    expect(screen.getByTestId("sign-out").getAttribute("data-danger")).toBe("true");
    expect(screen.getByTestId("picker-row").getAttribute("aria-haspopup")).toBe(
      "dialog",
    );
    expect(screen.getByTestId("picker-row").getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(screen.getByTestId("version").tagName).toBe("DIV");
    expect(screen.getByTestId("version").getAttribute("data-tappable")).toBe("false");

    fireEvent.click(screen.getByTestId("sign-out"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("SelectRow", () => {
  function Units() {
    const [value, setValue] = useState<"kg" | "lb">("kg");
    return (
      <>
        <SelectRow
          title="Units"
          testId="units"
          value={value}
          onChange={setValue}
          options={[
            { value: "kg", label: "Kilograms" },
            { value: "lb", label: "Pounds" },
          ]}
        />
        <Sheets />
      </>
    );
  }

  it("shows the current choice and changes it from a sheet of options", async () => {
    render(<Units />);
    const trigger = screen.getByTestId("units");
    expect(trigger.textContent).toContain("Kilograms");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Units" });
    expect(dialog).toBeTruthy();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("pick-units-kg").getAttribute("aria-pressed")).toBe(
      "true",
    );

    await userEvent.click(screen.getByTestId("pick-units-lb"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).toContain("Pounds");
  });
});

describe("text fields and errors", () => {
  it("passes attributes through and clears a search", async () => {
    const onClear = vi.fn();
    render(
      <>
        <TextField aria-label="Username" autoComplete="username" />
        <TextArea aria-label="Note" rows={3} />
        <SearchField
          aria-label="Search"
          value="squat"
          onChange={() => {}}
          onClear={onClear}
        />
        <FieldError message="Too short" testId="name-error" />
        <FieldError message={undefined} testId="none-error" />
      </>,
    );
    expect(
      screen.getByRole("textbox", { name: "Username" }).getAttribute("autocomplete"),
    ).toBe("username");
    expect(screen.getByRole("textbox", { name: "Note" }).tagName).toBe("TEXTAREA");

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onClear).toHaveBeenCalledTimes(1);

    expect(screen.getByRole("alert").textContent).toBe("Too short");
    expect(screen.queryByTestId("none-error")).toBeNull();
  });

  it("offers no clear button on an empty search", () => {
    render(
      <SearchField
        aria-label="Search"
        value=""
        onChange={() => {}}
        onClear={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });
});

describe("Media", () => {
  const GIF = "exercises/a/demo.gif";
  const STILL = "exercises/a/demo.jpg";

  beforeEach(() => window.localStorage.clear());

  it("renders nothing without an animation", () => {
    const { container } = render(
      <Media gifPath={null} imagePath={STILL} alt="Squat" />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("pauses onto the still frame and plays again", async () => {
    render(<Media gifPath={GIF} imagePath={STILL} alt="Squat" />);
    const image = () => screen.getByRole("img", { name: "Squat" }).getAttribute("src");
    expect(image()).toBe(`/media/${GIF}`);

    await userEvent.click(screen.getByRole("button", { name: "Pause Squat" }));
    expect(image()).toBe(`/media/${STILL}`);
    await userEvent.click(screen.getByRole("button", { name: "Play Squat" }));
    expect(image()).toBe(`/media/${GIF}`);
  });

  it("starts on the still frame when the phone asks for reduced motion", async () => {
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    try {
      render(<Media gifPath={GIF} imagePath={STILL} alt="Squat" />);
      const image = () =>
        screen.getByRole("img", { name: "Squat" }).getAttribute("src");
      expect(image()).toBe(`/media/${STILL}`);

      // A tap still plays it: the preference sets the start, not a lock.
      await userEvent.click(screen.getByRole("button", { name: "Play Squat" }));
      expect(image()).toBe(`/media/${GIF}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("remembers a chosen size across remounts, in the key the library shares", async () => {
    const { unmount } = render(
      <Media gifPath={GIF} imagePath={STILL} alt="Squat" minimizable testId="media" />,
    );
    // Compact until a size is chosen.
    expect(screen.getByTestId("media").getAttribute("data-size")).toBe("mini");
    await userEvent.click(screen.getByRole("button", { name: "Expand" }));
    await userEvent.click(screen.getByRole("button", { name: "Minimize" }));
    expect(window.localStorage.getItem("cyclefit.gifSize")).toBe("mini");
    expect(screen.getByTestId("media").getAttribute("data-size")).toBe("mini");
    unmount();

    render(
      <Media gifPath={GIF} imagePath={STILL} alt="Squat" minimizable testId="media" />,
    );
    expect(screen.getByTestId("media").getAttribute("data-size")).toBe("mini");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    });
    expect(screen.getByTestId("media").getAttribute("data-size")).toBe("full");
    expect(window.localStorage.getItem("cyclefit.gifSize")).toBe("full");
  });
});
