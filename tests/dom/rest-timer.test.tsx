import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
import {
  cancelRestNotification,
  scheduleRestNotification,
  topicRemembered,
} from "@/lib/push/client";
import { playRestCue } from "@/lib/workouts/rest-cue";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The rest timer and Wake Lock in the logger (phase 3 step 6; PWA.md §3).
 *
 * The arithmetic is covered in `tests/unit/rest-timer.test.ts`; what is left
 * here is the part only a rendered tree can answer — that the timer appears
 * from a completed set with no network, that it tells the truth after the clock
 * has moved without a single tick being delivered (which is what an iOS screen
 * lock does to a backgrounded page), and that Wake Lock is asked for on the
 * user's terms and never gets in the way when it is refused.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/workout",
}));

// The cue itself is covered in rest-cue.test.ts; here it is only asked when.
vi.mock("@/lib/workouts/rest-cue", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  playRestCue: vi.fn(),
}));

// What the worker is asked is the thing under test; the postMessage is not.
vi.mock("@/lib/push/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scheduleRestNotification: vi.fn(),
  cancelRestNotification: vi.fn(),
  topicRemembered: vi.fn(),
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
let setIds: string[];

/** Nothing reachable: the timer runs entirely off Dexie. */
function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

const GROUP_ID = "01936b3c-0000-7000-8000-0000000000e3";
const PARTNER_EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e4";
const PARTNER_PLANNED_ID = "01936b3c-0000-7000-8000-0000000000e5";

let partnerLogId: string;
let partnerSetId: string;

/**
 * The same workout, with its two exercises supersetted as A1 and A2.
 *
 * Built by mutating the ordinary snapshot rather than by a second fixture, so
 * the only difference under test is the grouping.
 */
function supersetSnapshot(): WorkoutSnapshotPayload {
  const payload = snapshot();
  partnerLogId = newOperationId();
  partnerSetId = newOperationId();

  payload.activeSession?.exerciseLogs.push({
    id: partnerLogId,
    plannedExerciseId: PARTNER_PLANNED_ID,
    exerciseId: PARTNER_EXERCISE_ID,
    position: 1,
    substituted: false,
    substitutionReason: null,
    painFlag: false,
    notes: null,
    setLogs: [
      {
        id: partnerSetId,
        exerciseLogId: partnerLogId,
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
  });

  const plan = payload.todayPlan;
  if (plan) {
    plan.groups = [
      {
        id: GROUP_ID,
        kind: "superset",
        label: "A",
        rounds: 3,
        restSecondsAfter: 90,
        position: 0,
      },
    ];

    const first = plan.plannedExercises[0];
    if (first) {
      first.groupId = GROUP_ID;
      first.groupPosition = 0;
    }

    plan.plannedExercises.push({
      ...structuredClone(first),
      id: PARTNER_PLANNED_ID,
      exerciseId: PARTNER_EXERCISE_ID,
      position: 1,
      groupId: GROUP_ID,
      groupPosition: 1,
    } as NonNullable<typeof first>);
  }

  payload.exerciseNames.push({
    id: PARTNER_EXERCISE_ID,
    name: "Romanian Deadlift",
    modality: "strength",
    laterality: "bilateral",
    substitutionFor: [],
    mediaGifPath: null,
    mediaImagePath: null,
  });

  return payload;
}

function snapshot(
  options: { restSeconds?: number | null; wakeLockEnabled?: boolean } = {},
): WorkoutSnapshotPayload {
  setIds = [newOperationId(), newOperationId()];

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
          setLogs: setIds.map((id, index) => ({
            id,
            exerciseLogId: logId,
            setNumber: index + 1,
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
          })),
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
          sets: 2,
          repMin: 5,
          repMax: 8,
          targetLoadKg: null,
          targetRir: null,
          targetRpe: null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          targetAssistedLoadKg: null,
          // Four minutes, so that three minutes of screen lock still leaves
          // something on the clock to be right or wrong about.
          restSeconds: options.restSeconds === undefined ? 240 : options.restSeconds,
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
      restTimerDefaultSeconds: 90,
      wakeLockEnabled: options.wakeLockEnabled ?? true,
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

/** Taps the collapsed bar open, so its four actions are on screen. */
async function openRestActions(): Promise<void> {
  await userEvent.click(await screen.findByTestId("rest-toggle"));
}

/** `m:ss` back to seconds, so an assertion can be a tolerance. */
function readRest(): number {
  const shown = screen.getByTestId("rest-remaining").textContent ?? "";
  const [minutes, seconds] = shown.replace("+", "").split(":");

  return Number(minutes) * 60 + Number(seconds);
}

type WakeLockStub = {
  request: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
  /** Fires the browser's own release, which is what hiding the page does. */
  releaseFromBrowser: () => void;
};

function installWakeLock(outcome: "grant" | "refuse" = "grant"): WakeLockStub {
  const release = vi.fn(() => Promise.resolve());
  let onRelease: (() => void) | null = null;

  const sentinel = {
    release,
    addEventListener: (_event: string, handler: () => void) => {
      onRelease = handler;
    },
  };

  const request = vi.fn(() =>
    outcome === "grant"
      ? Promise.resolve(sentinel)
      : Promise.reject(new Error("NotAllowedError")),
  );

  Object.defineProperty(navigator, "wakeLock", {
    value: { request },
    configurable: true,
  });

  return { request, release, releaseFromBrowser: () => onRelease?.() };
}

function removeWakeLock(): void {
  Reflect.deleteProperty(navigator, "wakeLock");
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
  removeWakeLock();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the rest between sets", () => {
  it("shows nothing until a set has actually been completed", async () => {
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId("workout-exercise-list");
    expect(screen.queryByTestId("rest-timer")).toBeNull();
  });

  it("starts from the completed set, with no network", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await screen.findByTestId("rest-timer");
    /**
     * The plan's four minutes, less however long the click took — loose enough
     * not to measure the machine it runs on, tight enough to prove it is the
     * exercise's own rest rather than the profile's 90-second default. The
     * precision claim is made deterministically in the screen-lock test below.
     */
    expect(readRest()).toBeLessThanOrEqual(240);
    expect(readRest()).toBeGreaterThanOrEqual(235);
  });

  /**
   * The phase's accuracy criterion, as close as a jsdom test can get to it.
   *
   * The clock moves three minutes and NOT ONE TICK is delivered — no interval
   * fires, because the only thing moving is `Date.now`. That is precisely what
   * iOS does to a backgrounded page, and a decrementing counter would come back
   * still reading four minutes. The remaining hardware question is whether iOS
   * delivers `visibilitychange` at all, which no jsdom test can answer (handoff
   * risk 1).
   */
  it("is right after three minutes in which no tick was delivered", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    const lockedAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(lockedAt + 180_000);

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // 240 planned less 180 elapsed, within the two seconds the phase allows.
    expect(Math.abs(readRest() - 60)).toBeLessThanOrEqual(2);
  });

  it("says so rather than going negative once the rest is spent", async () => {
    await cache(snapshot({ restSeconds: 30 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    const startedAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(startedAt + 40_000);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(screen.getByText("Rest over")).toBeTruthy();
  });

  /**
   * The bar goes on living after zero, with nothing but its own ticks.
   *
   * No `visibilitychange`, no `focus`, no clock stub — the page is simply being
   * looked at, which is the case Wake Lock exists to produce. An earlier version
   * stopped ticking the moment the rest was spent, so the overrun froze at
   * `+0:00` and the bar never reached the staleness that takes it away: a dead
   * timer, sitting on screen, on the one device the user is holding.
   */
  it("counts past zero and dismisses itself while the screen is watched", async () => {
    await cache(snapshot({ restSeconds: 1 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    await waitFor(() => expect(screen.getByText("Rest over")).toBeTruthy(), {
      timeout: 3000,
    });

    // Stale once the overrun exceeds the rest's own length, and gone with it.
    await waitFor(() => expect(screen.queryByTestId("rest-timer")).toBeNull(), {
      timeout: 3000,
    });
  });

  /**
   * The path iOS actually takes most often: the page is evicted, not suspended.
   *
   * Nothing is completed inside this render — the set was completed before the
   * app was killed, and all that survives is the cached snapshot. A fresh mount
   * has to read the rest off the anchor alone.
   */
  it("picks up a rest already running when the app is opened cold", async () => {
    const cached = snapshot();
    const completedAt = new Date(Date.now() - 100_000).toISOString();
    const [first] = cached.activeSession?.exerciseLogs[0]?.setLogs ?? [];
    if (first) {
      first.completed = true;
      first.completedAt = completedAt;
    }

    await cache(cached);
    renderLogger();

    await screen.findByTestId("rest-timer");
    // 240 planned, 100 already elapsed before this render existed.
    expect(Math.abs(readRest() - 140)).toBeLessThanOrEqual(2);
  });

  it("catches up when the page is restored from the back-forward cache", async () => {
    // `pageshow` rather than `visibilitychange`: a bfcache restore is its own
    // path on iOS Safari, and it is the one that fires no visibility change.
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    const restoredAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(restoredAt + 120_000);

    await act(async () => {
      window.dispatchEvent(new Event("pageshow"));
    });

    expect(Math.abs(readRest() - 120)).toBeLessThanOrEqual(2);
  });

  /**
   * The bar is a clock and a track and nothing else until it is tapped: the
   * four actions are for the few seconds someone wants to change the rest, not
   * for the minutes they are only waiting.
   */
  it("is only the clock and the track until it is tapped", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    expect(screen.getByTestId("rest-remaining")).toBeTruthy();
    expect(screen.getByTestId("rest-track")).toBeTruthy();
    for (const id of ["rest-subtract", "rest-add", "rest-restart", "rest-skip"]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.getByTestId("rest-toggle").getAttribute("aria-expanded")).toBe(
      "false",
    );

    // Said by the clock alone: no "Rest" caption and no "of 4:00".
    const bar = screen.getByTestId("timer-bar");
    const visible = [...bar.querySelectorAll("*")]
      .filter(
        (node) =>
          node.closest(".sr-only") === null &&
          node.children.length === 0 &&
          (node.textContent ?? "").trim() !== "",
      )
      .map((node) => node.textContent);
    expect(visible).toEqual([screen.getByTestId("rest-remaining").textContent]);
  });

  it("reveals minus 15, plus 15, restart and skip when tapped, and hides them again", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await openRestActions();

    expect(screen.getByTestId("rest-toggle").getAttribute("aria-expanded")).toBe(
      "true",
    );
    for (const id of ["rest-subtract", "rest-add", "rest-restart", "rest-skip"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }

    await userEvent.click(screen.getByTestId("rest-toggle"));

    expect(screen.queryByTestId("rest-skip")).toBeNull();
    expect(screen.getByTestId("rest-timer")).toBeTruthy();
  });

  it("names the minus and plus 15 buttons starting with the words they show", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await openRestActions();

    const less = screen.getByTestId("rest-subtract");
    const more = screen.getByTestId("rest-add");
    expect(less.textContent).toBe("−15 s");
    expect(more.textContent).toBe("+15 s");
    expect(less.getAttribute("aria-label")).toBe("−15 seconds rest");
    expect(more.getAttribute("aria-label")).toBe("+15 seconds rest");
    expect(screen.getByRole("button", { name: "−15 seconds rest" })).toBe(less);
    expect(screen.getByRole("button", { name: "+15 seconds rest" })).toBe(more);
  });

  it("takes fifteen seconds off from the revealed actions", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    const before = readRest();
    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-subtract"));

    expect(readRest()).toBeLessThanOrEqual(before - 14);
  });

  it("opens collapsed again for the next rest", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-skip"));

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));
    await screen.findByTestId("rest-timer");

    expect(screen.getByTestId("rest-toggle").getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(screen.queryByTestId("rest-skip")).toBeNull();
  });

  it("opens collapsed for the rest a set checked mid-rest starts", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await openRestActions();
    expect(screen.getByTestId("rest-skip")).toBeTruthy();

    // The bar never goes away between these two: the second rest takes over.
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));

    await waitFor(() =>
      expect(screen.getByTestId("rest-toggle").getAttribute("aria-expanded")).toBe(
        "false",
      ),
    );
    expect(screen.queryByTestId("rest-skip")).toBeNull();
  });

  it("keeps the same actions open while one rest is adjusted", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-add"));

    expect(screen.getByTestId("rest-toggle").getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(screen.getByTestId("rest-skip")).toBeTruthy();
  });

  it("lengthens the rest without restarting it", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    const before = readRest();
    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-add"));

    expect(readRest()).toBeGreaterThanOrEqual(before + 14);
  });

  it("takes the rest away when it is skipped", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-skip"));

    expect(screen.queryByTestId("rest-timer")).toBeNull();
  });

  it("floats in the fixed bar above the tab bar and pads the page while it is up", async () => {
    // The stylesheet docks the bar by `#timer.nx-restbar` and pads the page
    // through `body.resting`; both names are load-bearing for the layout.
    await cache(snapshot());
    renderLogger();
    expect(screen.queryByTestId("timer-bar")).toBeNull();
    expect(document.body.classList.contains("resting")).toBe(false);

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    const bar = screen.getByTestId("timer-bar");
    expect(bar.tagName).toBe("SECTION");
    expect(bar.id).toBe("timer");
    expect(bar.className).toBe("nx-restbar");
    expect(document.body.classList.contains("resting")).toBe(true);

    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-skip"));

    expect(screen.queryByTestId("timer-bar")).toBeNull();
    expect(document.body.classList.contains("resting")).toBe(false);
  });

  it("brings the rest back when the next set is completed", async () => {
    // The skip belonged to the set it was made against, and this is the reason
    // the override is keyed on the set and the instant rather than held loose.
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");
    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-skip"));

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));

    await screen.findByTestId("rest-timer");
  });

  it("restarts from the moment the button is pressed", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    const startedAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(startedAt + 120_000);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(readRest()).toBeLessThanOrEqual(120);

    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-restart"));

    expect(readRest()).toBe(240);
  });

  it("puts focus on the bar once the rest is restarted, not on the page behind it", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-restart"));

    expect(screen.queryByTestId("rest-restart")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("rest-toggle"));
  });
});

