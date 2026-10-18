import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SwapDaysControl,
  type SwapDayChoice,
} from "@/features/cycles/swap-days-control";
import { formatMoveDate } from "@/features/cycles/move-date";
import { Sheets } from "@/features/ui/sheets";
import { resetUi } from "@/features/ui/sheet-store";
import {
  createOfflineDb,
  offlineDatabaseName,
  readSnapshot,
  writeSnapshot,
  type OfflineDb,
} from "@/lib/offline/db";
import { refreshSnapshot } from "@/lib/offline/snapshot-refresh";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

/**
 * Swapping two exact dates from the plan screen.
 *
 * What is worth pinning: the request names the pair the preview returned rather
 * than the order they were tapped in, a started day is never offered but is
 * explained, both directions of the exchange are on screen before the confirm,
 * a workout sent into the past says so, changing the pair drops the preview and
 * the consent that went with it, and the queue is re-checked between reviewing
 * and approving.
 *
 * The offline copy is asserted on disk rather than through an invalidation
 * call. This screen is not Today, so the snapshot query is not mounted and an
 * invalidation reaches nothing — a test that watched the call would have passed
 * over a device that never downloaded the swapped plan at all.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

type QueueState = {
  initialized: boolean;
  status: string;
  pendingCount: number;
  reauthRequired: boolean;
  reachable: boolean;
};
const OWNER = "01936b3c-0000-7000-8000-0000000000f1";

const sync = vi.hoisted(() => ({
  db: null as unknown,
  queueOwnerId: "01936b3c-0000-7000-8000-0000000000f1" as string | null,
  state: {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  } as QueueState,
  /** What the pre-approval re-check returns; null means the same as `state`. */
  refreshed: null as QueueState | null,
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(async () => sync.refreshed ?? sync.state),
    triggerDrain: vi.fn(async () => {}),
    getState: () => sync.state,
  },
}));
vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000c1";
const HASH = "b".repeat(64);
const DAY = (n: number) => `01936b3c-0000-7000-8000-0000000000d${n}`;
const START = "2026-09-07";

