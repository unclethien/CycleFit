import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { WorkoutCard } from "@/features/today/workout-card";
import { getOfflineDb } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";

/**
 * Today's workout card.
 *
 * The card is the entry point to the one flow that has to survive no network,
 * so what matters here is less how it looks than what reaches disk before it
 * navigates — and that it renders from the cached snapshot at all.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/today",
}));

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e2";

/**
 * A fresh user — and therefore a fresh queue — per test.
 *
 * The offline database is named after the user, and Dexie's delete is
 * asynchronous: tearing down a shared name lets the deletion land inside the
 * next test and wipe a snapshot it had just written. Distinct names make the
 * isolation structural instead of a matter of timing.
 */
let userId: string;

function plannedExercise() {
  return {
    id: newOperationId(),
    exerciseId: EXERCISE_ID,
    position: 0,
    groupId: null,
    groupPosition: null,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: 120,
    progressionStrategy: "linear",
    note: null,
    previousPerformance: null,
    prescription: null,
  };
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    activeSession: null,
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: newOperationId(),
      name: "Lower A",
      isRest: false,
      estimatedMinutes: 55,
      notes: null,
      groups: [],
      plannedExercises: [plannedExercise()],
    },
    exerciseNames: [{ id: EXERCISE_ID, name: "Back Squat", modality: "strength" }],
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
    ...overrides,
  };
}

/**
 * The snapshot answers; the operations endpoint does not.
 *
 * A stub that returned 200 for every URL would let the drain believe it had
 * delivered `start_session`, empty the queue, and make every assertion about
 * queued work depend on whether the drain happened to run first. Refusing the
 * ops endpoint is also the state these tests are about: a workout begun with no
 * network, still on the phone.
 */
function renderCard(body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/workouts/ops")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }

      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <SyncEngineProvider userId={userId}>
        <WorkoutCard />
      </SyncEngineProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  router.push.mockClear();
  userId = newOperationId();
});

afterEach(() => {
  // No delete: each test owns a differently-named database, so there is nothing
  // to clean up between them — and Dexie's delete is asynchronous enough that
  // tearing one down here landed inside the next test instead.
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("today's workout card", () => {
  it("shows the planned workout with its exercises", async () => {
    renderCard(snapshot());

    expect(await screen.findByTestId("today-workout")).toBeDefined();
    expect(screen.getByText("Lower A")).toBeDefined();
    expect(screen.getByText("Back Squat")).toBeDefined();
    expect(screen.getByText("3 × 5-8")).toBeDefined();
  });

  it("writes the session to the queue before it navigates", async () => {
    renderCard(snapshot());

    await userEvent.click(await screen.findByTestId("start-workout"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    /**
     * The order is the point, not the fact of the write. OFFLINE_SYNC.md §4
     * requires the mutation to be durable before the UI moves on — a navigation
     * that happened first would leave a workout that exists only in the router's
     * history if the tab died in between.
     */
    const queued = await listAllOps(getOfflineDb(userId));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.kind).toBe("start_session");
  });

  it("leaves the cached snapshot alone when a workout starts", async () => {
    renderCard(snapshot());

    await userEvent.click(await screen.findByTestId("start-workout"));
    await waitFor(() => expect(router.push).toHaveBeenCalled());

    /**
     * OFFLINE_SYNC.md §2: the snapshot is server truth and is never merged with
     * pending operations. Writing the new session here instead would be lost —
     * a refresh landing before the queue drains reads `activeSession: null`
     * from a server that has not seen `start_session` yet, and overwrites the
     * workout in progress. `resolveActiveSession` reads the queue alongside.
     */
    const cached = await getOfflineDb(userId).snapshot.get("activeSession");

    expect(cached?.value).toBeNull();
  });

  it("shows the queued workout as in progress before it has drained", async () => {
    renderCard(snapshot());

    await userEvent.click(await screen.findByTestId("start-workout"));

    // The whole point of the queue read: offline, this session exists nowhere
    // else, and the card must still offer to resume it rather than to start
    // a second one.
    expect(await screen.findByTestId("resume-workout")).toBeDefined();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("offers to resume rather than restart when a session is already open", async () => {
    renderCard(
      snapshot({
        activeSession: {
          id: newOperationId(),
          cycleId: null,
          workoutDayId: null,
          startedAt: "2026-08-29T15:00:00.000Z",
          timezone: "America/Chicago",
          energy: null,
          soreness: null,
          notes: null,
          exerciseLogs: [],
        },
      }),
    );

    expect(await screen.findByTestId("resume-workout")).toBeDefined();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("offers a shorter version below Start without changing what Start does", async () => {
    renderCard(snapshot());

    const start = await screen.findByTestId("start-workout");
    const shorter = screen.getByTestId("workout-duration-open");

    // Below Start, which is what says the full workout is still the offer.
    expect(
      start.compareDocumentPosition(shorter) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await userEvent.click(start);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    /**
     * An ordinary start is still an ordinary start. The whole day is accepted
     * and the frozen context stays at version 1 — a Start that had quietly
     * become a shorter-workout start would log less than the plan asked for
     * and record no reason for it.
     */
    const [queued] = await listAllOps(getOfflineDb(userId));
    const payload = queued?.payload as {
      startContext: {
        version: number;
        acceptedSlotIds: string[];
        baseSlots: unknown[];
      };
    };
    expect(payload.startContext.version).toBe(1);
    expect(payload.startContext.acceptedSlotIds).toHaveLength(
      payload.startContext.baseSlots.length,
    );
  });

  it("asks for one online refresh when the cached plan carries no proof", async () => {
    renderCard(snapshot());

    await userEvent.click(await screen.findByTestId("workout-duration-open"));

    expect(screen.getByTestId("workout-duration-unavailable")).toBeDefined();
    expect(screen.queryByTestId("workout-duration-preview")).toBeNull();
  });

  it("says a rest day is a rest day rather than offering a workout", async () => {
    renderCard(
      snapshot({
        todayPlan: { ...snapshot().todayPlan, isRest: true, plannedExercises: [] },
      }),
    );

    expect(await screen.findByTestId("today-workout-rest")).toBeDefined();
    expect(screen.queryByTestId("start-workout")).toBeNull();
    // Nothing to shorten either: a rest day is not a short workout.
    expect(screen.queryByTestId("workout-duration")).toBeNull();
  });
});
