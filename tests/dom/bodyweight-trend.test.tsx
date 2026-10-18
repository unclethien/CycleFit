/*
 * A zone west of Greenwich, restored afterwards, because the whole point of the
 * date assertions below is that a weigh-in is a calendar day: under UTC a
 * mis-parsed date lands on the same day it was written and the bug this suite
 * exists to catch would not show.
 */
const ORIGINAL_TZ = process.env.TZ;
process.env.TZ = "America/Chicago";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BodyweightTrend } from "@/features/stats/bodyweight-trend";
import { openSheet } from "@/features/ui/sheet-store";
import type { EntryUnit } from "@/lib/workouts/load-units";

/**
 * The body weight card — the readout, the line, the rows and the weigh-in.
 *
 * The card writes nothing itself, so what is pinned here is the seam: that the
 * kilograms the route sends are read in the profile's own unit, that a plain
 * calendar date is plotted and printed as that date rather than as an instant,
 * that the three lengths of series each get their own reading, and that the
 * refresh waits for the queue to go quiet instead of firing on the tap.
 */

vi.mock("@/features/ui/sheet-store", () => ({
  openSheet: vi.fn(),
}));

/** The copy of the snapshot this phone holds, which names the profile's zone. */
const cached = vi.hoisted(() => ({
  snapshot: null as { preferences: { timezone?: string } } | null,
}));

vi.mock("@/features/workouts/use-workout-snapshot", () => ({
  useCachedSnapshot: () => cached.snapshot,
}));

const sync = vi.hoisted(() => {
  const listeners = new Set<(state: { pendingCount: number }) => void>();
  let pendingCount = 0;

  return {
    db: null,
    queueOwnerId: "stats-owner",
    state: {
      status: "saved",
      pendingCount: 0,
      reauthRequired: false,
      reachable: true,
      initialized: true,
    },
    engine: {
      subscribe(listener: (state: { pendingCount: number }) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getState: () => ({ pendingCount }),
    },
    /** What the engine reports before anyone subscribes. */
    seed(count: number) {
      pendingCount = count;
    },
    /** One engine notification, as a drain or a queue change produces. */
    notify(count: number) {
      pendingCount = count;
      for (const listener of listeners) listener({ pendingCount: count });
    },
    reset() {
      pendingCount = 0;
      listeners.clear();
    },
  };
});

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

type Entry = { measuredOn: string; weightKg: number };

const body = (entries: Entry[]) => ({
  entries,
  latest: entries.at(-1) ?? null,
});

/** Answers `/api/stats/bodyweight` and records every read of it. */
function stubSeries(payload: unknown, { ok = true } = {}) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      asked.push(input);
      return Promise.resolve({
        ok,
        status: ok ? 200 : 500,
        json: () =>
          Promise.resolve(
            ok ? payload : { error: { message: "Could not read the series." } },
          ),
      });
    }),
  );
  return asked;
}

function renderTrend(unit: EntryUnit = "kg") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <BodyweightTrend unit={unit} />
    </QueryClientProvider>,
  );
}

const text = (testId: string): string => screen.getByTestId(testId).textContent ?? "";

beforeEach(() => {
  sync.reset();
  cached.snapshot = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(openSheet).mockClear();
});

afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe("<BodyweightTrend />", () => {
  it("reads the latest weight, the change since the oldest and the recent rows", async () => {
    stubSeries(
      body([
        { measuredOn: "2026-09-01", weightKg: 83 },
        { measuredOn: "2026-09-08", weightKg: 81.2 },
      ]),
    );
    renderTrend();

    expect(await screen.findByTestId("bodyweight-current")).toBeTruthy();
    expect(text("bodyweight-current")).toBe("81.2 kg");
    expect(text("bodyweight-since")).toContain("−1.8 kg since");
    expect(screen.getByTestId("bodyweight-chart")).toBeTruthy();
    expect(text("bodyweight-entry-2026-09-08")).toContain("81.2 kg");
    expect(text("bodyweight-entry-2026-09-01")).toContain("83 kg");
    expect(screen.queryByTestId("bodyweight-single")).toBeNull();
  });

  it("plots and prints a weigh-in on the day it was measured, not the day before", async () => {
    stubSeries(
      body([
        { measuredOn: "2026-09-01", weightKg: 83 },
        { measuredOn: "2026-09-08", weightKg: 81.2 },
      ]),
    );
    renderTrend();

    const chart = await screen.findByTestId("bodyweight-chart");
    // The first tick is the first reading's own date. Parsed as an instant it
    // would read 31 Aug for every reader west of Greenwich.
    expect(chart.textContent).toContain("1 Sep");
    expect(chart.textContent).not.toContain("31 Aug");
    // The rows and the readout print the plain date through the app's own
    // formatter, which reads it as the day it is rather than as an instant.
    expect(text("bodyweight-entry-2026-09-01")).toContain("Sep 1");
    expect(text("bodyweight-entry-2026-09-01")).not.toContain("Aug 31");
    expect(text("bodyweight-since")).toContain("since Tue, Sep 1");
  });

  it("draws a lone reading and says the line joins it at the second", async () => {
    stubSeries(body([{ measuredOn: "2026-09-08", weightKg: 81.2 }]));
    renderTrend();

    expect(await screen.findByTestId("bodyweight-single")).toBeTruthy();
    // The line starts at the first reading rather than waiting for a second.
    expect(screen.getByTestId("bodyweight-chart")).toBeTruthy();
    expect(text("bodyweight-current")).toBe("81.2 kg");
    expect(text("bodyweight-since")).not.toContain("since");
    expect(screen.getByTestId("bodyweight-entry-2026-09-08")).toBeTruthy();
  });

  it("offers the weigh-in with nothing recorded yet", async () => {
    stubSeries(body([]));
    renderTrend();

    expect(await screen.findByTestId("bodyweight-empty")).toBeTruthy();
    expect(screen.queryByTestId("bodyweight-chart")).toBeNull();
    expect(screen.queryByTestId("bodyweight-current")).toBeNull();
    expect((screen.getByTestId("bodyweight-log") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("degrades to one line when the read fails", async () => {
    stubSeries(null, { ok: false });
    renderTrend();

    expect(await screen.findByTestId("bodyweight-trend-error")).toBeTruthy();
    expect(screen.queryByTestId("bodyweight-current")).toBeNull();
    expect(screen.getByTestId("bodyweight-log")).toBeTruthy();
  });

  it("opens the weigh-in sheet from the last known weight", async () => {
    stubSeries(body([{ measuredOn: "2026-09-08", weightKg: 81.2 }]));
    renderTrend();

    await screen.findByTestId("bodyweight-current");
    await userEvent.click(screen.getByTestId("bodyweight-log"));

    expect(vi.mocked(openSheet)).toHaveBeenCalledTimes(1);
    const [renderSheet, options] = vi.mocked(openSheet).mock.calls[0]!;
    expect(options?.kind).toBe("center");

    render(<>{renderSheet(() => undefined)}</>);
    expect(text("bodyweight-value")).toBe("81.2 kg");
    // The logger's own words would be untrue here: nothing on Stats is waiting
    // on the number, and there is no set to keep the old weight for.
    expect(text("bodyweight-sheet")).toContain("Record what you weigh today.");
    expect(text("bodyweight-skip")).toBe("Cancel");
  });

  it("dates the weigh-in in the profile's zone, not the phone's", async () => {
    // 09:00 in Chicago on the 8th, already the 9th in Auckland.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-08T14:00:00Z") });
    try {
      cached.snapshot = { preferences: { timezone: "Pacific/Auckland" } };
      stubSeries(body([{ measuredOn: "2026-09-01", weightKg: 81.2 }]));
      renderTrend();

      await screen.findByTestId("bodyweight-current");
      await userEvent.click(screen.getByTestId("bodyweight-log"));

      const [renderSheet] = vi.mocked(openSheet).mock.calls[0]!;
      const sheet = renderSheet(() => undefined) as { props: { date: string } };
      expect(sheet.props.date).toBe("2026-09-09");
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the phone's date when no zone is known", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-08T14:00:00Z") });
    try {
      stubSeries(body([{ measuredOn: "2026-09-01", weightKg: 81.2 }]));
      renderTrend();

      await screen.findByTestId("bodyweight-current");
      await userEvent.click(screen.getByTestId("bodyweight-log"));

      const [renderSheet] = vi.mocked(openSheet).mock.calls[0]!;
      const sheet = renderSheet(() => undefined) as { props: { date: string } };
      expect(sheet.props.date).toBe("2026-09-08");
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-reads the series when the queue drains, and not before", async () => {
    const asked = stubSeries(body([{ measuredOn: "2026-09-08", weightKg: 81.2 }]));
    renderTrend();

    await screen.findByTestId("bodyweight-current");
    expect(asked).toHaveLength(1);

    // A weigh-in was queued. The applier has not written the row yet.
    await act(async () => {
      sync.notify(1);
    });
    expect(asked).toHaveLength(1);

    await act(async () => {
      sync.notify(0);
    });
    await waitFor(() => {
      expect(asked).toHaveLength(2);
    });

    // The engine notifies on reconnect, focus and route mount too; a second
    // quiet notification is not a second weigh-in.
    await act(async () => {
      sync.notify(0);
    });
    await waitFor(() => {
      expect(asked).toHaveLength(2);
    });
  });

  it("re-reads when a row leaves a queue that still holds a parked failure", async () => {
    // One operation failed earlier and waits for the user to retry it. The
    // count never reaches zero while it sits there, but the weigh-in queued
    // behind it is applied on its own.
    sync.seed(1);
    const asked = stubSeries(body([{ measuredOn: "2026-09-08", weightKg: 81.2 }]));
    renderTrend();

    await screen.findByTestId("bodyweight-current");
    await act(async () => {
      sync.notify(2);
    });
    expect(asked).toHaveLength(1);

    await act(async () => {
      sync.notify(1);
    });
    await waitFor(() => {
      expect(asked).toHaveLength(2);
    });
  });

  it("re-reads a weigh-in queued before this card was mounted", async () => {
    sync.seed(1);
    const asked = stubSeries(body([{ measuredOn: "2026-09-08", weightKg: 81.2 }]));
    renderTrend();

    await screen.findByTestId("bodyweight-current");
    await act(async () => {
      sync.notify(0);
    });

    await waitFor(() => {
      expect(asked).toHaveLength(2);
    });
  });

  it("reads kilograms as pounds for an imperial profile", async () => {
    stubSeries(body([{ measuredOn: "2026-09-08", weightKg: 80 }]));
    renderTrend("lb");

    expect(await screen.findByTestId("bodyweight-current")).toBeTruthy();
    expect(text("bodyweight-current")).toBe("176.4 lb");
    expect(text("bodyweight-entry-2026-09-08")).toContain("176.4 lb");
  });
});
