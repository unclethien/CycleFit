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
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { Toast } from "@/features/ui/toast";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { enqueueOperation, listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The two questions a set row can put before something is stored or left
 * behind: a loaded lift ticked with no weight, and a correction typed into a
 * done set that an exit would otherwise drop.
 */

const navigation = vi.hoisted(() => ({ followed: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/workout",
}));

/** A link that records where it would have gone, as Next's Link navigates on click. */
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    "data-testid"?: string;
  }) => (
    <a
      href={href}
      data-testid={rest["data-testid"]}
      onClick={(event) => {
        event.preventDefault();
        navigation.followed(href);
      }}
    >
      {children}
    </a>
  ),
}));

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e2";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000e3";

let userId: string;
let sessionId: string;
let logId: string;
let setIds: string[];

type StoredSet = { loadKg: string | null; reps: number };

function snapshot(
  options: {
    takesLoad?: boolean;
    /** The exercise records assistance, as an assisted pull-up machine does. */
    assisted?: boolean;
    /** Sets already recorded, in order; the rest are still to do. */
    done?: StoredSet[];
    setCount?: number;
  } = {},
): WorkoutSnapshotPayload {
  const setCount = options.setCount ?? 2;
  const done = options.done ?? [];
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
          setLogs: setIds.map((id, index) => {
            const stored = done[index];
            return {
              id,
              exerciseLogId: logId,
              setNumber: index + 1,
              isWarmup: false,
              completed: stored !== undefined,
              side: "both" as const,
              loadKg: stored?.loadKg ?? null,
              addedLoadKg: null,
              assistedLoadKg: null,
              bodyweightKg: null,
              reps: stored?.reps ?? null,
              durationSeconds: null,
              distanceM: null,
              speedKmh: null,
              inclinePct: null,
              rir: null,
              rpe: null,
              effortScale: null,
              entryUnit: stored?.loadKg ? ("kg" as const) : null,
              completedAt: stored === undefined ? null : "2026-08-29T15:10:00.000Z",
            };
          }),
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
      name: "Upper A",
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
          prescription: null,
          previousPerformance: null,
        },
      ],
    },
    exerciseNames: [
      {
        id: EXERCISE_ID,
        name: "Bench Press",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
        demoVideos: [],
        takesLoad: options.takesLoad ?? true,
        ...(options.assisted === undefined ? {} : { assisted: options.assisted }),
      },
    ],
    preferences: {
      unitSystem: "metric",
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

function input(testId: string): HTMLInputElement {
  return screen.getByTestId(testId) as HTMLInputElement;
}

/** Replaces what a cell holds with `value`, as typing over it would. */
async function retype(testId: string, value: string): Promise<void> {
  const cell = input(testId);
  await userEvent.clear(cell);
  if (value !== "") await userEvent.type(cell, value);
}

beforeEach(() => {
  userId = newOperationId();
  sessionId = newOperationId();
  logId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  sessionStorage.clear();
  navigation.followed.mockReset();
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

describe("a loaded lift ticked with no weight", () => {
  it("asks first, stores nothing, and Add weight opens the weight cell", async () => {
    await cache(snapshot());
    renderLogger();

    const first = setIds[0]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${first}`));

    const question = await screen.findByTestId(`no-weight-${first}`);
    expect(within(question).getByRole("heading").textContent).toBe(
      "Log this set with no weight?",
    );
    // The way on that keeps the set useful is the one with the focus.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId(`no-weight-${first}-add`)),
    );

    await userEvent.click(screen.getByTestId(`no-weight-${first}-add`));

    await waitFor(() => expect(screen.queryByTestId(`no-weight-${first}`)).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId(`set-load-${first}`));
    expect(await opKinds()).toEqual([]);
    expect(screen.getByTestId(`set-row-${first}`).getAttribute("data-completed")).toBe(
      "false",
    );
  });

  it("logs reps only when asked to, and does not ask again for this exercise", async () => {
    await cache(snapshot());
    renderLogger();

    const [first, second] = [setIds[0]!, setIds[1]!];
    await userEvent.click(await screen.findByTestId(`complete-set-${first}`));
    await userEvent.click(await screen.findByTestId(`no-weight-${first}-reps-only`));

    await waitFor(async () => expect(await opKinds()).toEqual(["complete_set"]));
    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ reps: 5 });
    expect(op?.payload).not.toHaveProperty("loadKg");

    // Remembered for this workout's exercise, on this tab only.
    expect(sessionStorage.getItem(`cyclefit:reps-only:${sessionId}`)).toContain(logId);

    await userEvent.click(screen.getByTestId(`complete-set-${second}`));
    await waitFor(async () =>
      expect(await opKinds()).toEqual(["complete_set", "complete_set"]),
    );
    expect(screen.queryByTestId(`no-weight-${second}`)).toBeNull();
  });

  it("does not ask when a weight is in the cell", async () => {
    await cache(snapshot());
    renderLogger();

    const first = setIds[0]!;
    await userEvent.type(await screen.findByTestId(`set-load-${first}`), "60");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));

    await waitFor(async () => expect(await opKinds()).toEqual(["complete_set"]));
    expect(screen.queryByTestId(`no-weight-${first}`)).toBeNull();
  });

  it("does not ask about an exercise done without a load", async () => {
    await cache(snapshot({ takesLoad: false }));
    renderLogger();

    const first = setIds[0]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${first}`));

    await waitFor(async () => expect(await opKinds()).toEqual(["complete_set"]));
    expect(screen.queryByTestId(`no-weight-${first}`)).toBeNull();
    expect(input(`set-load-${setIds[1]!}`).placeholder).toBe("—");
  });

  it("does not ask about an assisted machine, whose equipment is loaded but whose set records the help", async () => {
    await cache(snapshot({ takesLoad: true, assisted: true }));
    renderLogger();

    const first = setIds[0]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${first}`));

    await waitFor(async () => expect(await opKinds()).toEqual(["complete_set"]));
    expect(screen.queryByTestId(`no-weight-${first}`)).toBeNull();
    expect(screen.queryByTestId(`set-load-${first}`)).toBeNull();
  });

  it("says Add kg in the empty weight cell of a set still to do, and opens the cell from the drawer", async () => {
    await cache(snapshot());
    renderLogger();

    const first = setIds[0]!;
    const cell = (await screen.findByTestId(`set-load-${first}`)) as HTMLInputElement;
    expect(cell.placeholder).toBe("Add kg");
    expect(cell.getAttribute("data-hint")).toBe("true");

    const add = screen.getByTestId(`set-load-${first}-add`);
    expect(add.textContent).toContain("Add kg");
    await userEvent.click(add);
    expect(document.activeElement).toBe(cell);
  });

  it("says No kg in a done set's empty weight cell", async () => {
    await cache(snapshot({ done: [{ loadKg: null, reps: 8 }] }));
    renderLogger();

    const cell = (await screen.findByTestId(
      `set-load-${setIds[0]!}`,
    )) as HTMLInputElement;
    // As short as "Add kg", so it fits a 320px phone at every text size.
    expect(cell.placeholder).toBe("No kg");
    // Stated, not flagged: logging reps only was a choice.
    expect(cell.getAttribute("aria-invalid")).toBeNull();
  });
});

describe("a cell holding text that is not a number", () => {
  it("refuses the correction, says so, and keeps the stored weight", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));

    expect((await screen.findByTestId(`set-error-${first}`)).textContent).toBe(
      "Load (kg) holds “60 kg”, which is not a number. Correct it to save this set.",
    );
    expect(input(`set-load-${first}`).getAttribute("aria-invalid")).toBe("true");
    expect(await opKinds()).toEqual([]);
  });

  it("keeps the workout open when Finish applies a correction that is not a number", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60..5");
    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-apply"));

    await screen.findByTestId(`set-error-${first}`);
    expect(screen.queryByTestId("finish-form")).toBeNull();
    expect(await opKinds()).toEqual([]);
  });

  it("refuses text typed into a done set's empty cell rather than taking the tick back", async () => {
    await cache(snapshot({ done: [{ loadKg: null, reps: 8 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));

    expect((await screen.findByTestId(`set-error-${first}`)).textContent).toBe(
      "Load (kg) holds “60 kg”, which is not a number. Correct it to save this set.",
    );
    expect(screen.getByTestId(`set-row-${first}`).getAttribute("data-completed")).toBe(
      "true",
    );
    expect(await opKinds()).toEqual([]);
  });

  it("asks at Finish about text typed into a done set's empty cell", async () => {
    await cache(snapshot({ done: [{ loadKg: null, reps: 8 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await userEvent.click(screen.getByTestId("finish-workout"));

    await screen.findByTestId("pending-edits");
    expect(screen.queryByTestId("finish-form")).toBeNull();
    expect(await opKinds()).toEqual([]);
  });

  it("takes the refusal away once the cell holds the stored weight again", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));
    await screen.findByTestId(`set-error-${first}`);

    await retype(`set-load-${first}`, "60");

    expect(screen.queryByTestId(`set-error-${first}`)).toBeNull();
    expect(input(`set-load-${first}`).getAttribute("aria-invalid")).toBeNull();
  });

  it("takes the refusal away when Finish discards the correction", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));
    await screen.findByTestId(`set-error-${first}`);

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-discard"));

    await screen.findByTestId("finish-form");
    expect(input(`set-load-${first}`).value).toBe("60");
    expect(screen.queryByTestId(`set-error-${first}`)).toBeNull();
  });

  it("keeps the refusal while the cell is still wrong, tied to that cell", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));
    await screen.findByTestId(`set-error-${first}`);

    await userEvent.type(input(`set-load-${first}`), "s");
    await userEvent.type(input(`set-reps-${first}`), "{backspace}5");

    const load = input(`set-load-${first}`);
    expect(load.getAttribute("aria-invalid")).toBe("true");
    const [about, reason] = load.getAttribute("aria-describedby")!.split(" ");
    expect(about).toBe(`set-about-${first}`);
    expect(document.getElementById(reason!)?.textContent).toBe(
      "Load (kg) holds “60 kgs”, which is not a number. Correct it to save this set.",
    );
    expect(screen.getByTestId(`set-error-${first}`).textContent).toBe(
      "Load (kg) holds “60 kgs”, which is not a number. Correct it to save this set.",
    );
    // The reps cell is fine, and says nothing about the weight.
    const reps = input(`set-reps-${first}`);
    expect(reps.getAttribute("aria-invalid")).toBeNull();
    expect(reps.getAttribute("aria-describedby")).toBe(`set-about-${first}`);
  });

  it("marks only the cells still wrong, and goes once every cell is right", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await retype(`set-reps-${first}`, "5.5");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));

    expect((await screen.findByTestId(`set-error-${first}`)).textContent).toBe(
      "Load (kg) holds “60 kg”, which is not a number. Correct it to save this set. " +
        "Reps takes a whole number. Correct it to save this set.",
    );
    expect(input(`set-load-${first}`).getAttribute("aria-invalid")).toBe("true");
    expect(input(`set-reps-${first}`).getAttribute("aria-invalid")).toBe("true");

    await retype(`set-load-${first}`, "62.5");
    expect(input(`set-load-${first}`).getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByTestId(`set-error-${first}`).textContent).toBe(
      "Reps takes a whole number. Correct it to save this set.",
    );

    await retype(`set-reps-${first}`, "6");
    expect(screen.queryByTestId(`set-error-${first}`)).toBeNull();
    expect(input(`set-reps-${first}`).getAttribute("aria-invalid")).toBeNull();
  });

  it("announces a refusal once for each refused tap, not on each keystroke", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));

    const said = await screen.findByTestId(`set-refusal-${first}`);
    expect(said.getAttribute("role")).toBe("alert");
    expect(said.textContent).toBe(
      "Load (kg) holds “60 kg”, which is not a number. Correct it to save this set.",
    );
    // The line on screen follows the cell, so it is no live region.
    expect(screen.getByTestId(`set-error-${first}`).getAttribute("role")).toBeNull();

    await userEvent.type(input(`set-load-${first}`), "s");
    expect(screen.queryByTestId(`set-refusal-${first}`)).toBeNull();

    await userEvent.click(screen.getByTestId(`complete-set-${first}`));
    expect((await screen.findByTestId(`set-refusal-${first}`)).textContent).toBe(
      "Load (kg) holds “60 kgs”, which is not a number. Correct it to save this set.",
    );
  });

  it("takes the refusal away when the stored set changes underneath and resets the cells", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60 kg");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));
    await screen.findByTestId(`set-error-${first}`);

    // Another correction of the same set lands, as one from elsewhere would.
    await enqueueOperation(getOfflineDb(userId), {
      operation: {
        operationId: newOperationId(),
        kind: "edit_set",
        entityId: first,
        payload: { reps: 8 },
      },
      queueGroup: sessionQueueGroup(sessionId),
    });
    await act(() => getSyncEngine(userId)!.refreshState());

    await waitFor(() => expect(input(`set-reps-${first}`).value).toBe("8"));
    expect(input(`set-load-${first}`).value).toBe("60");
    expect(screen.queryByTestId(`set-error-${first}`)).toBeNull();
    expect(input(`set-load-${first}`).getAttribute("aria-invalid")).toBeNull();
  });

  it("reads a decimal comma as the decimal point", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "60,5");
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));

    await waitFor(async () => expect(await opKinds()).toEqual(["edit_set"]));
    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ loadKg: 60.5, entryUnit: "kg" });
    expect(screen.queryByTestId(`set-error-${first}`)).toBeNull();
  });
});

describe("a correction left unapplied when the workout is finished", () => {
  it("asks about one, and Apply stores it before the summary opens", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "8");
    expect(await opKinds()).toEqual([]);

    await userEvent.click(screen.getByTestId("finish-workout"));

    const question = await screen.findByTestId("pending-edits");
    expect(within(question).getByRole("heading").textContent).toBe(
      "Apply your change to set 1 of Bench Press?",
    );
    expect(screen.queryByTestId("finish-form")).toBeNull();

    await userEvent.click(screen.getByTestId("pending-edits-apply"));

    await screen.findByTestId("finish-form");
    const ops = await listAllOps(getOfflineDb(userId));
    expect(ops.map((op) => [op.kind, op.entityId])).toEqual([["edit_set", first]]);
    expect(ops[0]?.payload).toMatchObject({ reps: 8 });
  });

  it("puts the stored values back on Discard and opens the summary", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "8");

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-discard"));

    await screen.findByTestId("finish-form");
    expect(input(`set-reps-${first}`).value).toBe("5");
    expect(await opKinds()).toEqual([]);
  });

  it("asks once about several, lists them, and applies each", async () => {
    await cache(
      snapshot({
        setCount: 3,
        done: [
          { loadKg: "60", reps: 5 },
          { loadKg: "60", reps: 5 },
        ],
      }),
    );
    renderLogger();

    const [first, second] = [setIds[0]!, setIds[1]!];
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "7");
    await retype(`set-reps-${second}`, "6");

    await userEvent.click(screen.getByTestId("finish-workout-bottom"));

    const question = await screen.findByTestId("pending-edits");
    expect(within(question).getByRole("heading").textContent).toBe(
      "Apply your changes to 2 sets?",
    );
    expect(
      within(screen.getByTestId("pending-edits-list"))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Set 1 of Bench Press", "Set 2 of Bench Press"]);

    await userEvent.click(screen.getByTestId("pending-edits-apply"));

    await screen.findByTestId("finish-form");
    const ops = await listAllOps(getOfflineDb(userId));
    expect(ops.map((op) => [op.kind, op.entityId])).toEqual([
      ["edit_set", first],
      ["edit_set", second],
    ]);
    expect(ops.map((op) => (op.payload as { reps?: number }).reps)).toEqual([7, 6]);
  });

  it("keeps the workout open when a slipped-digit check is answered Change it", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "600");

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-apply"));

    // The row's own check, asked on the way out as it is on the row.
    await userEvent.click(await screen.findByTestId(`load-check-${first}-cancel`));

    await waitFor(() => expect(screen.queryByTestId(`load-check-${first}`)).toBeNull());
    // Give a wrongly resolved wait the chance to open the summary.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("finish-form")).toBeNull();
    expect(input(`set-load-${first}`).value).toBe("600");
    expect(await opKinds()).toEqual([]);
  });

  it("hands focus back to Finish when the slipped-digit check it led to is answered Change it", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "600");

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-apply"));
    await userEvent.click(await screen.findByTestId(`load-check-${first}-cancel`));

    await waitFor(() => expect(screen.queryByTestId(`load-check-${first}`)).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("finish-workout"));
  });

  it("hands focus back to Finish, with neither the sheet nor Abandon open, when the slipped-digit check is closed", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "600");

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-apply"));
    await screen.findByTestId(`load-check-${first}`);
    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByTestId(`load-check-${first}`)).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("finish-workout"));
    expect(screen.queryByTestId("finish-form")).toBeNull();
    expect(screen.queryByTestId("abandon-confirm")).toBeNull();
  });

  it("opens the summary once a slipped-digit check is answered with the save", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-load-${first}`, "600");

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-apply"));
    await userEvent.click(await screen.findByTestId(`load-check-${first}-confirm`));

    await screen.findByTestId("finish-form");
    const ops = await listAllOps(getOfflineDb(userId));
    expect(ops.map((op) => op.kind)).toEqual(["edit_set"]);
    expect(ops[0]?.payload).toMatchObject({ loadKg: 600 });
  });

  it("opens the summary at once when nothing is pending", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    await userEvent.click(await screen.findByTestId("finish-workout"));

    await screen.findByTestId("finish-form");
    expect(screen.queryByTestId("pending-edits")).toBeNull();
  });
});

