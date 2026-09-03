import "fake-indexeddb/auto";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CheckinSection } from "@/features/today/checkin-form";
import {
  getSyncEngine,
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import {
  createOfflineDb,
  getOfflineDb,
  offlineDatabaseName,
  type OfflineDb,
} from "@/lib/offline/db";
import { listGroupOps, CHECKIN_QUEUE_GROUP } from "@/lib/offline/queue";

/**
 * The first surface that writes through the offline queue.
 *
 * The property being proved is OFFLINE_SYNC.md §4's ordering: the check-in
 * reaches Dexie BEFORE any network call, and nothing about the network can
 * affect whether that local write lands. Which is why the fetch stub here
 * rejects — a check-in typed in a gym basement has to be durable anyway.
 *
 * The form lives in a sheet opened from a row, and the sheet renders outside
 * the screen's provider the way the signed-in layout mounts it — so the tests
 * go through the row, and the status they read back is the row's.
 */

const DATE = "2026-09-07";
const USER_ID = "01936b3c-0000-7000-8000-0000000000c1";
const OTHER_USER_ID = "01936b3c-0000-7000-8000-0000000000c2";

/**
 * The queue is per user: IndexedDB is scoped to the origin, and the server
 * takes the user from the session cookie rather than from the operation, so a
 * shared store would let one person's work be delivered under the next
 * person's session on the same browser.
 */
const inspectors = new Map<string, OfflineDb>();

/**
 * A second connection to one user's queue, opened only for assertions.
 *
 * Deliberately not `getOfflineDb`: that is the app's single connection, and
 * asking it for a different user closes whatever is open — which, mid-drain, is
 * a closed database under a request in flight.
 */
function inspect(userId: string): OfflineDb {
  let db = inspectors.get(userId);
  if (!db) {
    db = createOfflineDb(offlineDatabaseName(userId));
    inspectors.set(userId, db);
  }
  return db;
}

async function queuedOps(userId: string = USER_ID) {
  return listGroupOps(inspect(userId), CHECKIN_QUEUE_GROUP);
}

async function clearQueue(): Promise<void> {
  for (const userId of [USER_ID, OTHER_USER_ID]) {
    await inspect(userId).pendingOps.clear();
  }
}

function renderSection(unitSystem: "imperial" | "metric", userId = USER_ID) {
  return render(
    <>
      <SyncEngineProvider userId={userId}>
        <CheckinSection date={DATE} unitSystem={unitSystem} />
      </SyncEngineProvider>
      <Sheets />
    </>,
  );
}

/** Taps the row, which is the only way into the form. */
async function openCheckin(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByTestId("checkin"));
  await screen.findByTestId("checkin-form");
}

beforeEach(async () => {
  await clearQueue();
  // Offline for every test unless a case says otherwise: the write must not
  // depend on the request succeeding.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(async () => {
  resetSyncEngine();
  resetUi();
  vi.unstubAllGlobals();
  await clearQueue();
});

