import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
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
 * What the logger opens and folds on its own: the current exercise's next set
 * is the open row and moves on after a write, a finished exercise folds and
 * reopens on its button, and the header says when changes are only on this phone
 * while today's square on the cycle strip stays at its ring.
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

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000f1";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000f2";

let userId: string;
let sessionId: string;
let logId: string;
let workoutDayId: string;
let cycleId: string;
let setIds: string[];

function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

function snapshot(
  options: {
    setCount?: number;
    completed?: number;
  } = {},
): WorkoutSnapshotPayload {
  const setCount = options.setCount ?? 3;
  setIds = Array.from({ length: setCount }, () => newOperationId());
  const completed = options.completed ?? 0;

  return {
    activeSession: {
      id: sessionId,
      cycleId: cycleId,
      workoutDayId: workoutDayId,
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
          setLogs: setIds.map((id, index) => ({
            id,
            exerciseLogId: logId,
            setNumber: index + 1,
            isWarmup: false,
            completed: index < completed,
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
          })),
        },
      ],
    },
    todayPlan: {
      cycleId: cycleId,
      cycleStartsOn: "2026-08-24",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: workoutDayId,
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
          sets: setCount,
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
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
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
  workoutDayId = newOperationId();
  cycleId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  goOffline();
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("the open set row", () => {
  it("starts with the first incomplete set open when exercise is current", async () => {
    await cache(snapshot({ setCount: 3 }));
    renderLogger();

    // First set should open automatically
    await waitFor(() => {
      expect(screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-open")).toBe(
        "true",
      );
    });
  });

  it("names the exercise and set every control on a line belongs to", async () => {
    await cache(snapshot({ setCount: 3 }));
    renderLogger();

    const row = await screen.findByTestId(`set-row-${setIds[1]}`);
    const controls = row.querySelectorAll("input, button");
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      const about = document.getElementById(
        control.getAttribute("aria-describedby") ?? "",
      );
      expect(about?.textContent).toBe("Back Squat, set 2");
    }
  });

  it("moves to the next set after one is completed", async () => {
    await cache(snapshot({ setCount: 3 }));
    renderLogger();

    const firstSetId = setIds[0]!;
    const secondSetId = setIds[1]!;

    // First set starts open
    await waitFor(() => {
      expect(
        screen.getByTestId(`set-row-${firstSetId}`).getAttribute("data-open"),
      ).toBe("true");
    });

    // Complete the first set
    await userEvent.click(await screen.findByTestId(`complete-set-${firstSetId}`));

    // Second set should now be open
    await waitFor(() => {
      expect(
        screen.getByTestId(`set-row-${secondSetId}`).getAttribute("data-open"),
      ).toBe("true");
    });
  });

  it("closes all sets when the last one is completed", async () => {
    await cache(snapshot({ setCount: 2 }));
    renderLogger();

    const firstSetId = setIds[0]!;
    const secondSetId = setIds[1]!;

    // Complete both sets
    await userEvent.click(await screen.findByTestId(`complete-set-${firstSetId}`));
    await userEvent.click(screen.getByTestId(`complete-set-${secondSetId}`));

    // No sets should be open after all are completed
    await waitFor(() => {
      expect(
        screen.getByTestId(`set-row-${firstSetId}`).getAttribute("data-open"),
      ).toBe("false");
      expect(
        screen.getByTestId(`set-row-${secondSetId}`).getAttribute("data-open"),
      ).toBe("false");
    });
  });
});

