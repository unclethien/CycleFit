import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CycleList } from "@/features/cycles/cycle-list";
import { formatDateRange } from "@/lib/cycles/describe";
import type { CycleSummary } from "@/server/repositories/cycle-editor";

// The empty state's generate action is a client component with a mutation
// behind it, so the list needs both a router and a query client to render.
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

function renderListIn(
  cycles: CycleSummary[],
  coach: { coachName?: string; aiEnabled?: boolean; today?: string } = {},
): { container: HTMLElement } {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CycleList cycles={cycles} today={TODAY} {...coach} />
    </QueryClientProvider>,
  );
}

function renderList(
  cycles: CycleSummary[],
  coach: { coachName?: string; aiEnabled?: boolean; today?: string } = {},
): void {
  renderListIn(cycles, coach);
}

/** The reader's own date, as the page reads it in their time zone. */
const TODAY = "2026-10-15";

/** A window no calendar reaches, for an active cycle that is still running. */
const RUNNING = { startsOn: "2999-01-01", endsOn: "2999-01-14" };
/** A window every calendar is past, for an active cycle that has ended. */
const CLOSED = { startsOn: "2020-01-01", endsOn: "2020-01-14" };

function cycle(overrides: Partial<CycleSummary> & { id: string }): CycleSummary {
  return {
    status: "draft",
    startsOn: "2026-09-07",
    endsOn: "2026-09-20",
    goal: null,
    source: "manual",
    approvedAt: null,
    workoutDayCount: 14,
    plannedExerciseCount: 8,
    draft: null,
    ...overrides,
  };
}

/** Every heading level on the page, in reading order. */
function outline(): number[] {
  return screen.getAllByRole("heading").map((heading) => Number(heading.tagName[1]));
}

/** The titles of the status sections, apart from the empty states' own headings. */
function groupHeadings(): (string | null)[] {
  return screen
    .getAllByRole("heading", { level: 2 })
    .filter((heading) => heading.classList.contains("nx-box-head"))
    .map((heading) => heading.textContent);
}

/** No level is skipped on the way down: each heading is at most one deeper than the last. */
function hasNoGap(levels: number[]): boolean {
  return levels.every((level, index) => index === 0 || level <= levels[index - 1]! + 1);
}

