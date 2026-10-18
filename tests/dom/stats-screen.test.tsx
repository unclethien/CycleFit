import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { StatsScreen } from "@/features/stats/stats-screen";
import { type StatsTab } from "@/features/stats/stats-tabs";
import { newOperationId } from "@/lib/offline/uuid";
import type { SessionSummary } from "@/server/repositories/session-history";

/**
 * The shell that holds the four readings.
 *
 * Only the shell: what each segment draws has its own suite. What is pinned
 * here is that the segment you asked for is the segment you get, that the other
 * three are not mounted behind it, and that the address bar follows — a segment
 * nobody can link to is a scroll position with extra steps.
 */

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

const router = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/stats",
}));

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: newOperationId(),
    status: "completed",
    startedAt: new Date("2026-08-27T17:00:00.000Z"),
    completedAt: new Date("2026-08-27T18:05:00.000Z"),
    timezone: "America/Chicago",
    energy: 3,
    soreness: 2,
    dayName: "Lower A",
    exerciseCount: 3,
    completedSetCount: 7,
    painFlagCount: 0,
    imported: false,
    ...overrides,
  };
}

function renderStats(initialTab: StatsTab = "overview", sessions = [summary()]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = (tab: StatsTab) => (
    <QueryClientProvider client={client}>
      <StatsScreen
        initialTab={tab}
        sessions={sessions}
        nextHistoryCursor={null}
        unitSystem="imperial"
      />
    </QueryClientProvider>
  );

  const view = render(tree(initialTab));

  return {
    /** A navigation that re-renders the server component without remounting. */
    reopenAt: (tab: StatsTab) => {
      view.rerender(tree(tab));
    },
  };
}

beforeEach(() => {
  router.replace.mockClear();
  router.push.mockClear();
  // Every segment but History reads the server; nothing here asserts on what
  // comes back, so the segments are left in their pending state on purpose.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => undefined)),
  );
});

describe("<StatsScreen />", () => {
  it("names the screen and offers all four readings", () => {
    renderStats();

    expect(screen.getByTestId("stats-screen").textContent).toContain("Stats");
    for (const tab of ["overview", "body", "exercises", "history"]) {
      expect(screen.getByTestId(`pick-stats-tab-${tab}`)).toBeDefined();
    }
  });

  it("opens on the segment the URL asked for", () => {
    renderStats("history");

    expect(screen.getByTestId("history-list")).toBeDefined();
    expect(
      screen.getByTestId("pick-stats-tab-history").getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("mounts one segment at a time", () => {
    renderStats("overview");

    // The other three fetch on mount; rendering them all behind a hidden style
    // would fire three requests for readings nobody is looking at.
    expect(screen.getByTestId("stats-overview-loading")).toBeDefined();
    expect(screen.queryByTestId("body-segment")).toBeNull();
    expect(screen.queryByTestId("history-list")).toBeNull();
  });

  it("swaps the reading when a segment is picked", async () => {
    renderStats("overview");

    await userEvent.click(screen.getByTestId("pick-stats-tab-history"));

    expect(screen.getByTestId("history-list")).toBeDefined();
    expect(screen.queryByTestId("stats-overview-loading")).toBeNull();
  });

  it("puts the open segment in the address bar so it can be linked to", async () => {
    renderStats("overview");

    await userEvent.click(screen.getByTestId("pick-stats-tab-body"));

    expect(router.replace).toHaveBeenCalledWith("/stats?tab=body", { scroll: false });
  });

  it("does not make each segment a step back out of the screen", async () => {
    renderStats("overview");

    await userEvent.click(screen.getByTestId("pick-stats-tab-body"));
    await userEvent.click(screen.getByTestId("pick-stats-tab-exercises"));

    // Two pushed entries would mean Back walks the segments rather than
    // leaving Stats, and the finish flow lands here with Back already loaded.
    expect(router.push).not.toHaveBeenCalled();
  });

  it("follows the URL when the screen is re-opened under it", () => {
    const view = renderStats("body");
    expect(screen.getByTestId("body-segment")).toBeDefined();

    // Tapping Stats in the tab bar from `/stats?tab=body` navigates to bare
    // `/stats`: React keeps this instance and its state while the server hands
    // down a new `initialTab`, so without a resync the address bar and the
    // segment on screen stop agreeing.
    view.reopenAt("overview");

    expect(screen.getByTestId("stats-overview-loading")).toBeDefined();
    expect(screen.queryByTestId("body-segment")).toBeNull();
  });

  it("walks the segments from the keyboard", async () => {
    renderStats("overview");

    screen.getByTestId("pick-stats-tab-overview").focus();
    await userEvent.keyboard("{ArrowRight}");

    expect(screen.getByTestId("pick-stats-tab-body").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(router.replace).toHaveBeenCalledWith("/stats?tab=body", { scroll: false });
  });

  it("still opens History when the server has no workouts", () => {
    renderStats("history", []);

    expect(screen.getByTestId("history-empty")).toBeDefined();
    // The one action that fills an empty history is offered on it: a person
    // arriving from another app has a file and nothing else.
    expect(screen.getByTestId("history-import-link").getAttribute("href")).toBe(
      "/history/import",
    );
  });

  it("offers the importer above the workouts there already are", () => {
    renderStats("history");

    expect(screen.getByTestId("history-import-link")).toBeDefined();
  });

  it("says which workouts came out of a file", () => {
    const own = summary();
    const fromFile = summary({ imported: true, dayName: "Strong export" });

    renderStats("history", [own, fromFile]);

    // Only the imported one, and the chip's accessible name is the sentence:
    // an imported workout carries only what the exporting app recorded, so a
    // reader comparing two weeks needs to know which the app watched happen.
    expect(screen.queryByTestId(`history-imported-${own.id}`)).toBeNull();
    expect(
      screen.getByTestId(`history-imported-${fromFile.id}`).getAttribute("aria-label"),
    ).toBe("Imported from a history file");
  });
});
