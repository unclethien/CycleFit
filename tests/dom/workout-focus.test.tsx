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
 * One unit at a time, with the whole session one tap away in the workout list.
 *
 * The invariant everything here defends is that moving between units is a
 * VISIBILITY change over one stable tree. `SetRow` keeps a load and reps the
 * user has typed but not yet completed in local React state, so a focus mode
 * built out of conditional rendering would quietly discard exactly the numbers
 * someone walked to the rack to remember.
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

beforeEach(() => {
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

describe("the focused workout", () => {
  it("opens on the first unit with a set still to do, and hides the rest", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    expect(onScreen(await unit(0))).toBe(true);
    expect(onScreen(await unit(1))).toBe(false);
    expect(onScreen(await unit(3))).toBe(false);

    // Hidden, not unmounted: every unit is still in the tree.
    expect(screen.getByTestId(`exercise-${logIds[3]}`)).toBeDefined();
  });

  it("skips units that are already finished", async () => {
    await cache(
      snapshot([
        { name: "Back squat", groupPosition: null, sets: 2, done: 2 },
        { name: "Leg curl", groupPosition: null },
      ]),
    );
    renderLogger();

    expect(onScreen(await unit(0))).toBe(false);
    expect(onScreen(await unit(1))).toBe(true);
  });

  it("opens on the last unit when every set is already logged", async () => {
    await cache(
      snapshot([
        { name: "Back squat", groupPosition: null, done: 1 },
        { name: "Leg curl", groupPosition: null, done: 1 },
      ]),
    );
    renderLogger();

    expect(onScreen(await unit(1))).toBe(true);
    expect(onScreen(await unit(0))).toBe(false);
  });

  it("says where in the workout the unit is, and leaves counting sets to the header", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    expect((await screen.findByTestId("focus-position")).textContent).toBe("1 of 3");
    expect(screen.queryByTestId("focus-progress")).toBeNull();
    expect(screen.getByTestId("workout-header").textContent).toContain(
      "0 of 5 sets done",
    );
  });

  it("has no view switch, only the one focused view and the list", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await screen.findByTestId("workout-focus-bar");

    expect(screen.queryByTestId("workout-view")).toBeNull();
    expect(screen.queryByTestId("pick-workout-view-overview")).toBeNull();
    expect(screen.queryByTestId(`focus-unit-${logIds[3]}`)).toBeNull();
    expect(screen.getByTestId("workout-list")).toBeDefined();
  });

  it("keeps a superset whole, as one unit with both partners on screen", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await userEvent.click(await screen.findByTestId("focus-next"));

    expect(screen.getByTestId("focus-position").textContent).toBe(
      "2 of 3 · Superset A",
    );
    expect(onScreen(await unit(1))).toBe(true);
    expect(onScreen(await unit(2))).toBe(true);
    // The group is one step, not two: the next one is the exercise after it.
    await userEvent.click(screen.getByTestId("focus-next"));
    expect(onScreen(await unit(3))).toBe(true);
    expect(onScreen(await unit(1))).toBe(false);
  });

  it("stops at both ends rather than wrapping or reflowing the bar", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    expect((await screen.findByTestId("focus-previous")).hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.getByTestId("focus-next").hasAttribute("disabled")).toBe(false);

    await userEvent.click(screen.getByTestId("focus-next"));
    await userEvent.click(screen.getByTestId("focus-next"));

    expect(screen.getByTestId("focus-next").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("focus-previous").hasAttribute("disabled")).toBe(false);

    await userEvent.click(screen.getByTestId("focus-previous"));
    expect(screen.getByTestId("focus-position").textContent).toBe(
      "2 of 3 · Superset A",
    );
  });

  it("offers no view switch when the workout is a single unit", async () => {
    await cache(snapshot([{ name: "Back squat", groupPosition: null, sets: 3 }]));
    renderLogger();

    expect(onScreen(await unit(0))).toBe(true);
    expect(screen.queryByTestId("workout-focus-bar")).toBeNull();
  });
});