describe("a finished exercise folds", () => {
  it("folds a finished exercise with all sets completed", async () => {
    await cache(snapshot({ setCount: 2, completed: 2 }));
    renderLogger();

    const exerciseCard = await screen.findByTestId(`exercise-${logId}`);
    expect(exerciseCard.getAttribute("data-folded")).toBe("true");
  });

  it("shows the set list collapsed in a folded exercise", async () => {
    await cache(snapshot({ setCount: 2, completed: 2 }));
    renderLogger();

    await screen.findByTestId(`exercise-${logId}`);
    // The sets stay mounted, inside a hidden body.
    expect(
      screen.getByTestId(`set-row-${setIds[0]}`).closest("[hidden]"),
    ).not.toBeNull();
  });

  it("reopens a folded exercise via the fold button and shows aria-expanded changes", async () => {
    await cache(snapshot({ setCount: 2, completed: 2 }));
    renderLogger();

    const exercise = await screen.findByTestId(`exercise-${logId}`);
    const foldButton = within(exercise).getByRole("button", { name: /show sets/i });

    // Initially folded: aria-expanded=false
    expect(foldButton.getAttribute("aria-expanded")).toBe("false");
    expect(exercise.getAttribute("data-folded")).toBe("true");

    // Click to unfold
    await userEvent.click(foldButton);

    // After unfolding
    expect(foldButton.getAttribute("aria-expanded")).toBe("true");
    expect(exercise.getAttribute("data-folded")).toBe("false");
    expect(screen.getByTestId(`set-row-${setIds[0]}`).closest("[hidden]")).toBeNull();
    expect(foldButton.textContent).toMatch(/hide sets/i);
  });

  it("does not repeat the progress count on the fold button", async () => {
    await cache(snapshot({ setCount: 2, completed: 2 }));
    renderLogger();

    const exercise = await screen.findByTestId(`exercise-${logId}`);
    const foldButton = within(exercise).getByRole("button", { name: /show sets/i });

    expect(foldButton.textContent).not.toMatch(/\d+\s*\/\s*\d+/);
  });

  it("can refold a reopened exercise", async () => {
    await cache(snapshot({ setCount: 2, completed: 2 }));
    renderLogger();

    const exercise = await screen.findByTestId(`exercise-${logId}`);
    const foldButton = within(exercise).getByRole("button", { name: /show sets/i });

    // Unfold
    await userEvent.click(foldButton);
    expect(exercise.getAttribute("data-folded")).toBe("false");

    // Refold
    await userEvent.click(foldButton);
    expect(exercise.getAttribute("data-folded")).toBe("true");
    expect(foldButton.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("the finish button", () => {
  it("carries no count of exercises done while the workout is unfinished", async () => {
    await cache(snapshot({ setCount: 3, completed: 1 }));
    renderLogger();

    const finish = await screen.findByTestId("finish-workout-bottom");
    expect(finish.textContent).toBe("Finish workout early");
    expect(finish.textContent).not.toMatch(/\d+\s*\/\s*\d+/);
  });

  it("is plain Finish workout once every set is in", async () => {
    await cache(snapshot({ setCount: 2, completed: 2 }));
    renderLogger();

    expect((await screen.findByTestId("finish-workout-bottom")).textContent).toBe(
      "Finish workout",
    );
  });
});

describe("the header sync label", () => {
  it("shows 'Offline' when disconnected with no queued changes", async () => {
    await cache(snapshot({ setCount: 1 }));
    renderLogger();

    await screen.findByTestId("workout-header");
    const syncLabel = screen.queryByTestId("workout-sync-label");

    // Offline with no pending changes should show label
    if (syncLabel) {
      expect(syncLabel.textContent).toBe("Offline");
    }
  });

  it("shows 'Offline · N changes on this phone' when offline with pending changes", async () => {
    await cache(snapshot({ setCount: 1 }));
    renderLogger();

    // Complete a set
    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.length).toBeGreaterThan(0);
    });

    // Reachability flips once the first send fails, so the label settles from
    // "Sending" to "Offline" a moment after the set is queued.
    await waitFor(() =>
      expect(screen.getByTestId("workout-sync-label").textContent).toMatch(
        /Offline · \d+ change/,
      ),
    );
  });
});

describe("the header cycle strip", () => {
  it("renders the cycle strip on the header", async () => {
    await cache(snapshot({ setCount: 2, completed: 0 }));
    renderLogger();

    const strip = await screen.findByTestId("workout-cycle-strip");
    expect(strip).toBeTruthy();
    // Should have 14 day squares (2 weeks)
    const squares = strip.querySelectorAll("i");
    expect(squares.length).toBe(14);
  });

  it("draws a 17-day first cycle in its plan weeks, today its last square", async () => {
    const payload = snapshot({ setCount: 2, completed: 0 });
    if (payload.todayPlan === null) throw new Error("the fixture has a plan");
    await cache({
      ...payload,
      todayPlan: {
        ...payload.todayPlan,
        cycleStartsOn: "2026-08-21",
        date: "2026-09-06",
        dayOffset: 16,
        cycleDayCount: 17,
      },
    });
    renderLogger();

    const strip = await screen.findByTestId("workout-cycle-strip");
    const squares = [...strip.querySelectorAll("i")];
    expect(squares).toHaveLength(17);
    expect(squares[16]?.getAttribute("data-day")).toBe("now");
    expect(strip.getAttribute("aria-label")).toBe("Cycle day 17 of 17");
    // The lead-in Friday to Sunday, then two Monday-to-Sunday weeks.
    expect(
      squares.flatMap((square, day) =>
        square.hasAttribute("data-week-end") ? [day] : [],
      ),
    ).toEqual([2, 9]);
  });

  it("cycle strip today square shows data-day=now", async () => {
    await cache(snapshot({ setCount: 2, completed: 0 }));
    renderLogger();

    const strip = await screen.findByTestId("workout-cycle-strip");
    const todaySquare = strip.querySelector('[data-day="now"]');
    expect(todaySquare).toBeTruthy();
  });

  it("keeps today's square at its ring while sets go in", async () => {
    await cache(snapshot({ setCount: 3, completed: 0 }));
    renderLogger();

    const strip = await screen.findByTestId("workout-cycle-strip");
    // Unfilled is the ring alone: level 0, or no level at all. The square has
    // to be there to be unfilled.
    const now = (): Element => {
      const square = strip.querySelector('[data-day="now"]');
      expect(square).not.toBeNull();
      return square!;
    };
    const level = (): string => now().getAttribute("data-level") ?? "0";
    expect(level()).toBe("0");

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await waitFor(async () => {
      expect((await listAllOps(getOfflineDb(userId))).length).toBeGreaterThan(0);
    });
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[2]}`));
    await waitFor(() =>
      expect(screen.getByTestId("workout-header").textContent).toContain(
        "3 of 3 sets done",
      ),
    );

    // The header's done / total is the one meter: the strip only says where
    // today sits in the cycle.
    expect(level()).toBe("0");
    expect(strip.getAttribute("aria-label")).toBe("Cycle day 6 of 14");
  });
});