describe("a correction left unapplied at the other exits", () => {
  it("asks before the finish sheet that holds Abandon, and not again inside it", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "8");

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-apply"));
    await userEvent.click(await screen.findByTestId("abandon-workout"));

    await screen.findByTestId("abandon-confirm");
    expect(screen.queryByTestId("pending-edits")).toBeNull();
    expect(await opKinds()).toEqual(["edit_set"]);
  });

  it("asks before leaving for Today, and leaves once it is settled", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "8");

    await userEvent.click(screen.getByTestId("leave-workout"));

    await screen.findByTestId("pending-edits");
    expect(navigation.followed).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("pending-edits-discard"));
    await waitFor(() => expect(navigation.followed).toHaveBeenCalledWith("/today"));
    expect(await opKinds()).toEqual([]);
  });

  it("leaves for Today once after Apply, even when the queue cannot be re-read", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "8");

    // The correction reaches the queue, but the row never hears it back.
    vi.spyOn(getSyncEngine(userId)!, "refreshState").mockRejectedValue(
      new Error("queue read failed"),
    );

    await userEvent.click(screen.getByTestId("leave-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-apply"));

    await waitFor(() => expect(navigation.followed).toHaveBeenCalledWith("/today"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(navigation.followed).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("pending-edits")).toBeNull();
    expect(await opKinds()).toEqual(["edit_set"]);
  });

  it("queues an applied correction once, when the queue cannot be re-read and another is refused", async () => {
    await cache(
      snapshot({
        setCount: 3,
        done: [
          { loadKg: "60", reps: 5 },
          { loadKg: "60", reps: 5 },
        ],
      }),
    );
    renderLogger();

    const [first, second] = [setIds[0]!, setIds[1]!];
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "7");
    await retype(`set-reps-${second}`, "6 x");
    // Neither the re-read nor the drain tells the screen what was queued, so
    // the row still shows the correction it has just stored.
    const engine = getSyncEngine(userId)!;
    vi.spyOn(engine, "refreshState").mockRejectedValue(new Error("queue read failed"));
    const drain = vi.spyOn(engine, "triggerDrain").mockResolvedValue({
      sent: 0,
      reauthRequired: false,
      failedGroups: [],
      retryGroups: [],
    });

    await userEvent.click(screen.getByTestId("finish-workout"));
    await userEvent.click(await screen.findByTestId("pending-edits-apply"));
    await screen.findByTestId(`set-error-${second}`);
    expect(input(`set-reps-${first}`).value).toBe("7");
    expect(screen.queryByTestId("finish-form")).toBeNull();

    await retype(`set-reps-${second}`, "6");
    await userEvent.click(screen.getByTestId("finish-workout"));

    const question = await screen.findByTestId("pending-edits");
    expect(within(question).getByRole("heading").textContent).toBe(
      "Apply your change to set 2 of Bench Press?",
    );
    drain.mockRestore();
    await userEvent.click(screen.getByTestId("pending-edits-apply"));

    await screen.findByTestId("finish-form");
    const edits = (await listAllOps(getOfflineDb(userId))).filter(
      (op) => op.kind === "edit_set",
    );
    expect(edits.map((op) => op.entityId)).toEqual([first, second]);
  });

  it("stays put when the question is closed without an answer", async () => {
    await cache(snapshot({ done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "8");

    await userEvent.click(screen.getByTestId("finish-workout"));
    await screen.findByTestId("pending-edits");
    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByTestId("pending-edits")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("finish-form")).toBeNull();
    expect(input(`set-reps-${first}`).value).toBe("8");
  });
});