function dateAt(offset: number): string {
  const date = new Date(`${START}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/** A plan date as the preview says it, from the preview's own today. */
function said(offset: number): string {
  return formatMoveDate(dateAt(offset), START);
}

/** Offsets 0, 1, 3, 7, 8 and 10 are workouts; the rest are rest days. */
const WORKOUTS = [0, 1, 3, 7, 8, 10];

function days(overrides: Partial<SwapDayChoice>[] = []): SwapDayChoice[] {
  return Array.from({ length: 14 }, (_, dayOffset) => ({
    date: dateAt(dayOffset),
    dayOffset,
    name: WORKOUTS.includes(dayOffset) ? `Workout ${String(dayOffset)}` : null,
    isRest: !WORKOUTS.includes(dayOffset),
    trained: false,
    inPast: false,
    ...(overrides[dayOffset] ?? {}),
  }));
}

function preview({
  unavailableDates = [] as string[],
  landsInPast = false,
  first = 1,
  second = 8,
} = {}) {
  return {
    cycleId: CYCLE_ID,
    expectedRevision: 3,
    contextHash: HASH,
    today: START,
    previewOnly: true,
    kind: "swap",
    dates: [dateAt(first), dateAt(second)],
    moves: [
      {
        workoutDayId: DAY(first),
        name: `Workout ${String(first)}`,
        isRest: false,
        fromOffset: first,
        toOffset: second,
        fromDate: dateAt(first),
        toDate: dateAt(second),
        landsInPast: false,
      },
      {
        workoutDayId: DAY(second),
        name: `Workout ${String(second)}`,
        isRest: false,
        fromOffset: second,
        toOffset: first,
        fromDate: dateAt(second),
        toDate: dateAt(first),
        landsInPast,
      },
    ],
    unavailableDates,
    requiresAvailabilityConfirmation: unavailableDates.length > 0,
  };
}

let sent: { url: string; body: Record<string, unknown> }[] = [];
let responses: Record<string, () => Response | Promise<Response>>;
let opened: OfflineDb[] = [];

/**
 * A download this test releases by hand, so a competitor can overtake it.
 *
 * The first call is held open; everything after it answers at once, which is
 * what lets the same stub serve the retry that follows.
 */
function heldSnapshot(name: string) {
  let release: () => void = () => {};
  let began: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  let calls = 0;

  return {
    started,
    respond: (): Response | Promise<Response> => {
      calls += 1;
      if (calls > 1) return json(snapshotNamed(name));
      began();
      return new Promise<Response>((resolve) => {
        release = () => resolve(json(snapshotNamed(name)));
      });
    },
    release: () => release(),
  };
}

/**
 * A second refresh for the same account, reserving the next turn.
 *
 * Resolves once the competitor holds the fence — its reservation is taken
 * before its request goes out, so a started fetch means the turn is already
 * its. `outcome` decides whether it then fails or simply never answers.
 */
async function overtakingRefresh(
  db: OfflineDb,
  outcome: "pending" | "failed",
): Promise<void> {
  let began: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });

  void refreshSnapshot({
    db,
    owner: OWNER,
    fetchSnapshot: () =>
      new Promise<unknown>((_resolve, reject) => {
        began();
        if (outcome === "failed") reject(new TypeError("Failed to fetch"));
      }),
  }).catch(() => undefined);

  await started;
  // Let the failure path record itself before the held response is released.
  await Promise.resolve();
}

/**
 * A snapshot whose plan name says which copy it is.
 *
 * The name is the whole assertion: "the rows on disk are the ones the server
 * sent after the swap" is only checkable if the two copies differ visibly.
 */
function snapshotNamed(name: string) {
  return workoutSnapshotSchema.parse({
    activeSession: null,
    todayPlan: {
      cycleId: CYCLE_ID,
      planRevision: 4,
      cycleStartsOn: START,
      date: dateAt(1),
      dayOffset: 1,
      workoutDayId: DAY(1),
      name,
      isRest: false,
      estimatedMinutes: 45,
      notes: null,
      groups: [],
      plannedExercises: [],
    },
    exerciseNames: [],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      timezone: "UTC",
    },
  });
}

/** This device's queue, named after the owner exactly as the app names it. */
function ownerDb(owner = OWNER): OfflineDb {
  const db = createOfflineDb(offlineDatabaseName(owner));
  opened.push(db);
  return db;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubNetwork(overrides: Partial<typeof responses> = {}) {
  responses = {
    "/preview": () => json({ preview: preview() }),
    "": () =>
      json({
        replayed: false,
        request: {
          requestId: sent.at(-1)!.body.requestId,
          kind: "swap",
          status: "pending",
        },
      }),
    // What Today would render after the swap, as the server would answer it.
    snapshot: () => json(snapshotNamed("Swapped plan")),
    "/apply": () =>
      json({
        replayed: false,
        result: {
          kind: "swap",
          cycleId: CYCLE_ID,
          appliedAt: "2026-09-07T15:00:00.000Z",
          revision: 4,
          today: START,
          dates: [dateAt(1), dateAt(8)],
          moves: [
            {
              workoutDayId: DAY(1),
              fromDate: dateAt(1),
              toDate: dateAt(8),
              landsInPast: false,
            },
            {
              workoutDayId: DAY(8),
              fromDate: dateAt(8),
              toDate: dateAt(1),
              landsInPast: false,
            },
          ],
          unavailableDates: [],
        },
      }),
    ...overrides,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      sent.push({ url, body });
      if (url.startsWith("/api/workouts/snapshot")) {
        return Promise.resolve(responses["snapshot"]!());
      }
      const path = url.replace(`/api/cycles/${CYCLE_ID}/changes`, "");
      return Promise.resolve(responses[path]!());
    }),
  );
}

function renderControl(choices = days()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  render(
    <QueryClientProvider client={queryClient}>
      <SwapDaysControl
        cycleId={CYCLE_ID}
        revision={3}
        startsOn={START}
        days={choices}
      />
      <Sheets />
    </QueryClientProvider>,
  );
  return { invalidate };
}

/** Picks a date through the row's option sheet, the way a tap would. */
async function pick(
  user: ReturnType<typeof userEvent.setup>,
  which: "first" | "second",
  offset: number,
) {
  await user.click(screen.getByTestId(`swap-${which}`));
  await user.click(await screen.findByTestId(`pick-swap-${which}-${dateAt(offset)}`));
}

beforeEach(() => {
  sent = [];
  router.refresh.mockClear();
  sync.state = {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  };
  sync.refreshed = null;
  sync.db = null;
  sync.queueOwnerId = OWNER;
  stubNetwork();
});

afterEach(async () => {
  resetUi();
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("SwapDaysControl", () => {
  it("will not preview until both dates are chosen", async () => {
    const user = userEvent.setup();
    renderControl();

    const button = screen.getByTestId("swap-days-preview") as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    await pick(user, "first", 1);
    expect(
      (screen.getByTestId("swap-days-preview") as HTMLButtonElement).disabled,
    ).toBe(true);

    await pick(user, "second", 8);
    expect(
      (screen.getByTestId("swap-days-preview") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("stays closed while this device still has queued changes", () => {
    sync.state = { ...sync.state, status: "pending", pendingCount: 2 };
    renderControl();

    expect(
      (screen.getByTestId("swap-days-preview") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByTestId("swap-days-gate").textContent).toContain(
      "Wait until this phone",
    );
  });

  it("previews both directions, records the intent, then approves that same request", async () => {
    const user = userEvent.setup();
    const { invalidate } = renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));

    // Both halves of the exchange, not just the one the user had in mind.
    const moves = await screen.findByTestId("swap-days-moves");
    expect(moves.textContent).toContain(`Workout 1: ${said(1)} → ${said(8)}`);
    expect(moves.textContent).toContain(`Workout 8: ${said(8)} → ${said(1)}`);

    await user.click(screen.getByTestId("swap-days-confirm"));
    await screen.findByTestId("swap-days-done");

    const [previewed, recorded, applied] = sent;
    expect(previewed!.body).toEqual({
      kind: "swap",
      expectedRevision: 3,
      requestedDates: [dateAt(1), dateAt(8)],
    });
    expect(recorded!.url).toBe(`/api/cycles/${CYCLE_ID}/changes`);
    expect(recorded!.body).toMatchObject({
      schemaVersion: 1,
      cycleId: CYCLE_ID,
      kind: "swap",
      expectedRevision: 3,
      contextHash: HASH,
      // The pair the server returned, in its calendar order.
      requestedDates: [dateAt(1), dateAt(8)],
    });
    expect(applied!.body).toEqual({
      requestId: recorded!.body.requestId,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
    expect(router.refresh).toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["cycles"] }),
    );
  });

  it("records the pair the server returned, not the order they were tapped", async () => {
    const user = userEvent.setup();
    renderControl();

    // Picked later-then-earlier; the server answers in calendar order.
    await pick(user, "first", 8);
    await pick(user, "second", 1);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-confirm"));
    await screen.findByTestId("swap-days-done");

    expect(sent[0]!.body.requestedDates).toEqual([dateAt(8), dateAt(1)]);
    expect(sent[1]!.body.requestedDates).toEqual([dateAt(1), dateAt(8)]);
  });

  it("says out loud when a workout is moved onto a date that has passed", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/preview": () => json({ preview: preview({ landsInPast: true }) }),
    });
    renderControl(days([]).map((day, offset) => ({ ...day, inPast: offset < 5 })));

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));

    const warning = await screen.findByTestId("swap-lands-in-past");
    expect(warning.textContent).toContain(said(1));
    expect(warning.textContent).toContain("already passed");
    // The consequence the user agreed to be told about, in the plan's words.
    expect(warning.textContent).toContain("a swap, not a shift");
  });

  it("never offers a started day, and says why it is missing", async () => {
    const user = userEvent.setup();
    const started = days();
    started[1] = { ...started[1]!, trained: true };
    renderControl(started);

    expect(screen.getByTestId("swap-days-started").textContent).toContain(
      "already been started",
    );

    await user.click(screen.getByTestId("swap-first"));
    expect(screen.queryByTestId(`pick-swap-first-${dateAt(1)}`)).toBeNull();
    expect(screen.getByTestId(`pick-swap-first-${dateAt(3)}`)).toBeTruthy();
  });

  it("reads a past workout nobody trained as missed and still movable, not as passed", async () => {
    const user = userEvent.setup();
    // Offsets 0 and 1 are workouts that went by; 2 is a rest day that went by.
    renderControl(days([]).map((day, offset) => ({ ...day, inPast: offset < 3 })));

    await user.click(screen.getByTestId("swap-first"));

    const missed = screen.getByTestId(`pick-swap-first-${dateAt(1)}`);
    expect(missed.textContent).toContain("Missed · can still move");
    expect(missed.textContent).not.toContain("Already passed");
    expect(screen.getByTestId(`pick-swap-first-${dateAt(2)}`).textContent).toContain(
      "Already passed",
    );
    // A day still ahead says nothing of the kind.
    expect(screen.getByTestId(`pick-swap-first-${dateAt(3)}`).textContent).not.toMatch(
      /Missed|Already passed/,
    );
  });

  it("says why Confirm is dimmed until the unusual-day box is ticked", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/preview": () => json({ preview: preview({ unavailableDates: [dateAt(8)] }) }),
    });
    renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));

    const hint = await screen.findByTestId("swap-days-confirm-hint");
    expect(hint.textContent).toContain("Tick the box");
    expect(
      (screen.getByTestId("swap-days-confirm") as HTMLButtonElement).disabled,
    ).toBe(true);

    await user.click(screen.getByRole("checkbox", { name: /usually do not/ }));
    expect(screen.queryByTestId("swap-days-confirm-hint")).toBeNull();
  });

  it("gives no reason beside Confirm when nothing needs ticking", async () => {
    const user = userEvent.setup();
    renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));

    await screen.findByTestId("swap-days-confirm");
    expect(screen.queryByTestId("swap-days-confirm-hint")).toBeNull();
  });

  it("does not offer the same date on both sides", async () => {
    const user = userEvent.setup();
    renderControl();

    await pick(user, "first", 3);
    await user.click(screen.getByTestId("swap-second"));

    expect(screen.queryByTestId(`pick-swap-second-${dateAt(3)}`)).toBeNull();
    expect(screen.getByTestId(`pick-swap-second-${dateAt(8)}`)).toBeTruthy();
  });

  it("will not approve an availability exception nobody acknowledged", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/preview": () => json({ preview: preview({ unavailableDates: [dateAt(8)] }) }),
    });
    renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));

    const confirm = await screen.findByTestId("swap-days-confirm");
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("checkbox", { name: /usually do not/ }));
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    await user.click(confirm);
    await screen.findByTestId("swap-days-done");

    expect(sent.at(-1)!.body.acknowledgeAvailabilityException).toBe(true);
  });

  it("drops the preview and its acknowledgement when the pair changes", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/preview": () => json({ preview: preview({ unavailableDates: [dateAt(8)] }) }),
    });
    renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByRole("checkbox", { name: /usually do not/ }));

    // A different pair is a different decision: the reviewed swap and the
    // consent that went with it are both gone.
    await pick(user, "second", 10);
    expect(screen.queryByTestId("swap-days-review")).toBeNull();
    expect(screen.getByTestId("swap-days-picker")).toBeTruthy();

    await user.click(screen.getByTestId("swap-days-preview"));
    expect(
      (await screen.findByRole("checkbox", { name: /usually do not/ })).getAttribute(
        "aria-checked",
      ),
    ).toBe("false");
  });

  it("cancelling changes nothing and records nothing", async () => {
    const user = userEvent.setup();
    renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-cancel"));

    expect(screen.queryByTestId("swap-days-review")).toBeNull();
    expect(sent.map((call) => call.url)).toEqual([
      `/api/cycles/${CYCLE_ID}/changes/preview`,
    ]);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("stops before recording when the queue filled up during the review", async () => {
    const user = userEvent.setup();
    renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await screen.findByTestId("swap-days-review");
    sync.refreshed = { ...sync.state, status: "pending", pendingCount: 1 };

    await user.click(screen.getByTestId("swap-days-confirm"));
    const error = await screen.findByTestId("swap-days-error");

    expect(error.textContent).toContain("Wait until this phone");
    expect(sent.map((call) => call.url)).toEqual([
      `/api/cycles/${CYCLE_ID}/changes/preview`,
    ]);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and leaves the plan alone", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/apply": () =>
        json(
          {
            error: {
              code: "conflict",
              message: "A workout has already started.",
              details: { reason: "started_workout" },
            },
          },
          409,
        ),
    });
    renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-confirm"));

    await waitFor(() =>
      expect(screen.getByTestId("swap-days-error").textContent).toContain(
        "A workout has already started.",
      ),
    );
    expect(screen.queryByTestId("swap-days-done")).toBeNull();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("refuses to report a swap when the server applied something else", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/apply": () =>
        json({
          replayed: false,
          result: {
            kind: "skip",
            cycleId: CYCLE_ID,
            appliedAt: "2026-09-07T15:00:00.000Z",
            revision: 4,
            today: START,
            moves: [],
            unavailableDates: [],
          },
        }),
    });
    renderControl();

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-confirm"));

    await waitFor(() =>
      expect(screen.getByTestId("swap-days-error").textContent).toContain(
        "a different change",
      ),
    );
    expect(screen.queryByTestId("swap-days-done")).toBeNull();
  });
});

/**
 * What the device holds after the swap, which is not what the screen shows.
 *
 * The Plan screen mounts no snapshot query — that lives on Today and Workout —
 * so nothing here is watching the offline copy. These read the rows straight
 * off disk, because "a refresh was requested" and "the swapped plan is on this
 * phone" are different claims and only the second one survives airplane mode.
 */
describe("SwapDaysControl and this device's offline copy", () => {
  it("downloads the swapped plan even though no screen is watching the snapshot", async () => {
    const user = userEvent.setup();
    const db = ownerDb();
    // A saved copy from before the swap: the exact state Astra's reproduction
    // needs, because an empty database would be refreshed by anything at all.
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;

    renderControl();
    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-confirm"));
    await screen.findByTestId("swap-days-done");

    // On disk, not in a query cache: this is what an offline cold start on
    // Today would render.
    await waitFor(async () =>
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Swapped plan"),
    );
    expect(sent.some((call) => call.url.startsWith("/api/workouts/snapshot"))).toBe(
      true,
    );
    expect(screen.queryByTestId("swap-days-offline-stale")).toBeNull();
  });

  it("keeps the swap applied when the download fails, and offers to retry it", async () => {
    const user = userEvent.setup();
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;
    let snapshotAttempts = 0;
    stubNetwork({
      snapshot: () => {
        snapshotAttempts += 1;
        // Fails once, then succeeds — a phone that lost signal between the
        // approval and the download.
        if (snapshotAttempts === 1) return json({ error: { message: "offline" } }, 503);
        return json(snapshotNamed("Swapped plan"));
      },
    });

    renderControl();
    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-confirm"));

    // Applied, and said so. A failed download must never read as a failed
    // swap: the change is committed on the server, and "try again" here would
    // mean swapping the same two days back.
    const done = await screen.findByTestId("swap-days-done");
    expect(done.textContent).toContain("Swapped");
    // Dates read the way the preview said them, never as raw ISO text.
    expect(done.textContent).toContain(`Swapped ${said(1)} and ${said(8)}.`);
    expect(done.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(screen.queryByTestId("swap-days-error")).toBeNull();

    const stale = await screen.findByTestId("swap-days-offline-stale");
    expect(stale.textContent).toContain("Your plan is swapped");
    // The previous copy survives a failed refresh rather than being cleared.
    expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan before the swap");

    await user.click(screen.getByTestId("swap-days-offline-retry"));
    await waitFor(async () =>
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Swapped plan"),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("swap-days-offline-stale")).toBeNull(),
    );
  });

  /*
   * A newer refresh holding the turn is not a downloaded plan.
   *
   * The fence hands the turn to the newest request and answers an overtaken one
   * with whatever is committed at that instant. That request may still be in
   * flight, may fail, and may have asked the server BEFORE this swap — so
   * "somebody newer has the turn" says nothing about whether the swapped days
   * are on this phone. Reading it as proof is how a device goes offline showing
   * the plan it had before.
   */
  it.each([
    ["is still in flight", "pending"],
    ["has already failed", "failed"],
  ] as const)(
    "still says the download is unconfirmed when the refresh that overtook it %s",
    async (_label, outcome) => {
      const user = userEvent.setup();
      const db = ownerDb();
      await writeSnapshot(db, snapshotNamed("Plan before the swap"));
      sync.db = db;
      const held = heldSnapshot("Swapped plan");
      stubNetwork({ snapshot: held.respond });

      renderControl();
      await pick(user, "first", 1);
      await pick(user, "second", 8);
      await user.click(screen.getByTestId("swap-days-preview"));
      await user.click(await screen.findByTestId("swap-days-confirm"));

      // The approval's own download is out and holds the turn.
      await screen.findByTestId("swap-days-done");
      await held.started;

      // A drain, another tab, or a focus refresh takes the next turn and then
      // either stalls or fails — either way it writes nothing.
      await overtakingRefresh(db, outcome);
      await act(async () => {
        held.release();
        await Promise.resolve();
      });

      // Applied, and said so — but not downloaded, and it says that too.
      expect(screen.getByTestId("swap-days-done").textContent).toContain("Swapped");
      expect(screen.queryByTestId("swap-days-error")).toBeNull();
      await screen.findByTestId("swap-days-offline-stale");
      // The proof: disk still holds the plan from before the swap.
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan before the swap");

      // And the retry is the way out, because nothing else is coming.
      await user.click(screen.getByTestId("swap-days-offline-retry"));
      await waitFor(async () =>
        expect((await readSnapshot(db))?.todayPlan?.name).toBe("Swapped plan"),
      );
      await waitFor(() =>
        expect(screen.queryByTestId("swap-days-offline-stale")).toBeNull(),
      );
    },
  );

  /*
   * The `owner_changed` branch, where a caller can really reach it.
   *
   * A faithful sign-in mid-download does NOT produce this: the request captured
   * its database and its owner together, so the two still agree when it lands
   * (that case is covered end to end in swap-owner-transition.test.tsx, through
   * the real provider). The fence is for a caller holding a pair that disagrees
   * — a database named for one account and a queue owner naming another — and
   * this is that caller.
   */
  it("writes nothing when the queue owner no longer matches this device's database", async () => {
    const user = userEvent.setup();
    const previous = ownerDb();
    await writeSnapshot(previous, snapshotNamed("Plan before the swap"));
    const NEXT_OWNER = "01936b3c-0000-7000-8000-0000000000f2";
    const next = ownerDb(NEXT_OWNER);

    // The disagreeing pair: this device's database still belongs to the
    // previous account, while the queue now says somebody else is signed in.
    sync.db = previous;
    sync.queueOwnerId = NEXT_OWNER;
    stubNetwork();

    renderControl();
    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-confirm"));
    await screen.findByTestId("swap-days-done");

    // Neither database is written. The rows describe a plan belonging to an
    // account that is no longer signed in, and the fence refuses to commit them
    // into a database that does not answer to the owner they were fetched for.
    await waitFor(async () =>
      expect((await readSnapshot(previous))?.todayPlan?.name).toBe(
        "Plan before the swap",
      ),
    );
    expect(await readSnapshot(next)).toBeNull();
    // And nobody is warned about a plan that is not theirs to download.
    expect(screen.queryByTestId("swap-days-offline-stale")).toBeNull();
    expect(screen.queryByTestId("swap-days-error")).toBeNull();
  });

  it("keeps the previous copy when the server answers with a shape this build cannot read", async () => {
    const user = userEvent.setup();
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;
    stubNetwork({ snapshot: () => json({ todayPlan: "not a plan" }) });

    renderControl();
    await pick(user, "first", 1);
    await pick(user, "second", 8);
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-confirm"));
    await screen.findByTestId("swap-days-done");

    const stale = await screen.findByTestId("swap-days-offline-stale");
    expect(stale.textContent).toContain("Your plan is swapped");
    expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan before the swap");
  });
});
