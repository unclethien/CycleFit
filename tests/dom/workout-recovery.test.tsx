import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DISMISSED_KEY } from "@/features/pwa/install-guidance";
import { TodayStatusRow } from "@/features/today/today-status-row";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { startWorkout } from "@/features/workouts/start-workout";
import { createOfflineDb, type OfflineDb, type PendingOp } from "@/lib/offline/db";
import {
  enqueueOperation,
  listAllOps,
  markFailed,
  toOperation,
} from "@/lib/offline/queue";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import type { StartSessionOperation } from "@/lib/workouts/operations";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

import { completeSet } from "../fixtures/offline-operations";

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: "original-workout-owner" as string | null,
  state: {
    status: "failed",
    pendingCount: 3,
    reauthRequired: false,
    reachable: true,
    initialized: true,
  },
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(async () => {}),
    triggerDrain: vi.fn(async () => {}),
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

// Today's status row also reads whether this device could open the workout
// offline; that is not what recovery is about, and the worker it asks does not
// exist here.
vi.mock("@/lib/offline/shell-readiness", () => ({
  probeShellReadiness: () =>
    Promise.resolve({
      status: "checked",
      buildId: "build-1",
      entries: [
        { url: "/today", kind: "route", cached: true },
        { url: "/workout", kind: "route", cached: true },
        { url: "/~offline", kind: "route", cached: true },
      ],
      missing: [],
      complete: true,
    }),
  REQUIRED_SHELL_ROUTES: ["/today", "/workout", "/~offline"] as const,
}));

const candidate = {
  revision: 2,
  plannedFor: "2026-09-07",
  dayName: "Original strength",
  token: "signed-original-schedule",
};
let db: OfflineDb;
let queued: PendingOp;
let originalRows: PendingOp[];
let network: ReturnType<typeof vi.fn<typeof fetch>>;

function plannedStart(): StartSessionOperation {
  return {
    operationId: crypto.randomUUID(),
    kind: "start_session",
    entityId: crypto.randomUUID(),
    payload: {
      cycleId: crypto.randomUUID(),
      workoutDayId: crypto.randomUUID(),
      planRevision: 2,
      plannedFor: "2026-09-07",
      startedAt: "2026-09-07T15:00:00.000Z",
      exerciseLogs: [
        {
          id: crypto.randomUUID(),
          plannedExerciseId: crypto.randomUUID(),
          exerciseId: crypto.randomUUID(),
          position: 0,
          setLogs: [{ id: crypto.randomUUID(), setNumber: 1, reps: 8, loadKg: 60 }],
        },
      ],
    },
  };
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function envelopes(rows: PendingOp[]) {
  return rows.map((row) => ({
    seq: row.seq,
    queueGroup: row.queueGroup,
    operation: toOperation(row),
  }));
}

async function openReview() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TodayStatusRow offline={false} />
      <Sheets />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByTestId("today-sync-review"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Review original schedule" }),
  );
}

