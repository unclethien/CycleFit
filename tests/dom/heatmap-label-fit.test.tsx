import { render } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Heatmap } from "@/features/stats/heatmap";
import { buildHeatmapGrid } from "@/lib/stats/heatmap-grid";

const fit = vi.hoisted(() => ({
  calls: [] as { grid: HTMLElement | null; labels: unknown }[],
}));

/*
 * The measuring itself is tested with the hook. Here it is enough that the
 * Stats heatmap hands the hook its own grid, so its labels give way the same
 * way Today's do. The grid is read in an effect, once the ref is attached.
 */
vi.mock("@/lib/stats/month-label-fit", async () => {
  const { useLayoutEffect } = await import("react");
  return {
    useMonthLabelFit: (ref: RefObject<HTMLElement | null>, labels: unknown) => {
      useLayoutEffect(() => {
        fit.calls.push({ grid: ref.current, labels });
      }, [ref, labels]);
    },
  };
});

afterEach(() => {
  fit.calls.length = 0;
});

describe("the Stats heatmap's month labels", () => {
  it("are fitted on the heatmap's own grid, with its columns", () => {
    const columns = buildHeatmapGrid([], 12, new Date(2026, 5, 3));
    const { container } = render(<Heatmap columns={columns} />);

    const grid = container.querySelector(".nx-graph-grid");
    expect(grid).not.toBeNull();
    expect(fit.calls).toEqual([{ grid, labels: columns }]);
  });
});
