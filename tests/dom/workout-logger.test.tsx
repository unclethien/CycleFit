import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import {
  getSyncEngine,
  resetSyncEngine,
} from "@/features/offline/sync-engine-provider";
import { resetUi, toast } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { startFreestyleWorkout } from "@/features/workouts/start-workout";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { enqueueOperation, listAllOps, markFailed } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * Logging a strength set with no network (phase 3 step 6).
 *
 * What matters here is less how the rows look than what reaches disk before the
 * screen changes, and that a set already logged survives being re-rendered from
 * a snapshot the server has not caught up with. That second one is why queued
 * operations are projected in `resolveActiveSession` rather than held in
 * component state: a refresh mid-workout would otherwise redraw completed sets
 * as empty, and the user would tap them again.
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

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000d2";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000d3";

/** A fresh user, and therefore a fresh queue, per test. */
let userId: string;
let sessionId: string;
let logId: string;
let setIds: string[];

/** Nothing reachable: the logger runs entirely off Dexie. */
function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

/**
 * Reachable, and refusing every operation with a 400.
 *
 * §6 maps a 4xx other than 408 or 429 to permanent failure, so this is the
 * shortest real path to a parked operation and a halted group.
 */
function refuseOperations(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url.startsWith("/api/workouts/ops")
        ? Promise.resolve(
            new Response(JSON.stringify({ error: "There is no such set." }), {
              status: 400,
              headers: { "content-type": "application/json" },
            }),
          )
        : Promise.reject(new TypeError("Failed to fetch")),
    ),
  );
}

function snapshot(
  options: {
    setCount?: number;
    unitSystem?: "imperial" | "metric";
    effortScale?: "rir" | "rpe";
    /** The effort the plan targets; only a planned effort earns a column on the row. */
    targetRir?: number;
    targetRpe?: string;
    previousLoadKg?: string;
    restTimerDefaultSeconds?: number;
    wakeLockEnabled?: boolean;
  } = {},
): WorkoutSnapshotPayload {
  const setCount = options.setCount ?? 2;
  setIds = Array.from({ length: setCount }, () => newOperationId());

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
          sets: setCount,
          repMin: 5,
          repMax: 8,
          targetLoadKg: null,
          targetRir: options.targetRir ?? null,
          targetRpe: options.targetRpe ?? null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          targetAssistedLoadKg: null,
          restSeconds: 120,
          progressionStrategy: "linear",
          note: null,
          prescription: null,
          previousPerformance:
            options.previousLoadKg === undefined
              ? null
              : {
                  exerciseId: EXERCISE_ID,
                  sessionId: newOperationId(),
                  performedAt: "2026-08-22T15:00:00.000Z",
                  sets: [
                    {
                      setNumber: 1,
                      side: "both" as const,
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
                      rir: 2,
                      rpe: null,
                      effortScale: "rir" as const,
                      entryUnit: "lb" as const,
                    },
                  ],
                },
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
        demoVideos: [{ url: "https://youtu.be/5jDEulwWs04", position: 1 }],
      },
    ],
    preferences: {
      unitSystem: options.unitSystem ?? "imperial",
      effortScale: options.effortScale ?? "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: options.restTimerDefaultSeconds ?? 120,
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("logging a set", () => {
  it("writes complete_set to the queue before the row says anything", async () => {
    await cache(snapshot());
    renderLogger();

    const complete = await screen.findByTestId(`complete-set-${setIds[0]}`);
    await userEvent.click(complete);

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.entityId).toBe(setIds[0]);
    // The queue group is the session, so the drain sends a workout's operations
    // in the order they were made and behind the start that created their rows.
    expect(op?.queueGroup).toBe(`session:${sessionId}`);
  });

  it("offers the exercise's demo and a YouTube search, in new tabs, from its menu", async () => {
    await cache(snapshot());
    renderLogger();

    // Behind the menu, not a row of buttons under the sets.
    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(screen.queryByTestId(`youtube-${logId}-video-1`)).toBeNull();

    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`videos-${logId}`));

    // The exercise's own demo, two taps from the set being logged.
    expect(
      (await screen.findByTestId(`youtube-${logId}-video-1`)).getAttribute("href"),
    ).toBe("https://youtu.be/5jDEulwWs04");

    const link = screen.getByTestId(`youtube-${logId}-search`);
    const url = new URL(link.getAttribute("href") ?? "");

    expect(url.hostname).toBe("www.youtube.com");
    expect(url.searchParams.get("search_query")).toBe("Back Squat exercise");
    // A new tab, so the workout in progress stays where it was.
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("keeps one menu for an exercise's secondary actions and Add set beside the sets", async () => {
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    const card = screen.getByTestId(`exercise-${logId}`);

    // One trigger, named for the exercise; none of the actions is drawn.
    expect(
      within(card).getAllByRole("button", { name: /^More actions for/ }),
    ).toHaveLength(1);
    expect(screen.getByTestId(`menu-${logId}`).getAttribute("aria-label")).toBe(
      "More actions for Back Squat",
    );
    for (const id of [
      `substitute-${logId}`,
      `pain-${logId}`,
      `remove-set-${setIds[1]}`,
      `videos-${logId}`,
    ]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.getByTestId(`add-set-${logId}`)).toBeDefined();

    await openExerciseMenu();

    const labels = ["Substitute", "Flag pain", "Demo videos", "Remove set"];
    const ids = [
      `substitute-${logId}`,
      `pain-${logId}`,
      `videos-${logId}`,
      `remove-set-${setIds[1]}`,
    ];
    for (const [index, id] of ids.entries()) {
      expect((await screen.findByTestId(id)).textContent).toContain(labels[index]);
    }
  });

  it("says no progress count of its own on the exercise", async () => {
    await cache(snapshot({ setCount: 2 }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    expect(screen.getByTestId(`exercise-${logId}`).textContent).not.toMatch(
      /\d+ of \d+ sets?/,
    );
  });

  it("shows the set completed while its operation is still queued", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    // The other set is untouched: completing one is not completing the exercise.
    expect(
      screen.getByTestId(`set-row-${setIds[1]}`).getAttribute("data-completed"),
    ).toBe("false");
  });

  /**
   * The scenario the projection exists for.
   *
   * The queue holds a `complete_set` and the snapshot — server truth — does not
   * know about it yet. A logger that read only the snapshot would draw an empty
   * set here, and the user standing in the gym would log it a second time.
   */
  it("still shows a set completed after a remount with the operation unsent", async () => {
    const payload = snapshot();
    await cache(payload);
    const target = setIds[0]!;

    await enqueueOperation(getOfflineDb(userId), {
      operation: {
        operationId: newOperationId(),
        kind: "complete_set",
        entityId: target,
        payload: { completedAt: "2026-08-29T15:20:00.000Z", reps: 5, loadKg: 61.23 },
      },
      queueGroup: `session:${sessionId}`,
    });

    renderLogger();

    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    expect(screen.getByTestId(`set-reps-${target}`)).toHaveProperty("value", "5");
  });

  it("records what the steppers were left showing", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await userEvent.type(await screen.findByTestId(`set-load-${target}`), "100");

    // Two presses of a five-pound step from the typed hundred; and one press of
    // the reps stepper, which starts at the plan's lower bound of 5.
    await userEvent.click(screen.getByTestId(`set-load-${target}-up`));
    await userEvent.click(screen.getByTestId(`set-load-${target}-up`));
    await userEvent.click(screen.getByTestId(`set-reps-${target}-up`));
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    // 110 lb, stored as the kilograms the column holds, with the unit the
    // user typed in riding along so it reads back as 110 lb.
    expect(op?.payload).toMatchObject({ loadKg: 49.9, entryUnit: "lb", reps: 6 });
  });

  it("steps by 2.5 and records kilograms for a metric user", async () => {
    await cache(snapshot({ unitSystem: "metric" }));
    renderLogger();

    const target = setIds[0]!;
    await userEvent.type(await screen.findByTestId(`set-load-${target}`), "20");

    await userEvent.click(screen.getByTestId(`set-load-${target}-up`));
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ loadKg: 22.5, entryUnit: "kg" });
  });

  /**
   * The failure this row's text state exists to prevent.
   *
   * `input[type="number"]` reports an empty value for anything not yet a valid
   * float, so a numeric state driven from it goes null the moment the user
   * types the decimal point — while the box still visibly reads `135.`, because
   * React sees the DOM already agree and leaves the text alone. Completing
   * there recorded a set with no load while the screen showed one.
   */
  it("keeps a half-typed number on screen and records it once finished", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    const load = await screen.findByTestId(`set-load-${target}`);

    await userEvent.type(load, "135.");
    expect(load).toHaveProperty("value", "135.");

    await userEvent.type(load, "5");
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ loadKg: 61.46, entryUnit: "lb" });
  });

  it("does not rewrite a trailing zero while it is being typed", async () => {
    await cache(snapshot());
    renderLogger();

    const load = await screen.findByTestId(`set-load-${setIds[0]}`);
    await userEvent.type(load, "135.10");

    // A number-shaped state would round this to `135.1` under the cursor.
    expect(load).toHaveProperty("value", "135.10");
  });

  it("prefills from what was performed last time, in the user's own unit", async () => {
    await cache(snapshot({ previousLoadKg: "61.23" }));
    renderLogger();

    const target = setIds[0]!;
    // 61.23 kg is the 135 lb the user typed last time, recovered exactly.
    await waitFor(() =>
      expect(screen.getByTestId(`set-load-${target}`)).toHaveProperty("value", "135"),
    );
    expect(screen.getByTestId(`set-reps-${target}`)).toHaveProperty("value", "5");
    // Last time is the row's own Last column, not a line above the sets.
    expect(screen.getByTestId(`set-last-${target}`).textContent).toBe("135×5");
    // Said in words too, in the user's unit, so a clipped cell loses nothing.
    expect(screen.getByTestId(`set-last-${target}`).getAttribute("aria-label")).toBe(
      "Last time 135 lb by 5",
    );
    expect(screen.queryByTestId(`previous-${logId}`)).toBeNull();
  });
});

