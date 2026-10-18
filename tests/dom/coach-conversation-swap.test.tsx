import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CoachHost } from "@/features/coach/coach-host";
import { resetCoachPanel } from "@/features/coach/coach-panel-store";
import { CoachScreen } from "@/features/coach/coach-screen";
import {
  createOfflineDb,
  offlineDatabaseName,
  readSnapshot,
  writeSnapshot,
  type OfflineDb,
} from "@/lib/offline/db";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";
import { accountWrapper } from "../fixtures/account-provider";

/**
 * An approved swap, through the conversation that actually owns the review.
 *
 * The review card does not decide how long it stays on screen: it tells the
 * conversation the user settled, and the conversation drops the proposal, which
 * unmounts the card. So a card tested on its own cannot show what a person sees
 * — with no `onSettled` there is nothing to unmount it, and a warning written
 * after approval appears in a component the real app has already removed.
 *
 * These mount `CoachHost`, which is what the `(app)` layout mounts, and let it
 * mount the conversation and the review beneath it. What is pinned: an approved
 * swap whose download has not landed keeps its warning and its retry where they
 * can be seen, the approve button is gone so the same change cannot be applied
 * twice, and the card leaves only when the plan is on this device or the user
 * puts it away.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
// The conversation is a lazily loaded chunk in the app; here it is already
// loaded, because these cases are about what it does, not how it arrives.
vi.mock("next/dynamic", async () =>
  (await import("../fixtures/eager-dynamic")).eagerCoachConversation(),
);

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/coach",
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const OWNER = "01936b3c-0000-7000-8000-00000000e001";

const sync = vi.hoisted(() => ({
  db: null as unknown,
  queueOwnerId: "01936b3c-0000-7000-8000-00000000e001" as string | null,
  state: {
    initialized: true,
    status: "saved",
    pendingCount: 0,
    reauthRequired: false,
    reachable: true,
  },
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(async () => sync.state),
    triggerDrain: vi.fn(async () => {}),
    getState: () => sync.state,
  },
}));
vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

const THREAD = "01936b3c-0000-7000-8000-00000000e002";
const REPLY = "01936b3c-0000-7000-8000-00000000e003";
const REQUEST = "01936b3c-0000-7000-8000-00000000e004";
const PROPOSAL = "01936b3c-0000-7000-8000-00000000e005";
const CYCLE = "01936b3c-0000-7000-8000-00000000e006";
/*
 * A second turn, with its own identities. The point of the race below is that
 * the two offers are genuinely different rows, so a settlement that names one
 * of them can be told apart from the other.
 */
const REPLY_B = "01936b3c-0000-7000-8000-00000000e009";
const REQUEST_B = "01936b3c-0000-7000-8000-00000000e00a";
const PROPOSAL_B = "01936b3c-0000-7000-8000-00000000e00b";
const DAY_A = "01936b3c-0000-7000-8000-00000000e007";
const DAY_B = "01936b3c-0000-7000-8000-00000000e008";
const AT = "2026-09-07T10:00:00.000Z";
const HASH = "c".repeat(64);