describe("daily check-in", () => {
  it("opens in a sheet from the row and writes to the queue with nothing on the network", async () => {
    const user = userEvent.setup();
    renderSection("metric");

    expect(screen.queryByTestId("checkin-form")).toBeNull();
    await openCheckin(user);
    expect(screen.getByRole("dialog")).toBeDefined();

    await user.click(screen.getByTestId("checkin-energy-4"));
    await user.click(screen.getByTestId("save-checkin"));

    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));

    const [op] = await queuedOps();
    expect(op?.kind).toBe("checkin");
    // The group key is never the entity id: a check-in belongs to no session,
    // and IndexedDB does not index an absent key — a row keyed that way would
    // be invisible to the drain and never send.
    expect(op?.queueGroup).toBe(CHECKIN_QUEUE_GROUP);
    expect(op?.payload).toMatchObject({ date: DATE, energy: 4 });

    // Saving closes the sheet; the row is what stays on screen.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("checkin")).toBeDefined();

    // Still there after the drain has had its attempt and the network refused
    // it. Status is deliberately not asserted — it moves as the drain works —
    // but the row surviving a failed send is the whole durability claim.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await queuedOps()).toHaveLength(1);
  });

  it("offers to update rather than save once a check-in has been queued", async () => {
    const user = userEvent.setup();
    renderSection("metric");

    await openCheckin(user);
    expect(screen.getByTestId("save-checkin").textContent).toBe("Save check-in");
    await user.click(screen.getByTestId("checkin-energy-4"));
    await user.click(screen.getByTestId("save-checkin"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await openCheckin(user);
    expect(screen.getByTestId("save-checkin").textContent).toBe("Update check-in");
  });

  it("omits a question the user did not answer", async () => {
    const user = userEvent.setup();
    renderSection("metric");
    await openCheckin(user);

    await user.click(screen.getByTestId("checkin-energy-3"));
    await user.click(screen.getByTestId("save-checkin"));

    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));

    const [op] = await queuedOps();
    // A check-in replaces the whole row, so a zero here would record "not sore
    // at all" for someone who skipped the question.
    expect(op?.payload).toEqual({ date: DATE, energy: 3 });
  });

  it("queues bodyweight in kilograms whatever the user typed", async () => {
    const user = userEvent.setup();
    renderSection("imperial");
    await openCheckin(user);

    await user.type(screen.getByTestId("checkin-bodyweight"), "185");
    await user.click(screen.getByTestId("save-checkin"));

    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));

    const [op] = await queuedOps();
    expect((op?.payload as { bodyweightKg: number }).bodyweightKg).toBeCloseTo(
      83.91,
      2,
    );
  });

  it("defaults the unit to what the profile says", async () => {
    const user = userEvent.setup();
    renderSection("metric");
    await openCheckin(user);

    expect(
      screen
        .getByTestId("pick-checkin-bodyweight-unit-kg")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByTestId("pick-checkin-bodyweight-unit-lb")
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("refuses a weight the column could not hold, and queues nothing", async () => {
    const user = userEvent.setup();
    renderSection("metric");
    await openCheckin(user);

    await user.type(screen.getByTestId("checkin-bodyweight"), "1500");
    await user.click(screen.getByTestId("save-checkin"));

    expect(await screen.findByTestId("checkin-bodyweight-error")).toBeDefined();
    // Left to reach Postgres it would be a numeric overflow, which the drain
    // maps to a 5xx and retries forever on a value never going to be accepted.
    expect(await queuedOps()).toHaveLength(0);
    // And the sheet stays open for the correction.
    expect(screen.getByRole("dialog")).toBeDefined();
  });

  it("shows no status at all until something has been queued", () => {
    renderSection("metric");

    expect(screen.getByTestId("checkin-sync-status").textContent).toBe("");
  });

  it("re-reads the queue before it reveals a status, and only then drains", async () => {
    const user = userEvent.setup();
    const engine = getSyncEngine(USER_ID);
    if (engine === null) throw new Error("expected an engine in this environment");

    const calls: string[] = [];
    const refresh = vi.spyOn(engine, "refreshState").mockImplementation(async function (
      this: typeof engine,
    ) {
      calls.push("refresh");
      return this.getState();
    });
    const drain = vi.spyOn(engine, "triggerDrain").mockImplementation(async () => {
      calls.push("drain");
      return { sent: 0, reauthRequired: false, failedGroups: [], retryGroups: [] };
    });

    renderSection("metric");
    // The provider's own start() refreshes and drains on mount; this test is
    // about what submitting does, so only what follows it is counted.
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    calls.length = 0;

    await openCheckin(user);
    await user.click(screen.getByTestId("checkin-energy-2"));
    await user.click(screen.getByTestId("save-checkin"));

    await waitFor(() =>
      expect(screen.getByTestId("checkin-sync-status").textContent).not.toBe(""),
    );

    /**
     * The engine derives its state from the queue, and until it re-reads it the
     * queue looks empty — which reads as "Saved" for a check-in that exists
     * nowhere but this phone, exactly the claim PRODUCT_SPEC §14 forbids. The
     * drain closes that window a moment later on its own, which is why the
     * ordering is asserted rather than the label: a wrong order shows the user
     * a "Saved" flash that no assertion on the settled DOM would catch.
     */
    expect(calls).toEqual(["refresh", "drain"]);

    refresh.mockRestore();
    drain.mockRestore();
  });

  it("keeps one user's queue out of the next user's on the same browser", async () => {
    const user = userEvent.setup();

    const first = renderSection("metric", USER_ID);
    await openCheckin(user);
    await user.click(screen.getByTestId("checkin-energy-4"));
    await user.click(screen.getByTestId("save-checkin"));
    await waitFor(async () => expect(await queuedOps(USER_ID)).toHaveLength(1));
    first.unmount();
    resetUi();

    // Signing out and back in as somebody else on a shared device. The server
    // takes the user from the session cookie, not from the operation, so a
    // shared store would file the first user's check-in and bodyweight against
    // the second one.
    renderSection("metric", OTHER_USER_ID);
    await openCheckin(user);
    await user.click(screen.getByTestId("checkin-energy-1"));
    await user.click(screen.getByTestId("save-checkin"));

    await waitFor(async () => expect(await queuedOps(OTHER_USER_ID)).toHaveLength(1));

    const theirs = await queuedOps(OTHER_USER_ID);
    expect(theirs).toHaveLength(1);
    expect((theirs[0]?.payload as { energy: number }).energy).toBe(1);

    // And the first user's work is still waiting for them, not deleted.
    const mine = await queuedOps(USER_ID);
    expect(mine).toHaveLength(1);
    expect((mine[0]?.payload as { energy: number }).energy).toBe(4);
  });

  it("surfaces a storage failure instead of pretending the check-in landed", async () => {
    const user = userEvent.setup();
    const db = getOfflineDb(USER_ID);
    const add = vi
      .spyOn(db.pendingOps, "add")
      .mockRejectedValue(new Error("QuotaExceededError"));

    renderSection("metric");
    await openCheckin(user);
    await user.click(screen.getByTestId("checkin-energy-5"));
    await user.click(screen.getByTestId("save-checkin"));

    expect(await screen.findByTestId("checkin-error")).toBeDefined();
    // The sheet must not close and the button must not flip to "Update
    // check-in" for something that was never recorded anywhere.
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByTestId("save-checkin").textContent).toBe("Save check-in");
    expect(screen.getByTestId("checkin-sync-status").textContent).toBe("");

    add.mockRestore();
  });
});
