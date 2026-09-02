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
 */

const CATALOG: EquipmentCatalogItem[] = [
  { slug: "barbell", name: "Barbell", category: "commercial-gym" },
  { slug: "dumbbell", name: "Dumbbell", category: "commercial-gym" },
  { slug: "resistance-band", name: "Resistance Band", category: "home-basic" },
  { slug: "sled", name: "Sled", category: "specialty" },
  { slug: "bodyweight", name: "Bodyweight", category: "bodyweight" },
  { slug: "mystery-widget", name: "Mystery Widget", category: null },
];

function Harness({ initial = [] as string[] }: { initial?: string[] }) {
  const [selected, setSelected] = useState<string[]>(initial);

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

describe("equipment picker", () => {
  it("shows presets and no chips until one is pressed", () => {
    render(<Harness />);

    expect(screen.getByTestId("equipment-preset-commercial")).toBeDefined();
    expect(screen.getByTestId("equipment-preset-home")).toBeDefined();
    expect(screen.getByTestId("equipment-preset-everything")).toBeDefined();
    expect(screen.queryByTestId("pick-equipment-barbell")).toBeNull();
    expect(screen.getByTestId("equipment-add-more")).toBeDefined();
  });

  it("checks the preset's bucket union and reveals only those buckets", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-preset-commercial"));

    expect(selection()).toEqual(["barbell", "bodyweight", "dumbbell"]);
    expect(pressed("barbell")).toBe("true");
    expect(pressed("dumbbell")).toBe("true");
    expect(pressed("bodyweight")).toBe("true");
    expect(screen.queryByTestId("pick-equipment-resistance-band")).toBeNull();
    expect(screen.queryByTestId("pick-equipment-sled")).toBeNull();
    expect(screen.queryByTestId("pick-equipment-mystery-widget")).toBeNull();
  });

  it("lets a revealed chip be unticked and ticked again", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-preset-commercial"));
    await user.click(screen.getByTestId("pick-equipment-barbell"));

    expect(selection()).toEqual(["bodyweight", "dumbbell"]);
    expect(pressed("barbell")).toBe("false");

    await user.click(screen.getByTestId("pick-equipment-barbell"));
    expect(selection()).toEqual(["bodyweight", "dumbbell", "barbell"]);
  });

  it("replaces manual unticks when a second preset is pressed", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-preset-commercial"));
    await user.click(screen.getByTestId("pick-equipment-barbell"));
    await user.click(screen.getByTestId("equipment-preset-home"));

    // The button wording carries the warning; there is no confirm dialog.
    expect(selection()).toEqual(["bodyweight", "resistance-band"]);
    expect(pressed("resistance-band")).toBe("true");
    expect(screen.queryByTestId("pick-equipment-barbell")).toBeNull();
  });

  it("reveals the remaining buckets unchecked, Other included", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-preset-commercial"));
    await user.click(screen.getByTestId("equipment-add-more"));

    expect(pressed("resistance-band")).toBe("false");
    expect(pressed("sled")).toBe("false");
    expect(pressed("mystery-widget")).toBe("false");
    expect(screen.getByText("Other")).toBeDefined();
    // Revealing is not selecting.
    expect(selection()).toEqual(["barbell", "bodyweight", "dumbbell"]);
    expect(screen.queryByTestId("equipment-add-more")).toBeNull();
  });

  it("checks and reveals everything, uncategorised rows too", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-preset-everything"));

    expect(selection()).toEqual([
      "barbell",
      "bodyweight",
      "dumbbell",
      "mystery-widget",
      "resistance-band",
      "sled",
    ]);
    expect(pressed("mystery-widget")).toBe("true");
    expect(screen.queryByTestId("equipment-add-more")).toBeNull();
  });

  it("lets a chip be ticked from Add more without any preset", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId("equipment-add-more"));
    await user.click(screen.getByTestId("pick-equipment-sled"));

    expect(selection()).toEqual(["sled"]);
    expect(pressed("sled")).toBe("true");
  });

  it("reveals the bucket of a selection that arrives after mount", () => {
    const { rerender } = render(
      <EquipmentPicker catalog={CATALOG} selected={[]} onChange={() => undefined} />,
    );
    expect(screen.queryByTestId("pick-equipment-sled")).toBeNull();

    // A settings form seeds itself from a query that resolves after the first
    // render; the ticked chip has to appear without any press.
    rerender(
      <EquipmentPicker
        catalog={CATALOG}
        selected={["sled"]}
        onChange={() => undefined}
      />,
    );
    expect(pressed("sled")).toBe("true");
  });

  it("opens on saved answers with their buckets revealed", () => {
    render(<Harness initial={["sled"]} />);

    // Every previously ticked chip must be on screen to be unticked.
    expect(pressed("sled")).toBe("true");
    expect(screen.queryByTestId("pick-equipment-barbell")).toBeNull();
    expect(screen.getByTestId("equipment-add-more")).toBeDefined();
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
