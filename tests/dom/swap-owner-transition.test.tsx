import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CoachProposalReview } from "@/features/coach/coach-proposal-review";
import {
  SwapDaysControl,
  type SwapDayChoice,
} from "@/features/cycles/swap-days-control";
import {
  resetSyncEngine,
  SyncEngineProvider,
  useSyncEngine,
} from "@/features/offline/sync-engine-provider";
import { Sheets } from "@/features/ui/sheets";
import { resetUi } from "@/features/ui/sheet-store";
import {
  createOfflineDb,
  offlineDatabaseName,
  readSnapshot,
  writeSnapshot,
  type OfflineDb,
} from "@/lib/offline/db";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

/**
 * Signing out mid-download, through the provider that really publishes identity.
 *
 * The other two suites replace `useSyncEngine` with a mutable object. That is
 * the right seam for everything they pin, but it cannot show an account
 * transition: assigning the object's fields re-renders nothing, so the
 * component keeps the pair it captured and the assignment could be deleted
 * without changing the result.
 *
 * So these render through the real `SyncEngineProvider` and change its `userId`
 * — the one input the app changes when somebody else signs in. The provider
 * derives the engine, the database and the queue owner from it together, and a
 * probe below records what the tree actually observed, so nothing is released
 * until the next account is genuinely the one on screen.
 *
 * What these pin, exactly: a real mid-download sign-in does not send the
 * departing account's plan into the arriving account's database, and does not
 * warn the arriving account about a plan that was never theirs.
 *
 * What they do NOT pin, said plainly because it would be easy to assume
 * otherwise: they are not a test of the `owner_changed` fence. Both still pass
 * with `owner` removed from the refresh entirely — verified by doing it. The
 * in-flight request captured its database and its owner together, so after a
 * faithful transition the two still agree and the fence has nothing to catch.
 * The branch itself is covered where a caller really can hold a mismatched
 * pair: see "the queue owner no longer matches this device's database" in
 * swap-days-control.test.tsx and coach-proposal-review.test.tsx.
 */

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const OWNER = "01936b3c-0000-7000-8000-0000000000a1";
const NEXT_OWNER = "01936b3c-0000-7000-8000-0000000000a2";
const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000c1";
const REQUEST = "01936b3c-0000-7000-8000-0000000000b1";
const PROPOSAL = "01936b3c-0000-7000-8000-0000000000b2";
const HASH = "b".repeat(64);
const START = "2026-09-07";
const DAY = (n: number) => `01936b3c-0000-7000-8000-0000000000d${String(n)}`;

