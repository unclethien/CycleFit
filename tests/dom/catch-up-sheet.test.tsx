import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CatchUpControl, type MissedChoice } from "@/features/cycles/catch-up-sheet";
import { createOfflineDb } from "@/lib/offline/db";
import { formatMoveDate } from "@/features/cycles/move-date";
import { Sheets } from "@/features/ui/sheets";
import { resetUi } from "@/features/ui/sheet-store";

/**
 * Bringing a skipped workout to today from the plan screen or the Today card.
 *
 * What is worth pinning: the preview is asked for once as soon as the device
 * may ask, every day that moves is on screen before the confirm, a workout
 * that will not happen this cycle is said plainly, the request records exactly
 * the arrangement the preview returned beside the skipped date, a day the
 * lifter does not usually train needs consent and says why Confirm waits, and
 * the queue and the server's refusals are shown rather than swallowed.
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
const DAY = (n: number) => `01936b3c-0000-7000-8000-0000000000d${String(n)}`;
const TODAY = "2026-10-14";
const MISSED = "2026-10-13";
const NEXT = "2026-10-15";

const said = (date: string) => formatMoveDate(date, TODAY);

const ASSIGNMENTS = [
  { date: MISSED, from: NEXT },
  { date: TODAY, from: MISSED },
  { date: NEXT, from: TODAY },
];

function move(
  id: number,
  name: string | null,
  from: string,
  to: string,
  isRest = false,
) {
  return {
    workoutDayId: DAY(id),
    name,
    isRest,
    fromOffset: 0,
    toOffset: 1,
    fromDate: from,
    toDate: to,
    landsInPast: false,
  };
}

function preview({
  dropped = null as { workoutDayId: string; name: string | null } | null,
  unavailableDates = [] as string[],
} = {}) {
  return {
    cycleId: CYCLE_ID,
    expectedRevision: 3,
    contextHash: HASH,
    today: TODAY,
    previewOnly: true,
    kind: "reschedule",
    moves: [
      move(1, "Pull", MISSED, TODAY),
      move(2, "Legs", TODAY, NEXT),
      move(3, null, NEXT, MISSED, true),
    ],
    unavailableDates,
    requiresAvailabilityConfirmation: unavailableDates.length > 0,
    catchUp: { missedDate: MISSED, assignments: ASSIGNMENTS, dropped },
  };
}

let sent: { url: string; body: Record<string, unknown> }[] = [];
let responses: Record<string, () => Response | Promise<Response>>;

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
          kind: "reschedule",
          status: "pending",
        },
      }),
    "/apply": () =>
      json({
        replayed: false,
        result: {
          kind: "reschedule",
          cycleId: CYCLE_ID,
          appliedAt: "2026-10-14T15:00:00.000Z",
          revision: 4,
          today: TODAY,
          moves: [],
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
      const path = url.replace(`/api/cycles/${CYCLE_ID}/changes`, "");
      return Promise.resolve(responses[path]!());
    }),
  );
}

function renderControl(
  missed: MissedChoice[] = [{ date: MISSED, name: "Pull" }],
  onDone?: () => void,
  todayIsRest?: boolean,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  render(
    <QueryClientProvider client={queryClient}>
      <CatchUpControl
        cycleId={CYCLE_ID}
        revision={3}
        missed={missed}
        {...(todayIsRest === undefined ? {} : { todayIsRest })}
        {...(onDone ? { onDone } : {})}
      />
      <Sheets />
    </QueryClientProvider>,
  );
  return { invalidate };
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
  stubNetwork();
});

afterEach(() => {
  resetUi();
});

describe("CatchUpControl", () => {
  it("asks for the preview once and shows every day that moves", async () => {
    renderControl();

    const moves = await screen.findByTestId("catch-up-moves");
    expect(moves.textContent).toContain(`Pull: ${said(MISSED)} → ${said(TODAY)}`);
    expect(moves.textContent).toContain(`Legs: ${said(TODAY)} → ${said(NEXT)}`);
    expect(moves.textContent).toContain(`Rest day: ${said(NEXT)} → ${said(MISSED)}`);
    expect(screen.queryByTestId("catch-up-dropped")).toBeNull();
    // The one automatic preview, for the skipped date and nothing else.
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`/api/cycles/${CYCLE_ID}/changes/preview`);
    expect(sent[0]!.body).toEqual({
      kind: "reschedule",
      expectedRevision: 3,
      catchUpFrom: MISSED,
    });
  });

  it("records the arrangement the preview returned, then approves that same request", async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    const { invalidate } = renderControl(undefined, done);

    await screen.findByTestId("catch-up-review");
    await user.click(screen.getByTestId("catch-up-confirm"));
    await screen.findByTestId("catch-up-done");

    const [, recorded, applied] = sent;
    expect(recorded!.body).toMatchObject({
      schemaVersion: 1,
      cycleId: CYCLE_ID,
      kind: "reschedule",
      expectedRevision: 3,
      contextHash: HASH,
      assignments: ASSIGNMENTS,
      catchUpFrom: MISSED,
    });
    expect(applied!.body).toMatchObject({
      requestId: recorded!.body.requestId,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
    expect(screen.getByTestId("catch-up-done").textContent).toContain(
      "Pull is on today",
    );
    expect(router.refresh).toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalled();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("does not close its sheet over a device that could not download the new plan", async () => {
    const user = userEvent.setup();
    const done = vi.fn();
    // A real device database, and a snapshot endpoint that answers nothing usable.
    sync.db = createOfflineDb("catch-up-sheet-unconfirmed");
    renderControl(undefined, done);

    await screen.findByTestId("catch-up-review");
    await user.click(screen.getByTestId("catch-up-confirm"));

    // The notice that the old days may still show is on screen, not closed over.
    expect(await screen.findByTestId("catch-up-offline-stale")).toBeDefined();
    expect(screen.getByTestId("catch-up-done")).toBeDefined();
    expect(done).not.toHaveBeenCalled();
  });

  it("puts the picker and the preview away once applied, so a spent date cannot be asked for again", async () => {
    const user = userEvent.setup();
    // The Plan menu path: nothing closes this for it.
    renderControl();

    await screen.findByTestId("catch-up-review");
    await user.click(screen.getByTestId("catch-up-confirm"));
    await screen.findByTestId("catch-up-done");

    expect(screen.queryByTestId("catch-up-picker")).toBeNull();
    expect(screen.queryByTestId("catch-up-review")).toBeNull();
    expect(screen.queryByTestId("catch-up-preview")).toBeNull();
  });

  it("explains a slide, a trade, or only that the preview shows the moves", async () => {
    renderControl(undefined, undefined, false);
    expect((await screen.findByTestId("catch-up-explainer")).textContent).toContain(
      "each move one day later",
    );
  });

  it("explains a rest day's trade when today is one", async () => {
    renderControl(undefined, undefined, true);
    const explainer = (await screen.findByTestId("catch-up-explainer")).textContent;
    expect(explainer).toContain("rest day takes the skipped day");
    expect(explainer).not.toContain("one day later");
  });

  it("promises no particular shape when the caller does not know today", async () => {
    renderControl();
    const explainer = (await screen.findByTestId("catch-up-explainer")).textContent;
    expect(explainer).toContain("preview shows every day that moves");
  });

  it("says plainly when a workout will not happen this cycle", async () => {
    stubNetwork({
      "/preview": () =>
        json({
          preview: preview({ dropped: { workoutDayId: DAY(4), name: "Arms" } }),
        }),
    });
    renderControl();

    const warning = await screen.findByTestId("catch-up-dropped");
    expect(warning.textContent).toContain("no rest day left");
    expect(warning.textContent).toContain(`to take ${said(MISSED)}`);
    expect(warning.textContent).toContain("Arms moves back to it");
    expect(warning.textContent).toContain("will not happen this cycle");
  });

  it("names the unusual day and waits for consent, saying why", async () => {
    stubNetwork({
      "/preview": () => json({ preview: preview({ unavailableDates: [NEXT] }) }),
    });
    const user = userEvent.setup();
    renderControl();

    await screen.findByTestId("catch-up-review");
    const confirm = screen.getByTestId("catch-up-confirm") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByTestId("catch-up-confirm-hint").textContent).toContain(
      "Tick the box",
    );

    await user.click(screen.getByTestId("catch-up-acknowledge"));
    expect(confirm.disabled).toBe(false);
    expect(screen.queryByTestId("catch-up-confirm-hint")).toBeNull();

    await user.click(confirm);
    await screen.findByTestId("catch-up-done");
    expect(sent.at(-1)!.body).toMatchObject({
      acknowledgeAvailabilityException: true,
    });
  });

  it("stays closed while this device still has queued changes", async () => {
    sync.state = { ...sync.state, status: "pending", pendingCount: 2 };
    renderControl();

    expect((screen.getByTestId("catch-up-preview") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId("catch-up-gate").textContent).toContain(
      "Wait until this phone",
    );
    expect(sent).toHaveLength(0);
  });

  it("re-checks the queue before approving and stops when a set was logged", async () => {
    const user = userEvent.setup();
    renderControl();
    await screen.findByTestId("catch-up-review");

    sync.refreshed = { ...sync.state, status: "pending", pendingCount: 1 };
    await user.click(screen.getByTestId("catch-up-confirm"));

    expect((await screen.findByTestId("catch-up-error")).textContent).toContain(
      "Wait until this phone",
    );
    // Only the preview went out: nothing was recorded, nothing approved.
    expect(sent).toHaveLength(1);
  });

  it("shows the server's refusal and leaves the plan alone", async () => {
    stubNetwork({
      "/preview": () =>
        json(
          {
            error: {
              code: "catch_up_workout_open",
              message: "Finish or discard today's open workout first.",
            },
          },
          409,
        ),
    });
    renderControl();

    expect((await screen.findByTestId("catch-up-error")).textContent).toContain(
      "open workout",
    );
    expect(screen.queryByTestId("catch-up-review")).toBeNull();
    expect((screen.getByTestId("catch-up-preview") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("offers a choice between missed days and previews the one picked", async () => {
    const user = userEvent.setup();
    const older = "2026-10-12";
    renderControl([
      { date: MISSED, name: "Pull" },
      { date: older, name: "Push" },
    ]);
    await screen.findByTestId("catch-up-review");

    await user.click(screen.getByTestId("catch-up-day"));
    await user.click(await screen.findByTestId(`pick-catch-up-day-${older}`));
    // The earlier preview described another day, so it goes with the choice.
    expect(screen.queryByTestId("catch-up-review")).toBeNull();

    await user.click(screen.getByTestId("catch-up-preview"));
    await waitFor(() => {
      expect(sent.at(-1)!.body).toMatchObject({ catchUpFrom: older });
    });
  });
});
