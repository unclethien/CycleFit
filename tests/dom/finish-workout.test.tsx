import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi, toast } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";
import * as sessionOperations from "@/features/workouts/session-operations";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * Ending a workout with no network (PRODUCT_SPEC §27 journey 13).
 *
 * What these cover is the pair of properties that make the end of a workout
 * survivable in a gym basement: the end operation reaches disk before anything
 * on screen changes, and the logger then agrees the workout is over — which it
 * can only learn by reading the queue, because no server has been told.
 *
 * The second is the interesting one. `resolveBaseSession` owns the end state and
 * resolves to no active session when it finds a queued end operation, so a
 * logger that still showed the workout after a finish would mean that ownership
 * had moved or broken. That is asserted here through the real screen rather than
 * against the resolver directly, because the resolver's own unit tests cannot
 * catch a component that stops calling it.
 */

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/workout",
}));

vi.mock("@/features/workouts/session-operations", async (importOriginal) => {
  const actual = await importOriginal<typeof sessionOperations>();
  return { ...actual, abandonWorkout: vi.fn(actual.abandonWorkout) };
});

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

/** Nothing reachable: the logger runs entirely off Dexie. */
function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

function snapshot(options: { completedSets?: number } = {}) {
  const completed = options.completedSets ?? 0;

  return {
    activeSession: {
      id: sessionId,
      cycleId: null,
      workoutDayId: null,
      startedAt: "2026-09-01T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: 4,
      soreness: 2,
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
          setLogs: [1, 2, 3].map((setNumber) => ({
            id: newOperationId(),
            exerciseLogId: logId,
            setNumber,
            isWarmup: false,
            completed: setNumber <= completed,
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
            completedAt: setNumber <= completed ? "2026-09-01T15:20:00.000Z" : null,
          })),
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
          sets: 3,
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

async function endOperations(): Promise<
  { kind: string; entityId: string; payload: unknown }[]
> {
  const ops = await listAllOps(getOfflineDb(userId));

  return ops.filter(
    (op) => op.kind === "finish_session" || op.kind === "abandon_session",
  );
}

beforeEach(() => {
  userId = newOperationId();
  sessionId = newOperationId();
  logId = newOperationId();

  push.mockClear();
  document.cookie = `cyclefit_user=${userId}`;
  goOffline();
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("finishing a workout", () => {
  it("queues one finish operation against the session", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-session"));

    await waitFor(async () => expect(await endOperations()).toHaveLength(1));

    const [finish] = await endOperations();
    expect(finish?.kind).toBe("finish_session");
    expect(finish?.entityId).toBe(sessionId);
  });

  /**
   * The rule `toFinishPayload` exists for, asserted through the UI.
   *
   * `start_session` already recorded energy 4 and soreness 2 for this session.
   * Finishing without answering must not send anything for them, because the
   * applier strips undefined and a null would clear what the user said at the
   * start of the workout.
   */
  it("sends nothing but the instant when the questions are skipped", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-session"));
    await waitFor(async () => expect(await endOperations()).toHaveLength(1));

    const [finish] = await endOperations();
    expect(Object.keys(finish?.payload as object)).toEqual(["completedAt"]);
  });

  it("carries the answers that were given", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-energy-2"));
    await userEvent.click(screen.getByTestId("finish-soreness-5"));
    await userEvent.type(screen.getByTestId("finish-notes"), "Knee tight");
    await userEvent.click(screen.getByTestId("finish-session"));

    await waitFor(async () => expect(await endOperations()).toHaveLength(1));

    const [finish] = await endOperations();
    expect(finish?.payload).toMatchObject({
      energy: 2,
      soreness: 5,
      notes: "Knee tight",
    });
  });

  /**
   * The queue is the only thing that knows the workout is over, so this is what
   * proves the resolver is still consulted. It is asserted after a full teardown
   * for the same reason the pain flag is: component state cannot survive it.
   */
  it("leaves the logger with no workout in progress, across a rebuild", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-session"));
    await waitFor(async () => expect(await endOperations()).toHaveLength(1));

    cleanup();
    resetSyncEngine();
    renderLogger();

    expect(await screen.findByTestId("workout-none")).toBeDefined();
    // And the panel goes with it — a screen offering to finish a workout that is
    // already over would queue a second end operation for the same session.
    expect(screen.queryByTestId("finish-workout")).toBeNull();
  });

  it("goes to today rather than to a session the server has never seen", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-session"));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/today"));
  });

  /**
   * Counted off the projected session, not off the plan: three sets were planned
   * and one was performed, and the number that matters at the end of a workout
   * is the one that was recorded.
   */
  it("summarises the workout in tiles before asking anything", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));

    expect((await screen.findByTestId("finish-duration")).textContent).toMatch(
      /^(\d+:\d\d|\d+ h \d+ m)$/,
    );
    expect(screen.getByTestId("finish-volume")).toBeDefined();
    // Nothing to beat: the fixture has no previous session for the exercise.
    expect(screen.getByTestId("finish-pr-count").textContent).toBe("—");
  });

  it("reports how many sets were actually logged", async () => {
    await cache(snapshot({ completedSets: 1 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    expect((await screen.findByTestId("finish-set-count")).textContent).toBe(
      "1 set logged",
    );
  });

  /**
   * The summary follows the workout for as long as the sheet is open.
   *
   * `openSheet` keeps the render closure it was given, so the session that
   * closure captured at the tap is the session it would report forever. Finish
   * tapped in the same moment as Complete — before the queue read that draws the
   * row as done has landed — then opens a sheet reporting a workout with nothing
   * logged, over a row the screen goes on to draw as completed. The same freeze
   * covers every later change: a set completed behind the sheet, and the drained
   * operation's snapshot refresh.
   */
  it("follows sets completed after it was opened", async () => {
    const payload = snapshot({ completedSets: 0 });
    const setIds = payload.activeSession.exerciseLogs[0]!.setLogs.map((set) => set.id);
    await cache(payload);
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    expect((await screen.findByTestId("finish-set-count")).textContent).toBe(
      "0 sets logged",
    );

    // Answered before the workout moves on, because the correction must not cost
    // the user what they have already told the sheet.
    await userEvent.click(screen.getByTestId("finish-energy-2"));
    await userEvent.type(screen.getByTestId("finish-notes"), "Knee tight");

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("finish-set-count").textContent).toBe("1 set logged"),
    );

    expect(screen.getByTestId("finish-notes")).toHaveProperty("value", "Knee tight");
    expect(screen.getByTestId("finish-energy-2").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});

describe("what Finish says on the way out", () => {
  it("confirms the finish and that it is waiting on this phone when there is no connection", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-session"));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/today"));
    expect(screen.getByTestId("toast").textContent).toBe(
      "Workout finished · saved on this phone, will sync when online",
    );
    vi.restoreAllMocks();
  });
});

