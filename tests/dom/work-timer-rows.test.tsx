import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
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
 * Timing a set whose modality measures duration (phase 3 slice D4.2).
 *
 * The arithmetic is covered in `tests/unit/work-timer.test.ts`; what is left
 * here is the part only a rendered tree can answer — which rows offer to time a
 * set at all, that the timer opens over the rest rather than displacing it, and
 * that stopping puts the seconds in the box the user is about to send.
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
let setIds: string[];

function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

function snapshot(options: {
  modality: string;
  targetDurationSeconds?: number | null;
  sets?: number;
  side?: "both" | "left" | "right";
  unitSystem?: "metric" | "imperial";
}): WorkoutSnapshotPayload {
  const count = options.sets ?? 1;
  setIds = Array.from({ length: count }, () => newOperationId());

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
            side: options.side ?? "both",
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
      name: "Conditioning",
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
          sets: count,
          repMin: null,
          repMax: null,
          targetLoadKg: null,
          targetRir: null,
          targetRpe: null,
          targetDurationSeconds: options.targetDurationSeconds ?? null,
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
        name: "The exercise",
        modality: options.modality,
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
    ],
    preferences: {
      unitSystem: options.unitSystem ?? "imperial",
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

/** The bar's `m:ss` as seconds. */
function readWork(): number {
  const [minutes, seconds] = screen
    .getByTestId("work-elapsed")
    .textContent!.replace("+", "")
    .split(":");

  return Number(minutes) * 60 + Number(seconds);
}

function durationBox(setId: string): HTMLInputElement {
  return screen.getByTestId(`set-duration-${setId}`) as HTMLInputElement;
}

/** Moves the clock without delivering a tick, then lets the page notice. */
async function jumpTo(instant: number): Promise<void> {
  vi.spyOn(Date, "now").mockReturnValue(instant);

  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * PRODUCT_SPEC §9: a row never poses a question its exercise does not ask.
 *
 * The negative assertions are the ones that matter. A Start button on a set of
 * squats is not a broken feature — it is an offer to time something nobody
 * times, on the row where the user is trying to record a weight.
 */
describe("which sets can be timed", () => {
  it.each(["timed", "isometric", "distance", "cardio"])(
    "offers to time a %s set",
    async (modality) => {
      await cache(snapshot({ modality }));
      renderLogger();

      expect(await screen.findByTestId(`work-toggle-${setIds[0]}`)).toBeTruthy();
    },
  );

  it.each(["strength", "bodyweight"])(
    "does not offer to time a %s set",
    async (modality) => {
      await cache(snapshot({ modality }));
      renderLogger();

      await screen.findByTestId(`set-row-${setIds[0]}`);
      expect(screen.queryByTestId(`work-toggle-${setIds[0]}`)).toBeNull();
    },
  );
});

describe("the work timer", () => {
  it("shows nothing until a set is actually started", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(screen.queryByTestId("work-timer")).toBeNull();
  });

  it("names the exercise being performed", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

    expect(screen.getByText("Working on The exercise")).toBeTruthy();
    // The sheet has no heading, so the same line names the dialog.
    expect(
      screen.getByRole("dialog", { name: "Working on The exercise" }),
    ).toBeTruthy();
  });

  it.each(["timed", "isometric"])(
    "names the side of a one-sided %s set being timed, on screen and in what it announces",
    async (modality) => {
      await cache(snapshot({ modality, targetDurationSeconds: 30, side: "left" }));
      renderLogger();

      await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

      expect(screen.getByTestId("work-side").textContent).toBe("Left side · 0:30");
      expect(
        screen.getByRole("dialog", { name: "Working on The exercise, left side" }),
      ).toBeTruthy();
      // The live line is read whole, so reaching the target says the side too.
      const live = screen.getByTestId("work-timer").querySelector("[aria-live]")!;
      expect(live.getAttribute("aria-atomic")).toBe("true");
      expect(live.textContent).toBe("Working on The exercise. Left side · 0:30");

      await jumpTo(Date.now() + 31_000);

      expect(live.textContent).toBe("Target reached. Left side · 0:30");
    },
  );

  it("says no side for a set done with both", async () => {
    await cache(snapshot({ modality: "timed", targetDurationSeconds: 30 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

    expect(screen.queryByTestId("work-side")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Working on The exercise" }),
    ).toBeTruthy();
  });

  /**
   * The same claim the rest timer makes, and the reason both are arithmetic.
   *
   * Three minutes pass and NOT ONE TICK is delivered — only `Date.now` moves,
   * which is exactly what iOS does to a backgrounded page. A counter would come
   * back reading zero.
   */
  it("is right after three minutes in which no tick was delivered", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

    await jumpTo(Date.now() + 180_000);

    expect(Math.abs(readWork() - 180)).toBeLessThanOrEqual(2);
  });

  it("counts down against the plan's target rather than up", async () => {
    await cache(snapshot({ modality: "timed", targetDurationSeconds: 60 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

    await jumpTo(Date.now() + 20_000);

    expect(Math.abs(readWork() - 40)).toBeLessThanOrEqual(2);
  });

  it("says the target was reached rather than going negative", async () => {
    await cache(snapshot({ modality: "timed", targetDurationSeconds: 30 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

    await jumpTo(Date.now() + 45_000);

    expect(screen.getByText("Target reached")).toBeTruthy();
  });
});

/**
 * The point of the whole feature: the seconds land in the box that gets sent.
 *
 * Stopping deliberately does NOT complete the set. A cardio row records
 * distance, speed and incline beside the duration, and a stop that filed the
 * set on its own would either drop those or fork the write path the row owns.
 */
describe("stopping a timed set", () => {
  it("puts the elapsed seconds in the duration box", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));
    expect(durationBox(setIds[0]!).value).toBe("");

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 45_000);
    await userEvent.click(screen.getByTestId("work-stop"));

    expect(durationBox(setIds[0]!).value).toBe("45");
  });

  /**
   * A cardio row records distance, speed and incline beside its duration.
   *
   * Seeding the whole draft from the stop would have been the obvious way to
   * write this, and it would have wiped the distance the user entered BEFORE
   * they started the treadmill — taking work away in the act of recording some.
   * Nothing downstream would object: the columns are nullable by design.
   */
  it("leaves the other measurements the user already entered alone", async () => {
    await cache(snapshot({ modality: "cardio" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    await userEvent.type(screen.getByTestId(`set-distance-${setIds[0]}`), "1500");
    await userEvent.type(screen.getByTestId(`set-speed-${setIds[0]}`), "12");

    await userEvent.click(screen.getByTestId(`work-toggle-${setIds[0]}`));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 45_000);
    await userEvent.click(screen.getByTestId("work-stop"));

    expect(durationBox(setIds[0]!).value).toBe("45");
    expect(
      (screen.getByTestId(`set-distance-${setIds[0]}`) as HTMLInputElement).value,
    ).toBe("1500");
    expect(
      (screen.getByTestId(`set-speed-${setIds[0]}`) as HTMLInputElement).value,
    ).toBe("12");
  });

  it("stops the timer and completes the set in one tap, with the time it counted", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 45_000);
    await userEvent.click(screen.getByTestId("work-stop-complete"));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
      expect(ops[0]?.entityId).toBe(setIds[0]);
      expect(ops[0]?.payload).toMatchObject({ durationSeconds: 45 });
    });
    // No added weight typed: none is sent, so the set stores null, not 0.
    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).not.toHaveProperty("addedLoadKg");
    expect(screen.queryByTestId("work-timer")).toBeNull();
    expect(screen.queryByTestId(`empty-set-${setIds[0]}`)).toBeNull();
    expect(screen.queryByTestId(`load-check-${setIds[0]}`)).toBeNull();
    expect(screen.queryByTestId(`duration-check-${setIds[0]}`)).toBeNull();
  });

  it("can be cancelled without filling in a time or recording anything", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 45_000);
    await userEvent.click(screen.getByTestId("work-cancel"));

    expect(screen.queryByTestId("work-timer")).toBeNull();
    expect(durationBox(setIds[0]!).value).toBe("");
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
    expect(
      screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
    ).toBe("false");
  });

  it("does not complete the set", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 45_000);
    await userEvent.click(screen.getByTestId("work-stop"));

    expect(
      screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
    ).toBe("false");
    expect(screen.getByTestId(`complete-set-${setIds[0]}`).textContent).toBe(
      "Complete",
    );
  });

  it("can be stopped from the row as well as from the bar", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    const toggle = await screen.findByTestId(`work-toggle-${setIds[0]}`);
    await userEvent.click(toggle);
    expect(toggle.textContent).toBe("Stop");

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 20_000);
    await userEvent.click(toggle);

    expect(durationBox(setIds[0]!).value).toBe("20");
    expect(screen.queryByTestId("work-timer")).toBeNull();
  });

  /**
   * A hold fumbled and re-taken records the second attempt.
   *
   * The stop is identified by its instant as well as its set, so the row
   * re-seeds rather than treating the second stop as the one it already read.
   */
  it("re-seeds when the same set is timed a second time", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    const toggle = await screen.findByTestId(`work-toggle-${setIds[0]}`);
    const startedAt = Date.now();

    await userEvent.click(toggle);
    vi.spyOn(Date, "now").mockReturnValue(startedAt + 10_000);
    await userEvent.click(toggle);
    expect(durationBox(setIds[0]!).value).toBe("10");

    await userEvent.click(toggle);
    vi.spyOn(Date, "now").mockReturnValue(startedAt + 40_000);
    await userEvent.click(toggle);

    expect(durationBox(setIds[0]!).value).toBe("30");
  });
});

