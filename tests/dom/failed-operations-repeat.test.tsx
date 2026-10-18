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
import { createOfflineDb, type OfflineDb, type PendingOp } from "@/lib/offline/db";
import {
  enqueueOperation,
  listAllOps,
  listGroupOps,
  markFailed,
  toOperation,
} from "@/lib/offline/queue";
import type { StartSessionOperation } from "@/lib/workouts/operations";

import { completeSet, startSession } from "../fixtures/offline-operations";

/**
 * A second start of a finished day, from a phone that did not say it meant one.
 *
 * The server refuses it and the refusal parks the start, and the sets and the
 * finish queued behind it wait on that start. The sheet has to offer the exit
 * that keeps the workout, not only the two that retry a 409 forever or throw the
 * sets away.
 */

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: "owner" as string | null,
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(async () => {}),
    triggerDrain: vi.fn(async () => {}),
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
  useSyncHandles: () => sync,
}));

let db: OfflineDb;
let start: StartSessionOperation;

/** Starts, then two sets behind it, in the one group of the session. */
async function queueSession(code: string | undefined) {
  start = startSession() as StartSessionOperation;
  const queued = await enqueueOperation(db, {
    operation: start,
    queueGroup: start.entityId,
  });
  for (const log of start.payload.exerciseLogs) {
    for (const set of log.setLogs) {
      await enqueueOperation(db, {
        operation: completeSet({ setLogId: set.id }),
        queueGroup: start.entityId,
      });
    }
  }
  await markFailed(db, queued.seq, {
    error: "This workout day was already completed.",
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
    </>,
  );
  fireEvent.click(await screen.findByTestId("failed-operations"));
  return screen.findByTestId("failed-operations-sheet");
}

beforeEach(() => {
  vi.clearAllMocks();
  db = createOfflineDb(`failed-operations-repeat-${crypto.randomUUID()}`);
  sync.db = db;
});

afterEach(async () => {
  cleanup();
  act(() => resetUi());
  db.close();
  await db.delete();
});

describe("a refused repeat in the failed-change sheet", () => {
  it("offers to keep it as a second workout instead of reviewing the original schedule", async () => {
    await queueSession("repeat_not_confirmed");

    const sheet = await openSheet();

    expect(
      within(sheet).getByRole("button", { name: "Keep as a second workout" }),
    ).toBeDefined();
    expect(
      within(sheet).queryByRole("button", { name: "Review original schedule" }),
    ).toBeNull();
    // Discard stays the other way out.
    expect(
      within(sheet).getByRole("button", { name: "Discard this change" }),
    ).toBeDefined();
  });

  it("re-queues the same start flagged as a repeat and retries the group", async () => {
    const queued = await queueSession("repeat_not_confirmed");
    const sheet = await openSheet();

    fireEvent.click(
      within(sheet).getByRole("button", { name: "Keep as a second workout" }),
    );

    await waitFor(() => expect(sync.engine.triggerDrain).toHaveBeenCalledTimes(1));
    const group = await listGroupOps(db, start.entityId);
    expect(group.map((op) => op.status)).toEqual(["pending", "pending"]);
    expect(group[0]).toMatchObject({ opId: queued.opId, entityId: start.entityId });
    expect(toOperation(group[0]!)).toMatchObject({
      kind: "start_session",
      entityId: start.entityId,
      payload: { repeat: true },
    });
    expect(screen.queryByTestId("failed-operations-sheet")).toBeNull();
  });

  it("leaves Discard as it was, with its warning, and never flags the start", async () => {
    await queueSession("repeat_not_confirmed");
    const sheet = await openSheet();

    fireEvent.click(within(sheet).getByRole("button", { name: "Discard this change" }));

    expect(
      within(sheet).getByText(/this workout and its place in the plan/),
    ).toBeDefined();
    const [first] = await listGroupOps(db, start.entityId);
    expect(first?.payload).not.toHaveProperty("repeat");
    expect(first?.status).toBe("failed");
  });

  it("keeps the schedule review for a start refused for any other reason", async () => {
    await queueSession(undefined);

    const sheet = await openSheet();

    expect(
      within(sheet).getByRole("button", { name: "Review original schedule" }),
    ).toBeDefined();
    expect(
      within(sheet).queryByRole("button", { name: "Keep as a second workout" }),
    ).toBeNull();
  });
});
