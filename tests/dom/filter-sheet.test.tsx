import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  facetOptions,
  openFacetSheet,
  openMoreSheet,
} from "@/features/exercises/filter-sheet";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * The library's filter sheets. The screen test proves the selection reaches
 * the server; this file proves the sheet itself hands the screen a selection
 * it can put straight into a query key — deduped, sorted, cleared as a whole —
 * and that a long facet stays searchable.
 */

const TAXONOMY: ExerciseTaxonomy = {
  muscles: [
    { id: "m1", name: "Chest", slug: "chest", region: "Chest", parentId: null },
    {
      id: "m2",
      name: "Pectoralis Major",
      slug: "pectoralis-major",
      region: "Chest",
      parentId: "m1",
    },
    {
      id: "m3",
      name: "Quadriceps",
      slug: "quadriceps",
      region: "Legs",
      parentId: null,
    },
  ],
  equipment: [{ id: "e1", name: "Barbell", slug: "barbell" }],
  movementPatterns: [],
  categories: [],
  bodyRegions: [],
};

/** Enough options to earn the filter box. */
function manyMuscles(count: number): ExerciseTaxonomy {
  return {
    ...TAXONOMY,
    muscles: Array.from({ length: count }, (_unused, index) => ({
      id: `m${String(index)}`,
      name: `Muscle ${String(index).padStart(2, "0")}`,
      slug: `muscle-${String(index)}`,
      region: "Legs",
      parentId: "m0",
    })),
  };
}

beforeEach(() => {
  resetUi();
  render(<Sheets />);
});

describe("facet sheet", () => {
  it("labels group muscles apart from the muscles inside them", () => {
    const labels = facetOptions("muscle", TAXONOMY).map((option) => option.label);
    expect(labels).toEqual(["Chest (group)", "Pectoralis Major", "Quadriceps (group)"]);
  });

  it("reports a deduped, sorted selection on every toggle", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    act(() => {
      openFacetSheet({
        facet: "muscle",
        label: "Muscle",
        options: facetOptions("muscle", TAXONOMY),
        selected: ["quadriceps"],
        onChange,
      });
    });

    expect(
      screen.getByTestId("filter-muscle-quadriceps").getAttribute("aria-checked"),
    ).toBe("true");

    await user.click(screen.getByTestId("filter-muscle-chest"));
    expect(onChange).toHaveLastReturnedWith(undefined);
    expect(onChange.mock.lastCall).toEqual([["chest", "quadriceps"]]);

    await user.click(screen.getByTestId("filter-muscle-quadriceps"));
    expect(onChange.mock.lastCall).toEqual([["chest"]]);
    expect(
      screen.getByTestId("filter-muscle-quadriceps").getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("clears the whole facet with one change and closes on Done", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    act(() => {
      openFacetSheet({
        facet: "muscle",
        label: "Muscle",
        options: facetOptions("muscle", TAXONOMY),
        selected: ["chest", "quadriceps"],
        onChange,
      });
    });

    await user.click(screen.getByTestId("facet-clear"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.lastCall).toEqual([[]]);
    // Nothing left to clear.
    expect(screen.queryByTestId("facet-clear")).toBeNull();

    await user.click(screen.getByTestId("facet-done"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("narrows a long facet from the filter box without losing the selection", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    act(() => {
      openFacetSheet({
        facet: "muscle",
        label: "Muscle",
        options: facetOptions("muscle", manyMuscles(20)),
        selected: ["muscle-3"],
        onChange,
      });
    });

    await user.type(screen.getByTestId("facet-search"), "muscle 1");
    // "Muscle 10" … "Muscle 19"; a substring match, so "Muscle 01" stays out.
    expect(screen.getAllByRole("checkbox")).toHaveLength(10);
    expect(screen.queryByTestId("filter-muscle-muscle-3")).toBeNull();

    await user.click(screen.getByTestId("filter-muscle-muscle-12"));
    expect(onChange.mock.lastCall).toEqual([["muscle-12", "muscle-3"]]);
  });

  it("offers no filter box for a short facet", () => {
    act(() => {
      openFacetSheet({
        facet: "equipment",
        label: "Equipment",
        options: facetOptions("equipment", TAXONOMY),
        selected: [],
        onChange: vi.fn(),
      });
    });

    expect(screen.queryByTestId("facet-search")).toBeNull();
    expect(screen.getByTestId("filter-equipment-barbell")).toBeDefined();
  });
});

describe("more sheet", () => {
  it("patches status, sort key and direction one at a time", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    act(() => {
      openMoreSheet({
        state: { active: true, sortKey: "name", sortDirection: "asc" },
        onChange,
      });
    });

    await user.click(screen.getByTestId("pick-status-all"));
    expect(onChange.mock.lastCall).toEqual([{ active: "all" }]);

    await user.click(screen.getByTestId("pick-status-false"));
    expect(onChange.mock.lastCall).toEqual([{ active: false }]);

    await user.click(screen.getByTestId("sort-key"));
    await user.click(screen.getByTestId("pick-sort-key-createdAt"));
    expect(onChange.mock.lastCall).toEqual([{ sortKey: "createdAt" }]);
    // The picker closed and the row behind it shows the new value.
    expect(screen.getByTestId("sort-key").textContent).toContain("Recently added");

    await user.click(screen.getByTestId("pick-sort-direction-desc"));
    expect(onChange.mock.lastCall).toEqual([{ sortDirection: "desc" }]);

    await user.click(screen.getByTestId("more-done"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
