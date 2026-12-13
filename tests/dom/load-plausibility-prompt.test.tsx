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
 * The question a set asks before saving a load that looks like a slipped digit.
 *
 * A finished workout cannot be changed, so a 1000 typed for 100 would stand as
 * a record. The row asks at the tick, with no network, from the session
 * snapshot alone: past twice last session's best when the phone has one for
 * this exercise, past 300 kg when it has none. Confirming saves what was typed;
 * changing it saves nothing; and nothing is remembered, so the same mistake on
 * an edit asks again.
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

const BENCH = "01936b3c-0000-7000-8000-0000000000d1";
const DUMBBELL_PRESS = "01936b3c-0000-7000-8000-0000000000d2";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000d3";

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
  previousLoadKg: string | null;
  /** The exercise in the slot now; another than the planned one is a swap. */
  performedExerciseId?: string;
  unitSystem?: "metric" | "imperial";
}): WorkoutSnapshotPayload {
  setId = newOperationId();
  const performed = options.performedExerciseId ?? BENCH;

  return {
    activeSession: {
      id: sessionId,
      cycleId: null,
      workoutDayId: null,
      startedAt: "2026-12-12T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: [
        {
          id: logId,
          plannedExerciseId: PLANNED_ID,
          exerciseId: performed,
          position: 0,
          substituted: performed !== BENCH,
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
      cycleStartsOn: "2026-12-07",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-12-12",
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
          exerciseId: BENCH,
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
            options.previousLoadKg === null
              ? null
              : {
                  exerciseId: BENCH,
                  sessionId: newOperationId(),
                  performedAt: "2026-12-05T15:00:00.000Z",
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
    exerciseNames: [BENCH, DUMBBELL_PRESS].map((id) => ({
      id,
      name: id === BENCH ? "Bench Press" : "Dumbbell Press",
      modality: "strength",
      laterality: "bilateral",
      substitutionFor: [],
      mediaGifPath: null,
      mediaImagePath: null,
    })),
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

async function open(payload: WorkoutSnapshotPayload): Promise<HTMLInputElement> {
  await writeSnapshot(getOfflineDb(userId), payload);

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

  return (await screen.findByTestId(`set-load-${setId}`)) as HTMLInputElement;
}

async function enter(load: HTMLInputElement, value: string): Promise<void> {
  await userEvent.clear(load);
  await userEvent.type(load, value);
}

async function tick(): Promise<void> {
  await userEvent.click(screen.getByTestId(`complete-set-${setId}`));
}

const question = () => screen.queryByTestId(`load-check-${setId}`);

async function setOps() {
  return (await listAllOps(getOfflineDb(userId))).filter(
    (op) => op.kind === "complete_set" || op.kind === "edit_set",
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

describe("a load far past last session's best", () => {
  it("asks before saving, naming the load and what it was compared with", async () => {
    const load = await open(snapshot({ previousLoadKg: "100.00" }));
    await enter(load, "1000");
    await tick();

    const sheet = await screen.findByTestId(`load-check-${setId}`);
    expect(sheet.querySelector("h3")?.textContent).toBe("Is 1000 kg right?");
    expect(sheet.textContent).toContain("more than twice 100 kg");
    expect(screen.getByTestId(`load-check-${setId}-confirm`).textContent).toBe(
      "Save 1000 kg",
    );
    expect(screen.getByTestId(`load-check-${setId}-cancel`).textContent).toBe(
      "Change it",
    );
    expect(await setOps()).toHaveLength(0);
  });

  it("makes Change it the filled answer, first and focused, and saving the secondary one", async () => {
    const load = await open(snapshot({ previousLoadKg: "100.00" }));
    await enter(load, "1000");
    await tick();

    const sheet = await screen.findByTestId(`load-check-${setId}`);
    const change = screen.getByTestId(`load-check-${setId}-cancel`);
    const save = screen.getByTestId(`load-check-${setId}-confirm`);
    expect(change.getAttribute("data-variant")).toBe("primary");
    expect(save.getAttribute("data-variant")).toBe("plain");
    const answers = [...sheet.querySelectorAll<HTMLElement>("button")];
    expect(answers.indexOf(change)).toBeLessThan(answers.indexOf(save));
    await waitFor(() => expect(document.activeElement).toBe(change));
  });

  it("saves the load as typed on confirm", async () => {
    const load = await open(snapshot({ previousLoadKg: "100.00" }));
    await enter(load, "1000");
    await tick();
    await userEvent.click(await screen.findByTestId(`load-check-${setId}-confirm`));

    await waitFor(async () => expect(await setOps()).toHaveLength(1));
    const [op] = await setOps();
    expect(op?.kind).toBe("complete_set");
    expect(op?.payload).toMatchObject({ loadKg: 1000, entryUnit: "kg" });
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setId}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    expect(question()).toBeNull();
  });

  it("goes back to the field with nothing saved on change", async () => {
    const load = await open(snapshot({ previousLoadKg: "100.00" }));
    await enter(load, "1000");
    await tick();
    await userEvent.click(await screen.findByTestId(`load-check-${setId}-cancel`));

    await waitFor(() => expect(question()).toBeNull());
    expect(load.value).toBe("1000");
    expect(load.disabled).toBe(false);
    expect(screen.getByTestId(`set-row-${setId}`).getAttribute("data-completed")).toBe(
      "false",
    );
    expect(await setOps()).toHaveLength(0);

    // Corrected, the set saves at once.
    await enter(load, "100");
    await tick();
    await waitFor(async () => expect(await setOps()).toHaveLength(1));
    expect(question()).toBeNull();
    expect((await setOps())[0]?.payload).toMatchObject({ loadKg: 100 });
  });

  it("remembers nothing: an edit to an implausible load asks again", async () => {
    const load = await open(snapshot({ previousLoadKg: "100.00" }));
    await enter(load, "1000");
    await tick();
    await userEvent.click(await screen.findByTestId(`load-check-${setId}-confirm`));
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setId}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    // The confirmed 1000 does not vouch for its own set.
    await enter(load, "1200");
    await tick();
    expect((await screen.findByTestId(`load-check-${setId}`)).textContent).toContain(
      "more than twice 100 kg",
    );
    await userEvent.click(screen.getByTestId(`load-check-${setId}-confirm`));

    await waitFor(async () => expect(await setOps()).toHaveLength(2));
    const [, edit] = await setOps();
    expect(edit?.kind).toBe("edit_set");
    expect(edit?.payload).toMatchObject({ loadKg: 1200 });
  });

  it("saves a load within twice the reference without asking", async () => {
    const load = await open(snapshot({ previousLoadKg: "100.00" }));
    await enter(load, "200");
    await tick();

    await waitFor(async () => expect(await setOps()).toHaveLength(1));
    expect(question()).toBeNull();
  });

  it("asks in the unit the load was typed in", async () => {
    const load = await open(
      snapshot({ previousLoadKg: "100.00", unitSystem: "imperial" }),
    );
    await enter(load, "500");
    await tick();

    const sheet = await screen.findByTestId(`load-check-${setId}`);
    expect(sheet.querySelector("h3")?.textContent).toBe("Is 500 lb right?");
    // 100 kg, read back in pounds.
    expect(sheet.textContent).toContain("more than twice 220.45 lb");
  });
});

describe("a load with nothing on this device to compare with", () => {
  it("asks past 300 kg on a swapped exercise, whose slot history is another lift's", async () => {
    const load = await open(
      snapshot({ previousLoadKg: "100.00", performedExerciseId: DUMBBELL_PRESS }),
    );

    // Past twice the bench, under the ceiling: saved without a question.
    await enter(load, "250");
    await tick();
    await waitFor(async () => expect(await setOps()).toHaveLength(1));
    expect(question()).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setId}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    await enter(load, "350");
    await tick();
    const sheet = await screen.findByTestId(`load-check-${setId}`);
    expect(sheet.textContent).toContain("over 300 kg");
    expect(sheet.textContent).toContain("no earlier workout of this exercise");
  });

  it("asks past 300 kg with no previous session", async () => {
    const load = await open(snapshot({ previousLoadKg: null }));
    await enter(load, "301");
    await tick();

    expect((await screen.findByTestId(`load-check-${setId}`)).textContent).toContain(
      "over 300 kg",
    );
    expect(await setOps()).toHaveLength(0);
  });
});
