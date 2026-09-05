import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { BodyMap } from "@/components/body-map";
import {
  BODY_REGIONS,
  levelsOf,
  type BodyRegion,
  type RegionLoad,
} from "@/domain/muscles/body-regions";

/**
 * The figure, and the buckets that colour it.
 *
 * The shading is relative to the hardest-worked region in the same window, so
 * what these hold is the reading rather than the numbers: a region with a
 * little work must never render as untrained, the hardest one must top the
 * scale, and every region the ranked rows can name must be a region the artwork
 * can actually draw.
 */

const emptyLevels = (): Record<BodyRegion, number> => levelsOf({});

describe("levelsOf", () => {
  it("puts the hardest-worked region at the top of the scale", () => {
    const levels = levelsOf({ chest: 12, biceps: 3 });

    expect(levels.chest).toBe(4);
  });

  it("keeps a lightly worked region visible rather than blank", () => {
    // A twelfth of the hardest region still rounds into bucket 1, not 0: the
    // map's job is balance, and "trained a little" is not "not trained".
    const levels = levelsOf({ chest: 120, biceps: 1 });

    expect(levels.biceps).toBe(1);
    expect(levels.chest).toBe(4);
  });

  it("leaves an untrained region at zero", () => {
    expect(levelsOf({ chest: 5 }).hamstring).toBe(0);
  });

  it("shades nothing when nothing was trained", () => {
    const levels = levelsOf({});

    expect(Object.values(levels).every((level) => level === 0)).toBe(true);
  });

  it("spreads a spread of work across the middle buckets", () => {
    const load: RegionLoad = { chest: 8, deltoids: 6, biceps: 4, calves: 2 };
    const levels = levelsOf(load);

    expect(levels.chest).toBe(4);
    expect(levels.deltoids).toBe(3);
    expect(levels.biceps).toBe(2);
    expect(levels.calves).toBe(1);
  });

  it("answers for every region the map can draw", () => {
    const levels = levelsOf({ chest: 3 });

    for (const region of BODY_REGIONS) {
      expect(levels[region]).toBeTypeOf("number");
    }
  });
});

describe("<BodyMap />", () => {
  it("holds its height until the geometry lands", () => {
    render(<BodyMap levels={emptyLevels()} />);

    // The chunk is ~45 KB and imported on first render; a map that renders
    // nothing until it arrives makes everything below it jump.
    expect(screen.queryByTestId("body-map-loading")).not.toBeNull();
  });

  it("draws both views once the geometry arrives", async () => {
    render(<BodyMap levels={emptyLevels()} />);

    expect(await screen.findByLabelText("Front of the body")).toBeDefined();
    expect(await screen.findByLabelText("Back of the body")).toBeDefined();
  });

  it("carries each region's bucket onto its shapes", async () => {
    render(<BodyMap levels={levelsOf({ chest: 10, biceps: 2 })} />);

    const chest = await screen.findByTestId("body-region-chest");
    expect(chest.getAttribute("data-level")).toBe("4");
    expect(chest.querySelector("path")?.getAttribute("class")).toContain("bm-m l4");

    const biceps = screen.getByTestId("body-region-biceps");
    expect(biceps.getAttribute("data-level")).toBe("1");
  });

  it("names a region once, however many shapes it is made of", async () => {
    render(<BodyMap levels={emptyLevels()} onRegion={() => undefined} />);

    const chest = await screen.findByTestId("body-region-chest");

    // One button per region, not one per lobe: a reader taps "chest", not the
    // left half of it.
    expect(chest.getAttribute("role")).toBe("button");
    expect(chest.querySelectorAll("path").length).toBeGreaterThan(0);
    expect(chest.querySelector("title")?.textContent).toBe("Chest");
  });

  it("reports the region that was tapped", async () => {
    const onRegion = vi.fn();
    render(<BodyMap levels={emptyLevels()} onRegion={onRegion} />);

    await userEvent.click(await screen.findByTestId("body-region-chest"));

    expect(onRegion).toHaveBeenCalledWith("chest");
  });

  it("opens a region from the keyboard too", async () => {
    const onRegion = vi.fn();
    render(<BodyMap levels={emptyLevels()} onRegion={onRegion} />);

    const chest = await screen.findByTestId("body-region-chest");
    chest.focus();
    await userEvent.keyboard("{Enter}");

    expect(onRegion).toHaveBeenCalledWith("chest");
  });

  it("exposes the regions to a reader who cannot see the figure", async () => {
    render(<BodyMap levels={emptyLevels()} onRegion={() => undefined} />);

    const front = await screen.findByLabelText("Front of the body");

    // Not `img`: that role presents the whole drawing as one flat picture and
    // hides everything under it, so each region button would be reachable by
    // Tab and announced as nothing at all.
    expect(front.getAttribute("role")).toBe("group");
    expect(screen.getByTestId("body-region-chest").getAttribute("aria-label")).toBe(
      "Chest",
    );
  });

  it("is one flat picture when there is nothing under it to reach", async () => {
    render(<BodyMap levels={emptyLevels()} />);

    const front = await screen.findByLabelText("Front of the body");

    expect(front.getAttribute("role")).toBe("img");
    // The shapes themselves carry no meaning of their own; a reader hearing
    // "graphics-symbol" forty times learns nothing the label has not said.
    for (const shape of front.querySelectorAll("path")) {
      expect(shape.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("is not interactive when there is nothing to open", async () => {
    render(<BodyMap levels={emptyLevels()} />);

    const chest = await screen.findByTestId("body-region-chest");

    expect(chest.getAttribute("role")).toBeNull();
    expect(chest.getAttribute("tabindex")).toBeNull();
  });

  it("marks the selected region so the figure agrees with the sheet", async () => {
    render(
      <BodyMap levels={emptyLevels()} selected="chest" onRegion={() => undefined} />,
    );

    const chest = await screen.findByTestId("body-region-chest");

    expect(chest.getAttribute("aria-pressed")).toBe("true");
    expect(chest.querySelector("path")?.getAttribute("class")).toContain("sel");
  });

  it("never shades the parts that carry no training", async () => {
    render(<BodyMap levels={levelsOf({ chest: 10 })} />);

    await waitFor(() => {
      expect(document.querySelectorAll(".bm-sil").length).toBeGreaterThan(0);
    });
    for (const shape of document.querySelectorAll(".bm-sil")) {
      expect(shape.getAttribute("class")).not.toContain("bm-m");
    }
  });
});
