import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { newOperationId } from "@/lib/offline/uuid";
import type * as SetEntry from "@/lib/workouts/set-entry";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import type * as TargetCopy from "@/lib/workouts/target-copy";
import { TestAccountProvider } from "../fixtures/account-provider";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/workout",
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

/**
 * `setEntryFor` runs once per set-row render and `targetLine` once per
 * exercise-card render for the line it shows (and once more for the words a
 * screen reader hears, which is not counted), so counting calls to them counts
 * renders of each without instrumenting the components.
 */
const renders = vi.hoisted(() => ({ rows: 0, cards: 0 }));

vi.mock("@/lib/workouts/set-entry", async (importOriginal) => {
  const actual = await importOriginal<typeof SetEntry>();
  return {
    ...actual,
    setEntryFor: (...args: Parameters<typeof actual.setEntryFor>) => {
      renders.rows += 1;
      return actual.setEntryFor(...args);
    },
  };
});
vi.mock("@/lib/workouts/target-copy", async (importOriginal) => {
  const actual = await importOriginal<typeof TargetCopy>();
  return {
    ...actual,
    targetLine: (...args: Parameters<typeof actual.targetLine>) => {
      if ((args[3] ?? "compact") === "compact") renders.cards += 1;
      return actual.targetLine(...args);
    },
  };
});

const EXERCISES = 6;
const SETS = 4;
let userId: string;
let setIds: string[][] = [];

function snapshot(sessionId: string): WorkoutSnapshotPayload {
  const exerciseIds = Array.from({ length: EXERCISES }, () => newOperationId());
  const plannedIds = Array.from({ length: EXERCISES }, () => newOperationId());
  const logIds = Array.from({ length: EXERCISES }, () => newOperationId());
  setIds = exerciseIds.map(() => Array.from({ length: SETS }, () => newOperationId()));
  const emptySet = (id: string, logId: string, n: number) => ({
    id,
    exerciseLogId: logId,
    setNumber: n,
    isWarmup: false,
    completed: false,
    side: "both" as const,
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
  });
  return {
    activeSession: {
      id: sessionId,
      cycleId: null,
      workoutDayId: null,
      startedAt: "2026-08-29T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: exerciseIds.map((exerciseId, i) => ({
        id: logIds[i]!,
        plannedExerciseId: plannedIds[i]!,
        exerciseId,
        position: i,
        substituted: false,
        substitutionReason: null,
        painFlag: false,
        notes: null,
        setLogs: setIds[i]!.map((id, n) => emptySet(id, logIds[i]!, n + 1)),
      })),
    },
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: newOperationId(),
      name: "Lower A",
      isRest: false,
      estimatedMinutes: 55,
      notes: null,
      groups: [],
      plannedExercises: exerciseIds.map((exerciseId, i) => ({
        id: plannedIds[i]!,
        exerciseId,
        position: i,
        groupId: null,
        groupPosition: null,
        sets: SETS,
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
        prescription: null,
        previousPerformance: null,
      })),
    },
    exerciseNames: exerciseIds.map((id, i) => ({
      id,
      name: `Exercise ${String(i)}`,
      modality: "strength",
      laterality: "bilateral",
      substitutionFor: [],
      mediaGifPath: null,
      mediaImagePath: null,
      demoVideos: [],
    })),
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
  } as unknown as WorkoutSnapshotPayload;
}

beforeEach(() => {
  userId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});
afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

describe("the logger's render cost", () => {
  it("re-renders only the exercise a completed set belongs to", async () => {
    await writeSnapshot(getOfflineDb(userId), snapshot(newOperationId()));
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AppSyncProvider>
          <WorkoutScreen />
          <Sheets />
          <Toast />
        </AppSyncProvider>
      </QueryClientProvider>,
      { wrapper: TestAccountProvider },
    );
    await screen.findByTestId(`set-row-${setIds[0]![0]}`);
    await settle();

    const user = userEvent.setup();
    // The first tick can also move the "current" exercise and the feel line, so
    // the bound is checked on the second and third ticks, in other exercises.
    for (const exercise of [0, 1, 2]) {
      renders.rows = 0;
      renders.cards = 0;

      const id = setIds[exercise]![0]!;
      await user.click(screen.getByTestId(`complete-set-${id}`));
      await waitFor(() => {
        expect(screen.getByTestId(`set-row-${id}`).getAttribute("data-completed")).toBe(
          "true",
        );
      });
      await settle();

      // Two cards at most (the one ticked and the one that becomes current), and
      // only their own rows: never the other exercises' 24 rows.
      expect(renders.cards).toBeLessThanOrEqual(3);
      expect(renders.rows).toBeLessThanOrEqual(2 * SETS + 2);
    }
  }, 60_000);
});