describe("an Undo still on screen when the workout ends", () => {
  it("is taken down by a finish, so it cannot queue a set behind it", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await screen.findByTestId("finish-workout");
    const undo = vi.fn();
    act(() => toast("Set removed.", { label: "Undo", run: undo }));
    expect(screen.getByTestId("toast-action")).toBeDefined();

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-session"));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/today"));
    expect(screen.queryByTestId("toast-action")).toBeNull();
    expect(undo).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("is taken down by an abandon", async () => {
    await cache(snapshot({ completedSets: 2 }));
    renderLogger();

    await screen.findByTestId("abandon-workout");
    act(() => toast("Set removed.", { label: "Undo", run: vi.fn() }));
    expect(screen.getByTestId("toast-action")).toBeDefined();

    await userEvent.click(screen.getByTestId("abandon-workout"));
    await userEvent.click(screen.getByTestId("abandon-session"));

    await waitFor(async () => expect(await endOperations()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("toast-action")).toBeNull());
  });
});

describe("ending a workout that sat idle", () => {
  /** The same workout, begun an hour ago with its last set ten minutes ago. */
  function recentSnapshot() {
    const recent = snapshot({ completedSets: 3 });
    const now = Date.now();
    recent.activeSession.startedAt = new Date(now - 3_600_000).toISOString();
    for (const log of recent.activeSession.exerciseLogs) {
      for (const set of log.setLogs) {
        if (set.completed) set.completedAt = new Date(now - 600_000).toISOString();
      }
    }
    return recent;
  }

  it("offers to end at the last set, defaulting to now", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));

    expect(await screen.findByTestId("finish-end-choice")).toBeDefined();
    expect((screen.getByTestId("finish-end-now") as HTMLInputElement).checked).toBe(
      true,
    );
    expect(
      screen.getByTestId("finish-end-last-set").parentElement?.textContent,
    ).toMatch(/End at last set \(/);
  });

  it("reads the last set's time in the profile's zone, not the zone the workout began in", async () => {
    // Begun on a phone set to Chicago; the profile, like the rest of Today, is on Auckland time.
    const recent = snapshot({ completedSets: 3 });
    recent.activeSession.timezone = "America/Chicago";
    for (const set of recent.activeSession.exerciseLogs[0]!.setLogs) {
      if (set.completed) set.completedAt = "2026-09-01T15:20:00.000Z";
    }
    await cache({
      ...recent,
      preferences: { ...recent.preferences, timezone: "Pacific/Auckland" },
    });
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));

    const expected = new Date("2026-09-01T15:20:00.000Z").toLocaleTimeString(
      undefined,
      { hour: "numeric", minute: "2-digit", timeZone: "Pacific/Auckland" },
    );
    expect(
      (await screen.findByTestId("finish-end-last-set")).parentElement?.textContent,
    ).toContain(`End at last set (${expected})`);
  });

  it("records the last set's instant when that is chosen", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-end-last-set"));
    await userEvent.click(screen.getByTestId("finish-session"));
    await waitFor(async () => expect(await endOperations()).toHaveLength(1));

    const [finish] = await endOperations();
    expect(finish?.payload).toMatchObject({ completedAt: "2026-09-01T15:20:00.000Z" });
  });

  it("records the moment of the tap when the default is left alone", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();
    const before = Date.now();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("finish-session"));
    await waitFor(async () => expect(await endOperations()).toHaveLength(1));

    const [finish] = await endOperations();
    const at = Date.parse((finish?.payload as { completedAt: string }).completedAt);
    expect(at).toBeGreaterThanOrEqual(before);
  });

  it("offers nothing when the workout is recent", async () => {
    await cache(recentSnapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));

    expect(await screen.findByTestId("finish-session")).toBeDefined();
    expect(screen.queryByTestId("finish-end-choice")).toBeNull();
  });
});