describe("carrying the weight forward", () => {
  /** Types a load into a set and checks it, then waits for the check to land. */
  async function logSet(setId: string, load: string): Promise<void> {
    const input = await screen.findByTestId(`set-load-${setId}`);
    await userEvent.clear(input);
    await userEvent.type(input, load);
    await userEvent.click(screen.getByTestId(`complete-set-${setId}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setId}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
  }

  it("shows the weight just checked on the next set, and steps from it, storing nothing", async () => {
    await cache(snapshot({ setCount: 4 }));
    renderLogger();

    await logSet(setIds[0]!, "135");
    await logSet(setIds[1]!, "135");
    await logSet(setIds[2]!, "135");

    const next = setIds[3]!;
    await waitFor(() =>
      expect(screen.getByTestId(`set-load-${next}`)).toHaveProperty("value", "135"),
    );

    await userEvent.click(screen.getByTestId(`set-load-${next}-up`));
    expect(screen.getByTestId(`set-load-${next}`)).toHaveProperty("value", "140");

    // Three checks filed three operations; the carried and stepped draft filed none.
    const ops = await listAllOps(getOfflineDb(userId));
    expect(ops.map((op) => op.entityId)).toEqual(setIds.slice(0, 3));
  });

  it("keeps a weight typed on the next set when a set above is checked", async () => {
    await cache(snapshot({ setCount: 4 }));
    renderLogger();

    const next = setIds[3]!;
    await userEvent.type(await screen.findByTestId(`set-load-${next}`), "140");

    await logSet(setIds[2]!, "135");

    expect(screen.getByTestId(`set-load-${next}`)).toHaveProperty("value", "140");
  });

  it("replaces a draft when the set's own stored value arrives", async () => {
    await cache(snapshot({ setCount: 4 }));
    renderLogger();

    const next = setIds[3]!;
    await userEvent.type(await screen.findByTestId(`set-load-${next}`), "140");

    // Another device recorded this set: what the server holds beats a draft.
    await enqueueOperation(getOfflineDb(userId), {
      operation: {
        operationId: newOperationId(),
        kind: "complete_set",
        entityId: next,
        payload: { completedAt: "2026-08-29T15:20:00.000Z", reps: 5, loadKg: 45.36 },
      },
      queueGroup: `session:${sessionId}`,
    });
    await getSyncEngine(userId)?.refreshState();

    await waitFor(() =>
      expect(screen.getByTestId(`set-load-${next}`)).toHaveProperty("value", "100"),
    );
  });

  it("offers no stepper on a load that is still blank", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    const load = await screen.findByTestId(`set-load-${target}`);
    const stepper = screen.getByTestId(`set-load-${target}-up`).parentElement!;
    // Focused, so the stepper would be on this cell if it had anything to step from.
    await userEvent.click(load);
    expect(stepper.hidden).toBe(true);

    await userEvent.type(load, "135");
    expect(stepper.hidden).toBe(false);
  });
});

describe("the set rows", () => {
  /** What the column heading over the sets says, cell by cell. */
  function headings(): string[] {
    const heading = screen.getByTestId(`set-cols-${logId}`);
    return [...heading.querySelectorAll(".nx-set-n, .nx-set-last, .nx-set-cell")].map(
      (cell) => cell.textContent ?? "",
    );
  }

  it("heads the columns Set, Last, the unit, Reps and a check", async () => {
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(headings()).toEqual(["Set", "Last", "lb", "Reps"]);
    expect(
      screen.getByTestId(`set-cols-${logId}`).querySelector(".nx-set-check"),
    ).not.toBeNull();
  });

  it("names the unit the user lifts in", async () => {
    await cache(snapshot({ unitSystem: "metric" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(headings()).toEqual(["Set", "Last", "kg", "Reps"]);
  });

  it("has no effort column, even when the plan targets an effort", async () => {
    await cache(snapshot({ targetRir: 2 }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(headings()).toEqual(["Set", "Last", "lb", "Reps"]);
    expect(screen.queryByTestId(`set-effort-${setIds[0]}`)).toBeNull();
  });

  it("records no effort when a set is ticked", async () => {
    await cache(snapshot({ previousLoadKg: "61.23" }));
    renderLogger();

    const target = setIds[0]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${target}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });
    const [op] = await listAllOps(getOfflineDb(userId));
    // Last time's RIR was 2: it is never carried onto a tick. A rating is its
    // own tap afterwards.
    expect(op?.payload).not.toHaveProperty("rir");
    expect(op?.payload).not.toHaveProperty("effortScale");
  });

  it("puts last time in each set's own Last column", async () => {
    await cache(snapshot({ previousLoadKg: "61.23" }));
    renderLogger();

    expect((await screen.findByTestId(`set-last-${setIds[0]}`)).textContent).toBe(
      "135×5",
    );
    // Last session ran one set; the second set compares with the final one.
    expect(screen.getByTestId(`set-last-${setIds[1]}`).textContent).toBe("135×5");
  });

  it("leaves Last empty when there is nothing to compare with", async () => {
    await cache(snapshot());
    renderLogger();

    const last = await screen.findByTestId(`set-last-${setIds[0]}`);
    expect(last.textContent).toBe("—");
    expect(last.getAttribute("aria-label")).toBe("No previous set");
  });

  it("shows the steppers for weight and reps together, on the next set only", async () => {
    await cache(snapshot({ setCount: 3, previousLoadKg: "61.23" }));
    renderLogger();

    const [first, second] = [setIds[0]!, setIds[1]!];
    await screen.findByTestId(`set-row-${first}`);

    const drawerOf = (id: string) =>
      screen.getByTestId(`set-row-${id}`).querySelector<HTMLElement>(".nx-set-drawer")!;
    expect(drawerOf(first).hidden).toBe(false);
    expect(drawerOf(second).hidden).toBe(true);

    // Weight and reps side by side: one drawer, both steppers showing.
    const load = screen.getByTestId(`set-load-${first}-up`).parentElement!;
    const reps = screen.getByTestId(`set-reps-${first}-up`).parentElement!;
    expect(load.parentElement).toBe(drawerOf(first));
    expect(reps.parentElement).toBe(drawerOf(first));
    expect(load.hidden).toBe(false);
    expect(reps.hidden).toBe(false);
  });

  it("does not move the steppers when another set is tapped", async () => {
    await cache(snapshot({ setCount: 3 }));
    renderLogger();

    const [first, second] = [setIds[0]!, setIds[1]!];
    await userEvent.click(await screen.findByTestId(`set-load-${second}`));

    expect(screen.getByTestId(`set-row-${first}`).getAttribute("data-open")).toBe(
      "true",
    );
    expect(screen.getByTestId(`set-row-${second}`).getAttribute("data-open")).toBe(
      "false",
    );
  });

  it("records a value typed into any row's cell", async () => {
    await cache(snapshot({ setCount: 3 }));
    renderLogger();

    const second = setIds[1]!;
    await userEvent.type(await screen.findByTestId(`set-load-${second}`), "95");
    await userEvent.click(screen.getByTestId(`complete-set-${second}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });
    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.entityId).toBe(second);
    expect(op?.payload).toMatchObject({ loadKg: 43.09, entryUnit: "lb" });
  });

  it("says nothing about sync on the row", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${target}`));
    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    // The set is queued and not yet delivered: the header says so, once.
    expect((await screen.findByTestId("workout-sync-label")).textContent).toMatch(
      /1 change/,
    );
    expect(screen.queryByTestId(`set-sync-${target}`)).toBeNull();
    expect(screen.getByTestId(`set-row-${target}`).textContent).not.toMatch(
      /offline|saving|sending|pending/i,
    );
  });
});

describe("the workout header", () => {
  it("holds Home on the left and one labelled Finish on the right, and nothing else", async () => {
    await cache(snapshot());
    renderLogger();

    const header = await screen.findByTestId("workout-header");
    const buttons = within(header)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(buttons).toEqual(["Finish"]);
    expect(within(header).getByRole("link").getAttribute("href")).toBe("/today");
  });

  it("opens Finish with nothing logged, offering Discard there, and Abandon once a set is logged", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));
    expect((await screen.findByTestId("abandon-workout")).textContent).toBe(
      "Discard workout",
    );
    await userEvent.click(screen.getByTestId("finish-cancel"));

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    await userEvent.click(screen.getByTestId("finish-workout"));
    expect((await screen.findByTestId("abandon-workout")).textContent).toBe(
      "Abandon workout",
    );
  });

  it("offline header counts the changes still on this phone", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
    });

    await waitFor(() =>
      expect(screen.getByTestId("workout-sync-label").textContent).toBe(
        "Offline · 1 change on this phone",
      ),
    );
  });

  it("counts a correction and an added set as changes, not only a checked set", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${target}`));
    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });
    await userEvent.click(screen.getByTestId(`add-set-${logId}`));
    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set", "add_set"]);
    });

    await waitFor(() =>
      expect(screen.getByTestId("workout-sync-label").textContent).toBe(
        "Offline · 2 changes on this phone",
      ),
    );
  });
});

