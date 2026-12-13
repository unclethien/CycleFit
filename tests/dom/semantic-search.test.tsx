import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SemanticSearch } from "@/features/exercises/semantic-search";

/**
 * Semantic search is offered only where the deployment can run it: the library
 * page reads `ENABLE_EMBEDDINGS` and leaves the mode out otherwise. So a
 * failed request here is a fault of that request, whatever its status: the
 * query stays in the field and Retry asks again. A failure never takes the
 * search away, or one dropped connection would remove it for the visit.
 */

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

let respondWith: () => Response;

function renderSearch(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <SemanticSearch />
    </QueryClientProvider>,
  );
}

function match(id: string, slug: string, name: string) {
  return {
    id,
    slug,
    name,
    modality: "bodyweight",
    laterality: "bilateral",
    difficulty: "beginner",
    mechanics: "compound",
    category: "Calisthenics",
    bodyRegion: "Core",
    active: true,
    custom: false,
    targetMuscles: ["Abdominals"],
    primaryMuscles: [],
    equipment: [],
    movementPatterns: [],
    thumbnailPath: null,
  };
}

async function submit(text: string): Promise<void> {
  const user = userEvent.setup();
  await user.type(screen.getByTestId("semantic-input"), text);
  await user.click(screen.getByTestId("semantic-submit"));
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(respondWith())),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("semantic search affordance", () => {
  it("keeps the query and offers Retry even when the endpoint answers 503", async () => {
    respondWith = () =>
      new Response(
        JSON.stringify({
          error: {
            code: "unavailable",
            message: "Semantic search is not enabled on this deployment.",
            details: { reason: "disabled" },
          },
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      );

    renderSearch();
    await submit("core exercise with no equipment");

    // The page decides whether the mode is offered; a failed request does
    // not retire it, and it does not erase what was typed.
    expect(await screen.findByTestId("semantic-retry")).toBeDefined();
    expect(screen.getByTestId("semantic-search")).toBeDefined();
    expect((screen.getByTestId("semantic-input") as HTMLInputElement).value).toBe(
      "core exercise with no equipment",
    );
  });

  it("stays visible and reports a fault when the embedding endpoint is down", async () => {
    respondWith = () =>
      new Response(
        JSON.stringify({
          error: {
            code: "internal_error",
            message: "Semantic search is temporarily unavailable.",
            details: { reason: "upstream" },
          },
        }),
        { status: 500, headers: { "content-type": "application/json" } },
      );

    renderSearch();
    await submit("explosive olympic lift");

    // A real outage must remain visible, in one line with a way to ask again.
    const error = await screen.findByTestId("semantic-error");
    expect(error.textContent).toBe("Search did not work.Retry");
    expect(screen.getByTestId("semantic-search")).toBeDefined();
  });

  it("lists ranked neighbours when the capability is on", async () => {
    respondWith = () =>
      new Response(
        JSON.stringify({
          model: "embedding-model",
          rows: [
            { ...match("a", "plank", "Plank"), score: 0.91 },
            { ...match("b", "l-sit", "L-Sit"), score: 0.84 },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    renderSearch();
    await submit("core exercise with no equipment");

    const results = await screen.findByTestId("semantic-results");
    expect(results.textContent).toContain("Plank");
    expect(results.textContent).toContain("L-Sit");
    expect(results.textContent).toContain("0.91");
  });
});
