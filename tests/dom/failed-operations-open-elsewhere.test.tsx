import "fake-indexeddb/auto";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FailedOperations } from "@/features/workouts/failed-operations";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";
import { createOfflineDb, type OfflineDb, type PendingOp } from "@/lib/offline/db";
import { enqueueOperation, listAllOps, markFailed } from "@/lib/offline/queue";
import {
  SESSION_ALREADY_ACTIVE_CODE,
  type StartSessionOperation,
} from "@/lib/workouts/operations";

import { completeSet, startSession } from "../fixtures/offline-operations";

/**
 * A start the server refused because a workout is already open elsewhere.
 *
 * The sets logged behind it can never land: they name a session the server did
 * not make. The sheet has to say so plainly and offer a way out for the whole
 * workout, with the lifter shown what would be thrown away before it goes.
 */

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: "owner" as string | null,
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(async () => {}),
    triggerDrain: vi.fn(async () => {}),
    refreshSnapshot: vi.fn(async (): Promise<unknown> => null),
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

let db: OfflineDb;
let start: StartSessionOperation;

async function queueSession(setsBehind: "all" | "none", code: string | undefined) {
  start = startSession() as StartSessionOperation;
  const queued = await enqueueOperation(db, {
    operation: start,
    queueGroup: start.entityId,
  });
  if (setsBehind === "all") {
    for (const log of start.payload.exerciseLogs) {
      for (const set of log.setLogs) {
        await enqueueOperation(db, {
          operation: completeSet({ setLogId: set.id }),
          queueGroup: start.entityId,
        });
      }
    }
  }
  await markFailed(db, queued.seq, {
    error: "A workout session is already active.",
    now: 1,
    ...(code === undefined ? {} : { code }),
  });
  return queued;
}

async function openSheet() {
  const ops: PendingOp[] = await listAllOps(db);
  render(
    <>
      <FailedOperations ops={ops} />
      <Sheets />
      <Toast />
    </>,
  );
  fireEvent.click(await screen.findByTestId("failed-operations"));
  return screen.findByTestId("failed-operations-sheet");
}

beforeEach(() => {
  vi.clearAllMocks();
  db = createOfflineDb(`failed-operations-open-elsewhere-${crypto.randomUUID()}`);
  sync.db = db;
});

afterEach(async () => {
  cleanup();
  act(() => resetUi());
  db.close();
  await db.delete();
});

describe("a start refused because a workout is open on another device", () => {
  it("says what happened and offers the two ways out for the whole workout", async () => {
    const queued = await queueSession("all", SESSION_ALREADY_ACTIVE_CODE);

    const sheet = await openSheet();

    expect(screen.getByTestId("failed-operations").textContent).toContain(
      "A workout is open on another device",
    );
    expect(within(sheet).getByTestId(`open-elsewhere-${queued.opId}`)).toBeDefined();
    expect(within(sheet).getByTestId(`open-other-${queued.opId}`)).toBeDefined();
    expect(within(sheet).getByTestId(`discard-workout-${queued.opId}`)).toBeDefined();
    // The row-by-row discard would strand the sets behind the start.
    expect(
      within(sheet).queryByRole("button", { name: "Discard this change" }),
    ).toBeNull();
  });

  it("lists everything the phone would discard, sets included", async () => {
    const queued = await queueSession("all", SESSION_ALREADY_ACTIVE_CODE);

    const sheet = await openSheet();

    const payload = within(sheet).getByTestId(`open-elsewhere-payload-${queued.opId}`);
    expect(payload.textContent).toContain("start_session");
    // The rest of the group is read after the sheet opens.
    await waitFor(() => expect(payload.textContent).toContain("complete_set"));
  });

  it("asks before discarding sets and keeps everything if the lifter holds back", async () => {
    const queued = await queueSession("all", SESSION_ALREADY_ACTIVE_CODE);
    const before = (await listAllOps(db)).length;
    const sheet = await openSheet();

    fireEvent.click(within(sheet).getByTestId(`discard-workout-${queued.opId}`));

    const confirm = await screen.findByTestId(`open-elsewhere-confirm-${queued.opId}`);
    expect(confirm.textContent).toMatch(/sets? logged on this phone/);
    fireEvent.click(
      within(confirm).getByTestId(`open-elsewhere-confirm-${queued.opId}-cancel`),
    );

    await waitFor(() =>
      expect(screen.queryByTestId(`open-elsewhere-confirm-${queued.opId}`)).toBeNull(),
    );
    expect(await listAllOps(db)).toHaveLength(before);
  });

  it("discards the start and every set behind it once confirmed", async () => {
    const queued = await queueSession("all", SESSION_ALREADY_ACTIVE_CODE);
    const sheet = await openSheet();

    fireEvent.click(within(sheet).getByTestId(`discard-workout-${queued.opId}`));
    fireEvent.click(
      await screen.findByTestId(`open-elsewhere-confirm-${queued.opId}-confirm`),
    );

    await waitFor(async () => expect(await listAllOps(db)).toHaveLength(0));
    expect(sync.engine.refreshSnapshot).not.toHaveBeenCalled();
  });

  it("opens the workout from the other device after discarding this one", async () => {
    const queued = await queueSession("none", SESSION_ALREADY_ACTIVE_CODE);
    sync.engine.refreshSnapshot.mockResolvedValueOnce({
      activeSession: { id: "other" },
    });
    const sheet = await openSheet();

    fireEvent.click(within(sheet).getByTestId(`open-other-${queued.opId}`));

    // Nothing was logged behind the start, so there is nothing to ask about.
    await waitFor(async () => expect(await listAllOps(db)).toHaveLength(0));
    await waitFor(() => expect(sync.engine.refreshSnapshot).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("toast").textContent).toContain(
        "Opened the workout from your other device.",
      ),
    );
  });

  it("leaves a start refused for any other reason on the ordinary path", async () => {
    const queued = await queueSession("all", undefined);

    const sheet = await openSheet();

    expect(within(sheet).queryByTestId(`open-elsewhere-${queued.opId}`)).toBeNull();
    expect(
      within(sheet).getByRole("button", { name: "Discard this change" }),
    ).toBeDefined();
  });
});