/**
 * `PRODUCT_SPEC` §13: rest fires after the LAST exercise of a group.
 *
 * Through the rendered logger rather than only through the arithmetic, because
 * the manual cycle builder can already save a superset day — this is a workout
 * a user can build today, not a rehearsal for D4's superset UI.
 */
/**
 * A phone held sideways: the screen is too short for the set just ticked, its
 * question and the next set above the dock, so a fresh rest brings the next
 * set of the same exercise clear of it. Nothing else moves the page.
 *
 * The test DOM lays nothing out, so the dock and each set's main line are
 * given the places a 390 px tall screen puts them: the dock laid out with its
 * top at 334 (drawn 24 px lower while it rises in) and a set line ending at
 * 408, under it.
 */
describe("the rest on a short screen", () => {
  const DOCK_TOP = 334;
  const LINE_BOTTOM = 408;

  function rect(top: number, bottom: number): DOMRect {
    return {
      top,
      bottom,
      left: 0,
      right: 844,
      width: 844,
      height: bottom - top,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect;
  }

  function holdSideways(): ReturnType<typeof vi.fn> {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-height: 480px)",
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      // Mid-way through rising into place, as it is when the rest starts.
      if (this.id === "timer") return rect(DOCK_TOP + 24, 390 + 24);
      if (this.classList.contains("nx-set-line")) return rect(360, LINE_BOTTOM);
      return rect(0, 0);
    });
    // Where the dock is laid out, which its entrance does not move.
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.id === "timer" ? DOCK_TOP : 0;
    });
    // Either way of moving the page counts as a move.
    const scrollBy = vi.fn();
    vi.stubGlobal("scrollBy", scrollBy);
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      value: scrollBy,
      configurable: true,
    });
    return scrollBy;
  }

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });

  /** Lets the effects of the last change run, so "not called" means not called. */
  async function settle(): Promise<void> {
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }

  it("brings the next set's line clear of the closed dock when a set is ticked", async () => {
    const scrollBy = holdSideways();
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    // Only as far as the line needs to clear the dock's real top, with a small
    // gap: not the whole open set against the space kept for the open actions.
    await waitFor(() => expect(scrollBy).toHaveBeenCalledTimes(1));
    expect(scrollBy).toHaveBeenCalledWith({
      top: LINE_BOTTOM - (DOCK_TOP - 8),
      behavior: "smooth",
    });
  });

  it("leaves the page where it is when it opens on a rest already running", async () => {
    const scrollBy = holdSideways();
    const cached = snapshot();
    const [first] = cached.activeSession?.exerciseLogs[0]?.setLogs ?? [];
    if (first) {
      first.completed = true;
      first.completedAt = new Date(Date.now() - 10_000).toISOString();
    }
    await cache(cached);
    renderLogger();

    await screen.findByTestId("rest-timer");
    await settle();

    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("does not move when an untick hands the rest back to an earlier set", async () => {
    const scrollBy = holdSideways();
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");
    // Two ticks a moment apart, so the second is the later set.
    await settle();
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`complete-set-${setIds[1]}`).getAttribute("data-state"),
      ).toBe("done"),
    );
    await settle();
    scrollBy.mockClear();
    // Past the guard that takes a quick second tap for a bounce, not an untick.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2_000);

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`complete-set-${setIds[1]}`).getAttribute("data-state"),
      ).not.toBe("done"),
    );
    // The rest is set 1's again, and still up.
    expect(screen.getByTestId("rest-timer")).toBeTruthy();
    await settle();

    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("does not move while the lifter is typing in a field", async () => {
    const scrollBy = holdSideways();
    await cache(snapshot());
    renderLogger();

    const field = (await screen.findByTestId(`set-row-${setIds[1]}`)).querySelector(
      "input",
    );
    expect(field).not.toBeNull();
    act(() => field!.focus());

    // A tick that leaves the field focused, as a keyboard's own key can.
    fireEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");
    await settle();

    expect(document.activeElement).toBe(field);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("never moves to a superset partner's set when the group's rest starts", async () => {
    const scrollBy = holdSideways();
    await cache(supersetSnapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await userEvent.click(await screen.findByTestId(`complete-set-${partnerSetId}`));
    await screen.findByTestId("rest-timer");
    await settle();

    // The next open set is A1's second, in another card: the partner cue is
    // the way there, not the page moving under the finger.
    expect(scrollBy).not.toHaveBeenCalled();
  });
});

/**
 * The dock's height, published on the root while it is up so a toast can sit
 * on its top edge. The test DOM lays nothing out, so the dock is given a
 * height and a bottom safe-area padding.
 */
describe("the dock's published height", () => {
  function sizeDock(height: number, inset: number): void {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.id === "timer" ? height : 0;
    });
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
      const style = real(element, pseudo);
      if ((element as HTMLElement).id !== "timer") return style;
      return { ...style, paddingBottom: `${inset}px` } as CSSStyleDeclaration;
    });
  }

  const published = (): string =>
    document.documentElement.style.getPropertyValue("--nx-restbar-height");

  it("is the dock's height above the safe area while resting, and gone once skipped", async () => {
    sizeDock(90, 34);
    await cache(snapshot());
    renderLogger();
    expect(published()).toBe("");

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");
    expect(published()).toBe("56px");

    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-skip"));
    expect(published()).toBe("");
  });

  it("is never negative, and is taken away when the logger closes", async () => {
    sizeDock(0, 34);
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");
    expect(published()).toBe("0px");

    cleanup();
    expect(published()).toBe("");
  });
});