function dateAt(offset: number): string {
  const date = new Date(`${START}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

const WORKOUTS = [0, 1, 3, 7, 8, 10];

function days(): SwapDayChoice[] {
  return Array.from({ length: 14 }, (_, dayOffset) => ({
    date: dateAt(dayOffset),
    dayOffset,
    name: WORKOUTS.includes(dayOffset) ? `Workout ${String(dayOffset)}` : null,
    isRest: !WORKOUTS.includes(dayOffset),
    started: false,
    inPast: false,
  }));
}

const swapPreview = {
  kind: "swap" as const,
  cycleId: CYCLE_ID,
  expectedRevision: 3,
  contextHash: HASH,
  today: START,
  previewOnly: true as const,
  dates: [dateAt(1), dateAt(8)] as [string, string],
  moves: [
    {
      workoutDayId: DAY(1),
      name: "Workout 1",
      isRest: false,
      fromOffset: 1,
      toOffset: 8,
      fromDate: dateAt(1),
      toDate: dateAt(8),
      landsInPast: false,
    },
    {
      workoutDayId: DAY(8),
      name: "Workout 8",
      isRest: false,
      fromOffset: 8,
      toOffset: 1,
      fromDate: dateAt(8),
      toDate: dateAt(1),
      landsInPast: false,
    },
  ],
  unavailableDates: [],
  requiresAvailabilityConfirmation: false,
};

const appliedSwap = {
  kind: "swap",
  cycleId: CYCLE_ID,
  appliedAt: "2026-09-07T15:00:00.000Z",
  revision: 4,
  today: START,
  dates: [dateAt(1), dateAt(8)],
  moves: [
    {
      workoutDayId: DAY(1),
      fromDate: dateAt(1),
      toDate: dateAt(8),
      landsInPast: false,
    },
    {
      workoutDayId: DAY(8),
      fromDate: dateAt(8),
      toDate: dateAt(1),
      landsInPast: false,
    },
  ],
  unavailableDates: [],
};

const swapProposal = () => ({
  proposalId: PROPOSAL,
  requestId: REQUEST,
  kind: "swap" as const,
  cycleId: CYCLE_ID,
  expectedRevision: 3,
  contextHash: HASH,
  reason: "You missed Tuesday and Friday is clear.",
  preview: swapPreview,
});

function snapshotNamed(name: string) {
  return workoutSnapshotSchema.parse({
    activeSession: null,
    todayPlan: {
      cycleId: CYCLE_ID,
      planRevision: 4,
      cycleStartsOn: START,
      date: dateAt(1),
      dayOffset: 1,
      workoutDayId: DAY(1),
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

let opened: OfflineDb[] = [];

/** A handle of this test's own, so reads do not depend on the app's singleton. */
function handleFor(owner: string): OfflineDb {
  const db = createOfflineDb(offlineDatabaseName(owner));
  opened.push(db);
  return db;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * The download, held open until this test decides the account has changed.
 *
 * `started` resolves when the request is out, which is the moment the pair it
 * will commit under has been captured.
 */
function heldSnapshot(name: string) {
  let release: () => void = () => {};
  let began: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });

  return {
    started,
    respond: (): Promise<Response> => {
      began();
      return new Promise<Response>((resolve) => {
        release = () => resolve(json(snapshotNamed(name)));
      });
    },
    release: () => release(),
  };
}

function stubNetwork(snapshot: () => Promise<Response> | Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/workouts/snapshot")) return Promise.resolve(snapshot());
      if (url === `/api/cycles/${CYCLE_ID}/changes/preview`)
        return Promise.resolve(json({ preview: swapPreview }));
      if (url === `/api/cycles/${CYCLE_ID}/changes`) {
        // The control mints the request id, so the server echoes back the one
        // it was actually sent — a fixed id here would be a different request.
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        return Promise.resolve(
          json({
            replayed: false,
            request: {
              requestId: (body as { requestId: string }).requestId,
              kind: "swap",
              status: "pending",
            },
          }),
        );
      }
      if (url === `/api/cycles/${CYCLE_ID}/changes/apply`)
        return Promise.resolve(json({ replayed: false, result: appliedSwap }));

      throw new Error(`unexpected ${url}`);
    }),
  );
}

/**
 * Records the identity the tree is actually being given.
 *
 * Without this the release could happen before React had re-rendered under the
 * new user, and the test would be asserting on a transition that had not
 * occurred yet — which is exactly the gap that made the previous versions of
 * these tests vacuous.
 */
const observed: string[] = [];
function IdentityProbe() {
  const { queueOwnerId } = useSyncEngine();
  if (observed.at(-1) !== queueOwnerId) observed.push(queueOwnerId ?? "none");
  return null;
}

function renderUnder(userId: string, child: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <SyncEngineProvider userId={userId}>
        <IdentityProbe />
        {child}
        <Sheets />
      </SyncEngineProvider>
    </QueryClientProvider>,
  );
  return {
    user: userEvent.setup(),
    signIn: (next: string) =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <SyncEngineProvider userId={next}>
            <IdentityProbe />
            {child}
            <Sheets />
          </SyncEngineProvider>
        </QueryClientProvider>,
      ),
  };
}

/** Picks a date through the row's option sheet, the way a tap would. */
async function pick(
  user: ReturnType<typeof userEvent.setup>,
  which: "first" | "second",
  offset: number,
) {
  await user.click(screen.getByTestId(`swap-${which}`));
  await user.click(await screen.findByTestId(`pick-swap-${which}-${dateAt(offset)}`));
}

beforeEach(() => {
  observed.length = 0;
  resetUi();
  router.refresh.mockClear();
  router.push.mockClear();
});

afterEach(async () => {
  resetSyncEngine();
  vi.unstubAllGlobals();
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("signing out while a swap is still downloading", () => {
  it("leaves the next account's database untouched when the plan screen swapped", async () => {
    const previous = handleFor(OWNER);
    await writeSnapshot(previous, snapshotNamed("Plan before the swap"));
    const next = handleFor(NEXT_OWNER);

    const held = heldSnapshot("Swapped plan");
    stubNetwork(held.respond);

    const { user, signIn } = renderUnder(
      OWNER,
      <SwapDaysControl
        cycleId={CYCLE_ID}
        revision={3}
        startsOn={START}
        days={days()}
      />,
    );

    await pick(user, "first", 1);
    await pick(user, "second", 8);
    // Both dates are chosen, so the only thing still holding the button is the
    // real engine finishing its first state read.
    await waitFor(() =>
      expect(screen.getByTestId("swap-days-preview").hasAttribute("disabled")).toBe(
        false,
      ),
    );
    await user.click(screen.getByTestId("swap-days-preview"));
    await user.click(await screen.findByTestId("swap-days-confirm"));
    await screen.findByTestId("swap-days-done");
    await held.started;

    // Somebody else signs in. This is the app's own input, not a field poked on
    // a mock: the provider re-derives the engine, the database and the queue
    // owner from it and republishes all three.
    act(() => {
      signIn(NEXT_OWNER);
    });
    // Proof the tree really is the next account before anything is released.
    await waitFor(() => expect(observed.at(-1)).toBe(NEXT_OWNER));
    expect(observed).toEqual([OWNER, NEXT_OWNER]);

    await act(async () => {
      held.release();
      await Promise.resolve();
    });

    // The departing account's own plan reaches the departing account's own
    // database. It is their data and their queue; the fence was never about
    // denying them that.
    await waitFor(async () =>
      expect((await readSnapshot(previous))?.todayPlan?.name).toBe("Swapped plan"),
    );
    // The account now signed in holds nothing. Not a stale row, not an empty
    // snapshot written over theirs.
    expect(await readSnapshot(next)).toBeNull();
    // And they are not warned about a plan that was never theirs.
    expect(screen.queryByTestId("swap-days-offline-stale")).toBeNull();
    expect(screen.queryByTestId("swap-days-error")).toBeNull();
  });

  it("leaves the next account's database untouched when the coach review swapped", async () => {
    const previous = handleFor(OWNER);
    await writeSnapshot(previous, snapshotNamed("Plan before the swap"));
    const next = handleFor(NEXT_OWNER);

    const held = heldSnapshot("Plan after the swap");
    stubNetwork(held.respond);

    const { user, signIn } = renderUnder(
      OWNER,
      <CoachProposalReview proposal={swapProposal()} coachName="Kai" />,
    );

    await waitFor(() =>
      expect(
        screen.getByTestId("coach-proposal-approve").hasAttribute("disabled"),
      ).toBe(false),
    );
    await user.click(screen.getByTestId("coach-proposal-approve"));
    await held.started;

    act(() => {
      signIn(NEXT_OWNER);
    });
    await waitFor(() => expect(observed.at(-1)).toBe(NEXT_OWNER));
    expect(observed).toEqual([OWNER, NEXT_OWNER]);

    await act(async () => {
      held.release();
      await Promise.resolve();
    });

    await waitFor(async () =>
      expect((await readSnapshot(previous))?.todayPlan?.name).toBe(
        "Plan after the swap",
      ),
    );
    expect(await readSnapshot(next)).toBeNull();
    expect(screen.queryByTestId("coach-proposal-offline-stale")).toBeNull();
    expect(screen.queryByTestId("coach-proposal-error")).toBeNull();
  });
});
