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
 * The sheet that lists the day: jump to an exercise, reorder the walk, skip one.
 *
 * What it must never do is touch the workout itself. The order is a client-side
 * choice kept for the tab (not a queued write), the cards stay mounted so a
 * half-typed set survives a reorder, and the choice goes when the workout does.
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

const GROUP_ID = "01936b3c-0000-7000-8000-00000000c001";

let userId: string;
let sessionId: string;
let logIds: string[];
/** `setIds[exerciseIndex][setIndex]`. */
let setIds: string[][];

function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

type Row = {
  name: string;
  /** Null leaves the exercise ungrouped, and therefore a unit of its own. */
  groupPosition: number | null;
  sets?: number;
  /** Sets already logged, counted from the first. */
  done?: number;
};

function snapshot(rows: Row[]): WorkoutSnapshotPayload {
  const exerciseIds = rows.map(() => newOperationId());
  const plannedIds = rows.map(() => newOperationId());

  logIds = rows.map(() => newOperationId());
  setIds = rows.map((row) =>
    Array.from({ length: row.sets ?? 1 }, () => newOperationId()),
  );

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
      exerciseLogs: rows.map((row, index) => ({
        id: logIds[index]!,
        plannedExerciseId: plannedIds[index]!,
        exerciseId: exerciseIds[index]!,
        position: index,
        substituted: false,
        substitutionReason: null,
        painFlag: false,
        notes: null,
        setLogs: setIds[index]!.map((id, setIndex) => ({
          id,
          exerciseLogId: logIds[index]!,
          setNumber: setIndex + 1,
          isWarmup: false,
          completed: setIndex < (row.done ?? 0),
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
          completedAt: setIndex < (row.done ?? 0) ? "2026-08-29T15:05:00.000Z" : null,
        })),
      })),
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
      estimatedMinutes: 45,
      notes: null,
      groups: [
        {
          id: GROUP_ID,
          kind: "superset",
          label: "A",
          rounds: null,
          restSecondsAfter: 120,
          position: 0,
        },
      ],
      plannedExercises: rows.map((row, index) => ({
        id: plannedIds[index]!,
        exerciseId: exerciseIds[index]!,
        position: index,
        groupId: row.groupPosition === null ? null : GROUP_ID,
        groupPosition: row.groupPosition,
        sets: row.sets ?? 1,
        repMin: 8,
        repMax: null,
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
      })),
    },
    exerciseNames: rows.map((row, index) => ({
      id: exerciseIds[index]!,
      name: row.name,
      modality: "strength",
      laterality: "bilateral",
      substitutionFor: [],
      mediaGifPath: null,
      mediaImagePath: null,
    })),
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: false,
    },
  };
}

/** Three units: one exercise, then a superset of two, then one exercise. */
const THREE_UNITS: Row[] = [
  { name: "Back squat", groupPosition: null, sets: 2 },
  { name: "Bench press", groupPosition: 0 },
  { name: "Dumbbell row", groupPosition: 1 },
  { name: "Leg curl", groupPosition: null },
];

async function cache(payload: WorkoutSnapshotPayload): Promise<void> {
  await writeSnapshot(getOfflineDb(userId), payload);
}

function renderLogger(): ReturnType<typeof render> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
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

/**
 * Whether the browser would actually draw the unit this element belongs to.
 *
 * `hidden` is inherited by the whole subtree, so a set row deep inside a hidden
 * unit reports its ancestor's state — which is the thing worth asserting: not
 * that an attribute is set somewhere, but that nothing in the unit is on screen,
 * in the tab order or in the accessibility tree.
 */
function onScreen(element: HTMLElement): boolean {
  let node: HTMLElement | null = element;

  while (node !== null) {
    if (node.hidden) return false;
    node = node.parentElement;
  }

  return true;
}

async function unit(index: number): Promise<HTMLElement> {
  return screen.findByTestId(`exercise-${logIds[index]}`);
}

/** The first exercise of each unit names its row in the sheet. */
const SQUAT = 0;
const SUPERSET = 1;
const CURL = 3;

async function openList(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByTestId("workout-list"));
  return screen.findByTestId("workout-day-sheet");
}

/** The rows of the open sheet, top to bottom, by the log they are named after. */
function rowOrder(): string[] {
  const sheet = screen.getByTestId("workout-day-sheet");

  return within(sheet)
    .getAllByTestId(/^day-unit-/)
    .map((row) => row.getAttribute("data-testid")!.replace("day-unit-", ""));
}

const walkKey = (): string => `cyclefit:walk-order:${sessionId}`;