describe("changing a set", () => {
  it("takes a second, deliberate tap to correct one already recorded", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    // Typing alone must not file anything: the server applier is explicit that
    // history is never silently modified.
    await userEvent.click(screen.getByTestId(`set-reps-${target}-up`));
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);

    await userEvent.click(screen.getByTestId(`complete-set-${target}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set", "edit_set"]);
    });
  });

  /** Past the moment a second tap is read as the first one bouncing. */
  function afterTheDoubleTapGuard(): void {
    const ticked = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(ticked + 1500);
  }

  async function tickAndSettle(target: string): Promise<void> {
    await userEvent.click(await screen.findByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
  }

  it("takes the tick back with a tap on a recorded set that has not been edited", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await tickAndSettle(target);
    afterTheDoubleTapGuard();

    await userEvent.click(screen.getByTestId(`complete-set-${target}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set", "edit_set"]);
      expect(ops[1]?.entityId).toBe(target);
      expect(ops[1]?.payload).toEqual({ completed: false });
    });
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("false"),
    );
  });

  it("reads a rapid double tap on the check as one tick, not a tick and an untick", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    // Two taps with nothing between them: the second can land after the first
    // has been stored and the row has gone to its done state.
    await userEvent.dblClick(await screen.findByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    // A third tap a moment later is still the same bounce.
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await new Promise((resolve) => setTimeout(resolve, 150));

    const ops = await listAllOps(getOfflineDb(userId));
    expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
    expect(screen.getByTestId(`set-row-${target}`).getAttribute("data-completed")).toBe(
      "true",
    );
    expect(screen.getByTestId("toast").textContent).not.toContain("unticked");
  });

  it("says a set was unticked and puts the tick back from the toast", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await tickAndSettle(target);
    afterTheDoubleTapGuard();
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));

    await waitFor(() =>
      expect(screen.getByTestId("toast").textContent).toContain("Set unticked"),
    );
    expect(screen.getByTestId("toast-action").textContent).toBe("Tick again");
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("false"),
    );

    await userEvent.click(screen.getByTestId("toast-action"));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual([
        "complete_set",
        "edit_set",
        "complete_set",
      ]);
      expect(ops[2]?.entityId).toBe(target);
    });
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
  });

  it("keeps the tick-again toast up through a later toast and re-ticks with what the set held", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await tickAndSettle(target);
    afterTheDoubleTapGuard();
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(screen.getByTestId("toast-action").textContent).toBe("Tick again"),
    );

    // A PR on another set lands while the undo is up.
    act(() => toast("New PR: Squat · 140 kg"));
    expect(screen.getByTestId("toast").textContent).toContain("Set unticked");
    expect(screen.getByTestId("toast-action").textContent).toBe("Tick again");

    await userEvent.click(screen.getByTestId("toast-action"));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual([
        "complete_set",
        "edit_set",
        "complete_set",
      ]);
      const first = ops[0]!.payload as Record<string, unknown>;
      const again = ops[2]!.payload as Record<string, unknown>;
      const { completedAt: firstAt, ...firstKept } = first;
      const { completedAt: againAt, ...againKept } = again;
      expect(firstAt).toBeTruthy();
      expect(againAt).toBeTruthy();
      expect(againKept).toEqual(firstKept);
    });
    // The line that waited behind it is said next.
    await waitFor(() =>
      expect(screen.getByTestId("toast").textContent).toBe("New PR: Squat · 140 kg"),
    );
  });

  it("drops the tick-again offer once the set is ticked by hand", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await tickAndSettle(target);
    afterTheDoubleTapGuard();
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("false"),
    );
    act(() => toast("Saved"));

    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    await waitFor(() => expect(screen.getByTestId("toast").textContent).toBe("Saved"));
    expect(screen.queryByTestId("toast-action")).toBeNull();
  });

  it("drops the tick-again offer once the unticked set is typed into", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await tickAndSettle(target);
    afterTheDoubleTapGuard();
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(screen.getByTestId("toast-action").textContent).toBe("Tick again"),
    );

    await userEvent.type(screen.getByTestId(`set-reps-${target}`), "9");

    expect(screen.queryByTestId("toast-action")).toBeNull();
    expect(screen.getByTestId("toast").textContent).toBe("");
  });

  it("does not offer tick-again for a set that was removed after it was unticked", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[1]!;
    await tickAndSettle(target);
    afterTheDoubleTapGuard();
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(screen.getByTestId("toast-action").textContent).toBe("Tick again"),
    );

    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`remove-set-${target}`));
    await waitFor(() => expect(screen.queryByTestId(`set-row-${target}`)).toBeNull());
    expect(screen.getByTestId("toast").textContent).toBe("Set removed.Undo");

    // Let the removal's Undo run out; the older offer must not take its place.
    await waitFor(
      () =>
        expect(screen.getByTestId("toast").textContent).not.toContain("Set removed"),
      { timeout: 10_000 },
    );
    expect(screen.getByTestId("toast").textContent).toBe("");
    expect(screen.queryByTestId("toast-action")).toBeNull();
  }, 20_000);

  it("releases the check even when refreshing the queue view throws", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await screen.findByTestId(`set-row-${target}`);
    const engine = getSyncEngine(userId);
    if (!engine) throw new Error("no sync engine for the test user");
    vi.spyOn(engine, "refreshState").mockRejectedValue(new Error("queue read failed"));

    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });
    await waitFor(() =>
      expect(screen.getByTestId(`complete-set-${target}`)).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(engine.refreshState).toHaveBeenCalled();

    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    // Still usable: the untick is not swallowed by a stuck busy flag.
    afterTheDoubleTapGuard();
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set", "edit_set"]);
    });
  });
  it("adds a set beyond the ones the plan contained", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`add-set-${logId}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["add_set"]);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ exerciseLogId: logId, setNumber: 3 });
    // And it is on screen straight away, because the projection reads the queue.
    await waitFor(() => expect(screen.getAllByTestId(/^set-row-/)).toHaveLength(3));
  });

  it("releases the card's controls even when refreshing the queue view throws", async () => {
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    const engine = getSyncEngine(userId);
    if (!engine) throw new Error("no sync engine for the test user");
    vi.spyOn(engine, "refreshState").mockRejectedValue(new Error("queue read failed"));

    await userEvent.click(screen.getByTestId(`add-set-${logId}`));
    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });
    await waitFor(() =>
      expect(screen.getByTestId(`add-set-${logId}`)).toHaveProperty("disabled", false),
    );
    expect(engine.refreshState).toHaveBeenCalled();

    // Still usable: the second tap is not swallowed by a stuck busy flag.
    await userEvent.click(screen.getByTestId(`add-set-${logId}`));
    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(2);
    });
  });

  it("removes a set, but never the last one standing", async () => {
    await cache(snapshot({ setCount: 1 }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    await openExerciseMenu();
    await screen.findByTestId(`videos-${logId}`);
    expect(screen.queryByTestId(`remove-set-${setIds[0]}`)).toBeNull();
  });

  it("removes a set when there is more than one", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[1]!;
    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`remove-set-${target}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["remove_set"]);
    });
    await waitFor(() => expect(screen.queryByTestId(`set-row-${target}`)).toBeNull());
  });
});