/**
 * "Stop and complete set" saves the way a tap saves, so the questions a tap
 * asks are asked here too: a hold's implausible added weight, and a time far
 * past the target, which is what a timer left running produces. Until every
 * question is confirmed nothing is saved and the stopped time stays in its
 * cell; once they are, the set is saved exactly once.
 */
describe("stopping and completing a hold that needs a question", () => {
  function addedLoadBox(setId: string): HTMLInputElement {
    return screen.getByTestId(`set-added-load-${setId}`) as HTMLInputElement;
  }

  async function stopAndCompleteAfter(seconds: number): Promise<void> {
    await userEvent.click(screen.getByTestId(`work-toggle-${setIds[0]}`));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + seconds * 1000);
    await userEvent.click(screen.getByTestId("work-stop-complete"));
  }

  async function opsNow() {
    return listAllOps(getOfflineDb(userId));
  }

  it("asks about an implausible added weight and saves nothing until it is answered", async () => {
    await cache(
      snapshot({
        modality: "isometric",
        targetDurationSeconds: 45,
        unitSystem: "metric",
      }),
    );
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-added-load-${setIds[0]}`),
      "400",
    );
    await stopAndCompleteAfter(45);

    expect(await screen.findByTestId(`load-check-${setIds[0]}`)).toBeTruthy();
    expect(screen.queryByTestId("work-timer")).toBeNull();
    expect(durationBox(setIds[0]!).value).toBe("45");
    expect(await opsNow()).toHaveLength(0);

    await userEvent.click(screen.getByTestId(`load-check-${setIds[0]}-confirm`));

    await waitFor(async () => {
      const ops = await opsNow();
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
      expect(ops[0]?.payload).toMatchObject({ durationSeconds: 45, addedLoadKg: 400 });
    });
  });

  it("keeps the stopped time and the weight in their cells when the weight is changed", async () => {
    await cache(
      snapshot({
        modality: "isometric",
        targetDurationSeconds: 45,
        unitSystem: "metric",
      }),
    );
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-added-load-${setIds[0]}`),
      "400",
    );
    await stopAndCompleteAfter(45);
    await userEvent.click(await screen.findByTestId(`load-check-${setIds[0]}-cancel`));

    expect(screen.queryByTestId(`load-check-${setIds[0]}`)).toBeNull();
    expect(durationBox(setIds[0]!).value).toBe("45");
    expect(addedLoadBox(setIds[0]!).value).toBe("400");
    expect(
      screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
    ).toBe("false");
    expect(await opsNow()).toHaveLength(0);
  });

  it("asks before saving a time stopped 12 minutes into a 45-second hold", async () => {
    await cache(snapshot({ modality: "isometric", targetDurationSeconds: 45 }));
    renderLogger();

    await screen.findByTestId(`work-toggle-${setIds[0]}`);
    await stopAndCompleteAfter(720);

    const question = await screen.findByTestId(`duration-check-${setIds[0]}`);
    expect(question.textContent).toContain("That's 12:00. Keep it?");
    expect(question.textContent).toContain("twice this set's 0:45 target");
    expect(await opsNow()).toHaveLength(0);

    await userEvent.click(screen.getByTestId(`duration-check-${setIds[0]}-cancel`));

    expect(durationBox(setIds[0]!).value).toBe("720");
    expect(
      screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
    ).toBe("false");
    expect(await opsNow()).toHaveLength(0);
  });

  it("saves the long time once it is kept", async () => {
    await cache(snapshot({ modality: "timed", targetDurationSeconds: 45 }));
    renderLogger();

    await screen.findByTestId(`work-toggle-${setIds[0]}`);
    await stopAndCompleteAfter(720);
    await userEvent.click(
      await screen.findByTestId(`duration-check-${setIds[0]}-confirm`),
    );

    await waitFor(async () => {
      const ops = await opsNow();
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
      expect(ops[0]?.payload).toMatchObject({ durationSeconds: 720 });
    });
  });

  it("asks about a time over three minutes on a hold with no target", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await screen.findByTestId(`work-toggle-${setIds[0]}`);
    await stopAndCompleteAfter(181);

    expect(
      (await screen.findByTestId(`duration-check-${setIds[0]}`)).textContent,
    ).toContain("no target time");
    expect(await opsNow()).toHaveLength(0);
  });

  it("asks nothing about a time at twice the target", async () => {
    await cache(snapshot({ modality: "isometric", targetDurationSeconds: 45 }));
    renderLogger();

    await screen.findByTestId(`work-toggle-${setIds[0]}`);
    await stopAndCompleteAfter(90);

    await waitFor(async () => {
      expect((await opsNow()).map((op) => op.kind)).toEqual(["complete_set"]);
    });
    expect(screen.queryByTestId(`duration-check-${setIds[0]}`)).toBeNull();
  });

  it("saves nothing when the time is changed, and asks no weight question after it", async () => {
    await cache(
      snapshot({
        modality: "isometric",
        targetDurationSeconds: 45,
        unitSystem: "metric",
      }),
    );
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-added-load-${setIds[0]}`),
      "400",
    );
    await stopAndCompleteAfter(720);
    await userEvent.click(
      await screen.findByTestId(`duration-check-${setIds[0]}-cancel`),
    );

    expect(screen.queryByTestId(`load-check-${setIds[0]}`)).toBeNull();
    expect(durationBox(setIds[0]!).value).toBe("720");
    expect(addedLoadBox(setIds[0]!).value).toBe("400");
    expect(await opsNow()).toHaveLength(0);
  });

  it("asks both questions on a long, heavy hold and saves once when both are kept", async () => {
    await cache(
      snapshot({
        modality: "isometric",
        targetDurationSeconds: 45,
        unitSystem: "metric",
      }),
    );
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-added-load-${setIds[0]}`),
      "400",
    );
    await stopAndCompleteAfter(720);
    await userEvent.click(
      await screen.findByTestId(`duration-check-${setIds[0]}-confirm`),
    );

    expect(await screen.findByTestId(`load-check-${setIds[0]}`)).toBeTruthy();
    expect(await opsNow()).toHaveLength(0);

    await userEvent.click(screen.getByTestId(`load-check-${setIds[0]}-confirm`));

    await waitFor(async () => {
      const ops = await opsNow();
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
      expect(ops[0]?.payload).toMatchObject({ durationSeconds: 720, addedLoadKg: 400 });
    });
    // Let anything still settling finish, then check nothing was filed twice.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(await opsNow()).toHaveLength(1);
  });

  it("does not ask about a kept time again after the weight is changed", async () => {
    await cache(
      snapshot({
        modality: "isometric",
        targetDurationSeconds: 45,
        unitSystem: "metric",
      }),
    );
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-added-load-${setIds[0]}`),
      "400",
    );
    await stopAndCompleteAfter(720);
    await userEvent.click(
      await screen.findByTestId(`duration-check-${setIds[0]}-confirm`),
    );
    await userEvent.click(await screen.findByTestId(`load-check-${setIds[0]}-cancel`));
    expect(await opsNow()).toHaveLength(0);

    await userEvent.clear(addedLoadBox(setIds[0]!));
    await userEvent.type(addedLoadBox(setIds[0]!), "40");
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      const ops = await opsNow();
      expect(ops.map((op) => op.kind)).toEqual(["complete_set"]);
      expect(ops[0]?.payload).toMatchObject({ durationSeconds: 720, addedLoadKg: 40 });
    });
    expect(screen.queryByTestId(`duration-check-${setIds[0]}`)).toBeNull();
    expect(screen.queryByTestId(`load-check-${setIds[0]}`)).toBeNull();
  });

  it("asks nothing on a plain Stop, which fills the time and saves nothing", async () => {
    await cache(
      snapshot({
        modality: "isometric",
        targetDurationSeconds: 45,
        unitSystem: "metric",
      }),
    );
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-added-load-${setIds[0]}`),
      "400",
    );
    await userEvent.click(screen.getByTestId(`work-toggle-${setIds[0]}`));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 720_000);
    await userEvent.click(screen.getByTestId("work-stop"));

    expect(durationBox(setIds[0]!).value).toBe("720");
    expect(screen.queryByTestId(`duration-check-${setIds[0]}`)).toBeNull();
    expect(screen.queryByTestId(`load-check-${setIds[0]}`)).toBeNull();
    expect(
      screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
    ).toBe("false");
    expect(await opsNow()).toHaveLength(0);
  });
});

