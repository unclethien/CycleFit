import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * What a swap does to the weights on the card, with no network.
 *
 * A weight ticked on the exercise swapped out belongs to another lift, so it
 * never carries onto the substitute; a weight ticked on the substitute carries
 * as it would on any exercise. A number typed or stepped for the old exercise
 * on a set not yet ticked goes with the swap too. The weightless-set question
 * still asks on the substitute, and "Log reps only" still answers it for the
 * rest of the exercise.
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

const BENCH = "01936b3c-0000-7000-8000-0000000000e1";
const DUMBBELL_BENCH = "01936b3c-0000-7000-8000-0000000000e2";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000e3";

let userId: string;
let sessionId: string;
let logId: string;
let setIds: [string, string, string];

function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

/**
 * Bench Press, three straight sets planned at 60 kg; `ticked` of them done at
 * 60. `lastTime` is what the slot's previous session recorded, and on which
 * exercise; none by default.
 */
function snapshot(
  ticked: number,
  lastTime: { exerciseId: string; loadKg: string } | null = null,
): WorkoutSnapshotPayload {
  // Ticked a few minutes ago, on the clock the swap is stamped with.
  const tickedAt = new Date(Date.now() - 5 * 60_000).toISOString();

  return {
    activeSession: {
      id: sessionId,
      cycleId: null,
      workoutDayId: null,
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: [
        {
          id: logId,
          plannedExerciseId: PLANNED_ID,
          exerciseId: BENCH,
          position: 0,
          substituted: false,
          substitutionReason: null,
          substitutedAt: null,
          painFlag: false,
          notes: null,
          setLogs: setIds.map((id, index) => {
            const done = index < ticked;
            return {
              id,
              exerciseLogId: logId,
              setNumber: index + 1,
              isWarmup: false,
              completed: done,
              side: "both" as const,
              loadKg: done ? "60.00" : null,
              addedLoadKg: null,
              assistedLoadKg: null,
              bodyweightKg: null,
              reps: done ? 5 : null,
              durationSeconds: null,
              distanceM: null,
              speedKmh: null,
              inclinePct: null,
              rir: null,
              rpe: null,
              effortScale: null,
              entryUnit: done ? ("kg" as const) : null,
              completedAt: done ? tickedAt : null,
            };
          }),
        },
      ],
    },
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-12-07",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-12-13",
      dayOffset: 6,
      workoutDayId: newOperationId(),
      name: "Push A",
      isRest: false,
      estimatedMinutes: 45,
      notes: null,
      groups: [],
      plannedExercises: [
        {
          id: PLANNED_ID,
          exerciseId: BENCH,
          position: 0,
          groupId: null,
          groupPosition: null,
          sets: 3,
          repMin: 5,
          repMax: 8,
          targetLoadKg: "60.00",
          targetRir: null,
          targetRpe: null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          targetAssistedLoadKg: null,
          restSeconds: 120,
          progressionStrategy: "manual",
          note: null,
          previousPerformance:
            lastTime === null
              ? null
              : {
                  exerciseId: lastTime.exerciseId,
                  sessionId: newOperationId(),
                  performedAt: "2026-12-06T15:00:00.000Z",
                  sets: [
                    {
                      setNumber: 1,
                      side: "both" as const,
                      isWarmup: false,
                      loadKg: lastTime.loadKg,
                      addedLoadKg: null,
                      assistedLoadKg: null,
                      bodyweightKg: null,
                      reps: 8,
                      durationSeconds: null,
                      distanceM: null,
                      speedKmh: null,
                      inclinePct: null,
                      rir: null,
                      rpe: null,
                      effortScale: null,
                      entryUnit: "kg" as const,
                    },
                  ],
                },
          prescription: null,
        },
      ],
    },
    exerciseNames: [
      {
        id: BENCH,
        name: "Bench Press",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
        takesLoad: true,
      },
      {
        id: DUMBBELL_BENCH,
        name: "Dumbbell Bench Press",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [BENCH],
        mediaGifPath: null,
        mediaImagePath: null,
        takesLoad: true,
      },
    ],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
  };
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

async function swapToDumbbellBench(): Promise<void> {
  await userEvent.click(await screen.findByTestId(`menu-${logId}`));
  await userEvent.click(await screen.findByTestId(`substitute-${logId}`));
  await userEvent.click(await screen.findByTestId(`substitute-with-${DUMBBELL_BENCH}`));
  await waitFor(() => {
    expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
      "Dumbbell Bench Press",
    );
  });
}

const loadCell = (setId: string) =>
  screen.getByTestId(`set-load-${setId}`) as HTMLInputElement;

