import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LibraryScreen } from "@/features/exercises/library-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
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
 * because the two failures look identical from the outside: a list that sorts
 * its own 25 rows in memory shows a plausibly sorted screen, and only the
 * request tells you the other 3,215 rows were never consulted. So every
 * assertion here is about what the Route Handler was ASKED, not about what
 * ended up on screen — a test of the rendered order would pass for a list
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
const TOTAL_COUNT = 1000;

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
    thumbnailPath: null,
  };
}

/** Every URL the component asked for, in order. */
let requested: string[] = [];

function lastRequest(): URLSearchParams {
  const url = requested.at(-1);
  if (url === undefined) throw new Error("the component made no request");
  return new URL(url, "http://localhost").searchParams;
}

function renderLibrary(
  initial: Parameters<typeof exerciseListParamsSchema.parse>[0] = {},
  meaningSearch = false,
): { queryClient: QueryClient } {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <LibraryScreen
        taxonomy={TAXONOMY}
        initialParams={exerciseListParamsSchema.parse(initial)}
        meaningSearch={meaningSearch}
      />
      <Sheets />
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
  router.push.mockClear();
  resetUi();

  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      requested.push(input);

      const params = new URL(input, "http://localhost").searchParams;
      const pageSize = Number(params.get("pageSize") ?? "25");

      return Promise.resolve(
        new Response(
          JSON.stringify({
            // Deliberately the SAME rows for every request. A list that sorted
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

describe("library server-side operations", () => {
  it("asks the Route Handler for the first page with the default sort", async () => {
    renderLibrary();
    await waitForRequestAfter(0);

    const params = lastRequest();
    expect(params.get("pageIndex")).toBe("0");
    expect(params.get("pageSize")).toBe("25");
    expect(params.get("sortKey")).toBe("name");
    expect(params.get("sortDirection")).toBe("asc");
  });

  it("sends the new sort key to the server when it is picked in the More sheet", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.click(screen.getByTestId("facet-more"));
    await user.click(screen.getByTestId("sort-key"));
    await user.click(screen.getByTestId("pick-sort-key-modality"));
    await waitForRequestAfter(before);

    // The claim: the SERVER was asked to sort by modality. A list that sorted
    // its own rows would leave these two values on their defaults.
    expect(lastRequest().get("sortKey")).toBe("modality");
    expect(lastRequest().get("sortDirection")).toBe("asc");
  });

  it("sends the reversed direction when it is flipped in the More sheet", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.click(screen.getByTestId("facet-more"));
    await user.click(screen.getByTestId("pick-sort-direction-desc"));
    await waitForRequestAfter(before);

    expect(lastRequest().get("sortDirection")).toBe("desc");
  });

  it("sends the retired status to the server rather than hiding rows it has", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.click(screen.getByTestId("facet-more"));
    await user.click(screen.getByTestId("pick-status-false"));
    await waitForRequestAfter(before);

    expect(lastRequest().get("active")).toBe("false");
  });

  it("sends the next page's offset for Show more rather than slicing rows it already has", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.click(await screen.findByTestId("load-more"));
    await waitForRequestAfter(before);

    expect(lastRequest().get("pageIndex")).toBe("1");
    // The second page is appended under the same key, not fetched into a new one.
    await waitFor(() => {
      expect(screen.getAllByTestId("exercise-link")).toHaveLength(10);
    });
  });

  it("sends a selected filter as a taxonomy slug and returns to the first page", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);

    // Page forward first, so the reset to page 0 is observable rather than
    // being the value it already had.
    let before = requested.length;
    await user.click(await screen.findByTestId("load-more"));
    await waitForRequestAfter(before);
    expect(lastRequest().get("pageIndex")).toBe("1");

    before = requested.length;
    await user.click(screen.getByTestId("facet-muscle"));
    await user.click(screen.getByTestId("filter-muscle-chest"));
    await waitForRequestAfter(before);

    const params = lastRequest();
    expect(params.getAll("muscle")).toEqual(["chest"]);
    // Narrowing a filter usually leaves fewer pages than the one you were on;
    // staying put shows an empty screen that reads as "nothing matches".
    expect(params.get("pageIndex")).toBe("0");

    // The chip behind the sheet reports the selection.
    expect(screen.getByTestId("facet-muscle").textContent).toBe("Muscle · 1");
  });

  it("names the Inbox in words beside its sparkle", async () => {
    renderLibrary();
    await waitForRequestAfter(0);

    const inbox = screen.getByTestId("inspiration-link");
    expect(inbox.textContent).toBe("Inbox");
    expect(inbox.getAttribute("href")).toBe("/inspiration");
    // A voice user says the word they see, so the spoken name starts with it.
    const name = inbox.getAttribute("aria-label") ?? inbox.textContent;
    expect(name.startsWith("Inbox")).toBe(true);
  });

  it("shows four common filters and keeps the rest under More filters", async () => {
    renderLibrary();
    await waitForRequestAfter(0);

    for (const facet of ["muscle", "equipment", "movementPattern", "bodyRegion"]) {
      expect(screen.getByTestId(`facet-${facet}`)).toBeDefined();
    }
    for (const facet of [
      "modality",
      "category",
      "difficulty",
      "mechanics",
      "laterality",
    ]) {
      expect(screen.queryByTestId(`facet-${facet}`)).toBeNull();
    }
    expect(screen.getByTestId("facet-more").textContent).toBe("More filters");
  });

  it("filters from More filters and counts the filters it holds on its button", async () => {
    const user = userEvent.setup();
    renderLibrary({ modality: ["strength"] });
    await waitForRequestAfter(0);
    expect(screen.getByTestId("facet-more").textContent).toBe("More filters · 1");

    const before = requested.length;
    await user.click(screen.getByTestId("facet-more"));
    expect(screen.getByTestId("more-facet-modality").textContent).toContain("1");
    await user.click(screen.getByTestId("more-facet-difficulty"));
    await user.click(screen.getByTestId("filter-difficulty-beginner"));
    await waitForRequestAfter(before);
    await user.click(screen.getByTestId("facet-done"));
    expect(screen.getByTestId("more-facet-difficulty").textContent).toContain("1");
    await user.click(screen.getByTestId("more-done"));

    const params = lastRequest();
    expect(params.getAll("difficulty")).toEqual(["beginner"]);
    expect(params.getAll("modality")).toEqual(["strength"]);
    expect(screen.getByTestId("facet-more").textContent).toBe("More filters · 2");
    expect(screen.getByTestId("facet-more").getAttribute("aria-pressed")).toBe("true");
  });

  it("clears every facet from the All chip with one request", async () => {
    const user = userEvent.setup();
    renderLibrary({ muscle: ["chest"], equipment: ["barbell"] });
    await waitForRequestAfter(0);
    expect(lastRequest().getAll("muscle")).toEqual(["chest"]);

    const before = requested.length;
    await user.click(screen.getByTestId("facet-all"));
    await waitForRequestAfter(before);

    const params = lastRequest();
    expect(params.getAll("muscle")).toEqual([]);
    expect(params.getAll("equipment")).toEqual([]);
    expect(requested.length).toBe(before + 1);
  });

  it("treats a status filter as a filter: All is not lit and clears it too", async () => {
    const user = userEvent.setup();
    renderLibrary({ active: "false", muscle: ["chest"] });
    await waitForRequestAfter(0);
    expect(lastRequest().get("active")).toBe("false");

    await user.click(screen.getByTestId("facet-muscle"));
    await user.click(screen.getByTestId("filter-muscle-chest"));
    await user.click(screen.getByTestId("facet-done"));
    await waitFor(() => {
      expect(lastRequest().getAll("muscle")).toEqual([]);
    });
    // Only the retired status narrows the list now, and All says so.
    expect(screen.getByTestId("facet-all").getAttribute("aria-pressed")).toBe("false");

    const before = requested.length;
    await user.click(screen.getByTestId("facet-all"));
    await waitForRequestAfter(before);

    expect(lastRequest().get("active")).not.toBe("false");
    expect(screen.getByTestId("facet-all").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("facet-more").textContent).toBe("More filters");
  });

  it("gives each distinct list state its own cache entry", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.click(screen.getByTestId("facet-more"));
    await user.click(screen.getByTestId("pick-sort-direction-desc"));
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
    renderLibrary({
      muscle: ["chest"],
      modality: ["strength"],
      q: "squat",
      sortKey: "difficulty",
      sortDirection: "desc",
    });

    await waitForRequestAfter(0);

    // A shared library link has to come back as the same library.
    const params = lastRequest();
    expect(params.getAll("muscle")).toEqual(["chest"]);
    expect(params.getAll("modality")).toEqual(["strength"]);
    expect(params.get("q")).toBe("squat");
    expect(params.get("sortKey")).toBe("difficulty");
    expect(params.get("sortDirection")).toBe("desc");
    expect((screen.getByTestId("library-search") as HTMLInputElement).value).toBe(
      "squat",
    );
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

  it("never offers the Meaning mode when the deployment cannot run it", async () => {
    renderLibrary();
    await waitForRequestAfter(0);

    expect(screen.queryByTestId("pick-search-mode-meaning")).toBeNull();
    expect(screen.queryByTestId("semantic-search")).toBeNull();
    expect(screen.getByTestId("library-search")).toBeDefined();
    expect(requested.some((url) => url.includes("/api/exercises/search"))).toBe(false);
  });

  it("keeps the query and offers Retry when a Meaning search fails", async () => {
    const user = userEvent.setup();
    let searchFails = true;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string) => {
        requested.push(input);
        if (input.includes("/api/exercises/search")) {
          return Promise.resolve(
            searchFails
              ? new Response(
                  JSON.stringify({ error: { code: "internal", message: "down" } }),
                  { status: 500, headers: { "content-type": "application/json" } },
                )
              : new Response(
                  JSON.stringify({
                    rows: [{ ...row(7), score: 0.91 }],
                    model: "test",
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ rows: [], totalCount: 0, pageIndex: 0, pageSize: 25 }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }),
    );
    renderLibrary({}, true);
    await waitForRequestAfter(0);

    await user.click(screen.getByTestId("pick-search-mode-meaning"));
    await user.type(screen.getByTestId("semantic-input"), "core, no kit");
    await user.click(screen.getByTestId("semantic-submit"));

    const error = await screen.findByTestId("semantic-error");
    expect(error.textContent).toBe("Search did not work.Retry");
    expect((screen.getByTestId("semantic-input") as HTMLInputElement).value).toBe(
      "core, no kit",
    );
    expect(screen.getByTestId("pick-search-mode-meaning")).toBeDefined();

    searchFails = false;
    await user.click(screen.getByTestId("semantic-retry"));
    await screen.findByTestId("semantic-results");
    expect(screen.queryByTestId("semantic-error")).toBeNull();
    const searches = requested.filter((url) => url.includes("/api/exercises/search"));
    expect(searches).toHaveLength(2);
    expect(searches[1]).toContain("q=core%2C%20no%20kit");
  });

  it("retries with what the field holds now, not the query that failed", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string) => {
        requested.push(input);
        const body = input.includes("/api/exercises/search")
          ? { error: { code: "internal", message: "down" } }
          : { rows: [], totalCount: 0, pageIndex: 0, pageSize: 25 };
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: input.includes("/api/exercises/search") ? 500 : 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    );
    renderLibrary({}, true);
    await waitForRequestAfter(0);

    await user.click(screen.getByTestId("pick-search-mode-meaning"));
    const input = screen.getByTestId("semantic-input");
    await user.type(input, "core, no kit");
    await user.click(screen.getByTestId("semantic-submit"));
    await screen.findByTestId("semantic-error");

    await user.clear(input);
    await user.type(input, "hip hinge");
    await user.click(screen.getByTestId("semantic-retry"));

    await waitFor(() => {
      const searches = requested.filter((url) => url.includes("/api/exercises/search"));
      expect(searches).toHaveLength(2);
      expect(searches[1]).toContain("q=hip%20hinge");
    });
  });

  it("offers no Retry for a field emptied after a failed search", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string) => {
        requested.push(input);
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "internal", message: "down" } }),
            {
              status: 500,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }),
    );
    renderLibrary({}, true);

    await user.click(screen.getByTestId("pick-search-mode-meaning"));
    const input = screen.getByTestId("semantic-input");
    await user.type(input, "core");
    await user.click(screen.getByTestId("semantic-submit"));
    await screen.findByTestId("semantic-error");

    await user.clear(input);
    expect((screen.getByTestId("semantic-retry") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe("the address bar", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("follows the filters through the history API, without a router navigation", async () => {
    const user = userEvent.setup();
    const replaceState = vi.spyOn(window.history, "replaceState");
    renderLibrary();
    await waitForRequestAfter(0);

    const before = requested.length;
    await user.click(screen.getByTestId("facet-more"));
    await user.click(screen.getByTestId("pick-sort-direction-desc"));
    await waitForRequestAfter(before);

    // A router call would run the server page again (session check and the
    // taxonomy query) for state this screen already holds.
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(replaceState).toHaveBeenCalled();
    expect(new URL(window.location.href).pathname).toBe("/library");
    expect(new URL(window.location.href).searchParams.get("sortDirection")).toBe(
      "desc",
    );

    replaceState.mockRestore();
  });

  it("leaves no history entry behind for a filter, so Back leaves the library", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await waitForRequestAfter(0);
    const entries = window.history.length;

    const before = requested.length;
    await user.click(screen.getByTestId("facet-more"));
    await user.click(screen.getByTestId("pick-sort-direction-desc"));
    await waitForRequestAfter(before);

    expect(window.history.length).toBe(entries);
  });

  it("reopens a shared link with its filters in the first request", async () => {
    renderLibrary({ sortDirection: "desc" });
    await waitForRequestAfter(0);

    expect(lastRequest().get("sortDirection")).toBe("desc");
    expect(new URL(window.location.href).searchParams.get("sortDirection")).toBe(
      "desc",
    );
  });
});