describe("an exercise's details in the logger", () => {
  it("open from the exercise's menu, from the saved copy, with no connection", async () => {
    const payload = snapshot();
    payload.exerciseNames[0]!.details = {
      description: null,
      primaryMuscles: ["Quadriceps"],
      secondaryMuscles: [],
      equipment: ["Barbell"],
    };
    await cache(payload);
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`details-${logId}`));

    const sheet = await screen.findByTestId("exercise-details-sheet");
    expect(within(sheet).getByRole("heading", { name: "Back Squat" })).toBeDefined();
    expect(sheet.textContent).toContain("Main muscles");
    expect(sheet.textContent).toContain("Quadriceps");
    expect(sheet.textContent).toContain("Barbell");
    // Nothing the catalogue left empty is drawn as an empty heading.
    expect(sheet.textContent).not.toContain("Also works");
  });

  it("are not offered when the saved copy predates them", async () => {
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    await openExerciseMenu();

    expect(await screen.findByTestId(`videos-${logId}`)).toBeDefined();
    expect(screen.queryByTestId(`details-${logId}`)).toBeNull();
  });
});

describe("an exercise the library has retired", () => {
  it("still logs, and says it is retired", async () => {
    const payload = snapshot();
    payload.exerciseNames[0]!.retired = true;
    await cache(payload);
    renderLogger();

    expect((await screen.findByTestId(`retired-${logId}`)).textContent).toContain(
      "retired",
    );

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));
    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
    });
  });

  it("says nothing about an exercise that is still in the library", async () => {
    await cache(snapshot());
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(screen.queryByTestId(`retired-${logId}`)).toBeNull();
  });
});