describe("what moving between units must never cost", () => {
  /**
   * The reason the whole feature is a visibility change.
   *
   * A load and reps typed into a set that has not been completed live only in
   * that row's own state. Walking to the next exercise, jumping from the list and
   * coming back has to return the exact characters, not a cleared box or the
   * plan's prefill.
   */
  it("returns the exact numbers typed into a set that was never completed", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    const load = await screen.findByTestId(`set-load-${setIds[0]![0]}`);
    const reps = screen.getByTestId(`set-reps-${setIds[0]![0]}`);

    await userEvent.clear(load);
    await userEvent.type(load, "137.5");
    await userEvent.clear(reps);
    await userEvent.type(reps, "9");

    await userEvent.click(screen.getByTestId("focus-next"));
    await userEvent.click(screen.getByTestId("workout-list"));
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[3]}`));
    await userEvent.click(screen.getByTestId("focus-previous"));
    await userEvent.click(screen.getByTestId("focus-previous"));

    expect((load as HTMLInputElement).value).toBe("137.5");
    expect((reps as HTMLInputElement).value).toBe("9");
    // The same element throughout: nothing remounted, so nothing was re-seeded.
    expect(screen.getByTestId(`set-load-${setIds[0]![0]}`)).toBe(load);
  });

  it("writes nothing to the queue however much the user navigates", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await userEvent.click(await screen.findByTestId("focus-next"));
    await userEvent.click(screen.getByTestId("focus-next"));
    await userEvent.click(screen.getByTestId("workout-list"));
    await userEvent.click(screen.getByTestId(`day-jump-${logIds[0]}`));
    await userEvent.click(screen.getByTestId("focus-next"));
    await userEvent.click(screen.getByTestId("focus-previous"));

    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
  });

  it("keeps the way out and the session's own surfaces on every unit", async () => {
    await cache(snapshot(THREE_UNITS));
    renderLogger();

    await screen.findByTestId("workout-focus-bar");
    await userEvent.click(screen.getByTestId("focus-next"));
    await userEvent.click(screen.getByTestId("focus-next"));

    expect(onScreen(screen.getByTestId("finish-workout"))).toBe(true);
    expect(
      onScreen(within(screen.getByTestId("workout-header")).getByRole("link")),
    ).toBe(true);
    expect(onScreen(screen.getByTestId("finish-workout-bottom"))).toBe(true);
  });

  /**
   * No auto-advance, deliberately.
   *
   * Completing the last set of a unit is exactly when someone is most likely to
   * want to correct it, and a screen that moved itself would take the row away
   * mid-correction.
   */
  it("stays on the unit when its last set is completed", async () => {
    await cache(
      snapshot([
        { name: "Back squat", groupPosition: null },
        { name: "Leg curl", groupPosition: null },
      ]),
    );
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]![0]}`));

    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setIds[0]![0]}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    expect(screen.getByTestId("focus-position").textContent).toBe("1 of 2");
    expect(onScreen(await unit(0))).toBe(true);
    expect(onScreen(await unit(1))).toBe(false);
  });

  it("offers a Next exercise button once the unit is done, and only then", async () => {
    await cache(
      snapshot([
        { name: "Back squat", groupPosition: null },
        { name: "Leg curl", groupPosition: null },
      ]),
    );
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]![0]}`);
    expect(screen.queryByTestId(`next-exercise-${logIds[0]}`)).toBeNull();

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]![0]}`));

    const next = await screen.findByTestId(`next-exercise-${logIds[0]}`);
    expect(onScreen(await unit(0))).toBe(true);

    await userEvent.click(next);

    expect(screen.getByTestId("focus-position").textContent).toBe("2 of 2");
    expect(onScreen(await unit(1))).toBe(true);
    // The last unit has nowhere further to go, so it offers no such button.
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]![0]}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setIds[1]![0]}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    expect(screen.queryByTestId(`next-exercise-${logIds[1]}`)).toBeNull();
  });

  it("keeps Next exercise when the card folds after the last rating, and hands it focus", async () => {
    await cache(
      snapshot([
        { name: "Back squat", groupPosition: null },
        { name: "Leg curl", groupPosition: null },
      ]),
    );
    renderLogger();
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]![0]}`));
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]![0]}-right`));

    const card = await unit(0);
    await waitFor(() => expect(card.getAttribute("data-folded")).toBe("true"));
    const next = screen.getByTestId(`next-exercise-${logIds[0]}`);
    expect(onScreen(next)).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(next));
    // Nothing moved on by itself: the unit on screen is still the first.
    expect(screen.getByTestId("focus-position").textContent).toBe("1 of 2");
    scrollTo.mockRestore();
  });

  it("holds Finish workout in Next's place on the last unit, and it opens the finish sheet", async () => {
    await cache(snapshot([{ name: "Back squat", groupPosition: null }]));
    renderLogger();
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]![0]}`));
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]![0]}-right`));

    const finish = await screen.findByTestId(`card-finish-${logIds[0]}`);
    expect(finish.textContent).toBe("Finish workout");
    expect(onScreen(finish)).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(finish));

    await userEvent.click(finish);
    expect(await screen.findByTestId("finish-form")).toBeDefined();
    scrollTo.mockRestore();
  });

  it("keeps one loud Finish workout: the card's, while it shows, and the bottom one otherwise", async () => {
    await cache(
      snapshot([
        { name: "Back squat", groupPosition: null, done: 1 },
        { name: "Leg curl", groupPosition: null, done: 1 },
      ]),
    );
    renderLogger();

    expect(await screen.findByTestId(`card-finish-${logIds[1]}`)).toBeDefined();
    const bottom = screen.getByTestId("finish-workout-bottom");
    expect(bottom.textContent).toBe("Finish workout");
    expect(bottom.getAttribute("data-variant")).toBe("plain");

    // Back on the first unit the card holds Next exercise, so the bottom
    // control is the way to finish again.
    await userEvent.click(screen.getByTestId("focus-previous"));
    expect(screen.queryByTestId(`card-finish-${logIds[0]}`)).toBeNull();
    expect(
      screen.getByTestId("finish-workout-bottom").getAttribute("data-variant"),
    ).toBe("primary");
  });

  it("does not take focus when the lifter folds a finished card with its own button", async () => {
    await cache(
      snapshot([
        { name: "Back squat", groupPosition: null },
        { name: "Leg curl", groupPosition: null },
      ]),
    );
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]![0]}`));
    const fold = await screen.findByRole("button", { name: "Hide sets" });
    await userEvent.click(fold);

    expect((await unit(0)).getAttribute("data-folded")).toBe("true");
    expect(document.activeElement).toBe(fold);
  });
});
