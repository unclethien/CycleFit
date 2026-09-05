import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SemanticSearch } from "@/features/exercises/semantic-search";

/**
 * Semantic search has to tell "this deployment does not offer it" from "it is
 * broken", because the backend went out of its way to make those different
 * status codes and the whole point was that a client could act on the
 * difference.
 *
 * `ENABLE_EMBEDDINGS` is false by default and pinned false for e2e, so 503 is
 * the ordinary path — a component that treated it as an error would show a
 * permanent red failure notice to every default deployment. And a component
 * that hid on any error would bury a genuine outage behind the same silence
 * used for "not offered here", which is exactly what the 503-vs-500 split was
 * introduced to prevent.
 */

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

let respondWith: () => Response;
const onUnavailable = vi.fn();

function renderSearch(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <SemanticSearch onUnavailable={onUnavailable} />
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
  onUnavailable.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(respondWith())),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("semantic search affordance", () => {
  it("disappears when the deployment has the capability switched off", async () => {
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

    // The parent owns the mode and retires it; the library screen test covers
    // the unmount. What this component owes is the signal, once.
    await waitFor(() => {
      expect(onUnavailable).toHaveBeenCalledTimes(1);
    });

    // Specifically NOT an error: the feature is not offered here, and saying
    // "failed" would send the user looking for a fault that does not exist.
    expect(screen.queryByTestId("semantic-error")).toBeNull();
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

    // A real outage must remain visible. Hiding it would leave nothing on
    // screen and nothing in the logs the user could report.
    expect(await screen.findByTestId("semantic-error")).toBeDefined();
    expect(screen.getByTestId("semantic-search")).toBeDefined();
    expect(onUnavailable).not.toHaveBeenCalled();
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