async function chooseCandidate() {
  fireEvent.click(
    await screen.findByRole("radio", {
      name: /2026-09-07.*Original strength.*version 2/,
    }),
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  db = createOfflineDb(`workout-recovery-${crypto.randomUUID()}`);
  sync.db = db;
  sync.queueOwnerId = "original-workout-owner";
  const operation = plannedStart();
  queued = await enqueueOperation(db, { operation, queueGroup: operation.entityId });
  await markFailed(db, queued.seq, { error: "Original plan has changed.", now: 1 });
  await enqueueOperation(db, {
    operation: completeSet({
      setLogId: operation.payload.exerciseLogs[0]!.setLogs[0]!.id,
    }),
    queueGroup: operation.entityId,
  });
  const other = await enqueueOperation(db, {
    operation: completeSet(),
    queueGroup: "other-session",
  });
  await markFailed(db, other.seq, { error: "Unrelated failure.", now: 1 });
  originalRows = await listAllOps(db);
  network = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", network);
  // The row's install hint has its own say elsewhere; here it is put away.
  localStorage.setItem(DISMISSED_KEY, "1");
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(async () => {
  cleanup();
  act(() => resetUi());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  db.close();
  await db.delete();
});

describe("explicit original-workout recovery", () => {
  it("refuses to enqueue a completed moved workout from the cached snapshot", async () => {
    const plan = workoutSnapshotSchema.shape.todayPlan.unwrap().parse({
      cycleId: crypto.randomUUID(),
      workoutDayId: crypto.randomUUID(),
      planRevision: 3,
      cycleStartsOn: "2026-09-07",
      date: "2026-09-08",
      dayOffset: 1,
      completedSessionId: queued.entityId,
      name: "Moved strength",
      isRest: false,
      estimatedMinutes: null,
      notes: null,
      groups: [],
      plannedExercises: [],
    });
    await expect(startWorkout(db, plan)).rejects.toThrow("already been completed");
    expect(await listAllOps(db)).toEqual(originalRows);
    expect(network).not.toHaveBeenCalled();
  });

  it.each(["malformed", "wrong-session"])(
    "retains the queue when approval returns a %s result",
    async (kind) => {
      network
        .mockResolvedValueOnce(response({ candidates: [candidate] }))
        .mockResolvedValueOnce(
          response(
            kind === "malformed"
              ? { ok: true }
              : {
                  kind: "start_session",
                  entityId: crypto.randomUUID(),
                  appliedAt: "2026-09-07T15:00:00.000Z",
                  detail: {},
                },
          ),
        );
      await openReview();
      await chooseCandidate();
      fireEvent.click(screen.getByRole("button", { name: "Confirm recovery" }));
      expect(await screen.findByRole("alert")).toBeDefined();
      expect(await listAllOps(db)).toEqual(originalRows);
      expect(sync.engine.triggerDrain).not.toHaveBeenCalled();
    },
  );

  it("does not trust an already-applied result belonging to another session", async () => {
    network.mockResolvedValueOnce(
      response({
        candidates: [],
        alreadyApplied: {
          kind: "start_session",
          entityId: crypto.randomUUID(),
          appliedAt: "2026-09-07T15:00:00.000Z",
          detail: {},
        },
      }),
    );
    await openReview();
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Retry remaining changes" }),
    ).toBeNull();
    expect(await listAllOps(db)).toEqual(originalRows);
  });

  it("requires choosing even one candidate and preview never approves or changes the queue", async () => {
    network.mockResolvedValueOnce(response({ candidates: [candidate] }));
    await openReview();
    const radio = await screen.findByRole("radio");
    expect((radio as HTMLInputElement).checked).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Confirm recovery" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(network).toHaveBeenCalledTimes(1);
    const [url, init] = network.mock.calls[0]!;
    expect(url).toBe("/api/workouts/recovery");
    expect(init?.headers).toMatchObject({
      [QUEUE_OWNER_HEADER]: "original-workout-owner",
    });
    expect(JSON.parse(init!.body as string)).toEqual({
      action: "preview",
      operation: toOperation(queued),
    });
    expect(await listAllOps(db)).toEqual(originalRows);
    expect(sync.engine.triggerDrain).not.toHaveBeenCalled();
  });

  it("approves the selected original envelope and retries only its existing group", async () => {
    network
      .mockResolvedValueOnce(response({ candidates: [candidate] }))
      .mockResolvedValueOnce(
        response({
          kind: "start_session",
          entityId: queued.entityId,
          appliedAt: "2026-09-07T15:00:00.000Z",
          detail: {},
        }),
      );
    await openReview();
    await chooseCandidate();
    fireEvent.click(screen.getByRole("button", { name: "Confirm recovery" }));
    await waitFor(() => expect(sync.engine.triggerDrain).toHaveBeenCalledTimes(1));
    expect(network).toHaveBeenCalledTimes(2);
    expect(JSON.parse(network.mock.calls[1]![1]!.body as string)).toEqual({
      action: "recover",
      operation: toOperation(queued),
      token: candidate.token,
    });
    expect(network.mock.calls[1]![1]?.headers).toMatchObject({
      [QUEUE_OWNER_HEADER]: "original-workout-owner",
    });
    const rows = await listAllOps(db);
    expect(envelopes(rows)).toEqual(envelopes(originalRows));
    expect(rows.map((row) => row.status)).toEqual(["pending", "pending", "failed"]);
    expect(screen.queryByTestId("failed-operations-sheet")).toBeNull();
  });

  it.each([401, 403])(
    "retains data and offers the original account sign-in on %s",
    async (status) => {
      network.mockResolvedValueOnce(
        response({ error: { message: "Use this workout's account." } }, status),
      );
      await openReview();
      expect((await screen.findByRole("alert")).textContent).toContain(
        "Use this workout's account.",
      );
      expect(
        screen
          .getByRole("link", { name: "Sign in to this workout’s account" })
          .getAttribute("href"),
      ).toBe("/login");
      expect(await listAllOps(db)).toEqual(originalRows);
      expect(sync.engine.triggerDrain).not.toHaveBeenCalled();
    },
  );

  it.each(["network", "tampered-token"])(
    "keeps every queued ID and payload after a %s approval failure",
    async (failure) => {
      network.mockResolvedValueOnce(response({ candidates: [candidate] }));
      if (failure === "network")
        network.mockRejectedValueOnce(new TypeError("Connection lost."));
      else
        network.mockResolvedValueOnce(
          response({ error: { message: "Recovery approval is invalid." } }, 409),
        );
      await openReview();
      await chooseCandidate();
      fireEvent.click(screen.getByRole("button", { name: "Confirm recovery" }));
      expect((await screen.findByRole("alert")).textContent).toContain(
        failure === "network" ? "Connection lost." : "Recovery approval is invalid.",
      );
      expect(await listAllOps(db)).toEqual(originalRows);
      expect(sync.engine.triggerDrain).not.toHaveBeenCalled();
      expect(
        (screen.getByRole("button", { name: "Confirm recovery" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    },
  );

  it("rereads a changed payload and refuses to approve the old preview", async () => {
    network.mockResolvedValueOnce(response({ candidates: [candidate] }));
    await openReview();
    await chooseCandidate();
    const changedPayload = {
      ...toOperation(queued).payload,
      notes: "Changed in another tab",
    };
    await db.pendingOps.update(queued.seq, { payload: changedPayload });
    const changedRows = await listAllOps(db);
    fireEvent.click(screen.getByRole("button", { name: "Confirm recovery" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "changed while it waited to sync",
    );
    expect(network).toHaveBeenCalledTimes(1);
    expect(await listAllOps(db)).toEqual(changedRows);
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("does not recreate a queued start removed after preview", async () => {
    network.mockResolvedValueOnce(response({ candidates: [candidate] }));
    await openReview();
    await chooseCandidate();
    await db.pendingOps.delete(queued.seq);
    const remaining = await listAllOps(db);
    fireEvent.click(screen.getByRole("button", { name: "Confirm recovery" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "changed while it waited to sync",
    );
    expect(network).toHaveBeenCalledTimes(1);
    expect(await listAllOps(db)).toEqual(remaining);
  });

  it("disables review, choice, retry and discard while approval is in flight", async () => {
    let finish!: (result: Response) => void;
    network
      .mockResolvedValueOnce(response({ candidates: [candidate] }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    await openReview();
    await chooseCandidate();
    fireEvent.click(screen.getByRole("button", { name: "Confirm recovery" }));
    await waitFor(() => expect(network).toHaveBeenCalledTimes(2));
    for (const button of screen
      .getByTestId("failed-operations-sheet")
      .querySelectorAll("button"))
      expect(button.disabled).toBe(true);
    expect(screen.getByRole("radio").closest("fieldset")?.disabled).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("failed-operations-sheet")).toBeDefined();
    fireEvent.click(document.querySelector('[data-testid="sheet-backdrop"]')!);
    expect(screen.getByTestId("failed-operations-sheet")).toBeDefined();
    expect(await listAllOps(db)).toEqual(originalRows);
    await act(async () =>
      finish(response({ error: { message: "Another workout is active." } }, 409)),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Another workout is active.",
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("failed-operations-sheet")).toBeNull();
  });

  it("unlocks a timed-out approval and requires fresh selection after preview refresh", async () => {
    network.mockResolvedValueOnce(response({ candidates: [candidate] }));
    await openReview();
    await chooseCandidate();
    let expire!: () => void;
    const nativeTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(
      (callback, delay, ...args) => {
        if (delay === 30_000) {
          expire = () => {
            if (typeof callback === "function") callback(...args);
          };
          return nativeTimeout(() => {}, 2_147_483_647);
        }
        return nativeTimeout(callback, delay, ...args);
      },
    );
    network.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Recovery timed out.", "AbortError")),
          );
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm recovery" }));
    await waitFor(() => expect(network).toHaveBeenCalledTimes(2));
    await act(async () => expire());
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Your changes are still saved on this phone.",
    );
    expect(await listAllOps(db)).toEqual(originalRows);
    network.mockResolvedValueOnce(
      response({ candidates: [{ ...candidate, token: "fresh-token" }] }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Review original schedule" }));
    expect(screen.queryByRole("button", { name: "Confirm recovery" })).toBeNull();
    await waitFor(() => expect(network).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect((screen.getByRole("radio") as HTMLInputElement).checked).toBe(false),
    );
    expect(
      (screen.getByRole("button", { name: "Confirm recovery" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(await listAllOps(db)).toEqual(originalRows);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("failed-operations-sheet")).toBeNull();
  });

  it("keeps unavailable recovery queued without offering an enabled approval", async () => {
    network.mockResolvedValueOnce(response({ candidates: [] }));
    await openReview();
    expect(await screen.findByText(/No preserved schedule matches/)).toBeDefined();
    expect(
      (screen.getByRole("button", { name: "Confirm recovery" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(await listAllOps(db)).toEqual(originalRows);
  });

  it("resumes an already-applied start through its original ledger key without another recovery POST", async () => {
    network.mockResolvedValueOnce(
      response({
        candidates: [],
        alreadyApplied: {
          kind: "start_session",
          entityId: queued.entityId,
          appliedAt: "2026-09-07T15:00:00.000Z",
          detail: {},
        },
      }),
    );
    await openReview();
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry remaining changes" }),
    );
    await waitFor(() => expect(sync.engine.triggerDrain).toHaveBeenCalledTimes(1));
    expect(network).toHaveBeenCalledTimes(1);
    expect(envelopes(await listAllOps(db))).toEqual(envelopes(originalRows));
    expect((await listAllOps(db)).map((row) => row.status)).toEqual([
      "pending",
      "pending",
      "failed",
    ]);
  });
});
