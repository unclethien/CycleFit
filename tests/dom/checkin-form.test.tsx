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
import {
  clearCheckinFlags,
  seedCheckinDone,
  seedCheckinSkipped,
} from "../fixtures/checkin-local-state";

/**
 * The first surface that writes through the offline queue.
 *
 * The property being proved is OFFLINE_SYNC.md §4's ordering: the check-in
 * reaches Dexie BEFORE any network call, and nothing about the network can
 * affect whether that local write lands. Which is why the fetch stub here
 * rejects — a check-in typed in a gym basement has to be durable anyway.
 *
 * The form lives in a sheet, and the sheet renders outside the screen's
 * provider the way the signed-in layout mounts it — so the tests go through
 * whichever surface opened it, and the status they read back is the row's.
 *
 * Which surface that is depends on two per-day flags this device keeps: the
 * recommendation card until today is answered or waved off, the row after. The
 * cases about the queue seed "answered" so they exercise the row; the cases
 * about the card clear it.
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

/**
 * The check-in with nobody signed in yet, which is what the section sees while
 * the queue's owner is still unknown.
 */
function renderWithoutOwner(unitSystem: "imperial" | "metric") {
  return render(
    <>
      <CheckinSection date={DATE} unitSystem={unitSystem} />
      <Sheets />
    </>,
  );
}

/** Taps the row, which is one of the two ways into the form. */
async function openCheckin(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByTestId("checkin"));
  await screen.findByTestId("checkin-form");
}

/** Taps the recommendation card, which is the other. */
async function openFromPrompt(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByTestId("checkin-prompt-open"));
  await screen.findByTestId("checkin-form");
}

/**
 * Both fixture users checked in today already, so the section renders its row.
 *
 * Unanswered it renders the recommendation card instead, and the cases below
 * are about the queue, the payload and the honest status rather than about
 * which presentation is showing. The cases that ARE about the card clear the
 * flag first.
 */
function seedAnswered(): void {
  for (const userId of [USER_ID, OTHER_USER_ID]) {
    clearCheckinFlags(userId);
    seedCheckinDone(userId, DATE);
  }
}

beforeEach(async () => {
  await clearQueue();
  seedAnswered();
  // Offline for every test unless a case says otherwise: the write must not
  // depend on the request succeeding.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(async () => {
  for (const userId of [USER_ID, OTHER_USER_ID]) clearCheckinFlags(userId);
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
    // Nothing answered yet, so the way in is the card and the sheet is offering
    // a first answer rather than a correction.
    clearCheckinFlags(USER_ID);
    renderSection("metric");

    await openFromPrompt(user);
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

  it("claims no sync status at all until something has been queued", () => {
    clearCheckinFlags(USER_ID);
    renderSection("metric");

    // Nothing is queued, so there is nothing to report on — and PRODUCT_SPEC
    // §14 forbids a status for data that does not exist. The card carries none.
    expect(screen.getByTestId("checkin-prompt")).toBeDefined();
    expect(screen.queryByTestId("checkin-sync-status")).toBeNull();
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

    clearCheckinFlags(USER_ID);
    renderSection("metric");
    // The provider's own start() refreshes and drains on mount; this test is
    // about what submitting does, so only what follows it is counted.
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    calls.length = 0;

    await openFromPrompt(user);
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

    clearCheckinFlags(USER_ID);
    renderSection("metric");
    await openFromPrompt(user);
    await user.click(screen.getByTestId("checkin-energy-5"));
    await user.click(screen.getByTestId("save-checkin"));

    expect(await screen.findByTestId("checkin-error")).toBeDefined();
    // The sheet must not close and the button must not flip to "Update
    // check-in" for something that was never recorded anywhere.
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByTestId("save-checkin").textContent).toBe("Save check-in");
    // And nothing behind it claims a status, because nothing was recorded.
    expect(screen.queryByTestId("checkin-sync-status")).toBeNull();

    add.mockRestore();
  });
});

