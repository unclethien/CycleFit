import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BodySegment } from "@/features/stats/body-segment";
import { openSheet } from "@/features/ui/sheet-store";
import type { BodyRegion, RegionLoad } from "@/domain/muscles/body-regions";

/**
 * The muscle balance card — the range control, the ranked rows and the chips.
 *
 * The shading buckets and the ranking have their own suite, and the figure has
 * its own. What is pinned here is the seam: that the selected window is the
 * window asked for, that a region with no work in it is reported as untrained
 * rather than omitted, and that tapping the figure opens the answer behind the
 * picture.
 */

vi.mock("@/features/ui/sheet-store", () => ({
  openSheet: vi.fn(),
}));

const jsonBody = (load: RegionLoad, contributors = {}) => ({
  days: 14,
  since: "2026-08-22",
  load,
  contributors,
});

/**
 * Answers `/api/stats/muscles` and records the days each call asked for.
 *
 * The weight card above the map and the volume trend under it read their own
 * endpoints, so every URL is answered in its own branch and the muscle calls
 * are filtered rather than counted: the three queries start together, the order
 * they resolve in is not this card's business, and a neighbour handed the
 * muscle body would corrupt the assertions below.
 */
function stubMuscles(body: unknown) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      asked.push(input);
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
  return asked;
}

/** Only the muscle-balance calls, oldest first. */
const muscleCalls = (asked: readonly string[]): string[] =>
  asked.filter((url) => url.startsWith("/api/stats/muscles"));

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

describe("<BodySegment />", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(openSheet).mockClear();
  });

  it("renders with the range control ready", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => undefined)),
    );

    renderBodySegment();

    expect(screen.getByTestId("body-segment")).toBeDefined();
    // Two weeks is long enough to hold a whole rotation of a split, which is
    // the shortest window in which "never trained" means anything.
    expect(screen.getByTestId("pick-body-range-14").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("shows loading state while data arrives", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => undefined)),
    );

    renderBodySegment();

    // Scoped to the map's own card: the volume trend beside it is loading too,
    // and each says so for itself.
    expect(
      within(screen.getByTestId("body-segment")).getByText("Loading…"),
    ).toBeDefined();
  });

  it("ranks the worked regions and names the ones that got nothing", async () => {
    stubMuscles(jsonBody({ chest: 12, biceps: 3 }));

    renderBodySegment();

    expect((await screen.findByTestId("body-row-chest")).textContent).toContain(
      "12 sets",
    );
    expect(screen.getByTestId("body-row-biceps").textContent).toContain("3 sets");
    // The chips are the point of the card: a dark shoulder only means anything
    // next to a region carrying no colour at all.
    expect(screen.getByTestId("body-missed").textContent).toContain("Hamstrings");
  });

  it("puts the weight card above the muscle map", async () => {
    // It is the fastest reading on the tab and the only card that holds an
    // action, so it is the one the tab opens on.
    stubMuscles(jsonBody({ chest: 5 }));

    renderBodySegment();

    await screen.findByTestId("body-row-chest");
    const position = screen
      .getByTestId("bodyweight-trend")
      .compareDocumentPosition(screen.getByTestId("body-segment"));
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("reads a supporting muscle's share as the fraction it is", async () => {
    // A supporting muscle is worth 0.4 of a set, so rounding to whole numbers
    // would report three sets of work as two.
    stubMuscles(jsonBody({ chest: 2.4 }));

    renderBodySegment();

    expect((await screen.findByTestId("body-row-chest")).textContent).toContain(
      "2.4 sets",
    );
  });

  it("asks the server again for the window that was picked", async () => {
    const asked = stubMuscles(jsonBody({ chest: 5 }));

    renderBodySegment();
    await screen.findByTestId("body-row-chest");
    await userEvent.click(screen.getByTestId("pick-body-range-7"));

    // A window is a different reading, not a filter over one already fetched:
    // "not trained in the last week" cannot be derived from a fortnight.
    await waitFor(() => {
      expect(asked).toContain("/api/stats/muscles?days=7");
    });
    expect(muscleCalls(asked)[0]).toBe("/api/stats/muscles?days=14");
  });

  it("opens the exercises behind a region when the figure is tapped", async () => {
    stubMuscles(
      jsonBody({ chest: 6 }, {
        chest: [
          {
            exerciseId: "44444444-4444-4444-8444-444444444444",
            exerciseName: "Bench Press",
            sets: 6,
          },
        ],
      } satisfies Partial<Record<BodyRegion, unknown>>),
    );

    renderBodySegment();

    await userEvent.click(await screen.findByTestId("body-region-chest"));

    expect(vi.mocked(openSheet)).toHaveBeenCalledTimes(1);
  });

  it("opens a region from its row as the figure does and marks it on both", async () => {
    stubMuscles(jsonBody({ chest: 6, biceps: 3 }));

    renderBodySegment();

    const row = await screen.findByTestId("body-row-chest");
    expect(row.tagName).toBe("BUTTON");
    expect(row.getAttribute("aria-pressed")).toBe("false");

    await userEvent.click(row);

    expect(vi.mocked(openSheet)).toHaveBeenCalledTimes(1);
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("body-row-biceps").getAttribute("aria-pressed")).toBe(
      "false",
    );
    // The figure may still be loading its shapes; once drawn, it shows the same region.
    await waitFor(() => {
      expect(
        screen.getAllByTestId("body-region-chest")[0]?.getAttribute("data-selected"),
      ).toBe("true");
    });

    await userEvent.click(screen.getAllByTestId("body-region-biceps")[0] as Element);
    expect(row.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("body-row-biceps").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("gives every worked region a row to open it by, however many there are", async () => {
    // Some regions are a few pixels tall on the figure, so a region left
    // without a row could only be opened by a precise tap on the drawing.
    const load: RegionLoad = {
      chest: 12,
      "upper-back": 10,
      quadriceps: 9,
      hamstring: 8,
      gluteal: 7,
      biceps: 6,
      triceps: 5,
      calves: 1,
    };
    stubMuscles(jsonBody(load));

    renderBodySegment();

    await screen.findByTestId("body-row-chest");
    for (const region of Object.keys(load) as BodyRegion[]) {
      const row = screen.getByTestId(`body-row-${region}`);
      expect(row.tagName).toBe("BUTTON");
    }

    await userEvent.click(screen.getByTestId("body-row-calves"));
    expect(vi.mocked(openSheet)).toHaveBeenCalledTimes(1);
  });

  it("says so when the window holds no completed sets", async () => {
    stubMuscles(jsonBody({}));

    renderBodySegment();

    expect(await screen.findByTestId("body-empty")).toBeDefined();
    expect(screen.queryByTestId("body-missed")).toBeNull();
  });

  it("reports an error when the fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("Network error"))),
    );

    renderBodySegment();

    await waitFor(() => {
      expect(screen.getByTestId("body-error")).toBeDefined();
    });
  });
});
