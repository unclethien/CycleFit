import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { todayIndex } from "@/features/cycles/day-navigation";
import { CycleEditor } from "@/features/cycles/cycle-editor";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { profileToday } from "@/lib/dates/profile-today";
import type { EditableCycle } from "@/server/repositories/cycle-editor";

/**
 * The way to any day of a long plan: a "Jump to day" sheet on a phone and an
 * index of days beside the column on a wide screen, on the draft editor and
 * on the record of a running plan alike.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/plan/x",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const ZONE = "America/Chicago";

function cycle(status: EditableCycle["status"], startsOn: string): EditableCycle {
  return {
    id: "01936b3c-0000-7000-8000-0000000000ff",
    status,
    revision: 0,
    startsOn,
    endsOn: startsOn,
    goal: null,
    source: "manual",
    draft: null,
    previousCycleId: null,
    firstCycle: false,
    diff: null,
    days: Array.from({ length: 14 }, (_, dayOffset) => ({
      dayOffset,
      name: dayOffset === 2 ? "Legs" : null,
      isRest: dayOffset === 1,
      estimatedMinutes: null,
      notes: null,
      groups: [],
      exercises: [],
    })),
  } as EditableCycle;
}

function renderEditor(value: EditableCycle): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CycleEditor cycle={value} unitSystem="metric" timeZone={ZONE} />
      <Sheets />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response("{}", { status: 200 }))),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetUi();
});

describe("todayIndex", () => {
  it("places today inside the plan, and nowhere outside it", () => {
    expect(todayIndex("2026-12-14", 14, "2026-12-14")).toBe(0);
    expect(todayIndex("2026-12-14", 14, "2026-12-27")).toBe(13);
    expect(todayIndex("2026-12-14", 14, "2026-12-28")).toBeNull();
    expect(todayIndex("2026-12-14", 14, "2026-12-13")).toBeNull();
    expect(todayIndex("2026-12-14", 14, null)).toBeNull();
  });
});

describe("day navigation", () => {
  it("lists every day in an index of its own, and marks today", () => {
    renderEditor(cycle("draft", profileToday(ZONE)));

    const index = screen.getByRole("navigation", { name: "Days of this plan" });
    const links = within(index).getAllByRole("link");
    expect(links).toHaveLength(14);
    expect(links[0]?.getAttribute("href")).toBe("#plan-day-0");
    expect(links[0]?.getAttribute("data-today")).toBe("true");
    expect(links[0]?.textContent).toContain("Today");
    expect(links[1]?.textContent).toContain("Rest day");
    expect(links[2]?.textContent).toContain("Legs");
    expect(links[3]?.getAttribute("data-today")).toBeNull();
  });

  it("goes to a day from the index and puts focus on its heading", async () => {
    const user = userEvent.setup();
    renderEditor(cycle("draft", "2026-12-14"));

    await user.click(screen.getByTestId("day-index-5"));

    const heading = document.getElementById("plan-day-5");
    expect(heading?.textContent).toContain("Day 6");
    expect(document.activeElement).toBe(heading);
  });

  it("jumps to a day from the sheet a phone opens", async () => {
    const user = userEvent.setup();
    renderEditor(cycle("draft", "2026-12-14"));

    await user.click(screen.getByTestId("day-jump-open"));
    const picker = await screen.findByTestId("day-picker");
    expect(within(picker).getAllByRole("button").length).toBeGreaterThanOrEqual(14);
    expect(screen.getByTestId("day-pick-2").textContent).toContain("Legs");

    await user.click(screen.getByTestId("day-pick-9"));

    expect(screen.queryByTestId("day-picker")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(document.getElementById("plan-day-9")),
    );
  });

  it("follows a day's name as it is typed", async () => {
    const user = userEvent.setup();
    renderEditor(cycle("draft", "2026-12-14"));

    await user.type(screen.getByTestId("day-name-4"), "Upper A");

    expect(screen.getByTestId("day-index-4").textContent).toContain("Upper A");
  });

  it("is on the record of a running plan too", async () => {
    const user = userEvent.setup();
    renderEditor(cycle("active", "2026-12-14"));

    expect(screen.getByTestId("plan-record")).toBeDefined();
    expect(screen.getByRole("navigation", { name: "Days of this plan" })).toBeDefined();
    await user.click(screen.getByTestId("day-index-12"));
    expect(document.activeElement).toBe(document.getElementById("plan-day-12"));
  });
});