/**
 * The work timer is a sheet over the workout, and the rest bar stays behind it.
 *
 * The rest anchor is live for as long as the rest it measures, whatever is being
 * performed on top of it — so starting the next set does not blank the bar, and
 * stopping the set finds the rest still where it was.
 */
describe("work and rest together", () => {
  it("opens the work timer over a rest that is still running", async () => {
    await cache(
      snapshot({ modality: "isometric", sets: 2, targetDurationSeconds: 30 }),
    );
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    await userEvent.click(screen.getByTestId(`work-toggle-${setIds[1]}`));

    expect(screen.getByTestId("work-timer")).toBeTruthy();
    expect(screen.getByTestId("rest-timer")).toBeTruthy();
  });

  it("hands the bar back to the rest when the set is stopped", async () => {
    await cache(
      snapshot({ modality: "isometric", sets: 2, targetDurationSeconds: 30 }),
    );
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId("rest-timer");

    await userEvent.click(screen.getByTestId(`work-toggle-${setIds[1]}`));
    await userEvent.click(screen.getByTestId("work-stop"));

    expect(screen.queryByTestId("work-timer")).toBeNull();
    expect(screen.getByTestId("rest-timer")).toBeTruthy();
  });

  /**
   * A timer ends when its set does.
   *
   * Without this the bar would go on counting a set that is already recorded,
   * on the one screen the user is looking at between sets.
   */
  it("stops timing a set that gets completed", async () => {
    await cache(snapshot({ modality: "isometric", targetDurationSeconds: 30 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`work-toggle-${setIds[0]}`));
    expect(screen.getByTestId("work-timer")).toBeTruthy();

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    /**
     * Waited for rather than asserted outright. Completing a set is a durable
     * write followed by an engine refresh, so the projection that marks the set
     * done arrives a tick after the click resolves — asserting immediately
     * passes on an idle machine and fails on a busy one.
     */
    await waitFor(() => expect(screen.queryByTestId("work-timer")).toBeNull());
  });

  /**
   * A recorded set is not a set anyone is about to perform.
   *
   * The button was reachable before this and did NOTHING: the row offered Start
   * on a completed set, the tap set the running timer, and the screen derived it
   * straight back to null because the set was done — so the label stayed
   * "Start" and no bar appeared. A control that silently does nothing is how a
   * user comes to distrust the screen, which is the same reasoning the Add set
   * error path already follows.
   */
  it("stops offering to time a set that is already recorded", async () => {
    await cache(snapshot({ modality: "isometric", targetDurationSeconds: 30 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await waitFor(() =>
      expect(screen.queryByTestId(`work-toggle-${setIds[0]}`)).toBeNull(),
    );
  });

  it("draws no bar at all when neither mode is active", async () => {
    await cache(snapshot({ modality: "isometric" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(screen.queryByTestId("timer-bar")).toBeNull();
  });
});
