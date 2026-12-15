import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InboxScreen } from "@/features/inspiration/inbox-screen";
import type { InspirationListItem } from "@/lib/inspiration/contract";

/**
 * Day grouping and row link structure.
 *
 * The inbox groups runs by the day they were saved, showing Today, Yesterday, or
 * the date. Each run's link must have aria-describedby pointing at the status and
 * step line so a reader knows what the entry is waiting on.
 */

const entry = (overrides: Partial<InspirationListItem> = {}): InspirationListItem => ({
  id: `id-${Math.random()}`,
  status: "needs_review",
  title: "Test exercise",
  sourceUrl: null,
  resolver: "upload",
  needsUpload: false,
  failureReason: null,
  createdAt: "2026-09-08T12:00:00.000Z",
  media: {
    kind: "image",
    url: "/media/test.png",
    durationSeconds: null,
    width: 1,
    height: 1,
  },
  candidates: { total: 1, pendingReview: 1 },
  ...overrides,
});

function renderInbox(items: InspirationListItem[]): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <InboxScreen initialItems={items} aiEnabled={false} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  // Set to a known time: 2026-09-08 at 20:00 UTC
  vi.setSystemTime(new Date("2026-09-08T20:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("inbox day grouping", () => {
  it("groups entries by Today when they were saved today", () => {
    renderInbox([
      entry({
        id: "today-1",
        title: "Bulgarian split squat",
        createdAt: "2026-09-08T12:00:00Z",
      }),
      entry({
        id: "today-2",
        title: "Leg press",
        createdAt: "2026-09-08T18:00:00Z",
      }),
    ]);

    // Find the section with "Today" heading
    const todayHeading = screen.getByText("Today");
    const todaySection = todayHeading.closest("section");
    expect(todaySection).toBeTruthy();
    expect(within(todaySection!).getByTestId("inspiration-item-today-1")).toBeTruthy();
    expect(within(todaySection!).getByTestId("inspiration-item-today-2")).toBeTruthy();
  });

  it("groups entries by Yesterday when they were saved yesterday", () => {
    renderInbox([
      entry({
        id: "yesterday",
        title: "Bench press",
        createdAt: "2026-09-07T15:00:00Z",
      }),
    ]);

    const yesterdayHeading = screen.getByText("Yesterday");
    const yesterdaySection = yesterdayHeading.closest("section");
    expect(yesterdaySection).toBeTruthy();
    expect(
      within(yesterdaySection!).getByTestId("inspiration-item-yesterday"),
    ).toBeTruthy();
  });

  it("groups entries by date when older than yesterday", () => {
    renderInbox([
      entry({
        id: "older",
        title: "Squat",
        createdAt: "2026-09-01T10:00:00Z",
      }),
    ]);

    // Should show something like "Sun, Sep 1" or "Mon, Sep 1"
    const headings = screen.getAllByRole("heading", { level: 3 });
    const dateHeading = headings.find(
      (h) => h.textContent?.includes("Sep") && h.textContent?.includes("1"),
    );
    expect(dateHeading).toBeTruthy();
  });

  it("keeps entries in their own day group even if the order changes", () => {
    // Entries from different days, oldest first
    renderInbox([
      entry({
        id: "oldest",
        title: "First",
        createdAt: "2026-09-06T12:00:00Z",
      }),
      entry({
        id: "middle",
        title: "Second",
        createdAt: "2026-09-07T15:00:00Z",
      }),
      entry({
        id: "today-1",
        title: "Third",
        createdAt: "2026-09-08T12:00:00Z",
      }),
      entry({
        id: "today-2",
        title: "Fourth",
        createdAt: "2026-09-08T18:00:00Z",
      }),
    ]);

    // Check that Today heading exists and has both today's entries
    const todayHeading = screen.getByText("Today");
    const todaySection = todayHeading.closest("section");
    expect(todaySection).toBeTruthy();
    expect(within(todaySection!).getByTestId("inspiration-item-today-1")).toBeTruthy();
    expect(within(todaySection!).getByTestId("inspiration-item-today-2")).toBeTruthy();

    // Check that Yesterday heading exists and has yesterday's entry
    const yesterdayHeading = screen.getByText("Yesterday");
    const yesterdaySection = yesterdayHeading.closest("section");
    expect(yesterdaySection).toBeTruthy();
    expect(
      within(yesterdaySection!).getByTestId("inspiration-item-middle"),
    ).toBeTruthy();
  });
});

describe("row link accessibility", () => {
  it("links have aria-label with Open and the title", () => {
    renderInbox([entry({ id: "entry-1", title: "Bulgarian split squat" })]);

    const link = screen.getByLabelText(/Open Bulgarian split squat/);
    expect(link).toBeTruthy();
    expect(link.getAttribute("href")).toContain("/inspiration/entry-1");
  });

  it("links have aria-describedby pointing to status and step labels", () => {
    const entryId = "test-entry-id";
    renderInbox([entry({ id: entryId, title: "Leg press", status: "needs_review" })]);

    const link = screen.getByLabelText(/Open Leg press/);
    const describedBy = link?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(describedBy).toMatch(/\s+/); // Has at least two IDs separated by space

    const [statusId, stepId] = describedBy!.split(/\s+/);

    // The status element exists and has the status text
    const statusElement = document.getElementById(statusId!);
    expect(statusElement).toBeTruthy();
    expect(statusElement?.textContent).toBe("Needs your review");

    // The step element exists and has the candidate info
    const stepElement = document.getElementById(stepId!);
    expect(stepElement).toBeTruthy();
    expect(stepElement?.textContent).toContain("to review");
  });

  it("status and step IDs are unique per entry", () => {
    renderInbox([
      entry({ id: "entry-1", title: "First exercise" }),
      entry({ id: "entry-2", title: "Second exercise" }),
    ]);

    const link1 = screen.getByLabelText(/Open First exercise/);
    const link2 = screen.getByLabelText(/Open Second exercise/);

    const desc1 = link1?.getAttribute("aria-describedby");
    const desc2 = link2?.getAttribute("aria-describedby");

    // Each link should have different aria-describedby values
    expect(desc1).not.toBe(desc2);
  });

  it("describes pending entries with run state and candidate count", () => {
    renderInbox([
      entry({
        id: "pending-entry",
        title: "Pending exercise",
        status: "pending",
        needsUpload: false,
        candidates: { total: 0, pendingReview: 0 },
      }),
    ]);

    const link = screen.getByLabelText(/Open Pending exercise/);
    const describedBy = link?.getAttribute("aria-describedby");
    const [statusId, stepId] = describedBy!.split(/\s+/);

    const statusElement = document.getElementById(statusId!);
    const stepElement = document.getElementById(stepId!);

    expect(statusElement?.textContent).toBe("Waiting");
    expect(stepElement?.textContent).toBe("No exercises found yet");
  });
});
