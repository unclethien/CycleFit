import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { dayDate } from "@/lib/cycles/describe";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The Start tab with no workout under way.
 *
 * `/workout` is a destination in its own right — the tab bar points at it — so
 * arriving with nothing in progress has to offer the thing the user came to do.
 * It used to say "No workout in progress" and link back to Today, which made
 * the tab a detour rather than a way in.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/workout",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000c2";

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
 * Same shape the Today card's suite uses, and for the same reason: a drain that
 * believed it had delivered `start_session` would empty the queue underneath
 * the assertions about what was written.
 */
function renderLogger(body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/workouts/snapshot")) {
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }

      return Promise.reject(new TypeError("Failed to fetch"));
    }),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <AppSyncProvider>
        <WorkoutScreen />
        <Sheets />
      </AppSyncProvider>
    </QueryClientProvider>,
    { wrapper: TestAccountProvider },
  );
}

beforeEach(() => {
  router.push.mockClear();
  userId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("the logger with no workout in progress", () => {
  it("offers today's planned workout instead of a way back to Today", async () => {
    renderLogger(snapshot());

    expect(await screen.findByTestId("workout-none")).toBeDefined();
    expect(await screen.findByTestId("today-workout")).toBeDefined();
    expect(screen.getByText("Lower A")).toBeDefined();
    expect(screen.getByText("Back Squat")).toBeDefined();
  });

  it("starts the workout from here, durably, before it navigates", async () => {
    renderLogger(snapshot());

    await userEvent.click(await screen.findByTestId("start-workout"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    const queued = await listAllOps(getOfflineDb(userId));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.kind).toBe("start_session");
  });

  it("offers the same shorter-version question Today does", async () => {
    renderLogger(snapshot());

    const start = await screen.findByTestId("start-workout");
    const shorter = screen.getByTestId("workout-duration-open");

    // The two entry points draw one surface, so the chooser cannot exist on
    // Today and be missing from the tab the Start button lives in.
    expect(
      start.compareDocumentPosition(shorter) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await userEvent.click(start);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    const [queued] = await listAllOps(getOfflineDb(userId));
    const payload = queued?.payload as { startContext: { version: number } };
    expect(payload.startContext.version).toBe(1);
  });

  it("says a rest day is a rest day rather than offering a workout", async () => {
    renderLogger(
      snapshot({
        todayPlan: { ...snapshot().todayPlan, isRest: true, plannedExercises: [] },
      }),
    );

    expect(await screen.findByTestId("today-workout-rest")).toBeDefined();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("points at planning a cycle when there is no plan at all", async () => {
    renderLogger(snapshot({ todayPlan: null }));

    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    expect(screen.getByText("Plan a cycle").closest("a")?.getAttribute("href")).toBe(
      "/plan",
    );
  });

  it("names the day a waiting cycle begins instead of offering to plan again", async () => {
    renderLogger(
      snapshot({
        todayPlan: null,
        preferences: {
          ...snapshot().preferences,
          upcomingCycleStartsOn: "2027-01-04",
        },
      }),
    );

    // A plan exists and starts on Monday; "nothing planned" would read as a
    // fault and offer to plan over it.
    const waiting = await screen.findByTestId("today-workout-upcoming");
    // The app's one plain-date formatter, so the day reads the same here as it
    // does on the plan the cycle belongs to.
    expect(waiting.textContent).toContain(dayDate("2027-01-04", 0));
    expect(screen.queryByTestId("today-workout-none")).toBeNull();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  /**
   * The regression this route's first attempt shipped with.
   *
   * Reusing the whole Today card here meant a second `useActiveSession` under a
   * branch gated on the first one's `isPending`: mounting it put the live
   * snapshot query back to `pending`, the loading branch unmounted it, and the
   * screen never settled. The assertion is simply that it does settle.
   */
  it("settles rather than cycling between loading and the chooser", async () => {
    renderLogger(snapshot());

    const start = await screen.findByTestId("start-workout");

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(start.isConnected).toBe(true);
    expect(screen.queryByText("Loading your workout…")).toBeNull();
  });
});
