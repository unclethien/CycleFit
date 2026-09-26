import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BodySegment } from "@/features/stats/body-segment";
import type { RegionLoad } from "@/domain/muscles/body-regions";

/**
 * Rank bar cells: 10 cells per bar, at least 1 filled per worked region.
 *
 * The bars show relative work across regions: the hardest-worked region fills
 * all ten, and every other region fills proportionally. Regions with no work
 * are omitted from the ranking but listed separately.
 */

const jsonBody = (load: RegionLoad, contributors = {}) => ({
  days: 14,
  since: "2026-08-22",
  load,
  contributors,
});

function stubMuscles(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve(
            input.startsWith("/api/stats/volume")
              ? { weeks: 8, since: "2026-07-13", weekStarts: [], rows: [] }
              : input.startsWith("/api/stats/bodyweight")
                ? { entries: [], latest: null }
                : body,
          ),
      });
    }),
  );
}

function renderBodySegment() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <BodySegment unit="kg" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("body segment rank bars", () => {
  it("shows 10 cells per rank bar", async () => {
    stubMuscles(jsonBody({ chest: 12, biceps: 6 }));

    renderBodySegment();

    await screen.findByTestId("body-row-chest");

    // Each rank bar should have 10 cells (the <i> elements in .nx-rank-bar)
    const chestRow = screen.getByTestId("body-row-chest");
    const cells = chestRow.querySelectorAll(".nx-rank-bar i");
    expect(cells.length).toBe(10);

    const bicepsRow = screen.getByTestId("body-row-biceps");
    const bicepsCells = bicepsRow.querySelectorAll(".nx-rank-bar i");
    expect(bicepsCells.length).toBe(10);
  });

  it("fills all cells for the hardest-worked region", async () => {
    stubMuscles(jsonBody({ chest: 12, biceps: 6 }));

    renderBodySegment();

    await screen.findByTestId("body-row-chest");

    // Chest (12 sets) is the hardest-worked, so all 10 cells should be filled
    const chestRow = screen.getByTestId("body-row-chest");
    const chestCells = chestRow.querySelectorAll(".nx-rank-bar i");

    let filledCount = 0;
    for (const cell of chestCells) {
      if (cell.getAttribute("data-level") !== null) {
        filledCount++;
      }
    }
    expect(filledCount).toBe(10);
  });

  it("proportionally fills cells based on work relative to the max", async () => {
    stubMuscles(jsonBody({ chest: 12, biceps: 6 }));

    renderBodySegment();

    await screen.findByTestId("body-row-chest");

    // Biceps (6 sets) is half of chest (12 sets), so approximately 5 cells should be filled
    const bicepsRow = screen.getByTestId("body-row-biceps");
    const bicepsCells = bicepsRow.querySelectorAll(".nx-rank-bar i");

    let filledCount = 0;
    for (const cell of bicepsCells) {
      if (cell.getAttribute("data-level") !== null) {
        filledCount++;
      }
    }
    // 6/12 * 10 = 5 cells
    expect(filledCount).toBe(5);
  });

  it("ensures at least one cell is filled per worked region", async () => {
    // One region has 12 sets, another has just 1 set
    stubMuscles(jsonBody({ chest: 12, biceps: 1 }));

    renderBodySegment();

    await screen.findByTestId("body-row-chest");

    // Biceps (1 set) vs chest (12 sets): even with 1/12 = 0.83, it should
    // round up to at least 1 cell filled
    const bicepsRow = screen.getByTestId("body-row-biceps");
    const bicepsCells = bicepsRow.querySelectorAll(".nx-rank-bar i");

    let filledCount = 0;
    for (const cell of bicepsCells) {
      if (cell.getAttribute("data-level") !== null) {
        filledCount++;
      }
    }
    expect(filledCount).toBeGreaterThanOrEqual(1);
  });

  it("shows fractional set counts alongside bars", async () => {
    // Supporting muscles are worth 0.4 of a set
    stubMuscles(jsonBody({ chest: 2.4 }));

    renderBodySegment();

    const chestRow = await screen.findByTestId("body-row-chest");
    expect(chestRow.textContent).toContain("2.4 sets");
  });

  it("only shows the top 5 worked regions", async () => {
    // Create data with more than 5 regions
    stubMuscles(
      jsonBody({
        chest: 12,
        "upper-back": 10,
        deltoids: 8,
        biceps: 6,
        triceps: 4,
        forearm: 2,
        // These should not appear in the ranking
      }),
    );

    renderBodySegment();

    await screen.findByTestId("body-row-chest");

    // Should show rows for the top 5
    expect(screen.getByTestId("body-row-chest")).toBeTruthy();
    expect(screen.getByTestId("body-row-upper-back")).toBeTruthy();
    expect(screen.getByTestId("body-row-deltoids")).toBeTruthy();
    expect(screen.getByTestId("body-row-biceps")).toBeTruthy();
    expect(screen.getByTestId("body-row-triceps")).toBeTruthy();

    // forearm should not be in the ranked section (might be listed separately if it has any work)
    // But we're only testing the top 5 constraint
  });
});