describe("ticking a set with nothing in it", () => {
  async function blankFirstSet(): Promise<string> {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await userEvent.clear(await screen.findByTestId(`set-reps-${target}`));
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));
    await screen.findByTestId(`empty-set-${target}`);
    return target;
  }

  it("asks first, and records nothing if the lifter goes back", async () => {
    const target = await blankFirstSet();

    await userEvent.click(screen.getByTestId(`empty-set-${target}-cancel`));

    await waitFor(() => expect(screen.queryByTestId(`empty-set-${target}`)).toBeNull());
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
    expect(screen.getByTestId(`set-row-${target}`).getAttribute("data-completed")).toBe(
      "false",
    );
  });

  it("records the set when the lifter completes it anyway", async () => {
    const target = await blankFirstSet();

    await userEvent.click(screen.getByTestId(`empty-set-${target}-confirm`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
    });
  });

  it("does not ask about a set that has numbers in it", async () => {
    await cache(snapshot());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });
    expect(screen.queryByTestId(`empty-set-${setIds[0]}`)).toBeNull();
  });
});

describe("removing a set", () => {
  it("asks before removing one that was already recorded", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[1]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`remove-set-${target}`));
    await userEvent.click(await screen.findByTestId(`remove-confirm-${logId}-cancel`));

    await waitFor(() =>
      expect(screen.queryByTestId(`remove-confirm-${logId}`)).toBeNull(),
    );
    const ops = await listAllOps(getOfflineDb(userId));
    expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
    expect(screen.getByTestId(`set-row-${target}`)).toBeTruthy();
  });

  it("puts the set back, completed, from the Undo on the toast", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[1]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`remove-set-${target}`));
    await userEvent.click(await screen.findByTestId(`remove-confirm-${logId}-confirm`));
    await waitFor(() => expect(screen.queryByTestId(`set-row-${target}`)).toBeNull());

    await userEvent.click(await screen.findByTestId("toast-action"));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual([
        "complete_set",
        "remove_set",
        "add_set",
      ]);
      expect(ops[2]?.entityId).toBe(target);
      expect(ops[2]?.payload).toMatchObject({
        exerciseLogId: logId,
        setNumber: 2,
        completed: true,
        reps: 5,
      });
    });
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${target}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
  });

  it("takes the Undo away once a set is added, so it cannot collide with the new number", async () => {
    await cache(snapshot({ setCount: 4 }));
    renderLogger();

    const target = setIds[3]!;
    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`remove-set-${target}`));
    await waitFor(() => expect(screen.queryByTestId(`set-row-${target}`)).toBeNull());
    expect((await screen.findByTestId("toast-action")).textContent).toBe("Undo");

    await userEvent.click(screen.getByTestId(`add-set-${logId}`));
    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["remove_set", "add_set"]);
    });
    await waitFor(() => expect(screen.queryByTestId("toast-action")).toBeNull());
  });

  it("offers Undo for a set that was never recorded, without asking first", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[1]!;
    await openExerciseMenu();
    await userEvent.click(await screen.findByTestId(`remove-set-${target}`));
    await waitFor(() => expect(screen.queryByTestId(`set-row-${target}`)).toBeNull());
    expect(screen.queryByTestId(`remove-confirm-${logId}`)).toBeNull();

    await userEvent.click(await screen.findByTestId("toast-action"));

    await waitFor(() => expect(screen.getByTestId(`set-row-${target}`)).toBeTruthy());
  });
});

/**
 * §6 halts a group at its first permanently-failed operation, and a workout's
 * group is the whole session — so without a way out, one operation the server
 * will never accept strands every set logged after it.
 */
