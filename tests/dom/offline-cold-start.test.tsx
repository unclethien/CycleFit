import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { newOperationId } from "@/lib/offline/uuid";
import {
  answerSession,
  resetTestAccount,
  TestAccountProvider,
} from "../fixtures/account-provider";

/**
 * Force-quit → airplane mode → cold open (PWA.md §2, phase 3 success criteria).
 *
 * The defining scenario, and the one that was quietly broken: the queue is one
 * IndexedDB database per user, the session token is httpOnly, and `/api/*` is
 * never SW-cached — so with no network there was no id, no database, and the
 * logger opened onto "Sign in to see your workout" while the user stood in a
 * gym mid-session. The companion cookie is what closes that.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/workout",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

let userId: string;
const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000f2";

/** Everything offline: the session endpoint and the snapshot both unreachable. */
function goOffline(): void {
  answerSession({ kind: "unreachable" });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

async function cacheAWorkout(): Promise<void> {
  const sessionId = newOperationId();
  const logId = newOperationId();

  await writeSnapshot(getOfflineDb(userId), {
    activeSession: {
      id: sessionId,
      cycleId: null,
      workoutDayId: null,
      startedAt: "2026-08-29T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: [
        {
          id: logId,
          plannedExerciseId: null,
          exerciseId: EXERCISE_ID,
          position: 0,
          substituted: false,
          substitutionReason: null,
          painFlag: false,
          notes: null,
          setLogs: [
            {
              id: newOperationId(),
              exerciseLogId: logId,
              setNumber: 1,
              isWarmup: false,
              completed: false,
              side: "both",
              loadKg: null,
              addedLoadKg: null,
              assistedLoadKg: null,
              bodyweightKg: null,
              reps: null,
              durationSeconds: null,
              distanceM: null,
              speedKmh: null,
              inclinePct: null,
              rir: null,
              rpe: null,
              effortScale: null,
              entryUnit: null,
              completedAt: null,
            },
          ],
        },
      ],
    },
    todayPlan: null,
    exerciseNames: [
      {
        id: EXERCISE_ID,
        name: "Back Squat",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
    ],
    preferences: {
      unitSystem: "imperial" as const,
      effortScale: "rir" as const,
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
  });
}

function renderLogger(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <AppSyncProvider>
        <WorkoutScreen />
        <Sheets />
        <Toast />
      </AppSyncProvider>
    </QueryClientProvider>,
    { wrapper: TestAccountProvider },
  );
}

beforeEach(() => {
  userId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
});

afterEach(() => {
  resetTestAccount();
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("opening the logger with no network", () => {
  it("renders the cached workout instead of asking for a sign-in", async () => {
    await cacheAWorkout();
    goOffline();

    renderLogger();

    expect(await screen.findByTestId("workout-exercise-list")).toBeDefined();
    expect(screen.getByText("Back Squat")).toBeDefined();
    expect(screen.queryByText(/Sign in to see your workout/)).toBeNull();
  });

  it("says there is no workout when the cache is empty, not that you are signed out", async () => {
    goOffline();

    renderLogger();

    // A signed-in user with nothing cached is a different situation from a
    // signed-out one, and telling them to sign in would send them to a form
    // that cannot submit with no network.
    expect(await screen.findByTestId("workout-none")).toBeDefined();
  });

  it("asks for a sign-in only when there is genuinely no one signed in", async () => {
    document.cookie = "cyclefit_user=; max-age=0";
    goOffline();

    renderLogger();

    await waitFor(() =>
      expect(screen.getByText(/Sign in to see your workout/)).toBeDefined(),
    );
  });
});
