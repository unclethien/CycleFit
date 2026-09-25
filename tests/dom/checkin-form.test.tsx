import "fake-indexeddb/auto";

import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHECKIN_COPY, CheckinSection } from "@/features/today/checkin-form";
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
import type { CheckinRead } from "@/lib/checkins/contract";
import { listGroupOps, CHECKIN_QUEUE_GROUP } from "@/lib/offline/queue";
import { SYNC_STATUS_LABELS } from "@/lib/offline/sync-status";
import { queueCheckin } from "@/features/today/checkin-operation";
import { checkinKeys } from "@/lib/query/keys";
import {
  clearCheckinFlags,
  seedCheckinDone,
  seedCheckinSkipped,
} from "../fixtures/checkin-local-state";
import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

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
 *
 * The sheet is an editor over the day's answers, read from
 * `GET /api/checkins/[date]` and the queue. Offline by default here — the query
 * client is told so, which pauses that read exactly as a phone with no signal
 * would — so every field starts unknown; the cases about loaded answers go
 * online and answer the read themselves.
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

const ANSWERED: CheckinRead = {
  date: DATE,
  checkin: { energy: 2, soreness: 3, sleepQuality: 4, notes: "Tight hips" },
  bodyweightKg: 80,
};

/** One pending answer to the day's read, for the case that holds it back. */
type HeldRead = { resolve: (read: CheckinRead) => void };

let reads: string[] = [];
let answerRead: (url: string) => Promise<Response> = () =>
  Promise.reject(new TypeError("Failed to fetch"));
let account: FakeAccount | null = null;
let client: QueryClient;

function json(read: CheckinRead): Response {
  return new Response(JSON.stringify(read), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** Online, with the server answering the day's read with `read`. */
function serveRead(read: CheckinRead): void {
  onlineManager.setOnline(true);
  answerRead = () => Promise.resolve(json(read));
}

/** Online, with the day's read held until the case lets it go. */
function holdRead(): HeldRead {
  onlineManager.setOnline(true);
  const held: HeldRead = { resolve: () => {} };
  answerRead = () =>
    new Promise<Response>((resolve) => {
      held.resolve = (read) => resolve(json(read));
    });
  return held;
}

/**
 * The section as the signed-in layout mounts it: the sheet host inside the sync
 * provider and the query client, both of which the editor reads.
 */
function renderSection(unitSystem: "imperial" | "metric", userId = USER_ID) {
  return render(
    <QueryClientProvider client={client}>
      <SyncEngineProvider userId={userId}>
        <CheckinSection date={DATE} unitSystem={unitSystem} />
        <Sheets />
      </SyncEngineProvider>
    </QueryClientProvider>,
  );
}

/**
 * The check-in with nobody signed in yet, which is what the section sees while
 * the queue's owner is still unknown.
 */
function renderWithoutOwner(unitSystem: "imperial" | "metric") {
  return render(
    <QueryClientProvider client={client}>
      <CheckinSection date={DATE} unitSystem={unitSystem} />
      <Sheets />
    </QueryClientProvider>,
  );
}

function pressed(testId: string): boolean {
  return screen.getByTestId(testId).getAttribute("aria-pressed") === "true";
}

function saveButton(): HTMLButtonElement {
  return screen.getByTestId("save-checkin") as HTMLButtonElement;
}

function notesBox(): HTMLInputElement {
  return screen.getByTestId("checkin-notes") as HTMLInputElement;
}

function weightBox(): HTMLInputElement {
  return screen.getByTestId("checkin-bodyweight") as HTMLInputElement;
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
  client = new QueryClient();
  account = bindFakeAccount(USER_ID);
  reads = [];
  answerRead = () => Promise.reject(new TypeError("Failed to fetch"));
  // Offline for every test unless a case says otherwise: the write must not
  // depend on the request succeeding, and the day's read pauses.
  onlineManager.setOnline(false);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/checkins/")) {
        reads.push(url);
        return answerRead(url);
      }
      return Promise.reject(new TypeError("Failed to fetch"));
    }),
  );
});

