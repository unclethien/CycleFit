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
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * What a set cell will take. Every cell, not only the weight: a distance, a
 * speed or a count of reps typed in a form the row cannot read, or outside
 * what a set can hold, is said at the cell and stored as nothing.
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

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000c1";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000c2";

let userId: string;
let sessionId: string;
let logId: string;
let setId: string;

function snapshot(options: {
  modality: "cardio" | "strength";
  unitSystem?: "metric" | "imperial";
}): WorkoutSnapshotPayload {
  setId = newOperationId();
  const strength = options.modality === "strength";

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
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: newOperationId(),
      name: "Mixed",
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
          repMin: strength ? 5 : null,
          repMax: strength ? 8 : null,
          targetLoadKg: null,
          targetRir: null,
          targetRpe: null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          targetAssistedLoadKg: null,
          restSeconds: 120,
          progressionStrategy: "manual",
          note: null,
          previousPerformance: null,
          prescription: null,
        },
      ],
    },
    exerciseNames: [
      {
        id: EXERCISE_ID,
        name: strength ? "Bench Press" : "Treadmill",
        modality: options.modality,
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
        demoVideos: [],
        takesLoad: strength,
      },
    ],
    preferences: {
      unitSystem: options.unitSystem ?? "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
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

async function opKinds(): Promise<string[]> {
  return (await listAllOps(getOfflineDb(userId))).map((op) => op.kind);
}

function cell(name: string): HTMLInputElement {
  return screen.getByTestId(`set-${name}-${setId}`) as HTMLInputElement;
}

/** Replaces what a cell holds with `value`, as typing over it would. */
async function retype(name: string, value: string): Promise<void> {
  await userEvent.clear(cell(name));
  if (value !== "") await userEvent.type(cell(name), value);
}

async function tick(): Promise<void> {
  await userEvent.click(screen.getByTestId(`complete-set-${setId}`));
}

beforeEach(() => {
  userId = newOperationId();
  sessionId = newOperationId();
  logId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  sessionStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a number typed with a thousands mark", () => {
  it.each([
    ["distance", "1,000", "Distance (m)", "1000 or 1"],
    ["distance", "2.500", "Distance (m)", "2500 or 2.5"],
    ["load", "1.000", "Load (kg)", "1000 or 1"],
  ])(
    "is refused in the %s cell as %j, saying how it could be meant",
    async (name, text, label, readings) => {
      await cache(snapshot({ modality: name === "load" ? "strength" : "cardio" }));
      renderLogger();

      await screen.findByTestId(`set-row-${setId}`);
      await retype(name, text);
      await tick();

      expect((await screen.findByTestId(`set-error-${setId}`)).textContent).toBe(
        `${label} holds “${text}”, which could mean ${readings}. Type the one you mean, with no thousands mark, to save this set.`,
      );
      expect(cell(name).getAttribute("aria-invalid")).toBe("true");
      expect(await opKinds()).toEqual([]);
    },
  );

  it("is refused in the weight cell when it mixes both marks, saying how to type it", async () => {
    await cache(snapshot({ modality: "strength" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setId}`);
    await retype("load", "1.000,5");
    await tick();

    expect((await screen.findByTestId(`set-error-${setId}`)).textContent).toBe(
      "Load (kg) holds “1.000,5”. Type it as 1000.5, with no thousands mark, to save this set.",
    );
    expect(await opKinds()).toEqual([]);
  });

  it("stores a plain number typed in its place", async () => {
    await cache(snapshot({ modality: "cardio" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setId}`);
    await retype("distance", "1000");
    await tick();

    await waitFor(async () => expect(await opKinds()).toEqual(["complete_set"]));
    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ distanceM: 1000 });
  });
});

describe("a number a set cannot hold", () => {
  it.each([
    ["load", "-5", "Load (kg) can't be negative. Correct it to save this set."],
    ["reps", "8.5", "Reps takes a whole number. Correct it to save this set."],
    [
      "load",
      "100000",
      "Load (kg) must be 9999.99 or less. Correct it to save this set.",
    ],
  ])(
    "says so at the %s cell for %j and stores nothing",
    async (name, text, message) => {
      await cache(snapshot({ modality: "strength" }));
      renderLogger();

      await screen.findByTestId(`set-row-${setId}`);
      await retype("load", "60");
      await retype(name, text);
      await tick();

      expect((await screen.findByTestId(`set-error-${setId}`)).textContent).toBe(
        message,
      );
      expect(cell(name).getAttribute("aria-invalid")).toBe("true");
      expect(await opKinds()).toEqual([]);
    },
  );

  it("states the heaviest load in the lifter's own unit", async () => {
    await cache(snapshot({ modality: "strength", unitSystem: "imperial" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setId}`);
    await retype("load", "30000");
    await tick();

    expect((await screen.findByTestId(`set-error-${setId}`)).textContent).toBe(
      "Load (lb) must be 22046.2 or less. Correct it to save this set.",
    );
  });

  it("takes a negative incline, and says how low one may go", async () => {
    await cache(snapshot({ modality: "cardio" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setId}`);
    // Under three minutes, so the long-time question stays out of an incline test.
    await retype("duration", "120");
    await retype("incline", "-1000");
    await tick();

    expect((await screen.findByTestId(`set-error-${setId}`)).textContent).toBe(
      "Incline (%) must be at least -999.9. Correct it to save this set.",
    );
    expect(await opKinds()).toEqual([]);

    await retype("incline", "-2,5");
    await tick();

    await waitFor(async () => expect(await opKinds()).toEqual(["complete_set"]));
    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ durationSeconds: 120, inclinePct: -2.5 });
  });
});

describe("stopping the work timer and completing the set", () => {
  it("refuses a cell it cannot store, keeping the stopped time in its cell", async () => {
    await cache(snapshot({ modality: "cardio" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setId}`);
    await retype("distance", "500 m");
    await userEvent.click(screen.getByTestId(`work-toggle-${setId}`));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 45_000);
    await userEvent.click(screen.getByTestId("work-stop-complete"));

    expect((await screen.findByTestId(`set-error-${setId}`)).textContent).toBe(
      "Distance (m) holds “500 m”, which is not a number. Correct it to save this set.",
    );
    expect(cell("duration").value).toBe("45");
    expect(screen.getByTestId(`set-row-${setId}`).getAttribute("data-completed")).toBe(
      "false",
    );
    expect(await opKinds()).toEqual([]);

    await retype("distance", "500");
    await tick();

    await waitFor(async () => expect(await opKinds()).toEqual(["complete_set"]));
    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ durationSeconds: 45, distanceM: 500 });
  });
});
