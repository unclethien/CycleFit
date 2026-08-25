import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LibraryScreen } from "@/features/exercises/library-screen";
import { exerciseListParamsSchema } from "@/lib/exercises/list-params";
import type { ExerciseListRow } from "@/server/repositories/exercises";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * The client half of FRONTEND_DATA_ARCHITECTURE.md §8's "table server-ops"
 * guard: "changing sort/page/filter state updates the query key and the mocked
 * Route Handler receives the expected params ... regression guard against
 * accidental client-side refiltering".
 *
 * The server half is already proven in tests/integration. This half exists
 * because the two failures look identical from the outside: a table that sorts
 * its own 25 rows in memory shows a plausibly sorted screen, and only the
 * request tells you the other 3,215 rows were never consulted. So every
 * assertion here is about what the Route Handler was ASKED, not about what
 * ended up on screen — a test of the rendered order would pass for a table
 * that never sent the request at all.
 */

// jsdom has no Next router. Both are stable identities: `router` sits in a
// useEffect dependency list, and a fresh object per render would re-run it
// every time.
const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/library",
}));

// `next/link` needs the app-router context, which no provider here supplies.
// The component under test is about request params, not navigation.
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
  ],
  equipment: [{ id: "e1", name: "Barbell", slug: "barbell" }],
  movementPatterns: [{ id: "p1", name: "Horizontal Push", slug: "horizontal-push" }],
  categories: ["Bodybuilding"],
  bodyRegions: ["Upper Body"],
};

/** Total is far larger than a page, so paging past the end is never the reason. */
const TOTAL_COUNT = 3240;

function row(index: number): ExerciseListRow {
  return {
    id: `id-${String(index)}`,
    slug: `exercise-${String(index)}`,
    name: `Exercise ${String(index)}`,
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    mechanics: "compound",
    category: "Bodybuilding",
    bodyRegion: "Upper Body",
    active: true,
    custom: false,
    targetMuscles: ["Chest"],
    primaryMuscles: ["Pectoralis Major"],
    equipment: ["Barbell"],
    movementPatterns: ["Horizontal Push"],
  };
}

/** Every URL the component asked for, in order. */
let requested: string[] = [];

function lastRequest(): URLSearchParams {
  const url = requested.at(-1);
  if (url === undefined) throw new Error("the component made no request");
  return new URL(url, "http://localhost").searchParams;
}

function renderLibrary(): { queryClient: QueryClient } {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <LibraryScreen
        taxonomy={TAXONOMY}
        initialParams={exerciseListParamsSchema.parse({})}
      />
    </QueryClientProvider>,
  );

  return { queryClient };
}

/** Waits for the request count to grow, so assertions never read a stale URL. */
async function waitForRequestAfter(count: number): Promise<void> {
  await waitFor(() => {
    expect(requested.length).toBeGreaterThan(count);
  });
}