beforeEach(() => {
  userId = newOperationId();
  sessionId = newOperationId();
  logId = newOperationId();
  setIds = [newOperationId(), newOperationId(), newOperationId()];

  document.cookie = `cyclefit_user=${userId}`;
  goOffline();
});

afterEach(() => {
  cleanup();
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("weights after a swap", () => {
  it("carries nothing ticked before the swap, and carries what is ticked after it", async () => {
    await writeSnapshot(getOfflineDb(userId), snapshot(1));
    renderLogger();
    const [, second, third] = setIds;

    // Before the swap the ticked 60 kg fills the straight sets after it.
    await waitFor(() => expect(loadCell(second).value).toBe("60"));
    expect(loadCell(third).value).toBe("60");

    await swapToDumbbellBench();

    await waitFor(() => expect(loadCell(second).value).toBe(""));
    expect(loadCell(third).value).toBe("");

    await userEvent.type(loadCell(second), "24");
    await userEvent.click(screen.getByTestId(`complete-set-${second}`));

    await waitFor(() => expect(loadCell(third).value).toBe("24"));
  });

  it("checks a slipped digit on the substitute against its own weights, not the lift swapped out", async () => {
    // Last time this slot was dumbbells at 20 kg; today two barbell sets at 60.
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(2, { exerciseId: DUMBBELL_BENCH, loadKg: "20.00" }),
    );
    renderLogger();
    const [, , third] = setIds;

    await swapToDumbbellBench();
    await userEvent.clear(loadCell(third));
    await userEvent.type(loadCell(third), "100");
    await userEvent.click(screen.getByTestId(`complete-set-${third}`));

    // 100 is more than twice the dumbbells' 20, though not the barbell's 60.
    expect(await screen.findByTestId(`load-check-${third}`)).toBeDefined();
    const ticks = (await listAllOps(getOfflineDb(userId))).filter(
      (op) => op.kind === "complete_set",
    );
    expect(ticks).toEqual([]);
  });

  it("drops a number stepped on a set not yet ticked when the exercise is swapped", async () => {
    await writeSnapshot(getOfflineDb(userId), snapshot(0));
    renderLogger();
    const [first] = setIds;

    await waitFor(() => expect(loadCell(first).value).toBe("60"));
    await userEvent.click(screen.getByTestId(`set-load-${first}-up`));
    expect(loadCell(first).value).toBe("62.5");

    await swapToDumbbellBench();

    // The stepped 62.5 was meant for the barbell; the substitute has no target.
    await waitFor(() => expect(loadCell(first).value).toBe(""));
  });

  it('asks again on the substitute after "Log reps only" on the exercise swapped out', async () => {
    await writeSnapshot(getOfflineDb(userId), snapshot(0));
    renderLogger();
    const [first, second] = setIds;

    await waitFor(() => expect(loadCell(first).value).toBe("60"));
    await userEvent.clear(loadCell(first));
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));
    await userEvent.click(await screen.findByTestId(`no-weight-${first}-reps-only`));
    await waitFor(() => expect(screen.queryByTestId(`no-weight-${first}`)).toBeNull());

    await swapToDumbbellBench();
    await userEvent.click(screen.getByTestId(`complete-set-${second}`));

    // The choice was made for the barbell; the dumbbells are asked about anew.
    expect(await screen.findByTestId(`no-weight-${second}`)).toBeDefined();
  });

  it("still asks about a set with no weight on the substitute, once per exercise", async () => {
    await writeSnapshot(getOfflineDb(userId), snapshot(1));
    renderLogger();
    const [, second, third] = setIds;

    await swapToDumbbellBench();
    await waitFor(() => expect(loadCell(second).value).toBe(""));

    await userEvent.click(screen.getByTestId(`complete-set-${second}`));
    await userEvent.click(await screen.findByTestId(`no-weight-${second}-reps-only`));

    await waitFor(async () => {
      const ticks = (await listAllOps(getOfflineDb(userId))).filter(
        (op) => op.kind === "complete_set",
      );
      expect(ticks.map((op) => op.entityId)).toEqual([second]);
    });

    // Asked once for this exercise: the next weightless set saves at once.
    await userEvent.click(screen.getByTestId(`complete-set-${third}`));
    await waitFor(async () => {
      const ticks = (await listAllOps(getOfflineDb(userId))).filter(
        (op) => op.kind === "complete_set",
      );
      expect(ticks.map((op) => op.entityId)).toEqual([second, third]);
    });
    expect(screen.queryByTestId(`no-weight-${third}`)).toBeNull();
    const ticks = (await listAllOps(getOfflineDb(userId))).filter(
      (op) => op.kind === "complete_set",
    );
    for (const op of ticks) {
      expect((op.payload as { loadKg?: number | null }).loadKg ?? null).toBeNull();
    }
  });
});