describe("the cue when a rest ends", () => {
  beforeEach(() => {
    vi.mocked(playRestCue).mockClear();
  });

  it("plays once as the rest runs out while the screen is watched", async () => {
    await cache(snapshot({ restSeconds: 1 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");
    expect(playRestCue).not.toHaveBeenCalled();

    await waitFor(() => expect(playRestCue).toHaveBeenCalledTimes(1), {
      timeout: 3000,
    });

    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(playRestCue).toHaveBeenCalledTimes(1);
  });

  it("stays quiet while the rest is still running", async () => {
    await cache(snapshot({ restSeconds: 120 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(playRestCue).not.toHaveBeenCalled();
  });

  it("does not announce a rest that was already over when the page was found", async () => {
    const cached = snapshot({ restSeconds: 120 });
    const [first] = cached.activeSession?.exerciseLogs[0]?.setLogs ?? [];
    if (first) {
      first.completed = true;
      first.completedAt = new Date(Date.now() - 130_000).toISOString();
    }

    await cache(cached);
    renderLogger();

    await screen.findByTestId("rest-timer");
    await waitFor(() => expect(screen.getByText("Rest over")).toBeTruthy());
    expect(playRestCue).not.toHaveBeenCalled();
  });
});

describe("the rest notification", () => {
  beforeEach(() => {
    vi.mocked(topicRemembered).mockReturnValue(true);
    vi.mocked(scheduleRestNotification).mockClear();
    vi.mocked(cancelRestNotification).mockClear();
  });

  it("is scheduled when a set is ticked and withdrawn when that set is unticked", async () => {
    await cache(snapshot({ restSeconds: 120 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");
    await waitFor(() => expect(scheduleRestNotification).toHaveBeenCalledTimes(1));
    vi.mocked(cancelRestNotification).mockClear();

    // Past the moment a second tap is read as the first one bouncing.
    const ticked = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(ticked + 2000);
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    await waitFor(() => expect(screen.queryByTestId("rest-timer")).toBeNull());
    expect(cancelRestNotification).toHaveBeenCalled();
    expect(scheduleRestNotification).toHaveBeenCalledTimes(1);
  });

  it("is withdrawn when the rest is skipped", async () => {
    await cache(snapshot({ restSeconds: 120 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");
    await waitFor(() => expect(scheduleRestNotification).toHaveBeenCalledTimes(1));
    vi.mocked(cancelRestNotification).mockClear();

    await openRestActions();
    await userEvent.click(screen.getByTestId("rest-skip"));

    await waitFor(() => expect(cancelRestNotification).toHaveBeenCalled());
  });
});

describe("a superset", () => {
  it("serves no rest between the exercises of the group", async () => {
    await cache(supersetSnapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    // A1 is done; A2 is what happens next, and no rest is owed in between.
    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.some((entry) => entry.kind === "complete_set")).toBe(true);
    });
    expect(screen.queryByTestId("rest-timer")).toBeNull();
  });

  it("rests the group's own length once its last exercise is done", async () => {
    await cache(supersetSnapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await userEvent.click(await screen.findByTestId(`complete-set-${partnerSetId}`));

    await screen.findByTestId("rest-timer");
    // The group's 90 seconds, not the exercise's own 240.
    expect(readRest()).toBeLessThanOrEqual(90);
    expect(readRest()).toBeGreaterThanOrEqual(85);
  });
});

describe("holding the screen awake", () => {
  it("asks for a lock once the workout is on screen", async () => {
    const wakeLock = installWakeLock();
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId("workout-exercise-list");

    await waitFor(() => expect(wakeLock.request).toHaveBeenCalledWith("screen"));
  });

  /**
   * The setting is read from the snapshot, which is an asynchronous Dexie read.
   *
   * A component that seeded state from it on first render would capture the
   * fallback — the snapshot is null then — and go on requesting a lock the
   * user's profile had turned off. Deriving it per render is what makes this
   * pass, and this test is the reason it is derived.
   */
  it("does not ask when the profile has the setting turned off", async () => {
    const wakeLock = installWakeLock();
    await cache(snapshot({ wakeLockEnabled: false }));
    renderLogger();

    await screen.findByTestId("workout-exercise-list");
    await waitFor(() =>
      expect(screen.getByTestId("wake-lock-toggle").textContent).toBe(
        "Screen may sleep",
      ),
    );

    expect(wakeLock.request).not.toHaveBeenCalled();
  });

  it("asks again when the page comes back to the foreground", async () => {
    const wakeLock = installWakeLock();
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId("workout-exercise-list");
    await waitFor(() => expect(wakeLock.request).toHaveBeenCalledTimes(1));

    // Hiding the page makes the browser drop the lock on its own; coming back
    // has to take it again, or the screen sleeps for the rest of the workout.
    await act(async () => {
      wakeLock.releaseFromBrowser();
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => expect(wakeLock.request).toHaveBeenCalledTimes(2));
  });

  /**
   * A restore fires `pageshow` and `visibilitychange` together, and both ask.
   *
   * Nothing has resolved yet when the second asks, so the guard at the top of
   * `acquire` sees no lock held and lets it through. Whichever grant loses the
   * race has to be handed straight back: kept, it would be held by a variable
   * nobody reads, and the user's own "Screen may sleep" would then release the
   * one the hook remembers while the forgotten one kept the screen lit.
   */
  it("keeps exactly one lock when two requests are in flight at once", async () => {
    const releases: ReturnType<typeof vi.fn>[] = [];
    const pending: (() => void)[] = [];

    const request = vi.fn(
      () =>
        new Promise((resolve) => {
          pending.push(() => {
            const release = vi.fn(() => Promise.resolve());
            releases.push(release);
            resolve({ release, addEventListener: () => {} });
          });
        }),
    );

    Object.defineProperty(navigator, "wakeLock", {
      value: { request },
      configurable: true,
    });

    await cache(snapshot());
    renderLogger();

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    await act(async () => {
      window.dispatchEvent(new Event("pageshow"));
    });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    // Both answer only now, which is what makes them concurrent.
    await act(async () => {
      for (const resolve of pending) resolve();
    });

    expect(releases).toHaveLength(2);
    expect(releases.filter((release) => release.mock.calls.length > 0)).toHaveLength(1);
  });

  it("releases the lock when the user turns it off", async () => {
    const wakeLock = installWakeLock();
    await cache(snapshot());
    renderLogger();

    await waitFor(() => expect(wakeLock.request).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByTestId("wake-lock-toggle"));

    await waitFor(() => expect(wakeLock.release).toHaveBeenCalled());
  });

  it("logs a set exactly as well when the lock is refused", async () => {
    // iOS below 18.4 refuses inside an installed PWA, and Low Power Mode
    // refuses outright. Neither may cost the user a set (PRODUCT_SPEC §13).
    installWakeLock("refuse");
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await screen.findByTestId("rest-timer");
  });

  it("offers no toggle at all where the browser has no such API", async () => {
    removeWakeLock();
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId("workout-exercise-list");
    expect(screen.queryByTestId("wake-lock-toggle")).toBeNull();
  });
});
