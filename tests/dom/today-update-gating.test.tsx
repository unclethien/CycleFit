import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Registrar from "@/features/pwa/service-worker-registrar";
import type * as SyncEngineProviderModule from "@/features/offline/sync-engine-provider";

import {
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { TodayScreen } from "@/features/today/today-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { todayLocalDate } from "@/lib/dates/local-date";
import { getOfflineDb } from "@/lib/offline/db";
import { enqueueOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { materializeSession } from "@/lib/workouts/materialize-session";

import {
  accountWrapper,
  answerSession,
  resetTestAccount,
} from "../fixtures/account-provider";
import { clearCheckinFlags, seedCheckinDone } from "../fixtures/checkin-local-state";

/**
 * A waiting update is offered between workouts, and "between workouts" is the
 * workout card's word, not the last copy the server sent.
 *
 * The engine's published state follows the queue by a beat. In that beat the
 * state can already say everything is saved while the queue still holds a start
 * the saved copy has not heard of, and an update applied then reloads the page
 * out from under a workout the person has just begun.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/today",
}));

const update = vi.hoisted(() => ({ ready: true, apply: vi.fn() }));

vi.mock("@/features/pwa/service-worker-registrar", async (importOriginal) => ({
  ...(await importOriginal<typeof Registrar>()),
  useServiceWorkerUpdateReady: () => update.ready,
  applyServiceWorkerUpdate: update.apply,
}));

// The engine reports everything saved whatever the queue holds, which is the
// beat in question.
vi.mock("@/features/offline/sync-engine-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof SyncEngineProviderModule>();
  return {
    ...actual,
    useSyncEngine: () => {
      const real = actual.useSyncEngine();
      return {
        ...real,
        state: { ...real.state, status: "saved", pendingCount: 0, reachable: true },
      };
    },
  };
});

vi.mock("@/lib/offline/shell-readiness", () => ({
  probeShellReadiness: () =>
    Promise.resolve({
      status: "checked",
      buildId: "build-1",
      entries: [
        { url: "/today", kind: "route", cached: true },
        { url: "/workout", kind: "route", cached: true },
        { url: "/~offline", kind: "route", cached: true },
      ],
      missing: [],
      complete: true,
    }),
  REQUIRED_SHELL_ROUTES: ["/today", "/workout", "/~offline"] as const,
}));

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e3";
let userId: string;

function plan() {
  return {
    cycleId: newOperationId(),
    cycleStartsOn: todayLocalDate(),
    progress: { sessionsDone: 0, streakWeeks: 0 },
    date: todayLocalDate(),
    dayOffset: 0,
    workoutDayId: newOperationId(),
    name: "Lower A",
    isRest: false,
    estimatedMinutes: 55,
    notes: null,
    groups: [],
    plannedExercises: [
      {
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
      },
    ],
  };
}

const PREFERENCES = {
  unitSystem: "metric",
  effortScale: "rir",
  bodyweightKg: null,
  bodyweightRecordedOn: null,
  restTimerDefaultSeconds: 120,
  wakeLockEnabled: true,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};

function stubServer(todayPlan: ReturnType<typeof plan>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/workouts/ops")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      const body = url.startsWith("/api/workouts/snapshot")
        ? {
            activeSession: null,
            todayPlan,
            exerciseNames: [
              { id: EXERCISE_ID, name: "Back Squat", modality: "strength" },
            ],
            preferences: PREFERENCES,
          }
        : url.startsWith("/api/onboarding/status")
          ? { onboarded: true, unitSystem: "metric" }
          : url.startsWith("/api/stats/heatmap")
            ? { weeks: 26, since: "2026-01-01", days: [] }
            : { cycles: [] };
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
}

function renderToday(): void {
  answerSession({
    kind: "session",
    user: { id: userId, username: "planner", displayName: "Planner", isAdmin: false },
  });
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <SyncEngineProvider userId={userId}>
        <TodayScreen />
      </SyncEngineProvider>
    </QueryClientProvider>,
    { wrapper: accountWrapper(userId) },
  );
}

beforeEach(() => {
  userId = newOperationId();
  clearCheckinFlags(userId);
  seedCheckinDone(userId, todayLocalDate());
  update.ready = true;
  localStorage.setItem("cyclefit:a2hs-dismissed", "1");
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  resetTestAccount();
  resetSyncEngine();
  resetUi();
  vi.unstubAllGlobals();
});

describe("offering a waiting update on Today", () => {
  it("offers it when no workout is open", async () => {
    const today = plan();
    stubServer(today);

    renderToday();

    expect(await screen.findByTestId("today-update-ready")).toBeDefined();
  });

  it("holds it back for a workout started on this phone that the saved copy has not seen", async () => {
    const today = plan();
    stubServer(today);
    const session = materializeSession(today as never, {
      now: new Date(),
      timezone: "America/Chicago",
    });
    await enqueueOperation(getOfflineDb(userId), {
      queueGroup: `session:${session.sessionId}`,
      operation: {
        operationId: newOperationId(),
        kind: "start_session",
        entityId: session.sessionId,
        payload: session.payload,
      },
    });

    renderToday();

    // The workout card is how the person sees the workout; the update waits on it.
    expect(await screen.findByTestId("resume-workout")).toBeDefined();
    // Long enough for the status row's own reads to land: the first case shows
    // the update arrives within it when nothing holds it back.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByTestId("today-update-ready")).toBeNull();
  });
});