beforeEach(() => {
  requested = [];
  router.replace.mockClear();

  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      requested.push(input);

      const params = new URL(input, "http://localhost").searchParams;
      const pageSize = Number(params.get("pageSize") ?? "25");

      return Promise.resolve(
        new Response(
          JSON.stringify({
            // Deliberately the SAME rows for every request. A table that sorted
            // or filtered client-side would still produce a changed screen from
            // this payload; only the request params can distinguish the two.
            rows: Array.from({ length: Math.min(pageSize, 5) }, (_unused, index) =>
              row(index),
            ),
            totalCount: TOTAL_COUNT,
            pageIndex: Number(params.get("pageIndex") ?? "0"),
            pageSize,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("library table server-side operations", () => {
  it("asks the Route Handler for the first page with the default sort", async () => {
    renderLibrary();
    await waitForRequestAfter(0);

    const params = lastRequest();
    expect(params.get("pageIndex")).toBe("0");
    expect(params.get("pageSize")).toBe("25");
    expect(params.get("sortKey")).toBe("name");
    expect(params.get("sortDirection")).toBe("asc");
  });

  it("sends the new sort column to the server when a header is clicked", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    const table = within(screen.getByTestId("library-desktop"));
    await user.click(table.getByTestId("sort-modality"));
    await waitForRequestAfter(before);

    // The claim: the SERVER was asked to sort by modality. A table that sorted
    // its own rows would leave these two values on their defaults.
    expect(lastRequest().get("sortKey")).toBe("modality");
    expect(lastRequest().get("sortDirection")).toBe("asc");
  });

  it("sends the reversed direction on a second click of the same header", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const table = within(screen.getByTestId("library-desktop"));

    let before = requested.length;
    await user.click(table.getByTestId("sort-modality"));
    await waitForRequestAfter(before);

    before = requested.length;
    await user.click(table.getByTestId("sort-modality"));
    await waitForRequestAfter(before);

    expect(lastRequest().get("sortDirection")).toBe("desc");
  });

  it("sends the next page's offset rather than slicing rows it already has", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    const table = within(screen.getByTestId("library-desktop"));
    await user.click(table.getByTestId("next-page"));
    await waitForRequestAfter(before);

    expect(lastRequest().get("pageIndex")).toBe("1");
  });

  it("sends a selected filter as a taxonomy slug and returns to the first page", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    // Page forward first, so the reset to page 0 is observable rather than
    // being the value it already had.
    let before = requested.length;
    await user.click(
      within(screen.getByTestId("library-desktop")).getByTestId("next-page"),
    );
    await waitForRequestAfter(before);
    expect(lastRequest().get("pageIndex")).toBe("1");

    before = requested.length;
    await user.click(screen.getByTestId("filter-muscle-chest"));
    await waitForRequestAfter(before);

    const params = lastRequest();
    expect(params.getAll("muscle")).toEqual(["chest"]);
    // Narrowing a filter usually leaves fewer pages than the one you were on;
    // staying put shows an empty screen that reads as "nothing matches".
    expect(params.get("pageIndex")).toBe("0");
  });

  it("sends a changed page size instead of showing more of a page it has", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.selectOptions(
      within(screen.getByTestId("library-desktop")).getByTestId("page-size"),
      "50",
    );
    await waitForRequestAfter(before);

    expect(lastRequest().get("pageSize")).toBe("50");
  });

  it("drives the same server-side params from the phone list", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    // §5's screen table requires BOTH a desktop table and a phone card list,
    // and the plan's first acceptance criterion is that they are driven by the
    // same server-side params. Only asserting the desktop half would let the
    // card list quietly sort or page its own copy of the rows.
    const phone = within(screen.getByTestId("library-phone"));

    let before = requested.length;
    await user.selectOptions(phone.getByTestId("card-sort-key"), "difficulty");
    await waitForRequestAfter(before);
    expect(lastRequest().get("sortKey")).toBe("difficulty");

    before = requested.length;
    await user.click(phone.getByTestId("card-sort-direction"));
    await waitForRequestAfter(before);
    expect(lastRequest().get("sortDirection")).toBe("desc");

    before = requested.length;
    await user.click(phone.getByTestId("next-page"));
    await waitForRequestAfter(before);
    expect(lastRequest().get("pageIndex")).toBe("1");
  });

  it("gives each distinct table state its own cache entry", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.click(
      within(screen.getByTestId("library-desktop")).getByTestId("sort-modality"),
    );
    await waitForRequestAfter(before);

    // §2: the key holds the whole param object. Two keys means the sort change
    // could not have been served from the first page's cached rows.
    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((query) => JSON.stringify(query.queryKey));

    expect(new Set(keys).size).toBeGreaterThanOrEqual(2);
  });

  it("restores filters from the params the server parsed out of the URL", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <LibraryScreen
          taxonomy={TAXONOMY}
          initialParams={exerciseListParamsSchema.parse({
            muscle: ["chest"],
            modality: ["strength"],
            q: "squat",
            sortKey: "difficulty",
            sortDirection: "desc",
          })}
        />
      </QueryClientProvider>,
    );

    await waitForRequestAfter(0);

    // A shared library link has to come back as the same library.
    const params = lastRequest();
    expect(params.getAll("muscle")).toEqual(["chest"]);
    expect(params.getAll("modality")).toEqual(["strength"]);
    expect(params.get("q")).toBe("squat");
    expect(params.get("sortKey")).toBe("difficulty");
    expect(params.get("sortDirection")).toBe("desc");
  });

  it("sends typed text to the server as `q` once typing settles", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.type(screen.getByTestId("library-search"), "goblet");

    await waitFor(
      () => {
        expect(requested.length).toBeGreaterThan(before);
        expect(lastRequest().get("q")).toBe("goblet");
      },
      { timeout: 2000 },
    );

    // One request for the settled word, not one per keystroke.
    const queries = requested.slice(before).filter((url) => url.includes("q="));
    expect(queries).toHaveLength(1);
  });
});
