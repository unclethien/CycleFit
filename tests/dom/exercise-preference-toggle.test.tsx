import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ExercisePreferenceToggle } from "@/features/exercises/exercise-preference-toggle";
import { preferenceKeys, reviewKeys } from "@/lib/query/keys";

/**
 * The two buttons on a library entry that write something.
 *
 * They are the user's half of the refresh signals, so what matters is that the
 * screen shows the stored verdict rather than the press: setting one flag
 * clears the other on the server, and a button that stayed pressed on its own
 * optimism would tell the reader they are both a favourite and a veto. A press
 * that failed has to read as failed for the same reason — the next review acts
 * on these flags.
 */

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000b1";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderToggle(
  initial: { favorite: boolean; disliked: boolean } = {
    favorite: false,
    disliked: false,
  },
  options: { error?: string } = {},
): { fetch: ReturnType<typeof vi.fn>; client: QueryClient } {
  const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
    if (options.error !== undefined) {
      return Promise.resolve(
        json({ error: { code: "not_found", message: options.error } }, 404),
      );
    }

    const patch = JSON.parse(String(init?.body ?? "{}")) as {
      favorite?: boolean;
      disliked?: boolean;
    };

    // The route's own rule: one press is one answer with three states.
    return Promise.resolve(
      json({
        preference: {
          exerciseId: EXERCISE_ID,
          favorite: patch.favorite ?? false,
          disliked: patch.disliked ?? false,
        },
      }),
    );
  });

  vi.stubGlobal("fetch", fetchMock);

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <ExercisePreferenceToggle exerciseId={EXERCISE_ID} {...initial} />
    </QueryClientProvider>,
  );

  return { fetch: fetchMock, client };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the exercise preference toggle", () => {
  it("shows the verdict the server render already read", () => {
    renderToggle({ favorite: true, disliked: false });

    expect(screen.getByTestId("exercise-favorite").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByTestId("exercise-disliked").getAttribute("aria-pressed")).toBe(
      "false",
    );
    // Nothing is fetched on mount: the page just rendered the stored answer.
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("sends only the flag the pressed button owns", async () => {
    const { fetch } = renderToggle();

    screen.getByTestId("exercise-disliked").click();

    await waitFor(() => {
      expect(screen.getByTestId("exercise-disliked").getAttribute("aria-pressed")).toBe(
        "true",
      );
    });
    expect(fetch.mock.calls[0]?.[0]).toBe(`/api/exercises/${EXERCISE_ID}/preference`);
    expect(fetch.mock.calls[0]?.[1]?.method).toBe("PUT");
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      disliked: true,
    });
  });

  it("releases a flag by pressing it again", async () => {
    const { fetch } = renderToggle({ favorite: true, disliked: false });

    screen.getByTestId("exercise-favorite").click();

    await waitFor(() => {
      expect(screen.getByTestId("exercise-favorite").getAttribute("aria-pressed")).toBe(
        "false",
      );
    });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      favorite: false,
    });
  });

  it("takes the server's word for it when one flag clears the other", async () => {
    renderToggle({ favorite: false, disliked: true });

    screen.getByTestId("exercise-favorite").click();

    await waitFor(() => {
      expect(screen.getByTestId("exercise-favorite").getAttribute("aria-pressed")).toBe(
        "true",
      );
    });
    expect(screen.getByTestId("exercise-disliked").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("makes the next review reread these flags", async () => {
    const { client } = renderToggle();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    screen.getByTestId("exercise-disliked").click();

    await waitFor(() => {
      expect(client.getQueryData(preferenceKeys.detail(EXERCISE_ID))).toEqual({
        exerciseId: EXERCISE_ID,
        favorite: false,
        disliked: true,
      });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: reviewKeys.all });
  });

  it("says a press did not save rather than showing it as saved", async () => {
    renderToggle({ favorite: false, disliked: false }, { error: "No such exercise." });

    screen.getByTestId("exercise-disliked").click();

    expect(
      (await screen.findByTestId("exercise-preference-error")).textContent,
    ).toContain("No such exercise.");
    expect(screen.getByTestId("exercise-disliked").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });
});
