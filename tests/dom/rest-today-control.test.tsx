import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { formatMoveDate } from "@/features/cycles/move-date";
import { RestTodayControl } from "@/features/today/rest-today-control";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";

/**
 * "Take rest today" from the Today card. What is worth pinning: the control is
 * closed while anything is queued, the approval names exactly the request that
 * was recorded, an availability exception has to be acknowledged in so many
 * words, and a refusal leaves the plan — and the user's understanding of it —
 * where it was.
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
  db: null,
  queueOwnerId: "rest-owner" as string | null,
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
const HASH = "a".repeat(64);
const DAY = (n: number) => `01936b3c-0000-7000-8000-0000000000d${n}`;

function plan(
  overrides: Partial<SnapshotTodayPlanPayload> = {},
): SnapshotTodayPlanPayload {
  return {
    cycleId: CYCLE_ID,
    planRevision: 3,
    cycleStartsOn: "2026-09-07",
    date: "2026-09-07",
    dayOffset: 0,
    workoutDayId: DAY(0),
    name: "Upper",
    isRest: false,
    estimatedMinutes: null,
    notes: null,
    groups: [],
    plannedExercises: [],
    progress: { sessionsDone: 0, streakWeeks: 0 },
    ...overrides,
  };
}

function preview(unavailableDates: string[] = []) {
  return {
    cycleId: CYCLE_ID,
    expectedRevision: 3,
    contextHash: HASH,
    today: "2026-09-07",
    previewOnly: true,
    kind: "skip",
    restDayId: DAY(2),
    moves: [
      {
        workoutDayId: DAY(0),
        name: "Upper",
        isRest: false,
        fromDate: "2026-09-07",
        toDate: "2026-09-08",
      },
      {
        workoutDayId: DAY(1),
        name: "Lower",
        isRest: false,
        fromDate: "2026-09-08",
        toDate: "2026-09-09",
      },
      {
        workoutDayId: DAY(2),
        name: null,
        isRest: true,
        fromDate: "2026-09-09",
        toDate: "2026-09-07",
      },
    ],
    unavailableDates,
    consecutiveWorkouts: [],
    requiresAvailabilityConfirmation: unavailableDates.length > 0,
  };
}

let sent: { url: string; body: Record<string, unknown> }[] = [];
let responses: Record<string, () => Response>;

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
          kind: "skip",
          status: "pending",
        },
      }),
    "/apply": () =>
      json({
        replayed: false,
        result: {
          kind: "skip",
          cycleId: CYCLE_ID,
          appliedAt: "2026-09-07T15:00:00.000Z",
          revision: 4,
          today: "2026-09-07",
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

function renderControl(todayPlan = plan()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  render(
    <QueryClientProvider client={queryClient}>
      <RestTodayControl plan={todayPlan} />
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
  stubNetwork();
});

describe("RestTodayControl", () => {
  it("offers nothing for a cached plan whose revision is unknown", () => {
    renderControl(plan({ planRevision: undefined }));
    expect(screen.queryByTestId("rest-today")).toBeNull();
  });

  it("stays closed while this device still has queued changes", () => {
    sync.state = { ...sync.state, status: "pending", pendingCount: 2 };
    renderControl();
    expect(
      (screen.getByTestId("rest-today-preview") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByTestId("rest-today-gate").textContent).toContain(
      "Wait until this phone",
    );
  });

  it("previews, records the intent, then approves that same request", async () => {
    const user = userEvent.setup();
    const { invalidate } = renderControl();

    await user.click(screen.getByTestId("rest-today-preview"));
    const moves = await screen.findByTestId("rest-today-moves");
    // The preview is dated Sep 7: its moves are said from that day.
    expect(moves.textContent).toContain("Upper: today → tomorrow");
    expect(moves.textContent).toContain(
      `Rest day: ${formatMoveDate("2026-09-09", "2026-09-07")} → today`,
    );

    await user.click(screen.getByTestId("rest-today-confirm"));
    await screen.findByTestId("rest-today-done");

    const [previewed, recorded, applied] = sent;
    expect(previewed!.body).toEqual({
      kind: "skip",
      expectedRevision: 3,
      requestedDate: "2026-09-07",
    });
    expect(recorded!.url).toBe(`/api/cycles/${CYCLE_ID}/changes`);
    expect(recorded!.body).toMatchObject({
      schemaVersion: 1,
      cycleId: CYCLE_ID,
      kind: "skip",
      expectedRevision: 3,
      contextHash: HASH,
      requestedDate: "2026-09-07",
    });
    expect(applied!.body).toEqual({
      requestId: recorded!.body.requestId,
      expectedRevision: 3,
      contextHash: HASH,
      acknowledgeAvailabilityException: false,
    });
    expect(router.refresh).toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: ["workouts", "snapshot", "rest-owner", "live"],
      }),
    );
  });

  it("will not approve an availability exception nobody acknowledged", async () => {
    const user = userEvent.setup();
    stubNetwork({ "/preview": () => json({ preview: preview(["2026-09-09"]) }) });
    renderControl();

    await user.click(screen.getByTestId("rest-today-preview"));
    const confirm = await screen.findByTestId("rest-today-confirm");
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("checkbox", { name: /usually do not/ }));
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    await user.click(confirm);
    await screen.findByTestId("rest-today-done");

    expect(sent.at(-1)!.body.acknowledgeAvailabilityException).toBe(true);
  });

  it("stops before recording when the queue filled up during the review", async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByTestId("rest-today-preview"));
    await screen.findByTestId("rest-today-review");
    sync.refreshed = { ...sync.state, status: "pending", pendingCount: 1 };

    await user.click(screen.getByTestId("rest-today-confirm"));
    const error = await screen.findByTestId("rest-today-error");

    expect(error.textContent).toContain("Wait until this phone");
    expect(sent.map((call) => call.url)).toEqual([
      `/api/cycles/${CYCLE_ID}/changes/preview`,
    ]);
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and drops the stale review", async () => {
    const user = userEvent.setup();
    stubNetwork({
      "/apply": () =>
        json(
          {
            error: {
              code: "conflict",
              message: "Your plan changed since you reviewed it.",
              details: { reason: "context_changed" },
            },
          },
          409,
        ),
    });
    renderControl();

    await user.click(screen.getByTestId("rest-today-preview"));
    await user.click(await screen.findByTestId("rest-today-confirm"));

    await waitFor(() =>
      expect(screen.getByTestId("rest-today-error").textContent).toContain(
        "Your plan changed since you reviewed it.",
      ),
    );
    expect(screen.queryByTestId("rest-today-review")).toBeNull();
    expect(screen.queryByTestId("rest-today-done")).toBeNull();
    expect(router.refresh).not.toHaveBeenCalled();
  });
});