/*
 * A correction typed into a done set stays the lifter's to apply or discard
 * whatever else is saved meanwhile: how the set felt, another set, the pain
 * flag, a set added or removed. None of those carries the cells, so none may
 * take the correction off the exits' list.
 */
describe("a correction left in a done set while something else is saved", () => {
  async function correctFirstSet(): Promise<string> {
    await cache(snapshot({ setCount: 3, done: [{ loadKg: "60", reps: 5 }] }));
    renderLogger();

    const first = setIds[0]!;
    await screen.findByTestId(`set-row-${first}`);
    await retype(`set-reps-${first}`, "7");
    return first;
  }

  async function askedAbout(first: string): Promise<void> {
    const question = await screen.findByTestId("pending-edits");
    expect(within(question).getByRole("heading").textContent).toBe(
      "Apply your change to set 1 of Bench Press?",
    );
    expect(input(`set-reps-${first}`).value).toBe("7");
  }

  // Abandon lives in the sheet Finish opens, so Finish is its exit too.
  it.each([
    ["Finish", "finish-workout"],
    ["Back to Today", "leave-workout"],
  ])(
    "is still asked about at %s after its set's feel is tapped",
    async (_exit, exit) => {
      const first = await correctFirstSet();

      await userEvent.click(screen.getByTestId(`feel-${first}-hard`));
      await waitFor(async () => expect(await opKinds()).toEqual(["edit_set"]));
      const [feel] = await listAllOps(getOfflineDb(userId));
      expect(feel?.payload).not.toHaveProperty("reps");

      await userEvent.click(screen.getByTestId(exit));

      await askedAbout(first);
      expect(navigation.followed).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "another set is ticked",
      "complete_set",
      async () => {
        await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]!}`));
      },
    ],
    [
      "the pain flag is set",
      "flag_pain",
      async () => {
        await userEvent.click(screen.getByTestId(`menu-${logId}`));
        await userEvent.click(await screen.findByTestId(`pain-${logId}`));
      },
    ],
    [
      "a set is added",
      "add_set",
      async () => {
        await userEvent.click(screen.getByTestId(`add-set-${logId}`));
      },
    ],
    [
      "a set still to do is removed",
      "remove_set",
      async () => {
        await userEvent.click(screen.getByTestId(`menu-${logId}`));
        await userEvent.click(await screen.findByTestId(`remove-set-${setIds[2]!}`));
      },
    ],
  ])("is still asked about at Finish after %s", async (_what, kind, save) => {
    const first = await correctFirstSet();

    await save();
    await waitFor(async () => expect(await opKinds()).toEqual([kind]));

    await userEvent.click(screen.getByTestId("finish-workout"));

    await askedAbout(first);
  });

  it("is asked about again once the set it was stored on reads back as before", async () => {
    const first = await correctFirstSet();
    await userEvent.click(screen.getByTestId(`complete-set-${first}`));
    await waitFor(async () => expect(await opKinds()).toEqual(["edit_set"]));
    await waitFor(() =>
      expect(
        screen.getByTestId(`complete-set-${first}`).getAttribute("data-state"),
      ).toBe("done"),
    );

    // The stored correction is gone again (the server refused it): the set
    // reads back at 5 reps.
    await getOfflineDb(userId).pendingOps.clear();
    await act(() => getSyncEngine(userId)!.refreshState());
    await waitFor(() => expect(input(`set-reps-${first}`).value).toBe("5"));

    await retype(`set-reps-${first}`, "7");
    await userEvent.click(screen.getByTestId("finish-workout"));

    await askedAbout(first);
  });

  it("is still asked about after a save of it that failed", async () => {
    const first = await correctFirstSet();
    vi.spyOn(getOfflineDb(userId), "transaction").mockRejectedValueOnce(
      new Error("disk full") as never,
    );

    await userEvent.click(screen.getByTestId(`complete-set-${first}`));
    expect((await screen.findByTestId(`set-error-${first}`)).textContent).toBe(
      "This device could not store that set. Nothing was recorded.",
    );
    expect(await opKinds()).toEqual([]);

    await userEvent.click(screen.getByTestId("finish-workout"));

    await askedAbout(first);
  });
});