let opened: OfflineDb[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const thread = () => ({ id: THREAD, cycleId: CYCLE, createdAt: AT, updatedAt: AT });

const reply = (
  text: string,
  identity = { id: REPLY, requestId: REQUEST, proposalId: PROPOSAL },
) => ({
  id: identity.id,
  threadId: THREAD,
  requestId: identity.requestId,
  role: "assistant" as const,
  text,
  status: "completed" as const,
  deadlineAt: null,
  aiRunId: null,
  proposalId: identity.proposalId,
  createdAt: AT,
  completedAt: AT,
});

/** The swap the coach proposes, as the send response carries it. */
const swapProposal = (
  identity = { proposalId: PROPOSAL, requestId: REQUEST },
  reason = "You missed Tuesday and Friday is clear.",
) => ({
  proposalId: identity.proposalId,
  requestId: identity.requestId,
  kind: "swap" as const,
  cycleId: CYCLE,
  expectedRevision: 3,
  contextHash: HASH,
  reason,
  preview: {
    kind: "swap" as const,
    cycleId: CYCLE,
    expectedRevision: 3,
    contextHash: HASH,
    today: "2026-09-07",
    previewOnly: true,
    dates: ["2026-09-08", "2026-09-11"],
    moves: [
      {
        workoutDayId: DAY_A,
        name: "Upper",
        isRest: false,
        fromOffset: 1,
        toOffset: 4,
        fromDate: "2026-09-08",
        toDate: "2026-09-11",
        landsInPast: false,
      },
      {
        workoutDayId: DAY_B,
        name: "Lower",
        isRest: false,
        fromOffset: 4,
        toOffset: 1,
        fromDate: "2026-09-11",
        toDate: "2026-09-08",
        landsInPast: false,
      },
    ],
    unavailableDates: [],
    requiresAvailabilityConfirmation: false,
  },
});

/** The applied swap the server answers an approval with. */
const appliedSwap = {
  kind: "swap",
  cycleId: CYCLE,
  appliedAt: "2026-09-07T15:00:00.000Z",
  revision: 4,
  today: "2026-09-07",
  dates: ["2026-09-08", "2026-09-11"],
  moves: [
    {
      workoutDayId: DAY_A,
      fromDate: "2026-09-08",
      toDate: "2026-09-11",
      landsInPast: false,
    },
    {
      workoutDayId: DAY_B,
      fromDate: "2026-09-11",
      toDate: "2026-09-08",
      landsInPast: false,
    },
  ],
  unavailableDates: [],
};

/** A snapshot whose plan name says which copy of the plan it is. */
function snapshotNamed(name: string) {
  return workoutSnapshotSchema.parse({
    activeSession: null,
    todayPlan: {
      cycleId: CYCLE,
      planRevision: 4,
      cycleStartsOn: "2026-09-07",
      date: "2026-09-08",
      dayOffset: 1,
      workoutDayId: DAY_A,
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

function ownerDb(owner = OWNER): OfflineDb {
  const db = createOfflineDb(offlineDatabaseName(owner));
  opened.push(db);
  return db;
}

/**
 * The whole turn: a thread, a reply carrying a swap, and an approval.
 *
 * `snapshot` is the seam each test controls — it is the download whose failure
 * is the point, and every other route answers the same way throughout.
 */
/**
 * `turns` is what each successive send answers with, so a test can put a second
 * offer on screen while the first one's download is still unfinished. Later
 * sends repeat the last turn.
 */
function stubNetwork(
  snapshot: () => Response | Promise<Response>,
  turns: {
    message: ReturnType<typeof reply>;
    proposal: ReturnType<typeof swapProposal>;
  }[] = [
    {
      message: reply("Swap them and keep the week intact."),
      proposal: swapProposal(),
    },
  ],
) {
  let sends = 0;
  let applies = 0;

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";

      if (url.startsWith("/api/workouts/snapshot")) return Promise.resolve(snapshot());
      if (url === "/api/coach/threads" && method === "GET")
        return Promise.resolve(json({ threads: [thread()] }));
      if (url === `/api/coach/threads/${THREAD}` && method === "GET")
        return Promise.resolve(json({ thread: thread(), messages: [] }));
      if (url === `/api/coach/threads/${THREAD}/messages` && method === "POST") {
        const turn = turns[Math.min(sends, turns.length - 1)]!;
        sends += 1;
        return Promise.resolve(
          json({ replayed: false, message: turn.message, proposal: turn.proposal }),
        );
      }
      if (url === `/api/cycles/${CYCLE}/changes/apply` && method === "POST") {
        applies += 1;
        return Promise.resolve(json({ replayed: false, result: appliedSwap }));
      }

      throw new Error(`unexpected ${method} ${url}`);
    }),
  );

  return { applies: () => applies };
}

/** The layout's own pair: the route hands the host what the server verified. */
function renderConversation() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <CoachScreen userId={OWNER} coachName="Kai" aiEnabled />
      <CoachHost />
    </QueryClientProvider>,
    { wrapper: accountWrapper(OWNER) },
  );
  return userEvent.setup();
}