describe("an operation the server refused", () => {
  async function withFailedOp(
    operation: { kind: "complete_set" | "edit_set"; payload: object } = {
      kind: "complete_set",
      payload: { completedAt: "2026-08-29T15:20:00.000Z", reps: 5 },
    },
  ): Promise<string> {
    await cache(snapshot());

    const db = getOfflineDb(userId);
    const op = await enqueueOperation(db, {
      operation: {
        operationId: newOperationId(),
        kind: operation.kind,
        entityId: setIds[0]!,
        payload: operation.payload,
      } as Parameters<typeof enqueueOperation>[1]["operation"],
      queueGroup: `session:${sessionId}`,
    });

    await markFailed(db, op.seq, {
      error: "That set does not exist.",
      now: Date.now(),
    });
    return op.opId;
  }

  /**
   * The transition, not just the resting state.
   *
   * A drain flips an operation from `pending` to `failed` in place: the row
   * count does not change, only its status does. The tests below mount with the
   * failure already written, which is the easy half — this one proves the
   * banner appears when the failure happens while the screen is open, which is
   * how it will actually happen to someone mid-workout.
   *
   * The drain is left to produce the failure rather than the status being
   * written by hand. Writing it by hand raced the engine: an operation already
   * in flight when the status changed had it overwritten by the drain's own
   * error handling a moment later, which made this test fail about one run in
   * five. Letting a refused request do the work removes the race and exercises
   * the real path — §6 maps a 4xx to permanent failure.
   */
  it("appears when an operation fails while the logger is already open", async () => {
    await cache(snapshot());
    refuseOperations();

    renderLogger();
    await screen.findByTestId("workout-exercise-list");
    expect(screen.queryByTestId("failed-operations-review")).toBeNull();

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    // Said once, in the header's status row, and not again as a toast.
    const status = await screen.findByTestId("workout-sync-label");
    await waitFor(() => expect(status.textContent).toContain("Sync failed · 1 change"));
    expect(status.getAttribute("data-tone")).toBe("failed");
    expect(screen.queryByTestId("toast")?.textContent ?? "").toBe("");

    await userEvent.click(await screen.findByTestId("failed-operations-review"));
    const sheet = await screen.findByTestId("failed-operations-sheet");
    expect(sheet.textContent).toContain("A set you logged");
    // The engine records the status rather than the body's own message; what
    // matters here is that the failure reached the screen at all. The status
    // line itself is kept behind the details toggle.
    expect(sheet.textContent).toContain("400");
  });

  it("says so, and shows what would be thrown away", async () => {
    const opId = await withFailedOp();
    renderLogger();

    const status = await screen.findByTestId("workout-sync-label");
    expect(status.textContent).toContain("Sync failed");

    // §11: the payload has to be visible before it can be discarded.
    await userEvent.click(await screen.findByTestId("failed-operations-review"));
    const sheet = await screen.findByTestId("failed-operations-sheet");
    expect(sheet.textContent).toContain("That set does not exist");
    expect(screen.getByTestId(`failed-payload-${opId}`).textContent).toContain(
      '"reps": 5',
    );
  });

  it("says what would be thrown away as a line of the log, with the JSON a fold deeper", async () => {
    const opId = await withFailedOp();
    renderLogger();

    await userEvent.click(await screen.findByTestId("failed-operations-review"));
    await screen.findByTestId("failed-operations-sheet");

    // The names come from the snapshot this phone already holds.
    const line = await screen.findByText("Set 1 of Back Squat \u00b7 5 reps");
    expect(line.getAttribute("data-testid")).toBe(`failed-summary-${opId}`);
    expect(line.textContent).not.toMatch(/[{}"]/);

    const outer = line.closest("details");
    const technical = screen.getByTestId(`failed-payload-${opId}`).closest("details");
    expect(technical).not.toBe(outer);
    expect(outer?.contains(technical)).toBe(true);
    expect(technical?.querySelector("summary")?.textContent).toBe("Technical details");
  });

  it("can retry it, keeping the same operation id", async () => {
    const opId = await withFailedOp();
    renderLogger();

    await userEvent.click(await screen.findByTestId("failed-operations-review"));
    await userEvent.click(await screen.findByTestId("retry-failed"));

    await waitFor(async () => {
      const [op] = await listAllOps(getOfflineDb(userId));
      expect(op?.status).toBe("pending");
    });

    // A retry is another delivery of one act, not a second act — a fresh id
    // would defeat the ledger and let one logged set apply twice.
    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.opId).toBe(opId);
  });

  /**
   * Reachable even when there is no workout to hang it beside.
   *
   * A queued end operation the server refuses resolves the session to null —
   * correctly, because the queue is newer than the snapshot — and the parked
   * operation is still halting its group. Scoped to an active workout, the way
   * out would disappear at the one moment it is the only way out.
   */
  it("is reachable when no session resolves at all", async () => {
    const db = getOfflineDb(userId);

    const op = await enqueueOperation(db, {
      operation: {
        operationId: newOperationId(),
        kind: "checkin",
        entityId: newOperationId(),
        payload: { date: "2026-08-29", energy: 3 },
      },
      queueGroup: "checkin",
    });
    await markFailed(db, op.seq, { error: "Rejected.", now: Date.now() });

    renderLogger();

    expect(await screen.findByTestId("workout-none")).toBeDefined();
    await userEvent.click(screen.getByTestId("failed-operations"));
    expect(await screen.findByTestId(`discard-${op.opId}`)).toBeDefined();
  });

  it("asks before discarding it, and keeps it if the answer is no", async () => {
    const opId = await withFailedOp();
    renderLogger();

    await userEvent.click(await screen.findByTestId("failed-operations-review"));
    await userEvent.click(await screen.findByTestId(`discard-${opId}`));

    // The first tap only asks. Nothing is thrown away yet, and the sheet says
    // what would be lost.
    const confirm = await screen.findByTestId(`discard-confirm-${opId}`);
    expect(confirm.textContent).toContain("only copy");
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);

    await userEvent.click(screen.getByTestId(`discard-cancel-${opId}`));
    expect(screen.queryByTestId(`discard-confirm-${opId}`)).toBeNull();
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
  });

  it("names a failed rating as how the set felt, and a failed set as the set", async () => {
    const rating = await withFailedOp({
      kind: "edit_set",
      payload: { rir: 0, effortScale: "rir" },
    });
    renderLogger();

    await userEvent.click(await screen.findByTestId("failed-operations-review"));
    await userEvent.click(await screen.findByTestId(`discard-${rating}`));
    const warning = (await screen.findByTestId(`discard-confirm-${rating}`))
      .textContent;
    expect(warning).toContain("removes how the set felt");
    expect(warning).not.toContain("the set logged here");
  });

  it("keeps the set wording for an edit that changes more than the rating", async () => {
    const edit = await withFailedOp({
      kind: "edit_set",
      payload: { reps: 6, rir: 2, effortScale: "rir" },
    });
    renderLogger();

    await userEvent.click(await screen.findByTestId("failed-operations-review"));
    await userEvent.click(await screen.findByTestId(`discard-${edit}`));
    expect(
      (await screen.findByTestId(`discard-confirm-${edit}`)).textContent,
    ).toContain("removes the set logged here");
  });

  it("can discard it, which unblocks the rest of the session", async () => {
    const opId = await withFailedOp();
    renderLogger();

    await userEvent.click(await screen.findByTestId("failed-operations-review"));
    await userEvent.click(await screen.findByTestId(`discard-${opId}`));
    await userEvent.click(await screen.findByTestId(`discard-confirmed-${opId}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("failed-operations-review")).toBeNull(),
    );
  });
});

it.each(["missing", "changed"] as const)(
  "restores frozen Last time, prescription and PR evidence after drain with %s Today",
  async (todayState) => {
    const { materializeSession, sessionSnapshotFrom } =
      await import("@/lib/workouts/materialize-session");
    const { sessionPlanFor, plannedExerciseFor } =
      await import("@/lib/workouts/planned-exercise");
    const { recordThresholdKg, personalRecords } =
      await import("@/lib/workouts/workout-summary");
    const { workoutSnapshotSchema } = await import("@/lib/workouts/snapshot");
    const original = snapshot({ previousLoadKg: "61.23" });
    original.todayPlan!.plannedExercises[0]!.prescription = {
      policy: "linear",
      kind: "up",
      unit: "lb",
      weight: 140,
      reps: 5,
      sets: 2,
      seconds: null,
      why: ["Original increase to {0} lb", 140],
    };
    const started = materializeSession(original.todayPlan!, {
      now: new Date("2026-08-29T15:00:00Z"),
      timezone: "America/Chicago",
      exerciseNames: original.exerciseNames,
    });
    const active = sessionSnapshotFrom(started);
    const frozenLog = active.exerciseLogs[0]!;
    const originalPrevious = structuredClone(
      frozenLog.targetSnapshot!.displayPreviousPerformance,
    );
    // A drained response must contain all evidence itself: no queued start remains.
    original.activeSession = active;
    if (todayState === "missing") original.todayPlan = null;
    else {
      original.todayPlan!.plannedExercises[0]!.previousPerformance!.sets[0]!.loadKg =
        "100";
      original.todayPlan!.plannedExercises[0]!.prescription!.weight = 225;
    }
    const afterDrain = workoutSnapshotSchema.parse(
      JSON.parse(JSON.stringify(original)),
    );
    await cache(afterDrain);
    renderLogger();
    expect(
      (await screen.findByTestId(`set-last-${frozenLog.setLogs[0]!.id}`)).textContent,
    ).toBe("135×5");
    expect(screen.getByTestId(`prescription-${frozenLog.id}`)).not.toBeNull();
    expect(screen.getByTestId(`why-${frozenLog.id}`).textContent).toContain(
      "Original increase to 140 lb",
    );
    expect(screen.getByTestId(`set-load-${frozenLog.setLogs[0]!.id}`)).toHaveProperty(
      "value",
      "140",
    );
    const frozenPlan = sessionPlanFor(afterDrain.activeSession, afterDrain.todayPlan)!;
    expect(frozenPlan.plannedExercises[0]!.previousPerformance).toEqual(
      originalPrevious,
    );
    expect(recordThresholdKg(frozenLog, frozenPlan.plannedExercises[0]!)).toBe(61.23);
    frozenLog.setLogs[0]!.completed = true;
    frozenLog.setLogs[0]!.loadKg = "65";
    expect(
      personalRecords({
        session: active,
        plannedFor: (log) => plannedExerciseFor(frozenPlan, log),
        nameFor: () => "Squat",
      }),
    ).toMatchObject([{ loadKg: 65, previousLoadKg: 61.23 }]);
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
  },
);

it("starts and reopens aggregated 240-row history with complete PR and bonus-set evidence", async () => {
  const { materializeSession, sessionSnapshotFrom } =
    await import("@/lib/workouts/materialize-session");
  const { sessionPlanFor } = await import("@/lib/workouts/planned-exercise");
  const { recordThresholdKg } = await import("@/lib/workouts/workout-summary");
  const { resolveDisplayedTargets } = await import("@/lib/workouts/set-entry");
  const original = snapshot({ previousLoadKg: "61.23" });
  const planned = original.todayPlan!.plannedExercises[0]!;
  const previousSet = planned.previousPerformance!.sets[0]!;
  planned.previousPerformance!.sets = Array.from({ length: 240 }, (_, index) => ({
    ...previousSet,
    setNumber: (index % 100) + 1,
    loadKg: index === 211 ? "90" : "61.23",
    reps: (index % 20) + 1,
  }));
  const expectedBonus = resolveDisplayedTargets({
    planned,
    setNumber: 3,
    side: "both",
    isWarmup: false,
  });
  const started = materializeSession(original.todayPlan!, {
    now: new Date("2026-08-29T15:00:00Z"),
    timezone: "America/Chicago",
    exerciseNames: original.exerciseNames,
  });
  const db = getOfflineDb(userId);
  await enqueueOperation(db, {
    operation: {
      kind: "start_session",
      entityId: started.sessionId,
      operationId: newOperationId(),
      payload: started.payload,
    },
    queueGroup: `session:${started.sessionId}`,
  });
  expect(await listAllOps(db)).toHaveLength(1);
  await db.pendingOps.clear(); // Model acknowledged drain, leaving only durable snapshot evidence.
  original.activeSession = sessionSnapshotFrom(started);
  original.todayPlan = null;
  await cache(original);
  renderLogger();
  const log = original.activeSession.exerciseLogs[0]!;
  const text = (await screen.findByTestId(`previous-${log.id}`)).textContent;
  expect(text).toContain("240 working rows of 240 total; aggregated");
  const frozenPlan = sessionPlanFor(original.activeSession, null)!;
  expect(frozenPlan.plannedExercises[0]!.previousPerformance).toBeNull();
  expect(recordThresholdKg(log, frozenPlan.plannedExercises[0]!)).toBe(90);
  expect(
    resolveDisplayedTargets({
      planned: frozenPlan.plannedExercises[0]!,
      setNumber: 3,
      side: "both",
      isWarmup: false,
    }),
  ).toEqual(expectedBonus);
  expect(log.targetSnapshot!.sets).toHaveLength(2);
});

describe("a workout logged outside the plan", () => {
  const STRENGTH = "01936b3c-0000-7000-8000-0000000000f1";
  const BODYWEIGHT = "01936b3c-0000-7000-8000-0000000000f2";
  const ASSISTED = "01936b3c-0000-7000-8000-0000000000f3";
  const TIMED = "01936b3c-0000-7000-8000-0000000000f4";
  const UNILATERAL = "01936b3c-0000-7000-8000-0000000000f5";

  const names = (
    [
      [STRENGTH, "Bench press", "strength", "bilateral", false],
      [BODYWEIGHT, "Push up", "bodyweight", "bilateral", false],
      [ASSISTED, "Band chin up", "bodyweight", "bilateral", true],
      [TIMED, "Plank", "isometric", "bilateral", false],
      [UNILATERAL, "Split squat", "strength", "unilateral", false],
    ] as const
  ).map(([id, name, modality, laterality, assisted]) => ({
    id,
    name,
    modality,
    laterality,
    assisted,
    substitutionFor: [],
    mediaGifPath: null,
    mediaImagePath: null,
  }));

  /**
   * The snapshot a freestyle start leaves behind, with a plan for today that
   * names the same bench press and carries a target, a prescription and a
   * "Last" line. None of it may reach the freestyle workout's card.
   */
  async function freestyleSnapshot(picks: readonly string[], listed = names) {
    const { materializeFreestyleSession, sessionSnapshotFrom } =
      await import("@/lib/workouts/materialize-session");
    const session = materializeFreestyleSession(
      picks.map((id) => {
        const exercise = names.find((row) => row.id === id)!;
        return { id, modality: exercise.modality, laterality: exercise.laterality };
      }),
      { now: new Date("2026-08-29T15:00:00Z"), timezone: "America/Chicago" },
    );
    const base = snapshot({ previousLoadKg: "100" });
    const planned = base.todayPlan!.plannedExercises[0]!;
    planned.exerciseId = STRENGTH;
    planned.targetLoadKg = "100.00";
    planned.prescription = {
      policy: "linear",
      kind: "up",
      unit: "kg",
      weight: 102.5,
      reps: 5,
      sets: null,
      seconds: null,
      why: ["Up to {0} kg.", 102.5],
    };
    base.activeSession = sessionSnapshotFrom(session);
    base.exerciseNames = listed.map((row) => ({ ...row }));
    return base;
  }

  it("is a plain workout: no day name, target, why or last line, even beside a plan for the same lift", async () => {
    const payload = await freestyleSnapshot([STRENGTH, BODYWEIGHT]);
    await cache(payload);
    renderLogger();

    expect((await screen.findByTestId("workout-title")).textContent).toBe("Workout");
    for (const log of payload.activeSession!.exerciseLogs) {
      expect(screen.getByTestId(`exercise-${log.id}`)).toBeDefined();
      for (const part of ["exercise-target", "prescription", "why", "previous"]) {
        expect(screen.queryByTestId(`${part}-${log.id}`), part).toBeNull();
      }
    }
    const [bench] = payload.activeSession!.exerciseLogs;
    expect(screen.getByTestId(`exercise-name-${bench!.id}`).textContent).toContain(
      "Bench press",
    );
    // Nothing was prefilled from today's plan: the load box is empty.
    const setId = bench!.setLogs[0]!.id;
    expect((screen.getByTestId(`set-load-${setId}`) as HTMLInputElement).value).toBe(
      "",
    );
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
  });

  it("poses each modality's own cells", async () => {
    const payload = await freestyleSnapshot([STRENGTH, BODYWEIGHT, ASSISTED, TIMED]);
    await cache(payload);
    renderLogger();
    await screen.findByTestId("workout-title");

    const cells = (logIndex: number) => {
      const set = payload.activeSession!.exerciseLogs[logIndex]!.setLogs[0]!;
      return [
        ...screen
          .getByTestId(`set-row-${set.id}`)
          .querySelectorAll("input[data-testid]"),
      ].map((input) => input.getAttribute("data-testid")?.replace(`-${set.id}`, ""));
    };

    expect(cells(0)).toEqual(["set-load", "set-reps"]);
    expect(cells(1)).toEqual(["set-reps", "set-added-load"]);
    // The Plank is isometric: seconds, then an optional added weight.
    expect(cells(3)).toEqual(["set-duration", "set-added-load"]);
    // The assisted flag is on the exercise's name row, so its box asks for
    // Assist rather than an added load.
    expect(cells(2)).toEqual(["set-reps", "set-assisted-load"]);
    const timedSet = payload.activeSession!.exerciseLogs[3]!.setLogs[0]!;
    expect(screen.getByTestId(`work-toggle-${timedSet.id}`)).toBeDefined();
  });

  it("draws a unilateral exercise as a left and a right row", async () => {
    const payload = await freestyleSnapshot([UNILATERAL]);
    await cache(payload);
    renderLogger();
    await screen.findByTestId("workout-title");

    const rows = payload.activeSession!.exerciseLogs[0]!.setLogs;
    expect(rows.map((row) => row.side)).toEqual(["left", "right"]);
    for (const row of rows) {
      expect(screen.getByTestId(`set-row-${row.id}`)).toBeDefined();
    }
  });

  it("adds a set, and logs one with a tick that is queued behind the start", async () => {
    const payload = await freestyleSnapshot([STRENGTH]);
    await cache(payload);
    renderLogger();
    const log = payload.activeSession!.exerciseLogs[0]!;

    await userEvent.click(await screen.findByTestId(`add-set-${log.id}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["add_set"]);
    });
    await waitFor(() => expect(screen.getAllByTestId(/^set-row-/)).toHaveLength(2));
  });

  /**
   * A pick found by online search, started and then left alone with no network:
   * the saved copy has never heard of it, so the start has to leave behind what
   * its card is drawn from.
   */
  async function startSearchPicks(
    picks: Parameters<typeof startFreestyleWorkout>[1],
  ): Promise<void> {
    const base = snapshot();
    base.activeSession = null;
    base.todayPlan = null;
    base.exerciseNames = [];
    await cache(base);
    await startFreestyleWorkout(getOfflineDb(userId), picks, {
      now: new Date("2026-08-29T15:00:00Z"),
      timezone: "America/Chicago",
    });
  }

  it("draws an assisted pick found by search with its name and an Assist box", async () => {
    await startSearchPicks([
      {
        id: ASSISTED,
        name: "Band chin up",
        modality: "bodyweight",
        laterality: "bilateral",
        assisted: true,
      },
    ]);
    renderLogger();

    expect(await screen.findByText("Band chin up")).toBeDefined();
    expect(screen.queryByText("Unnamed exercise")).toBeNull();
    const inputs = [
      ...document.querySelectorAll("[data-testid^='set-row-'] input[data-testid]"),
    ].map((input) => input.getAttribute("data-testid")!.replace(/-[0-9a-f-]{36}$/, ""));
    expect(inputs).toEqual(["set-reps", "set-assisted-load"]);
  });

  it("adds a left and a right row to a unilateral pick found by search", async () => {
    await startSearchPicks([
      {
        id: UNILATERAL,
        name: "Split squat",
        modality: "strength",
        laterality: "unilateral",
        assisted: false,
      },
    ]);
    renderLogger();
    const add = await screen.findByTestId(/^add-set-/);
    expect(screen.getAllByTestId(/^set-row-/)).toHaveLength(2);

    await userEvent.click(add);

    await waitFor(() => expect(screen.getAllByTestId(/^set-row-/)).toHaveLength(4));
    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      const added = ops.filter((op) => op.kind === "add_set");
      expect(added).toHaveLength(2);
      expect(added.map((op) => (op.payload as { side?: string }).side).sort()).toEqual([
        "left",
        "right",
      ]);
    });
  });

  it("takes a card's row variant from its own captured modality when the snapshot does not name the exercise yet", async () => {
    // An exercise picked from online search, then the app went offline before
    // the first drain: the names list has not learned it.
    const payload = await freestyleSnapshot([TIMED], []);
    await cache(payload);
    renderLogger();
    await screen.findByTestId("workout-title");

    const set = payload.activeSession!.exerciseLogs[0]!.setLogs[0]!;
    expect(
      screen.getByTestId(`exercise-name-${payload.activeSession!.exerciseLogs[0]!.id}`)
        .textContent,
    ).toContain("Unnamed exercise");
    expect(
      [
        ...screen
          .getByTestId(`set-row-${set.id}`)
          .querySelectorAll("input[data-testid]"),
      ].map((input) => input.getAttribute("data-testid")?.replace(`-${set.id}`, "")),
    ).toEqual(["set-duration", "set-added-load"]);
  });
});
