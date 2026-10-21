import "fake-indexeddb/auto";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { uuidv7 } from "uuidv7";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FailedOperations } from "@/features/workouts/failed-operations";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { createOfflineDb, type OfflineDb, type PendingOp } from "@/lib/offline/db";
import { enqueueOperation, listAllOps, markFailed } from "@/lib/offline/queue";
import type { OperationOf, WorkoutOperation } from "@/lib/workouts/operations";

import { completeSet, editSet, finishSession } from "../fixtures/offline-operations";

/**
 * A parked change is described in the words a person would use for it, and the
 * machinery (the operation's name, the server's bare status line, the JSON it
 * carries) stays behind the sheet's details toggle.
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
  useSyncHandles: () => sync,
}));

let db: OfflineDb;

/** The Hard, Right or Easy tap: an edit that carries only a rating. */
function ratingTap(): OperationOf<"edit_set"> {
  return {
    operationId: uuidv7(),
    kind: "edit_set",
    entityId: uuidv7(),
    payload: { rir: 2 },
  };
}

async function parked(operation: WorkoutOperation, error: string) {
  const queued = await enqueueOperation(db, {
    operation,
    queueGroup: "group-1",
  });
  await markFailed(db, queued.seq, { error, now: 1 });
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
  db = createOfflineDb(`failed-operations-labels-${crypto.randomUUID()}`);
  sync.db = db;
});

afterEach(async () => {
  cleanup();
  act(() => resetUi());
  db.close();
  await db.delete();
});

describe("a parked change in plain words", () => {
  it("names a logged set as one, and a bare status line as a plain refusal", async () => {
    const queued = await parked(completeSet(), "Request failed (400)");

    const sheet = await openSheet();

    expect(screen.getByTestId("failed-operations").textContent).toContain(
      "A set you logged — The server did not accept this change.",
    );
    const item = within(sheet).getAllByRole("listitem")[0]!;
    expect(item.textContent).toContain("A set you logged");
    expect(item.textContent).toContain("The server did not accept this change.");
    // Neither the operation's name nor the status line leads the row...
    const lead = item.querySelector("p")?.textContent ?? "";
    expect(lead).not.toContain("complete set");
    expect(lead).not.toContain("400");
    // ...they are one tap away, with the JSON, behind the details toggle.
    const details = item.querySelector("details");
    expect(details?.contains(screen.getByTestId(`failed-reason-${queued.opId}`))).toBe(
      true,
    );
    expect(screen.getByTestId(`failed-reason-${queued.opId}`).textContent).toContain(
      "complete set — Request failed (400)",
    );
    expect(details?.contains(screen.getByTestId(`failed-payload-${queued.opId}`))).toBe(
      true,
    );
  });

  it("says what would be discarded as a line of the log, before any machinery", async () => {
    const queued = await parked(completeSet(), "Request failed (400)");

    const sheet = await openSheet();

    const outer = within(sheet).getAllByRole("listitem")[0]!.querySelector("details")!;
    const line = screen.getByTestId(`failed-summary-${queued.opId}`);
    expect(outer.contains(line)).toBe(true);
    // No snapshot names the set or the unit, and the change names none either:
    // the 60 kg is left out rather than shown in a unit that may be the wrong one.
    expect(line.textContent).toBe("A set \u00b7 8 reps");
    expect(line.textContent).not.toMatch(/complete|loadKg|[{}"]/);
    // The operation's name, the status line and the JSON sit one fold deeper.
    const technical = screen
      .getByTestId(`failed-payload-${queued.opId}`)
      .closest("details");
    expect(technical).not.toBe(outer);
    expect(
      technical?.contains(screen.getByTestId(`failed-reason-${queued.opId}`)),
    ).toBe(true);
    expect(technical?.querySelector("summary")?.textContent).toBe("Technical details");
  });

  it("keeps the server's own sentence when it wrote one", async () => {
    await parked(completeSet(), "That set does not exist.");

    const sheet = await openSheet();

    expect(sheet.textContent).toContain("A set you logged");
    expect(
      within(sheet).getAllByRole("listitem")[0]?.querySelector("p")?.textContent,
    ).toContain("That set does not exist.");
  });

  it("tells a how-it-felt tap from a corrected set, and a finish from both", async () => {
    await parked(ratingTap(), "Request failed (409)");
    await parked(editSet({ reps: 6 }), "Request failed (409)");
    await parked(finishSession(), "Request failed (409)");

    const sheet = await openSheet();
    const rows = within(sheet)
      .getAllByRole("listitem")
      .map((item) => item.querySelector("b")?.textContent);

    expect(rows).toEqual([
      "How a set felt",
      "A change to a logged set",
      "Finishing a workout",
    ]);
  });
});
