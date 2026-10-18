import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { HistorySegment } from "@/features/stats/history-segment";
import { newOperationId } from "@/lib/offline/uuid";
import type { SessionSummary } from "@/server/repositories/session-history";

/**
 * The history list reaching past its first page.
 *
 * The server renders the newest workouts; "Load more" asks the history route
 * for the rest, one page at a time, by the cursor the previous page returned.
 * What is pinned is that every page lands in order under the last, that the
 * button is there exactly while the server says more exists, and that a failed
 * page leaves what is already shown alone and can be asked for again.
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

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let userId: string;

function summary(day: number): SessionSummary {
  return {
    id: newOperationId(),
    status: "completed",
    startedAt: new Date(Date.UTC(2026, 7, day, 17)),
    completedAt: new Date(Date.UTC(2026, 7, day, 18)),
    timezone: "America/Chicago",
    energy: 3,
    soreness: 2,
    dayName: `Day ${String(day)}`,
    exerciseCount: 3,
    completedSetCount: 7,
    painFlagCount: 0,
    imported: false,
  };
}

/** The route's JSON: instants are text on the wire. */
function wire(session: SessionSummary): unknown {
  return {
    ...session,
    startedAt: session.startedAt.toISOString(),
    completedAt: session.completedAt?.toISOString() ?? null,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderHistory(sessions: SessionSummary[], nextCursor: string | null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <SyncEngineProvider userId={userId}>
        <HistorySegment sessions={sessions} nextCursor={nextCursor} />
      </SyncEngineProvider>
    </QueryClientProvider>,
  );
}

function rowIds(): string[] {
  return screen
    .getAllByTestId(/^history-session-/)
    .map(
      (row) => row.getAttribute("data-testid")?.replace("history-session-", "") ?? "",
    );
}

const fetchMock = vi.fn<(input: string) => Promise<Response>>();

beforeEach(() => {
  userId = newOperationId();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("history load more", () => {
  it("offers no button when the first page is all of the history", async () => {
    renderHistory([summary(1)], null);

    await waitFor(() => expect(screen.getByTestId("history-list")).toBeDefined());
    expect(screen.queryByTestId("history-more")).toBeNull();
  });

  it("appends each page under the last, in order, until the server runs out", async () => {
    const first = [summary(20), summary(19)];
    const second = [summary(18), summary(17)];
    const third = [summary(16)];

    fetchMock.mockImplementation((input) => {
      if (input.endsWith("cursor=one")) {
        return Promise.resolve(
          jsonResponse({ sessions: second.map(wire), nextCursor: "two" }),
        );
      }
      if (input.endsWith("cursor=two")) {
        return Promise.resolve(
          jsonResponse({ sessions: third.map(wire), nextCursor: null }),
        );
      }
      return Promise.reject(new Error(`unexpected request ${input}`));
    });

    renderHistory(first, "one");
    const user = userEvent.setup();

    await user.click(screen.getByTestId("history-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(4));

    await user.click(screen.getByTestId("history-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(5));

    expect(rowIds()).toEqual([...first, ...second, ...third].map((row) => row.id));
    // The server said there is nothing after the third page.
    expect(screen.queryByTestId("history-more")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/stats/history?cursor=one");
  });

  it("revives the instants so a loaded row reads like a server-rendered one", async () => {
    const first = [summary(20)];
    const later = summary(10);

    fetchMock.mockResolvedValue(
      jsonResponse({ sessions: [wire(later)], nextCursor: null }),
    );

    renderHistory(first, "one");
    await userEvent.setup().click(screen.getByTestId("history-more"));

    const row = await screen.findByTestId(`history-session-${later.id}`);
    // A date format of a string would throw; a row that renders at all has
    // had its instant turned back into a Date.
    expect(row.textContent).toContain("Day 10");
    expect(row.textContent).toMatch(/Aug/);
  });

  it("keeps what is shown and offers the same page again when a page fails", async () => {
    const first = [summary(20)];
    const later = summary(10);

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: { message: "down" } }, 500))
      .mockResolvedValueOnce(
        jsonResponse({ sessions: [wire(later)], nextCursor: null }),
      );

    renderHistory(first, "one");
    const user = userEvent.setup();

    await user.click(screen.getByTestId("history-more"));
    await screen.findByTestId("history-more-error");
    expect(rowIds()).toEqual([first[0]?.id]);

    await user.click(screen.getByTestId("history-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    expect(screen.queryByTestId("history-more-error")).toBeNull();
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/stats/history?cursor=one");
  });

  it("says to reload when the server no longer accepts the cursor", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: "bad_request", message: "no" } }, 400),
    );

    renderHistory([summary(20)], "stale");
    await userEvent.setup().click(screen.getByTestId("history-more"));

    const error = await screen.findByTestId("history-more-error");
    expect(error.textContent).toMatch(/reload/i);
  });

  it("drops the appended pages when the server hands down a fresh first page", async () => {
    const first = [summary(20)];
    const later = summary(10);
    fetchMock.mockResolvedValue(
      jsonResponse({ sessions: [wire(later)], nextCursor: null }),
    );

    const view = renderHistory(first, "one");
    await userEvent.setup().click(screen.getByTestId("history-more"));
    await waitFor(() => expect(rowIds()).toHaveLength(2));

    const refreshed = [summary(21), first[0] as SessionSummary];
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <SyncEngineProvider userId={userId}>
          <HistorySegment sessions={refreshed} nextCursor="again" />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(rowIds()).toEqual(refreshed.map((row) => row.id)));
    expect(screen.getByTestId("history-more")).toBeDefined();
  });
});
