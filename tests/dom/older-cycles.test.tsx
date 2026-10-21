import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CycleList } from "@/features/cycles/cycle-list";
import type { CycleSummary } from "@/server/repositories/cycle-editor";

/**
 * The plan list reaching past its recent window.
 *
 * The server renders the plans in flight and the latest year; "Show older
 * plans" asks the older route for the cycles before them, by the cursor the
 * page before returned. Pinned here: the button is there exactly while the server
 * says more exists, each page lands under the last, newest first, and a failed
 * page leaves what is shown alone and can be asked for again.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/plan",
}));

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

const TODAY = "2026-10-15";

function cycle(id: string, startsOn: string): CycleSummary {
  return {
    id,
    status: "completed",
    startsOn,
    endsOn: startsOn,
    goal: `Plan ${id}`,
    source: "manual",
    approvedAt: null,
    workoutDayCount: 4,
    plannedExerciseCount: 20,
    draft: null,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderList(olderCursor: string | null) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CycleList
        cycles={[cycle("recent", "2026-09-01")]}
        today={TODAY}
        olderCursor={olderCursor}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Every heading level on the page, in reading order. */
function outline(): number[] {
  return screen.getAllByRole("heading").map((heading) => Number(heading.tagName[1]));
}

/** No level is skipped on the way down: each heading is at most one deeper than the last. */
function hasNoGap(levels: number[]): boolean {
  return levels.every((level, index) => index === 0 || level <= levels[index - 1]! + 1);
}

describe("Show older plans", () => {
  it("heads the older plans one level under the page title", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          jsonResponse({ cycles: [cycle("older-1", "2024-04-01")], nextCursor: null }),
        ),
      ),
    );
    renderList("first");

    await userEvent.click(screen.getByTestId("older-cycles-more"));
    await screen.findByTestId("older-cycles");

    // The page title, the no-live-cycle note, the recent plans and the older ones.
    expect(outline()).toEqual([1, 2, 2, 2]);
    expect(hasNoGap(outline())).toBe(true);
  });

  it("offers nothing when the list already holds every plan", () => {
    renderList(null);

    expect(screen.queryByTestId("older-cycles-more")).toBeNull();
  });

  it("appends each page under the last and goes away on the last page", async () => {
    const asked: string[] = [];
    const pages = [
      { cycles: [cycle("older-2", "2024-05-01")], nextCursor: "second" },
      { cycles: [cycle("older-1", "2024-04-01")], nextCursor: null },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string) => {
        asked.push(input);
        return Promise.resolve(jsonResponse(pages.shift()));
      }),
    );
    renderList("first");

    await userEvent.click(screen.getByTestId("older-cycles-more"));
    await screen.findByTestId("cycle-card-older-2");
    expect(asked).toEqual(["/api/cycles/older?cursor=first"]);
    expect(screen.getByTestId("cycle-card-older-2").getAttribute("href")).toBe(
      "/plan/older-2",
    );

    await userEvent.click(screen.getByTestId("older-cycles-more"));
    await screen.findByTestId("cycle-card-older-1");
    expect(asked[1]).toBe("/api/cycles/older?cursor=second");

    const rows = screen
      .getByTestId("older-cycles")
      .querySelectorAll("[data-testid^='cycle-card-']");
    expect([...rows].map((row) => row.getAttribute("data-testid"))).toEqual([
      "cycle-card-older-2",
      "cycle-card-older-1",
    ]);
    expect(screen.queryByTestId("older-cycles-more")).toBeNull();
    // The recent plan is where it was.
    expect(screen.getByTestId("cycle-card-recent")).toBeDefined();
  });

  it("says so when a page fails, keeps what is shown, and asks again on the same button", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { code: "internal" } }, 500))
      .mockResolvedValueOnce(
        jsonResponse({ cycles: [cycle("older-1", "2024-04-01")], nextCursor: null }),
      );
    vi.stubGlobal("fetch", fetchSpy);
    renderList("first");

    await userEvent.click(screen.getByTestId("older-cycles-more"));
    const alert = await screen.findByTestId("older-cycles-error");
    expect(alert.textContent).toContain("Try again");
    expect(screen.getByTestId("cycle-card-recent")).toBeDefined();

    await userEvent.click(screen.getByTestId("older-cycles-more"));
    await screen.findByTestId("cycle-card-older-1");
    await waitFor(() => {
      expect(screen.queryByTestId("older-cycles-error")).toBeNull();
    });
  });

  it("tells the reader to reload when the cursor is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          jsonResponse({ error: { code: "bad_request", message: "no" } }, 400),
        ),
      ),
    );
    renderList("stale");

    await userEvent.click(screen.getByTestId("older-cycles-more"));

    const alert = await screen.findByTestId("older-cycles-error");
    expect(alert.textContent).toContain("Reload");
  });
});