beforeEach(() => {
  window.sessionStorage.clear();
  userId = newOperationId();
  sessionId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  goOffline();
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the workout list", () => {
  it("lists the day as it will be walked, a superset as one row", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    const sheet = await openList();

    expect(rowOrder()).toEqual([logIds[SQUAT], logIds[SUPERSET], logIds[CURL]]);
    expect(
      within(sheet).getByTestId(`day-unit-${logIds[SQUAT]}`).textContent,
    ).toContain("Back squat");
    const group = within(sheet).getByTestId(`day-unit-${logIds[SUPERSET]}`);
    expect(group.textContent).toContain("Bench press");
    expect(group.textContent).toContain("Dumbbell row");
  });

  it("marks the exercise on screen", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();

    expect(
      screen.getByTestId(`day-unit-${logIds[SQUAT]}`).getAttribute("aria-current"),
    ).toBe("step");
    expect(
      screen.getByTestId(`day-unit-${logIds[CURL]}`).getAttribute("aria-current"),
    ).toBeNull();
  });

  it("jumps to the exercise that is tapped and closes", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[CURL]}`));

    expect(screen.queryByTestId("workout-day-sheet")).toBeNull();
    expect(screen.getByTestId("focus-position").textContent).toBe("3 of 3");
    expect(onScreen(await unit(CURL))).toBe(true);
    expect(onScreen(await unit(SQUAT))).toBe(false);
    // Closing the list hands focus back to the control that opened it.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("workout-list")),
    );
  });

  it("opens only when there is more than one exercise to choose between", async () => {
    await cache(snapshot([{ name: "Back squat", groupPosition: null, sets: 3 }]));
    renderLogger();

    await unit(0);

    expect(screen.queryByTestId("workout-list")).toBeNull();
  });
});

describe("reordering the walk", () => {
  it("moves an exercise down and the list follows at once", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-down-${logIds[SQUAT]}`));

    expect(rowOrder()).toEqual([logIds[SUPERSET], logIds[SQUAT], logIds[CURL]]);
  });

  it("moves focus to the other arrow when the one pressed reaches its end", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-up-${logIds[CURL]}`));
    await userEvent.click(screen.getByTestId(`day-up-${logIds[CURL]}`));

    const up = screen.getByTestId(`day-up-${logIds[CURL]}`);
    expect(up.hasAttribute("disabled")).toBe(true);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByTestId(`day-down-${logIds[CURL]}`),
      ),
    );
  });

  it("does the same going down", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-down-${logIds[SQUAT]}`));
    await userEvent.click(screen.getByTestId(`day-down-${logIds[SQUAT]}`));

    expect(
      screen.getByTestId(`day-down-${logIds[SQUAT]}`).hasAttribute("disabled"),
    ).toBe(true);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByTestId(`day-up-${logIds[SQUAT]}`),
      ),
    );
  });

  it("walks the new order with next and previous", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-up-${logIds[CURL]}`));
    await userEvent.click(screen.getByTestId(`day-up-${logIds[CURL]}`));
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[CURL]}`));

    expect(screen.getByTestId("focus-position").textContent).toBe("1 of 3");
    expect(screen.getByTestId("focus-previous").hasAttribute("disabled")).toBe(true);

    await userEvent.click(screen.getByTestId("focus-next"));
    expect(onScreen(await unit(SQUAT))).toBe(true);

    await userEvent.click(screen.getByTestId("focus-next"));
    expect(screen.getByTestId("focus-position").textContent).toBe(
      "3 of 3 · Superset A",
    );
  });

  it("keeps the exercise on screen when it is moved", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-down-${logIds[SQUAT]}`));

    expect(screen.getByTestId("focus-position").textContent).toBe("2 of 3");
    expect(onScreen(await unit(SQUAT))).toBe(true);
  });

  it("cannot move the first exercise up or the last one down", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();

    expect(screen.getByTestId(`day-up-${logIds[SQUAT]}`).hasAttribute("disabled")).toBe(
      true,
    );
    expect(
      screen.getByTestId(`day-down-${logIds[CURL]}`).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByTestId(`day-down-${logIds[SQUAT]}`).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("returns the exact numbers typed into a set when the order changes", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    const load = await screen.findByTestId(`set-load-${setIds[0]![0]}`);
    await userEvent.clear(load);
    await userEvent.type(load, "137.5");

    await openList();
    await userEvent.click(screen.getByTestId(`day-down-${logIds[SQUAT]}`));
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[SUPERSET]}`));
    await userEvent.click(screen.getByTestId("focus-next"));

    expect((load as HTMLInputElement).value).toBe("137.5");
    expect(screen.getByTestId(`set-load-${setIds[0]![0]}`)).toBe(load);
  });

  it("writes nothing to the queue however much it is reordered", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-down-${logIds[SQUAT]}`));
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[CURL]}`));
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[SUPERSET]}`));

    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
  });
});

describe("skipping an exercise", () => {
  it("moves it to the end and says so", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[SQUAT]}`));

    expect(rowOrder()).toEqual([logIds[SUPERSET], logIds[CURL], logIds[SQUAT]]);
    const row = screen.getByTestId(`day-unit-${logIds[SQUAT]}`);
    expect(row.getAttribute("data-skipped")).toBe("true");
    expect(row.textContent).toContain("Skipped");
  });

  it("moves to the exercise that takes its place when the one on screen is skipped", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[SQUAT]}`));

    expect(screen.getByTestId("focus-position").textContent).toBe(
      "1 of 3 · Superset A",
    );
    expect(onScreen(await unit(SUPERSET))).toBe(true);
    expect(onScreen(await unit(SQUAT))).toBe(false);
    expect(screen.getByTestId("focus-next").hasAttribute("disabled")).toBe(false);
  });

  it("leaves the exercise on screen alone when another one is skipped", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[CURL]}`));

    expect(screen.getByTestId("focus-position").textContent).toBe("1 of 3");
    expect(onScreen(await unit(SQUAT))).toBe(true);
  });

  it("puts it back where it was when skipping is undone", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[SQUAT]}`));
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[SQUAT]}`));

    expect(rowOrder()).toEqual([logIds[SQUAT], logIds[SUPERSET], logIds[CURL]]);
    expect(
      screen.getByTestId(`day-unit-${logIds[SQUAT]}`).getAttribute("data-skipped"),
    ).toBeNull();
  });

  it("lets the walk go past it and still reach it last", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[SUPERSET]}`));
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[SQUAT]}`));

    await userEvent.click(screen.getByTestId("focus-next"));
    expect(onScreen(await unit(CURL))).toBe(true);

    await userEvent.click(screen.getByTestId("focus-next"));
    expect(screen.getByTestId("focus-position").textContent).toBe(
      "3 of 3 · Superset A",
    );
    expect(screen.getByTestId("focus-next").hasAttribute("disabled")).toBe(true);
  });

  it("cannot move a skipped exercise, nor move one down past the skipped", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await openList();
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[CURL]}`));

    expect(screen.getByTestId(`day-up-${logIds[CURL]}`).hasAttribute("disabled")).toBe(
      true,
    );
    expect(
      screen.getByTestId(`day-down-${logIds[CURL]}`).hasAttribute("disabled"),
    ).toBe(true);
    // The superset is now the last one still in the walk.
    expect(
      screen.getByTestId(`day-down-${logIds[SUPERSET]}`).hasAttribute("disabled"),
    ).toBe(true);
  });
});

describe("remembering the order", () => {
  async function reorder(): Promise<void> {
    await openList();
    await userEvent.click(screen.getByTestId(`day-down-${logIds[SQUAT]}`));
    await userEvent.click(screen.getByTestId(`day-skip-${logIds[CURL]}`));
  }

  it("survives the screen being left and opened again", async () => {
    await cache(snapshot(THREE_UNITS));
    const first = renderLogger();

    await reorder();
    first.unmount();
    resetUi();

    renderLogger();
    await openList();

    expect(rowOrder()).toEqual([logIds[SUPERSET], logIds[SQUAT], logIds[CURL]]);
    expect(
      screen.getByTestId(`day-unit-${logIds[CURL]}`).getAttribute("data-skipped"),
    ).toBe("true");
  });

  it("is kept under the workout's own id", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await reorder();

    expect(window.sessionStorage.getItem(walkKey())).not.toBeNull();
    expect(window.sessionStorage.length).toBe(1);
  });

  it("starts from the plan's order when what was kept is unreadable", async () => {
    await cache(snapshot(THREE_UNITS));
    window.sessionStorage.setItem(walkKey(), "{not json");
    renderLogger();

    await openList();

    expect(rowOrder()).toEqual([logIds[SQUAT], logIds[SUPERSET], logIds[CURL]]);
  });

  it("does not carry one workout's order to another", async () => {
    await cache(snapshot(THREE_UNITS));
    window.sessionStorage.setItem(
      `cyclefit:walk-order:${newOperationId()}`,
      JSON.stringify({ order: [], skipped: [] }),
    );
    renderLogger();

    await openList();

    expect(rowOrder()).toEqual([logIds[SQUAT], logIds[SUPERSET], logIds[CURL]]);
  });

  it("is forgotten when the workout is finished", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await reorder();
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[SUPERSET]}`));
    expect(window.sessionStorage.getItem(walkKey())).not.toBeNull();

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-session"));

    await waitFor(() => expect(window.sessionStorage.getItem(walkKey())).toBeNull());
  });

  it("is forgotten when the workout is discarded", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await reorder();
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[SUPERSET]}`));
    expect(window.sessionStorage.getItem(walkKey())).not.toBeNull();

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("abandon-workout"));
    await userEvent.click(await screen.findByTestId("abandon-session"));

    await waitFor(() => expect(window.sessionStorage.getItem(walkKey())).toBeNull());
  });
});