/** Asks, and waits for the review the reply carries. */
async function askForSwap(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId("coach-input"), "Can I move Tuesday?");
  await user.click(screen.getByTestId("coach-send"));
  await screen.findByTestId("coach-proposal-approve");
}

beforeEach(() => {
  resetCoachPanel();
  router.refresh.mockClear();
  router.push.mockClear();
  sync.db = null;
  sync.queueOwnerId = OWNER;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("an approved swap inside the real conversation", () => {
  it("leaves the review when the plan reaches this device", async () => {
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;
    stubNetwork(() => json(snapshotNamed("Plan after the swap")));

    const user = renderConversation();
    await askForSwap(user);
    await user.click(screen.getByTestId("coach-proposal-approve"));

    // The ordinary path is unchanged: downloaded, so the card goes.
    await waitFor(() => expect(screen.queryByTestId("coach-proposal")).toBeNull());
    expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan after the swap");
  });

  it("keeps the warning and its retry on screen when the download fails", async () => {
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;
    let attempts = 0;
    stubNetwork(() => {
      attempts += 1;
      // Lost signal between the approval and the download, then regained.
      if (attempts === 1) return json({ error: { message: "offline" } }, 503);
      return json(snapshotNamed("Plan after the swap"));
    });

    const user = renderConversation();
    await askForSwap(user);
    await user.click(screen.getByTestId("coach-proposal-approve"));

    // This is the regression: the conversation drops the proposal the moment it
    // is told, so telling it before the download finished removed the component
    // the warning was about to be written into. The user saw a toast and
    // nothing else, on a device still holding the old days.
    const stale = await screen.findByTestId("coach-proposal-offline-stale");
    expect(stale.textContent).toContain("could not download");
    expect(screen.getByTestId("coach-proposal-settled").textContent).toContain(
      "Applied",
    );
    // Applied is applied: no error, and nothing offering to apply it again.
    expect(screen.queryByTestId("coach-proposal-error")).toBeNull();
    expect(screen.queryByTestId("coach-proposal-approve")).toBeNull();
    expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan before the swap");

    // The retry downloads and nothing more — and once the device holds the
    // plan, the review finally leaves.
    await user.click(screen.getByTestId("coach-proposal-offline-retry"));
    await waitFor(async () =>
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan after the swap"),
    );
    await waitFor(() => expect(screen.queryByTestId("coach-proposal")).toBeNull());

    // One approval reached the server across both attempts. The retry asked for
    // the plan; it did not approve anything a second time.
    const fetchMock = globalThis.fetch as unknown as {
      mock: { calls: [string, RequestInit?][] };
    };
    const approvals = fetchMock.mock.calls.filter(([url]) =>
      url.endsWith("/changes/apply"),
    );
    expect(approvals).toHaveLength(1);
  });

  it("lets a device with no signal put the warning away without approving again", async () => {
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;
    // Still offline on the retry: a phone out of signal for the rest of the
    // conversation must not be stuck with this card forever.
    stubNetwork(() => json({ error: { message: "offline" } }, 503));

    const user = renderConversation();
    await askForSwap(user);
    await user.click(screen.getByTestId("coach-proposal-approve"));
    await screen.findByTestId("coach-proposal-offline-stale");

    await user.click(screen.getByTestId("coach-proposal-offline-retry"));
    // A failed retry keeps the warning rather than quietly dropping it.
    await waitFor(() =>
      expect(screen.getByTestId("coach-proposal-offline-stale")).toBeTruthy(),
    );

    // Dismissing is the user's own decision, and never automatic — the failure
    // has to be readable before it can be put away.
    await user.click(screen.getByTestId("coach-proposal-offline-dismiss"));
    await waitFor(() => expect(screen.queryByTestId("coach-proposal")).toBeNull());
    expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan before the swap");
  });

  it("does not hold the review open for a change that has no offline copy to go stale", async () => {
    // No queue on this device at all. There is nothing to download into, so
    // the review settles the way it always did.
    sync.db = null;
    stubNetwork(() => json(snapshotNamed("Plan after the swap")));

    const user = renderConversation();
    await askForSwap(user);
    await act(async () => {
      await user.click(screen.getByTestId("coach-proposal-approve"));
    });

    await waitFor(() => expect(screen.queryByTestId("coach-proposal")).toBeNull());
  });

  /*
   * The conversation stays usable while a swap finishes downloading, so the
   * next offer can arrive before the last one has settled.
   *
   * Nothing stops the user asking another question while a retry is out — the
   * composer is gated on sending and being offline, not on the review. So an
   * old download can finish after a new proposal is already on screen, and a
   * settlement that simply cleared "whatever is current" would take that newer
   * review away unapproved. The user would never see what the coach had just
   * offered, and the only trace would be a card that vanished.
   */
  it("keeps a newer proposal when an older swap's download finally lands", async () => {
    const db = ownerDb();
    await writeSnapshot(db, snapshotNamed("Plan before the swap"));
    sync.db = db;

    let attempts = 0;
    let releaseRetry: () => void = () => {};
    let retryStarted: () => void = () => {};
    const retryIsOut = new Promise<void>((resolve) => {
      retryStarted = resolve;
    });

    const network = stubNetwork(() => {
      attempts += 1;
      // The approval's own download fails, which is what puts the warning
      // and its retry on screen.
      if (attempts === 1) return json({ error: { message: "offline" } }, 503);
      // The retry is held open, so the second turn can arrive underneath it.
      retryStarted();
      return new Promise<Response>((resolve) => {
        releaseRetry = () => resolve(json(snapshotNamed("Plan after swap A")));
      });
    }, [
      {
        message: reply("Swap them and keep the week intact."),
        proposal: swapProposal(),
      },
      {
        message: reply("Thursday works too.", {
          id: REPLY_B,
          requestId: REQUEST_B,
          proposalId: PROPOSAL_B,
        }),
        proposal: swapProposal(
          { proposalId: PROPOSAL_B, requestId: REQUEST_B },
          "Thursday is clear as well.",
        ),
      },
    ]);

    const user = renderConversation();

    // --- swap A: approved, download failed, retry started and held ---------
    await askForSwap(user);
    await user.click(screen.getByTestId("coach-proposal-approve"));
    await screen.findByTestId("coach-proposal-offline-stale");
    await user.click(screen.getByTestId("coach-proposal-offline-retry"));
    await retryIsOut;

    // --- the user asks again, and swap B arrives while A is still out ------
    await user.type(screen.getByTestId("coach-input"), "What about Thursday?");
    await user.click(screen.getByTestId("coach-send"));
    await screen.findByTestId("coach-proposal-approve");
    expect(screen.getByTestId("coach-proposal-reason").textContent).toContain(
      "Thursday is clear as well.",
    );

    // --- A's download finally lands, long after its review left the screen -
    await act(async () => {
      releaseRetry();
      await Promise.resolve();
    });
    // It really did complete: A's plan reached the device.
    await waitFor(async () =>
      expect((await readSnapshot(db))?.todayPlan?.name).toBe("Plan after swap A"),
    );

    // B is still there to be approved. This is the whole point: the settlement
    // belonged to A, so it may not take B off screen.
    expect(screen.getByTestId("coach-proposal-approve")).toBeTruthy();
    expect(screen.getByTestId("coach-proposal-reason").textContent).toContain(
      "Thursday is clear as well.",
    );
    // And nothing was applied a second time: only A was ever approved.
    expect(network.applies()).toBe(1);
  });
});
