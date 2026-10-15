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
 * Flagging pain on an exercise, with no network (PRODUCT_SPEC §17).
 *
 * The flag blocks progression, which makes it a value a later phase reads
 * rather than a note to the user — so what these cover is that the tap reaches
 * disk and that what the card shows comes from the PROJECTED session. A flag
 * held in component state would look identical on screen and be gone on the
 * next render, and the user would have no way to tell which they had.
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

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e1";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000e2";

let userId: string;
let sessionId: string;
let logId: string;

/** Nothing reachable: the logger runs entirely off Dexie. */
function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

function snapshot(options: { painFlag?: boolean; notes?: string } = {}) {
  const setId = newOperationId();

  return {
    activeSession: {
      id: sessionId,
      cycleId: null,
      workoutDayId: null,
      startedAt: "2026-09-01T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: [
        {
          id: logId,
          plannedExerciseId: PLANNED_ID,
          exerciseId: EXERCISE_ID,
          position: 0,
          substituted: false,
          substitutionReason: null,
          painFlag: options.painFlag ?? false,
          notes: options.notes ?? null,
          setLogs: [
            {
              id: setId,
              exerciseLogId: logId,
              setNumber: 1,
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
            },
          ],
        },
      ],
    },
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-09-01",
      dayOffset: 8,
      workoutDayId: newOperationId(),
      name: "Lower A",
      isRest: false,
      estimatedMinutes: 55,
      notes: null,
      groups: [],
      plannedExercises: [
        {
          id: PLANNED_ID,
          exerciseId: EXERCISE_ID,
          position: 0,
          groupId: null,
          groupPosition: null,
          sets: 1,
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
    },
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
  } satisfies WorkoutSnapshotPayload;
}

async function cache(payload: WorkoutSnapshotPayload): Promise<void> {
  await writeSnapshot(getOfflineDb(userId), payload);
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
  sessionId = newOperationId();
  logId = newOperationId();

  document.cookie = `cyclefit_user=${userId}`;
  goOffline();
});

/** The exercise's one ⋯ menu, opened: its actions are rows of a sheet. */
async function openExerciseMenu(): Promise<void> {
  await userEvent.click(await screen.findByTestId(`menu-${logId}`));
}

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("flagging pain on an exercise", () => {
  it("enqueues the flag and says so on the card", async () => {
    await cache(snapshot());
    renderLogger();

    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`pain-${logId}`));

    await waitFor(() =>
      expect(screen.getByTestId(`pain-flagged-${logId}`)).toBeDefined(),
    );

    const ops = await listAllOps(getOfflineDb(userId));
    const flag = ops.find((op) => op.kind === "flag_pain");

    expect(flag?.entityId).toBe(logId);
    expect(flag?.payload).toEqual({ painFlag: true });
  });

  /**
   * The point of projecting rather than holding it in state.
   *
   * Unmounting throws away every piece of component state the card had. The
   * queue is what survives, so a marker that comes back is coming from the
   * projection — and one that does not was never recorded anywhere that counts.
   */
  it("still shows the flag after the screen is thrown away and rebuilt", async () => {
    await cache(snapshot());
    renderLogger();

    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`pain-${logId}`));
    await waitFor(() =>
      expect(screen.getByTestId(`pain-flagged-${logId}`)).toBeDefined(),
    );

    cleanup();
    resetSyncEngine();
    renderLogger();

    expect(await screen.findByTestId(`pain-flagged-${logId}`)).toBeDefined();
  });

  it("clears the flag in one tap, and the card follows", async () => {
    await cache(snapshot({ painFlag: true }));
    renderLogger();

    await openExerciseMenu();
    const button = await screen.findByTestId(`pain-${logId}`);
    expect(button.textContent).toContain("Clear pain flag");

    await userEvent.click(button);

    await waitFor(() =>
      expect(screen.queryByTestId(`pain-flagged-${logId}`)).toBeNull(),
    );

    const ops = await listAllOps(getOfflineDb(userId));
    expect(ops.find((op) => op.kind === "flag_pain")?.payload).toEqual({
      painFlag: false,
    });
  });

  /**
   * §17 again: the flag is a record, not a prompt. Nothing on this card may
   * suggest continuing, and nothing may name a cause.
   */
  it("does not send a note the user never wrote", async () => {
    await cache(snapshot({ notes: "Felt fine last week" }));
    renderLogger();

    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`pain-${logId}`));
    await waitFor(() =>
      expect(screen.getByTestId(`pain-flagged-${logId}`)).toBeDefined(),
    );

    const ops = await listAllOps(getOfflineDb(userId));
    const flag = ops.find((op) => op.kind === "flag_pain");

    expect(flag?.payload).not.toHaveProperty("note");
    expect(screen.getByTestId(`exercise-${logId}`).textContent).toContain(
      "will not be progressed",
    );
  });
});
