import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * Moving around the logger: where the screen and focus go when the unit changes,
 * and the plain way out now that the tab bar is hidden while a workout is open.
 *
 * jsdom has no layout, so the geometry is stood in for: the header is 100px tall,
 * the focus bar sits 380px down a page scrolled by 50 and the unit being moved to
 * 400px (`unitTop` moves it), in a 768px viewport.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/workout",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

let userId: string;
let sessionId: string;
let logIds: string[];

function snapshot(
  names: string[],
  finished: readonly string[],
): WorkoutSnapshotPayload {
  const exerciseIds = names.map(() => newOperationId());
  const plannedIds = names.map(() => newOperationId());
  logIds = names.map(() => newOperationId());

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
      exerciseLogs: names.map((_, index) => ({
        id: logIds[index]!,
        plannedExerciseId: plannedIds[index]!,
        exerciseId: exerciseIds[index]!,
        position: index,
        substituted: false,
        substitutionReason: null,
        painFlag: false,
        notes: null,
        setLogs: [
          {
            id: newOperationId(),
            exerciseLogId: logIds[index]!,
            setNumber: 1,
            isWarmup: false,
            completed: finished.includes(names[index]!),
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
            completedAt: finished.includes(names[index]!)
              ? "2026-08-29T15:05:00.000Z"
              : null,
          },
        ],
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
      groups: [],
      plannedExercises: names.map((_, index) => ({
        id: plannedIds[index]!,
        exerciseId: exerciseIds[index]!,
        position: index,
        groupId: null,
        groupPosition: null,
        sets: 1,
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
    exerciseNames: names.map((name, index) => ({
      id: exerciseIds[index]!,
      name,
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

async function renderLogger(
  names = ["Back squat", "Bench press", "Leg curl"],
  /** Exercises whose one set is already done. */
  finished: readonly string[] = [],
) {
  await writeSnapshot(getOfflineDb(userId), snapshot(names, finished));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AppSyncProvider>
        <WorkoutScreen />
        <Sheets />
      </AppSyncProvider>
    </QueryClientProvider>,
    { wrapper: TestAccountProvider },
  );
  await screen.findByTestId("workout-focus-bar");
}

function name(index: number): HTMLElement {
  return screen.getByTestId(`exercise-name-${logIds[index]}`);
}

let scrollTo: ReturnType<typeof vi.spyOn>;
/** Where the shown unit's head sits in the viewport. */
let unitTop: number;
/** How tall the sticky header measures. */
let headerHeight: number;

beforeEach(() => {
  userId = newOperationId();
  sessionId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );

  unitTop = 400;
  headerHeight = 100;
  scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.stubGlobal("scrollY", 50);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const top = this.classList.contains("nx-workhdr")
      ? 0
      : this.classList.contains("nx-focusbar")
        ? 380
        : this.classList.contains("nx-ex")
          ? unitTop
          : 0;
    const height = this.classList.contains("nx-workhdr") ? headerHeight : 0;
    return { top, height, bottom: top + height } as DOMRect;
  });
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("moving to another exercise", () => {
  // The header sticks in a phone held upright. The test DOM does not load the
  // stylesheet, so the rule is added here.
  let sticky: HTMLStyleElement;
  beforeEach(() => {
    sticky = document.createElement("style");
    sticky.textContent = ".nx-workhdr { position: sticky; }";
    document.head.append(sticky);
  });

  afterEach(() => {
    sticky.remove();
  });

  it("leaves the screen and focus alone when the workout opens", async () => {
    await renderLogger();

    expect(scrollTo).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps the focus bar under the header when its own Next moves the unit, and leaves focus on the button", async () => {
    await renderLogger();

    const next = screen.getByTestId("focus-next");
    await userEvent.click(next);

    // 380 (the bar's place) + 50 (the page's scroll) - 100 (the header) - 8 (a margin):
    // the bar, not the unit's head at 342, so Next is still under the finger.
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 322, behavior: "smooth" });
    expect(document.activeElement).toBe(next);
  });

  it("does not scroll when the new unit's head is already comfortably on screen", async () => {
    unitTop = 200;
    await renderLogger();

    await userEvent.click(screen.getByTestId("focus-next"));

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("still scrolls when the head is under the header or far down the screen", async () => {
    await renderLogger();

    unitTop = 60;
    await userEvent.click(screen.getByTestId("focus-next"));
    expect(scrollTo).toHaveBeenCalledTimes(1);

    unitTop = 500;
    await userEvent.click(screen.getByTestId("focus-previous"));
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it("follows Previous as it follows Next", async () => {
    await renderLogger();

    await userEvent.click(screen.getByTestId("focus-next"));
    await userEvent.click(screen.getByTestId("focus-previous"));

    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it("hands focus to the new exercise's name when it was lost with the old card", async () => {
    // Back squat and Bench press are done, so the workout opens on Leg curl;
    // going back to the squat leaves its finished card with a Next at the foot.
    await renderLogger(
      ["Back squat", "Bench press", "Leg curl"],
      ["Back squat", "Bench press"],
    );
    await userEvent.click(screen.getByTestId("focus-previous"));
    await userEvent.click(screen.getByTestId("focus-previous"));
    scrollTo.mockClear();

    const foot = screen.getByTestId(`next-exercise-${logIds[0]}`);
    await userEvent.click(foot);

    // The button that had focus left the screen with its card.
    expect(foot.isConnected).toBe(false);
    expect(document.activeElement).toBe(name(1));
    // The bar is not what was pressed, so the unit's head is what is brought up.
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 342, behavior: "smooth" });
  });

  it("scrolls to an exercise jumped to from the list and leaves the list's focus hand-back alone", async () => {
    await renderLogger();

    await userEvent.click(screen.getByTestId("workout-list"));
    await userEvent.click(await screen.findByTestId(`day-jump-${logIds[2]}`));

    // The sheet stack scrolls the page itself as it opens; this is the logger's.
    expect(scrollTo).toHaveBeenCalledWith({ top: 342, behavior: "smooth" });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("workout-list")),
    );
  });

  it("does not animate the scroll when the phone asks for less motion", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    await renderLogger();

    await userEvent.click(screen.getByTestId("focus-next"));

    expect(scrollTo).toHaveBeenCalledWith({ top: 322, behavior: "auto" });
  });

  it("gives the name a tab stop that only script can use", async () => {
    await renderLogger();

    expect(name(0).getAttribute("tabindex")).toBe("-1");
  });
});

describe("leaving a workout that is open", () => {
  it("offers a plain way back to Today beside the workout's own controls", async () => {
    await renderLogger();

    const leave = screen.getByTestId("leave-workout");
    expect(leave.getAttribute("href")).toBe("/today");
    expect(leave.textContent).toBe("Back to Today");
    // The header ends the workout through one labelled Finish; discarding or
    // abandoning is inside the sheet it opens, not a second header button.
    expect(screen.getByTestId("finish-workout").textContent).toBe("Finish");
    expect(screen.queryByTestId("abandon-workout")).toBeNull();
  });

  it("keeps a way home in the sticky header, where it stays in reach", async () => {
    await renderLogger();

    const header = screen.getByTestId("workout-header");
    const home = within(header).getByRole("link", { name: "Back to Today" });
    expect(home.getAttribute("href")).toBe("/today");
    expect(home.getAttribute("data-testid")).toBe("header-leave-workout");
  });
});

describe("the header's measured height", () => {
  let breakpoint: (() => void) | null;
  let observers: (() => void)[];
  let sticky: HTMLStyleElement;

  beforeEach(() => {
    observers = [];
    breakpoint = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: () => void) {
          observers.push(() => {
            this.callback();
          });
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: (_: string, listener: () => void) => {
        if (query === "(max-height: 480px)") breakpoint = listener;
      },
      removeEventListener: () => {},
    }));
    // The stylesheet's rule, which the test DOM does not load.
    sticky = document.createElement("style");
    sticky.textContent = ".nx-workhdr { position: sticky; }";
    document.head.append(sticky);
  });

  afterEach(() => {
    sticky.remove();
  });

  const published = () =>
    document.documentElement.style.getPropertyValue("--nx-workhdr-height");

  it("is published for the page's scroll padding, follows the header as it grows and goes with the logger", async () => {
    await renderLogger();
    expect(published()).toBe("100px");

    // A wrapped title or the time note makes the header taller.
    headerHeight = 151.5;
    for (const fire of observers) fire();
    expect(published()).toBe("152px");

    cleanup();
    expect(published()).toBe("");
  });

  it("is withdrawn while the header scrolls with the page on a short screen, and back once it sticks again", async () => {
    await renderLogger();
    expect(published()).toBe("100px");

    // Turned sideways: the stylesheet stops the header sticking, and the
    // breakpoint says so without the header changing size.
    sticky.textContent = ".nx-workhdr { position: static; }";
    expect(breakpoint).not.toBeNull();
    breakpoint?.();
    expect(published()).toBe("");

    sticky.textContent = ".nx-workhdr { position: sticky; }";
    breakpoint?.();
    expect(published()).toBe("100px");
  });

  it("is never negative, even before the header has a height to measure", async () => {
    await renderLogger();

    // A notch inset larger than the header's measured box: a first layout
    // pass before the header's own content has a size.
    sticky.textContent = ".nx-workhdr { position: sticky; padding-top: 52px; }";
    headerHeight = 0;
    for (const fire of observers) fire();
    expect(published()).toBe("0px");
  });
});