describe("cycle list", () => {
  it("has no gap in its heading outline: sections sit directly under the page title", () => {
    renderList([
      cycle({ id: "live-1", status: "active", ...RUNNING }),
      cycle({ id: "draft-1" }),
      cycle({ id: "done-1", status: "completed" }),
    ]);

    expect(outline()).toEqual([1, 2, 2, 2]);
    expect(hasNoGap(outline())).toBe(true);
  });

  it("offers both ways to a first cycle when there are none", () => {
    renderList([]);

    expect(screen.getByTestId("no-cycles")).toBeDefined();
    expect(screen.getByTestId("generate-cycle")).toBeDefined();
    // Writing fourteen days by hand is the fallback here, and says so.
    const manual = screen.getByTestId("new-cycle-link");
    expect(manual.getAttribute("href")).toBe("/plan/new");
    expect(manual.textContent).toContain("Plan manually");
  });

  it("groups cycles by what can still be done with them", () => {
    renderList([
      cycle({ id: "done-1", status: "completed" }),
      cycle({ id: "live-1", status: "active", goal: "Peak", ...RUNNING }),
      cycle({ id: "draft-1" }),
      cycle({ id: "archived-1", status: "archived" }),
    ]);

    const headings = groupHeadings();
    // Active first: it is the one the user is training on today.
    expect(headings).toEqual(["Active", "Drafts", "Done"]);

    // Completed and archived share the one section — neither can be edited.
    expect(screen.getByTestId("cycle-card-done-1")).toBeDefined();
    expect(screen.getByTestId("cycle-card-archived-1")).toBeDefined();
  });

  it("says nothing about a status section it has no cycles for", () => {
    renderList([cycle({ id: "draft-1" })]);

    const headings = groupHeadings();
    expect(headings).toEqual(["Drafts"]);
  });

  it("marks the active cycle so it reads apart from the drafts", () => {
    renderList([
      cycle({ id: "live-1", status: "active", ...RUNNING }),
      cycle({ id: "draft-1" }),
    ]);

    const active = screen.getByTestId("cycle-status-live-1");
    expect(active.textContent).toBe("Active");
    expect(active.getAttribute("data-tone")).toBe("now");
    // The draft is a plain tag: only one cycle can be the live one.
    expect(screen.getByTestId("cycle-status-draft-1").hasAttribute("data-tone")).toBe(
      false,
    );
  });

  it("titles a card by its goal, and names it when there is none", () => {
    renderList([
      cycle({ id: "with-goal", goal: "Base building" }),
      cycle({ id: "no-goal", goal: null }),
    ]);

    expect(
      within(screen.getByTestId("cycle-card-with-goal")).getByText("Base building"),
    ).toBeDefined();
    expect(
      within(screen.getByTestId("cycle-card-no-goal")).getByText("Training cycle"),
    ).toBeDefined();
  });

  it("offers the coach above the plans it can talk about", () => {
    renderList([cycle({ id: "live-1", status: "active" })], {
      coachName: "Kai",
      aiEnabled: true,
    });

    const entry = screen.getByTestId("plan-coach-entry");
    expect(entry.textContent).toContain("Ask Kai");
    // A button, not a link: the conversation opens over the plan list rather
    // than replacing it.
    expect(entry.tagName).toBe("BUTTON");
  });

  it("offers no coach when this deployment has no model behind it", () => {
    renderList([cycle({ id: "live-1", status: "active" })], { coachName: "Kai" });

    expect(screen.queryByTestId("plan-coach-entry")).toBeNull();
  });

  it("offers a review of every cycle that has one", () => {
    // "Today" is this render's own date, so the windows are stated relative to
    // dates no calendar can drift past.
    renderList([
      cycle({ id: "done-1", status: "completed" }),
      cycle({ id: "closed-1", status: "active", ...CLOSED }),
      cycle({ id: "running-1", status: "active", ...RUNNING }),
      cycle({ id: "draft-1" }),
      cycle({ id: "archived-1", status: "archived" }),
    ]);

    // Already measured, so there is nothing for the tap to ask for.
    expect(screen.getByTestId("cycle-review-done-1").getAttribute("href")).toBe(
      "/review/done-1",
    );
    // An active cycle whose window closed: measuring it is what completes it.
    expect(screen.getByTestId("cycle-review-closed-1")).toBeDefined();

    // Nothing to measure yet, nothing to measure ever, nothing measured.
    expect(screen.queryByTestId("cycle-review-running-1")).toBeNull();
    expect(screen.queryByTestId("cycle-review-draft-1")).toBeNull();
    expect(screen.queryByTestId("cycle-review-archived-1")).toBeNull();
  });

  it("calls an active cycle whose window has closed Finished, not Active", () => {
    renderList([cycle({ id: "closed-1", status: "active", ...CLOSED })]);

    const status = screen.getByTestId("cycle-status-closed-1");
    expect(status.textContent).toBe("Finished");
    // Blue is the world's "now", and this cycle's days are behind the reader.
    expect(status.hasAttribute("data-tone")).toBe(false);
    const headings = groupHeadings();
    expect(headings).toEqual(["Cycle finished"]);
    expect(screen.getByTestId("cycle-card-closed-1").textContent).not.toContain(
      "Active",
    );
  });

  it("keeps a cycle Active through its last day on the reader's own calendar", () => {
    const lastDay = { startsOn: "2026-10-02", endsOn: "2026-10-15" };
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CycleList
          cycles={[cycle({ id: "last-1", status: "active", ...lastDay })]}
          today="2026-10-15"
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("cycle-status-last-1").textContent).toBe("Active");
    unmount();

    renderList([cycle({ id: "last-1", status: "active", ...lastDay })], {
      today: "2026-10-16",
    });
    expect(screen.getByTestId("cycle-status-last-1").textContent).toBe("Finished");
  });

  it("makes reviewing an ended cycle the screen's one primary action", () => {
    const { container } = renderListIn([
      cycle({ id: "closed-1", status: "active", ...CLOSED }),
      cycle({ id: "draft-1" }),
    ]);

    const review = screen.getByTestId("cycle-review-closed-1");
    // The tap is the request to measure, so the review opens already asked.
    expect(review.getAttribute("href")).toBe("/review/closed-1?measure=1");
    expect(review.getAttribute("data-variant")).toBe("primary");
    expect(review.textContent).toContain("Review and plan the next one");
    // Starting over by hand would skip the review the next cycle is built from.
    const manual = screen.getByTestId("new-cycle-link");
    expect(manual.textContent).toContain("New cycle");
    expect(manual.getAttribute("data-variant")).toBe("plain");
    expect(container.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
  });

  it("leads with a generated cycle again once nothing is live", () => {
    const { container } = renderListIn([
      cycle({ id: "draft-1" }),
      cycle({ id: "done-1", status: "completed" }),
    ]);
    const generate = screen.getByTestId("generate-cycle");
    expect(generate.textContent).toContain("Generate a new cycle");
    const manual = screen.getByTestId("new-cycle-link");
    expect(manual.textContent).toContain("Plan manually");
    expect(manual.getAttribute("data-variant")).toBe("plain");
    expect(container.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
  });

  it("offers a generated cycle after the only one was ended", () => {
    renderList([cycle({ id: "ended-1", status: "archived" })]);
    expect(screen.getByTestId("no-live-cycle")).toBeDefined();
    expect(screen.getByTestId("generate-cycle").textContent).toContain(
      "Generate a new cycle",
    );
    expect(screen.getByTestId("cycle-card-ended-1")).toBeDefined();
  });

  it("offers no generated cycle beside one still running", () => {
    renderList([cycle({ id: "live-1", status: "active", ...RUNNING })]);
    expect(screen.queryByTestId("generate-cycle")).toBeNull();
    expect(screen.queryByTestId("no-live-cycle")).toBeNull();
  });

  it("does not push a new cycle over the one still running", () => {
    renderList([cycle({ id: "live-1", status: "active", ...RUNNING })]);
    expect(screen.getByTestId("new-cycle-link").getAttribute("data-variant")).toBe(
      "plain",
    );
  });

  it("counts the days and exercises on the card", () => {
    renderList([cycle({ id: "c1", workoutDayCount: 14, plannedExerciseCount: 22 })]);

    const card = screen.getByTestId("cycle-card-c1");
    expect(card.textContent).toContain("14 days");
    expect(card.textContent).toContain("22 exercises");
    expect(card.getAttribute("href")).toBe("/plan/c1");
  });

  it("dates a 17-day first cycle to its own last day", () => {
    renderList([
      cycle({
        id: "c1",
        startsOn: "2026-08-21",
        endsOn: "2026-09-06",
        workoutDayCount: 17,
      }),
    ]);

    const card = screen.getByTestId("cycle-card-c1");
    expect(card.textContent).toContain(formatDateRange("2026-08-21", "2026-09-06"));
    expect(card.textContent).toContain("17 days");
  });
});
