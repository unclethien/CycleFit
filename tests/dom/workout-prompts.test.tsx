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
import { todayLocalDate } from "@/lib/dates/local-date";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { CHECKIN_QUEUE_GROUP, enqueueOperation, listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * What interrupts a set: the weigh-in a bodyweight workout asks for on a day
 * with no measurement (PRODUCT_SPEC §13), and the toast a record earns.
 *
 * Both are decided by the screen from the snapshot and the queue, so they are
 * asserted through the rendered logger rather than in isolation.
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
let setId: string;

function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

function snapshot(options: {
  modality: string;
  bodyweightKg?: string | null;
  bodyweightRecordedOn?: string | null;
  previousLoadKg?: string | null;
}): WorkoutSnapshotPayload {
  setId = newOperationId();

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
      exerciseLogs: [
        {
          id: logId,
          plannedExerciseId: PLANNED_ID,
          exerciseId: EXERCISE_ID,
          position: 0,
          substituted: false,
          substitutionReason: null,
          painFlag: false,
          notes: null,
          setLogs: [
            {
              id: setId,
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
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: newOperationId(),
      name: "Upper",
      isRest: false,
      estimatedMinutes: 40,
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
          repMax: 5,
          targetLoadKg: null,
          targetRir: null,
          targetRpe: null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          targetAssistedLoadKg: null,
          restSeconds: 120,
          progressionStrategy: "manual",
          note: null,
          prescription: null,
          previousPerformance:
            options.previousLoadKg === undefined || options.previousLoadKg === null
              ? null
              : {
                  exerciseId: EXERCISE_ID,
                  sessionId: newOperationId(),
                  performedAt: "2026-08-22T15:00:00.000Z",
                  sets: [
                    {
                      setNumber: 1,
                      side: "both",
                      isWarmup: false,
                      loadKg: options.previousLoadKg,
                      addedLoadKg: null,
                      assistedLoadKg: null,
                      bodyweightKg: null,
                      reps: 5,
                      durationSeconds: null,
                      distanceM: null,
                      speedKmh: null,
                      inclinePct: null,
                      rir: null,
                      rpe: null,
                      effortScale: null,
                      entryUnit: null,
                    },
                  ],
                },
        },
      ],
    },
    exerciseNames: [
      {
        id: EXERCISE_ID,
        name: "Pull-up",
        modality: options.modality,
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
    ],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: options.bodyweightKg ?? null,
      bodyweightRecordedOn: options.bodyweightRecordedOn ?? null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: false,
    },
  };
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

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("the weigh-in prompt", () => {
  it("asks once when a bodyweight workout opens with nothing measured today", async () => {
    await cache(snapshot({ modality: "bodyweight", bodyweightKg: "80.00" }));
    renderLogger();

    const sheet = await screen.findByTestId("bodyweight-sheet");
    expect(sheet).toBeTruthy();
    // Seeded from the last known measurement, however old it is.
    expect(screen.getByTestId("bodyweight-value").textContent).toContain("80");

    await userEvent.click(screen.getByTestId("bodyweight-skip"));
    await waitFor(() => expect(screen.queryByTestId("bodyweight-sheet")).toBeNull());

    // Skipping is for the visit: the set rows are still there and nothing asks again.
    expect(await screen.findByTestId(`set-row-${setId}`)).toBeTruthy();
    expect(screen.queryByTestId("bodyweight-sheet")).toBeNull();
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
  });

  it("queues the same check-in the Today sheet writes", async () => {
    await cache(snapshot({ modality: "bodyweight", bodyweightKg: "80.00" }));
    renderLogger();

    await screen.findByTestId("bodyweight-sheet");
    await userEvent.click(screen.getByTestId("bodyweight-plus"));
    await userEvent.click(screen.getByTestId("bodyweight-save"));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.kind).toBe("checkin");
    expect(op?.queueGroup).toBe(CHECKIN_QUEUE_GROUP);
    expect(op?.payload).toEqual({ date: todayLocalDate(), bodyweightKg: 80.1 });
    await waitFor(() => expect(screen.queryByTestId("bodyweight-sheet")).toBeNull());
  });

  it("stays quiet when today already has a measurement", async () => {
    await cache(
      snapshot({
        modality: "bodyweight",
        bodyweightKg: "80.00",
        bodyweightRecordedOn: todayLocalDate(),
      }),
    );
    renderLogger();

    await screen.findByTestId(`set-row-${setId}`);
    expect(screen.queryByTestId("bodyweight-sheet")).toBeNull();
  });

  it("stays quiet when a weigh-in for today is already queued", async () => {
    await cache(snapshot({ modality: "bodyweight" }));
    await enqueueOperation(getOfflineDb(userId), {
      operation: {
        operationId: newOperationId(),
        kind: "checkin",
        entityId: newOperationId(),
        payload: { date: todayLocalDate(), bodyweightKg: 79 },
      },
      queueGroup: CHECKIN_QUEUE_GROUP,
    });
    renderLogger();

    await screen.findByTestId(`set-row-${setId}`);
    expect(screen.queryByTestId("bodyweight-sheet")).toBeNull();
  });

  it("is not asked of a workout with no bodyweight sets", async () => {
    await cache(snapshot({ modality: "strength" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setId}`);
    expect(screen.queryByTestId("bodyweight-sheet")).toBeNull();
  });
});

describe("the record toast", () => {
  it("fires when a completed set beats the previous session's best load", async () => {
    await cache(snapshot({ modality: "strength", previousLoadKg: "60.00" }));
    renderLogger();

    // The box is prefilled from last time, so the record is typed over it.
    const load = await screen.findByTestId(`set-load-${setId}`);
    await userEvent.clear(load);
    await userEvent.type(load, "62.5");
    await userEvent.type(screen.getByTestId(`set-reps-${setId}`), "5");
    await userEvent.click(screen.getByTestId(`complete-set-${setId}`));

    const toast = await screen.findByTestId("toast");
    expect(toast.textContent).toBe("New PR: Pull-up · 62.5 kg");
  });

  it("stays quiet for a set that matches the record or has none to beat", async () => {
    await cache(snapshot({ modality: "strength", previousLoadKg: "60.00" }));
    renderLogger();

    // Prefilled with last time's 60 kg: completing it as-is matches the record.
    expect(await screen.findByTestId(`set-load-${setId}`)).toHaveProperty(
      "value",
      "60",
    );
    await userEvent.type(screen.getByTestId(`set-reps-${setId}`), "5");
    await userEvent.click(screen.getByTestId(`complete-set-${setId}`));

    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setId}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    expect(screen.getByTestId("toast").textContent).toBe("");
  });
});