describe("abandoning a workout", () => {
  it("asks before ending anything", async () => {
    await cache(snapshot({ completedSets: 2 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));

    // Nothing is queued by opening the confirmation — only by answering it.
    expect(await endOperations()).toHaveLength(0);
    expect(screen.getByTestId("abandon-confirm")).toBeDefined();
  });

  it("says that what was logged is kept", async () => {
    await cache(snapshot({ completedSets: 2 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));

    // The applier keeps every log by design, so the confirmation must not leave
    // someone believing they are about to delete two sets of work.
    expect(screen.getByTestId("abandon-confirm").textContent).toContain("is kept");
  });

  it("names the day as open to swap or train when nothing was logged", async () => {
    await cache(snapshot({ completedSets: 0 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));

    const dialog = screen.getByRole("dialog", { name: "Discard this workout?" });
    expect(within(dialog).getByTestId("abandon-confirm").textContent).toContain(
      "Nothing was logged. This day stays open to swap or train.",
    );
    expect(within(dialog).getByTestId("abandon-session").textContent).toBe("Discard");
  });

  it("queues the same abandon when a workout with nothing logged is discarded", async () => {
    await cache(snapshot({ completedSets: 0 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));
    await userEvent.click(screen.getByTestId("abandon-session"));

    await waitFor(async () => expect(await endOperations()).toHaveLength(1));
    const [discard] = await endOperations();
    expect(discard?.kind).toBe("abandon_session");
    expect(discard?.entityId).toBe(sessionId);
  });

  it("backs out without queueing anything", async () => {
    await cache(snapshot({ completedSets: 2 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));
    await userEvent.click(screen.getByTestId("abandon-cancel"));

    expect(screen.queryByTestId("abandon-confirm")).toBeNull();
    expect(await endOperations()).toHaveLength(0);
    // Still on the workout, still able to log.
    expect(screen.getByTestId("workout-exercise-list")).toBeDefined();
  });

  it("opens named, Abandon on top and focus on Keep going", async () => {
    await cache(snapshot({ completedSets: 2 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));

    const dialog = screen.getByRole("dialog", { name: "Abandon this workout?" });
    const abandon = within(dialog).getByTestId("abandon-session");
    const keep = within(dialog).getByTestId("abandon-cancel");
    expect(
      abandon.compareDocumentPosition(keep) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.activeElement).toBe(keep);
  });

  it("abandons nothing when Enter is held on the button that opened it", async () => {
    const user = userEvent.setup();
    await cache(snapshot({ completedSets: 2 }));
    renderLogger();
    (await screen.findByTestId("abandon-workout")).focus();

    // The press that opens the confirmation keeps repeating inside it.
    await user.keyboard("{Enter>15/}");

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await endOperations()).toHaveLength(0);
    expect(screen.getByTestId("workout-exercise-list")).toBeDefined();
  });

  it("says so and stays open when the device could not store the abandon", async () => {
    await cache(snapshot({ completedSets: 2 }));
    vi.mocked(sessionOperations.abandonWorkout).mockRejectedValueOnce(
      new Error("storage full"),
    );
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));
    await userEvent.click(screen.getByTestId("abandon-session"));

    expect((await screen.findByTestId("abandon-error")).textContent).toContain(
      "still open",
    );
    expect(screen.getByTestId("abandon-confirm")).toBeDefined();
    expect(await endOperations()).toHaveLength(0);
    expect(push).not.toHaveBeenCalled();

    // The next tap goes through.
    await userEvent.click(screen.getByTestId("abandon-session"));
    await waitFor(async () => expect(await endOperations()).toHaveLength(1));
  });

  it("queues an abandon that carries no answers to give", async () => {
    await cache(snapshot({ completedSets: 2 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));
    await userEvent.click(screen.getByTestId("abandon-session"));

    await waitFor(async () => expect(await endOperations()).toHaveLength(1));

    const [abandon] = await endOperations();
    expect(abandon?.kind).toBe("abandon_session");
    expect(abandon?.entityId).toBe(sessionId);
    expect(Object.keys(abandon?.payload as object)).toEqual(["completedAt"]);
  });

  it("ends the workout as far as the logger is concerned", async () => {
    await cache(snapshot({ completedSets: 2 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("abandon-workout"));
    await userEvent.click(screen.getByTestId("abandon-session"));

    await waitFor(async () => expect(await endOperations()).toHaveLength(1));

    cleanup();
    resetSyncEngine();
    renderLogger();

    expect(await screen.findByTestId("workout-none")).toBeDefined();
  });
});