afterEach(async () => {
  for (const userId of [USER_ID, OTHER_USER_ID]) clearCheckinFlags(userId);
  resetSyncEngine();
  resetUi();
  client.clear();
  account?.unbind();
  account = null;
  onlineManager.setOnline(true);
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

describe("editing what the day already holds", () => {
  it("shows the day's answers before offering to save, and sends only the change", async () => {
    const user = userEvent.setup();
    serveRead(ANSWERED);
    renderSection("metric");
    await openCheckin(user);

    await waitFor(() => expect(pressed("checkin-soreness-3")).toBe(true));
    expect(pressed("checkin-energy-2")).toBe(true);
    expect(pressed("checkin-sleepQuality-4")).toBe(true);
    expect(notesBox().value).toBe("Tight hips");
    expect(weightBox().value).toBe("80");
    expect(screen.queryByTestId("checkin-partial")).toBeNull();
    expect(reads).toEqual([`/api/checkins/${DATE}`]);

    // Nothing changed, so there is nothing to save — a save now would only
    // echo the server's answers back over whatever changed them meanwhile.
    expect(saveButton().disabled).toBe(true);

    await user.click(screen.getByTestId("checkin-energy-5"));
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    const [op] = await queuedOps();
    expect(op?.payload).toEqual({ date: DATE, energy: 5 });
  });

  it("says so when nothing could be loaded, and leaves the unknown answers alone", async () => {
    const user = userEvent.setup();
    renderSection("metric");
    await openCheckin(user);

    // Offline: the read is paused, so no field is known. None of them may look
    // like a blank the person could save over.
    expect(screen.getByTestId("checkin-partial").textContent).toContain(
      CHECKIN_COPY.unavailable,
    );
    for (const name of ["energy", "soreness", "sleepQuality"]) {
      expect(screen.getByTestId(`checkin-${name}-state`).textContent).toBe(
        CHECKIN_COPY.unchanged,
      );
    }
    expect(notesBox().getAttribute("placeholder")).toBe(CHECKIN_COPY.unchanged);
    expect(weightBox().getAttribute("placeholder")).toBe(CHECKIN_COPY.unchanged);
    expect(saveButton().disabled).toBe(true);

    // Tapped and tapped off: a blank over an answer nobody here has seen, so
    // still unchanged, and still nothing to save.
    await user.click(screen.getByTestId("checkin-soreness-2"));
    await user.click(screen.getByTestId("checkin-soreness-2"));
    expect(screen.getByTestId("checkin-soreness-state").textContent).toBe(
      CHECKIN_COPY.unchanged,
    );
    expect(saveButton().disabled).toBe(true);

    await user.click(screen.getByTestId("checkin-energy-4"));
    // Set, so no longer unchanged; the others still are.
    expect(screen.queryByTestId("checkin-energy-state")).toBeNull();
    expect(screen.getByTestId("checkin-soreness-state").textContent).toBe(
      CHECKIN_COPY.unchanged,
    );
    await user.click(saveButton());

    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    const [op] = await queuedOps();
    expect(op?.payload).toEqual({ date: DATE, energy: 4 });
  });

  it("reopened offline, shows the queued answer with its status and corrects one field", async () => {
    const user = userEvent.setup();
    renderSection("metric");

    await openCheckin(user);
    await user.click(screen.getByTestId("checkin-energy-4"));
    await user.click(screen.getByTestId("checkin-sleepQuality-2"));
    await user.click(saveButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // A fresh draft over the projection: the queued answers are known now, and
    // say where they are rather than claiming to be saved.
    await openCheckin(user);
    await waitFor(() => expect(pressed("checkin-energy-4")).toBe(true));
    expect(pressed("checkin-sleepQuality-2")).toBe(true);
    expect(screen.getByTestId("checkin-energy-state").textContent).toMatch(
      /^(Pending sync|Offline|Saving)$/,
    );
    expect(screen.getByTestId("checkin-soreness-state").textContent).toBe(
      CHECKIN_COPY.unchanged,
    );
    expect(saveButton().disabled).toBe(true);

    await user.click(screen.getByTestId("checkin-sleepQuality-3"));
    await user.click(saveButton());

    await waitFor(async () => expect(await queuedOps()).toHaveLength(2));
    const ops = await queuedOps();
    expect(ops.map((op) => op.payload)).toEqual([
      { date: DATE, energy: 4, sleepQuality: 2 },
      { date: DATE, sleepQuality: 3 },
    ]);
  });

  it("clears a known note as a null for the note alone", async () => {
    const user = userEvent.setup();
    serveRead(ANSWERED);
    renderSection("metric");
    await openCheckin(user);

    await waitFor(() => expect(notesBox().value).toBe("Tight hips"));
    await user.clear(notesBox());
    // Known and now blank: a deliberate clear, not an untouched field.
    expect(notesBox().getAttribute("placeholder")).toBe("Anything worth remembering");
    await user.click(saveButton());

    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    const [op] = await queuedOps();
    expect(op?.payload).toEqual({ date: DATE, notes: null });
  });

  it("keeps a weight the person emptied, and says so", async () => {
    const user = userEvent.setup();
    serveRead(ANSWERED);
    renderSection("metric");
    await openCheckin(user);

    await waitFor(() => expect(weightBox().value).toBe("80"));
    await user.clear(weightBox());

    expect(screen.getByTestId("checkin-bodyweight-kept").textContent).toBe(
      CHECKIN_COPY.weightKept,
    );
    // There is no deleting a reading, so an emptied box changes nothing.
    expect(saveButton().disabled).toBe(true);
  });

  it("keeps what was typed while the read was slow, and fills in the rest", async () => {
    const user = userEvent.setup();
    const held = holdRead();
    renderSection("metric");
    await openCheckin(user);

    expect(screen.getByTestId("checkin-loading").textContent).toBe(
      CHECKIN_COPY.loading,
    );
    await user.click(screen.getByTestId("checkin-energy-5"));
    await user.type(notesBox(), "Knee fine");

    await act(async () => held.resolve(ANSWERED));

    await waitFor(() => expect(pressed("checkin-soreness-3")).toBe(true));
    // The late answer filled the untouched fields and left the typed ones.
    expect(pressed("checkin-energy-5")).toBe(true);
    expect(pressed("checkin-energy-2")).toBe(false);
    expect(notesBox().value).toBe("Knee fine");
    expect(screen.queryByTestId("checkin-loading")).toBeNull();

    await user.click(saveButton());
    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    const [op] = await queuedOps();
    expect(op?.payload).toEqual({ date: DATE, energy: 5, notes: "Knee fine" });
  });

  it("does not reset a form being edited when a fresh read arrives", async () => {
    const user = userEvent.setup();
    serveRead(ANSWERED);
    renderSection("metric");
    await openCheckin(user);

    await waitFor(() => expect(notesBox().value).toBe("Tight hips"));
    await user.clear(notesBox());
    await user.type(notesBox(), "Hips better");

    // Another surface changed the day in the meantime, and the read is asked
    // again behind the open sheet.
    serveRead({
      ...ANSWERED,
      checkin: { energy: 1, soreness: 3, sleepQuality: 4, notes: "From the server" },
    });
    await act(() =>
      client.invalidateQueries({ queryKey: checkinKeys.detail(USER_ID, DATE) }),
    );

    await waitFor(() => expect(pressed("checkin-energy-1")).toBe(true));
    expect(notesBox().value).toBe("Hips better");

    await user.click(saveButton());
    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    const [op] = await queuedOps();
    expect(op?.payload).toEqual({ date: DATE, notes: "Hips better" });
  });

  it("asks again when the person retries a read that could not load", async () => {
    const user = userEvent.setup();
    renderSection("metric");
    await openCheckin(user);
    expect(screen.getByTestId("checkin-partial")).toBeDefined();

    serveRead(ANSWERED);
    await user.click(screen.getByTestId("checkin-retry-read"));

    await waitFor(() => expect(pressed("checkin-energy-2")).toBe(true));
    expect(notesBox().value).toBe("Tight hips");
    expect(screen.queryByTestId("checkin-partial")).toBeNull();
  });

  it("reports a parked check-in as failed, and work behind it as held back", async () => {
    const user = userEvent.setup();
    const store = inspect(USER_ID);
    // Another day's check-in parked by the server; the group halts on it.
    const parked = await queueCheckin(store, { date: "2026-09-06", energy: 1 });
    await store.pendingOps.update(parked.seq, {
      status: "failed",
      lastError: "Refused",
    });
    await queueCheckin(store, { date: DATE, soreness: 4 });
    const own = await queueCheckin(store, { date: DATE, notes: "Parked note" });
    await store.pendingOps.update(own.seq, { status: "failed", lastError: "Refused" });

    renderSection("metric");
    await openCheckin(user);

    await waitFor(() => expect(pressed("checkin-soreness-4")).toBe(true));
    expect(screen.getByTestId("checkin-blocked").textContent).toBe(
      CHECKIN_COPY.blocked,
    );
    // Shown, because a retry sends it — but never as saved.
    expect(notesBox().value).toBe("Parked note");
    expect(screen.getByTestId("checkin-notes-state").textContent).toBe("Sync failed");
  });
});

describe("blanks over answers nobody here has seen", () => {
  it("lets a late answer fill a note that was typed and emptied before it landed", async () => {
    const user = userEvent.setup();
    const held = holdRead();
    renderSection("metric");
    await openCheckin(user);

    await user.type(notesBox(), "x");
    await user.clear(notesBox());
    await user.click(screen.getByTestId("checkin-energy-5"));

    await act(async () => held.resolve(ANSWERED));

    // The emptied box was never an answer: the note the server has shows up,
    // and the person can clear it knowingly if they want to.
    await waitFor(() => expect(notesBox().value).toBe("Tight hips"));
    expect(pressed("checkin-energy-5")).toBe(true);

    await user.click(saveButton());
    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    const [op] = await queuedOps();
    expect(op?.payload).toEqual({ date: DATE, energy: 5 });
  });

  it("lets a reconnect fill a scale that was tapped on and off while offline", async () => {
    const user = userEvent.setup();
    renderSection("metric");
    await openCheckin(user);

    await user.click(screen.getByTestId("checkin-soreness-2"));
    await user.click(screen.getByTestId("checkin-soreness-2"));
    await user.click(screen.getByTestId("checkin-energy-5"));

    // Back online with the sheet still open: the paused read resumes.
    await act(async () => serveRead(ANSWERED));

    await waitFor(() => expect(pressed("checkin-soreness-3")).toBe(true));
    expect(screen.queryByTestId("checkin-soreness-state")).toBeNull();

    await user.click(saveButton());
    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    const [op] = await queuedOps();
    expect(op?.payload).toEqual({ date: DATE, energy: 5 });
    expect(op?.payload && "soreness" in (op.payload as object)).toBe(false);
  });
  it("gives back a late note the person's own typing had hidden, rather than clearing it", async () => {
    const user = userEvent.setup();
    const held = holdRead();
    renderSection("metric");
    await openCheckin(user);

    await user.type(notesBox(), "Knee");
    await act(async () => held.resolve(ANSWERED));

    // The read landed behind the typing, so the box rightly still says "Knee"
    // and the server's note has never been on screen.
    await waitFor(() => expect(screen.queryByTestId("checkin-partial")).toBeNull());
    expect(notesBox().value).toBe("Knee");

    await user.clear(notesBox());

    // Emptying it is not a clear of a note nobody saw: that note comes back.
    await waitFor(() => expect(notesBox().value).toBe("Tight hips"));
    expect(saveButton().disabled).toBe(true);

    await user.click(screen.getByTestId("checkin-energy-5"));
    await user.click(saveButton());
    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    const [op] = await queuedOps();
    expect(op?.payload).toEqual({ date: DATE, energy: 5 });
  });
});

describe("saving and revealing the status", () => {
  it("does not close the sheet or mark the day until the queue has been re-read", async () => {
    const user = userEvent.setup();
    const engine = getSyncEngine(USER_ID);
    if (engine === null) throw new Error("expected an engine in this environment");

    clearCheckinFlags(USER_ID);
    renderSection("metric");
    await openFromPrompt(user);

    let finishRefresh: () => void = () => {};
    const refresh = vi.spyOn(engine, "refreshState").mockImplementation(function (
      this: typeof engine,
    ) {
      return new Promise((resolve) => {
        finishRefresh = () => resolve(this.getState());
      });
    });

    await user.click(screen.getByTestId("checkin-energy-2"));
    await user.click(saveButton());
    await waitFor(async () => expect(await queuedOps()).toHaveLength(1));
    await waitFor(() => expect(refresh).toHaveBeenCalled());

    // Durable, but the engine has not re-read the queue: the status it would
    // show now is "Saved", so nothing may reveal it yet.
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByTestId("checkin-prompt")).toBeDefined();

    await act(async () => finishRefresh());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("checkin")).toBeDefined();

    refresh.mockRestore();
  });

  it("does not call a check-in saved when the queue could not be re-read after it", async () => {
    const user = userEvent.setup();
    const engine = getSyncEngine(USER_ID);
    if (engine === null) throw new Error("expected an engine in this environment");

    clearCheckinFlags(USER_ID);
    renderSection("metric");
    // Let the provider's own start-up read settle: the queue is empty, which the
    // engine reports as "Saved".
    await waitFor(() => expect(engine.getState().initialized).toBe(true));
    expect(engine.getState().status).toBe("saved");

    const refresh = vi
      .spyOn(engine, "refreshState")
      .mockRejectedValue(new Error("IndexedDB went away"));
    // Hold the drain's own re-read back too, so the engine's word stays the one
    // from before the write for as long as the test looks.
    const drain = vi.spyOn(engine, "triggerDrain").mockResolvedValue({
      sent: 0,
      reauthRequired: false,
      failedGroups: [],
      retryGroups: [],
    });

    await openFromPrompt(user);
    await user.click(screen.getByTestId("checkin-energy-2"));
    await user.click(saveButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The check-in exists only on this phone, so "Saved" would be a lie.
    expect(screen.getByTestId("checkin-sync-status").textContent).toBe(
      SYNC_STATUS_LABELS.pending,
    );

    refresh.mockRestore();
    drain.mockRestore();

    // The engine's next word is the one to show again, whatever it says. With
    // the queue emptied under it, that is an honest "Saved".
    await clearQueue();
    await act(async () => {
      await engine.refreshState();
    });
    expect(screen.getByTestId("checkin-sync-status").textContent).toBe(
      SYNC_STATUS_LABELS.saved,
    );
  });

  it("treats a queued check-in as queued even when the refresh fails", async () => {
    const user = userEvent.setup();
    const engine = getSyncEngine(USER_ID);
    if (engine === null) throw new Error("expected an engine in this environment");
    const refresh = vi
      .spyOn(engine, "refreshState")
      .mockRejectedValue(new Error("IndexedDB went away"));

    clearCheckinFlags(USER_ID);
    renderSection("metric");
    await openFromPrompt(user);
    await user.click(screen.getByTestId("checkin-energy-2"));
    await user.click(saveButton());

    // The write is durable, so the sheet closes and the day is answered; the
    // engine's next notification brings the status.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("checkin")).toBeDefined();
    expect(await queuedOps()).toHaveLength(1);

    refresh.mockRestore();
  });
});

describe("the details of an honest editor", () => {
  it("does not count a pound weight retyped exactly as shown as a change", async () => {
    const user = userEvent.setup();
    serveRead({ ...ANSWERED, bodyweightKg: 80.5 });
    renderSection("imperial");
    await openCheckin(user);

    await waitFor(() => expect(weightBox().value).toBe("177.45"));
    await user.clear(weightBox());
    await user.type(weightBox(), "177.45");

    expect(saveButton().disabled).toBe(true);
  });

  it("ties the markers to their questions for a screen reader", async () => {
    const user = userEvent.setup();
    renderSection("metric");
    await openCheckin(user);

    const group = screen.getByRole("group", { name: "Soreness" });
    const described = group.getAttribute("aria-describedby");
    expect(described).not.toBeNull();
    expect(document.getElementById(described ?? "")?.textContent).toBe(
      CHECKIN_COPY.unchanged,
    );
  });

  it("does not carry a typed weight into another account's check-in", async () => {
    const user = userEvent.setup();
    const view = renderSection("metric");
    await openCheckin(user);
    await user.type(weightBox(), "95");

    view.rerender(
      <QueryClientProvider client={client}>
        <SyncEngineProvider userId={OTHER_USER_ID}>
          <CheckinSection date={DATE} unitSystem="metric" />
          <Sheets />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(weightBox().value).toBe(""));
    expect(saveButton().disabled).toBe(true);
  });
});