describe("which surface the check-in offers itself as", () => {
  it("takes a first answer from the card and leaves the row reporting the queue", async () => {
    const user = userEvent.setup();
    clearCheckinFlags(USER_ID);
    renderSection("metric");

    expect(screen.getByTestId("checkin-prompt")).toBeDefined();
    expect(screen.queryByTestId("checkin")).toBeNull();

    await openFromPrompt(user);
    await user.click(screen.getByTestId("checkin-sleepQuality-3"));
    await user.click(screen.getByTestId("save-checkin"));

    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Answered, the recommendation is spent and the row takes over — with the
    // queue's own word on where the answer is, which is the only honest one.
    expect(screen.queryByTestId("checkin-prompt")).toBeNull();
    expect(screen.getByTestId("checkin")).toBeDefined();
    await waitFor(() =>
      expect(screen.getByTestId("checkin-sync-status").textContent).not.toBe(""),
    );
  });

  it("does not ask again after a reload on the day it was answered", () => {
    // What the seeded flag stands for: a check-in queued from this device
    // earlier today, before the page was closed and opened again.
    renderSection("metric");

    expect(screen.getByTestId("checkin")).toBeDefined();
    expect(screen.queryByTestId("checkin-prompt")).toBeNull();
  });

  it("asks again the next day, however yesterday was answered", () => {
    clearCheckinFlags(USER_ID);
    seedCheckinDone(USER_ID, "2026-09-06");
    renderSection("metric");

    // A stored date rather than a flag is what makes this free: the day on
    // screen and the day answered simply stop matching at midnight.
    expect(screen.getByTestId("checkin-prompt")).toBeDefined();
    expect(screen.queryByTestId("checkin")).toBeNull();
  });

  it("keeps one account's answer from speaking for the next one on the phone", () => {
    clearCheckinFlags(USER_ID);
    clearCheckinFlags(OTHER_USER_ID);
    seedCheckinDone(OTHER_USER_ID, DATE);
    renderSection("metric", USER_ID);

    // localStorage is shared by every account that signs in here, so an
    // unsuffixed key would hide this user's check-in behind somebody else's.
    expect(screen.getByTestId("checkin-prompt")).toBeDefined();
    expect(screen.queryByTestId("checkin")).toBeNull();
  });

  it("still offers the check-in while the queue's owner is unknown", () => {
    // No provider, so there is no id to scope the flags to. Reading and writing
    // nothing is the safe answer: an extra card, never a swallowed one.
    expect(() => renderWithoutOwner("metric")).not.toThrow();
    expect(screen.getByTestId("checkin-prompt")).toBeDefined();
  });

  it("leaves the card up when the sheet is closed without an answer", async () => {
    const user = userEvent.setup();
    clearCheckinFlags(USER_ID);
    renderSection("metric");

    await openFromPrompt(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Nothing was queued, so nothing was answered — and the recommendation is
    // dismissed only by "Not today", never by walking away from the sheet.
    expect(await queuedOps()).toHaveLength(0);
    expect(screen.getByTestId("checkin-prompt")).toBeDefined();
  });

  it("puts the recommendation away for the day, and offers the row instead", async () => {
    const user = userEvent.setup();
    clearCheckinFlags(USER_ID);
    renderSection("metric");

    await user.click(screen.getByTestId("checkin-prompt-skip"));

    expect(screen.queryByTestId("checkin-prompt")).toBeNull();
    // Skipped is not refused: the row still opens the same sheet, and claims no
    // status because nothing has been queued.
    expect(screen.getByTestId("checkin")).toBeDefined();
    expect(screen.getByTestId("checkin-sync-status").textContent).toBe("");
  });

  it("remembers a 'Not today' across a reload for the rest of the day", () => {
    clearCheckinFlags(USER_ID);
    seedCheckinSkipped(USER_ID, DATE);
    renderSection("metric");

    // The skip is a stored date, like the answer: a fresh mount reads it back
    // rather than starting the day's recommendation over.
    expect(screen.queryByTestId("checkin-prompt")).toBeNull();
    expect(screen.getByTestId("checkin")).toBeDefined();
    expect(screen.getByTestId("checkin-sync-status").textContent).toBe("");
  });

  it("recommends again the day after a 'Not today'", () => {
    clearCheckinFlags(USER_ID);
    seedCheckinSkipped(USER_ID, "2026-09-06");
    renderSection("metric");

    expect(screen.getByTestId("checkin-prompt")).toBeDefined();
    expect(screen.queryByTestId("checkin")).toBeNull();
  });
});
