import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { EquipmentPicker } from "@/features/onboarding/equipment-picker";
import type { EquipmentCatalogItem } from "@/lib/onboarding/equipment-presets";

/**
 * The picker is value-in, callback-out, so the test drives it the way a form
 * would: a tiny stateful harness that writes each `onChange` back into
 * `selected`, and prints the selection so the wire shape can be asserted.
 *
 * Against this six-row fixture the four gym types resolve to: commercial —
 * barbell, bodyweight, dumbbell, resistance-band, sled; home — the same
 * without sled; hotel — bodyweight, dumbbell, resistance-band; minimal —
 * bodyweight, resistance-band. `mystery-widget` is in none of them, which is
 * the point: an uncategorised row is nobody's known kit and has to be ticked
 * by hand.
 */

const CATALOG: EquipmentCatalogItem[] = [
  { slug: "barbell", name: "Barbell", category: "commercial-gym" },
  { slug: "dumbbell", name: "Dumbbell", category: "commercial-gym" },
  { slug: "resistance-band", name: "Resistance Band", category: "home-basic" },
  { slug: "sled", name: "Sled", category: "specialty" },
  { slug: "bodyweight", name: "Bodyweight", category: "bodyweight" },
  { slug: "mystery-widget", name: "Mystery Widget", category: null },
];

function Harness() {
  const [selected, setSelected] = useState<string[]>([]);

  return (
    <>
      <EquipmentPicker catalog={CATALOG} selected={selected} onChange={setSelected} />
      <output data-testid="selected">{selected.join(",")}</output>
    </>
  );
}

function selection(): string[] {
  const text = screen.getByTestId("selected").textContent;
  return text === "" ? [] : text.split(",");
}

function pressed(slug: string): string | null {
  return screen.getByTestId(`pick-equipment-${slug}`).getAttribute("aria-pressed");
}

function gymPressed(id: string): string | null {
  return screen.getByTestId(`equipment-gym-${id}`).getAttribute("aria-pressed");
}

function count(): string | null {
  return screen.getByTestId("equipment-count").textContent;
}

describe("equipment picker", () => {
  it("shows every gym type and every chip before anything is pressed", () => {
    render(<Harness />);

    for (const id of ["commercial", "home", "hotel", "minimal", "bodyweight"]) {
      expect(screen.getByTestId(`equipment-gym-${id}`)).toBeDefined();
      expect(gymPressed(id)).toBe("false");
    }
    // Nothing hides: an uncategorised row is on screen from the first render.
    for (const item of CATALOG) {
      expect(pressed(item.slug)).toBe("false");
    }
    expect(count()).toBe("0 of 6 selected");
  });

  it("selects a gym type's kit and marks only that gym", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-gym-commercial"));

    expect(selection()).toEqual([
      "barbell",
      "bodyweight",
      "dumbbell",
      "resistance-band",
      "sled",
    ]);
    expect(gymPressed("commercial")).toBe("true");
    expect(gymPressed("home")).toBe("false");
    expect(pressed("mystery-widget")).toBe("false");
    expect(count()).toBe("5 of 6 selected");
  });

  it("keeps the rest of the selection when one chip is unticked, and stops claiming the gym", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-gym-commercial"));
    await user.click(screen.getByTestId("pick-equipment-barbell"));

    expect(selection()).toEqual(["bodyweight", "dumbbell", "resistance-band", "sled"]);
    expect(pressed("barbell")).toBe("false");
    // The selection is no longer that gym, so no button may say it is.
    expect(gymPressed("commercial")).toBe("false");

    await user.click(screen.getByTestId("pick-equipment-barbell"));
    expect(gymPressed("commercial")).toBe("true");
  });

  it("replaces the selection when a second gym is picked", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-gym-commercial"));
    await user.click(screen.getByTestId("pick-equipment-barbell"));
    await user.click(screen.getByTestId("equipment-gym-minimal"));

    // The copy carries the warning; there is no confirm dialog.
    expect(selection()).toEqual(["bodyweight", "resistance-band"]);
    expect(gymPressed("minimal")).toBe("true");
    expect(pressed("sled")).toBe("false");
  });

  it("selects all and clears all, uncategorised rows included", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-select-all"));

    expect(selection()).toEqual([
      "barbell",
      "bodyweight",
      "dumbbell",
      "mystery-widget",
      "resistance-band",
      "sled",
    ]);
    expect(count()).toBe("6 of 6 selected");
    // Everything is not a gym; no gym button should claim the whole catalog.
    for (const id of ["commercial", "home", "hotel", "minimal", "bodyweight"]) {
      expect(gymPressed(id)).toBe("false");
    }

    await user.click(screen.getByTestId("equipment-clear-all"));

    expect(selection()).toEqual([]);
    expect(count()).toBe("0 of 6 selected");
  });

  it("counts each group against its own total", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const heading = (bucket: string): string =>
      screen.getByTestId(`equipment-group-${bucket}`).textContent ?? "";

    expect(heading("commercial-gym")).toBe("Commercial gym · 0/2");

    await user.click(screen.getByTestId("pick-equipment-barbell"));

    expect(heading("commercial-gym")).toBe("Commercial gym · 1/2");
    expect(heading("specialty")).toBe("Specialty · 0/1");
    expect(heading("other")).toBe("Other · 0/1");
  });

  it("lights no gym button for a catalog that carries none of its kit", () => {
    const bare = [{ slug: "mystery-widget", name: "Mystery Widget", category: null }];
    render(<EquipmentPicker catalog={bare} selected={[]} onChange={() => undefined} />);

    for (const id of ["commercial", "home", "hotel", "minimal", "bodyweight"]) {
      expect(gymPressed(id)).toBe("false");
    }
  });

  it("ticks a selection that arrives after mount", () => {
    const { rerender } = render(
      <EquipmentPicker catalog={CATALOG} selected={[]} onChange={() => undefined} />,
    );
    expect(pressed("sled")).toBe("false");

    // A settings form seeds itself from a query that resolves after the first
    // render.
    rerender(
      <EquipmentPicker
        catalog={CATALOG}
        selected={["sled"]}
        onChange={() => undefined}
      />,
    );
    expect(pressed("sled")).toBe("true");
    expect(count()).toBe("1 of 6 selected");
  });

  it("offers Bodyweight only as an explicit choice", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-gym-bodyweight"));

    expect(selection()).toEqual(["bodyweight"]);
    expect(gymPressed("bodyweight")).toBe("true");
    expect(pressed("bodyweight")).toBe("true");
    expect(count()).toBe("1 of 6 selected");
  });

  it("renders the field error under the shared test id", () => {
    render(
      <EquipmentPicker
        catalog={CATALOG}
        selected={[]}
        onChange={() => undefined}
        error="Pick something"
      />,
    );

    expect(screen.getByTestId("equipment-error").textContent).toBe("Pick something");
  });
});
