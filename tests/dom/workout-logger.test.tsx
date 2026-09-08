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
import { enqueueOperation, listAllOps, markFailed } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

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
          targetRir: null,
          targetRpe: null,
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
    await screen.findByTestId(`set-load-${target}`);

    // Two presses of a five-pound step, from a box the plan left empty; and one
    // press of the reps stepper, which starts at the plan's lower bound of 5.
    await userEvent.click(screen.getByTestId(`set-load-${target}-up`));
    await userEvent.click(screen.getByTestId(`set-load-${target}-up`));
    await userEvent.click(screen.getByTestId(`set-reps-${target}-up`));
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    // Ten pounds, stored as the kilograms the column holds, with the unit the
    // user typed in riding along so it reads back as ten pounds.
    expect(op?.payload).toMatchObject({ loadKg: 4.54, entryUnit: "lb", reps: 6 });
  });

  it("steps by 2.5 and records kilograms for a metric user", async () => {
    await cache(snapshot({ unitSystem: "metric" }));
    renderLogger();

    const target = setIds[0]!;
    await screen.findByTestId(`set-load-${target}`);

    await userEvent.click(screen.getByTestId(`set-load-${target}-up`));
    await userEvent.click(screen.getByTestId(`complete-set-${target}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ loadKg: 2.5, entryUnit: "kg" });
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
    expect(screen.getByTestId(`previous-${logId}`).textContent).toContain("135 lb");
  });

  it("offers the effort scale the user chose", async () => {
    await cache(snapshot({ effortScale: "rpe" }));
    renderLogger();

    const effort = await screen.findByTestId(`set-effort-${setIds[0]}`);
    expect(effort.getAttribute("aria-label")).toBe("RPE");

    // RPE steps by halves from a typical 8; RIR would have stepped by ones from 2.
    await userEvent.clear(effort);
    await userEvent.click(screen.getByTestId(`set-effort-${setIds[0]}-down`));
    expect(effort).toHaveProperty("value", "8");
    await userEvent.click(screen.getByTestId(`set-effort-${setIds[0]}-down`));
    expect(effort).toHaveProperty("value", "7.5");
  });

  it("refuses an effort typed off its scale", async () => {
    await cache(snapshot({ effortScale: "rpe" }));
    renderLogger();

    const effort = await screen.findByTestId(`set-effort-${setIds[1]}`);
    await userEvent.clear(effort);
    await userEvent.type(effort, "12");
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));

    expect((await screen.findByTestId(`set-error-${setIds[1]}`)).textContent).toBe(
      "RPE runs 6 to 10.",
    );
    expect(
      (await listAllOps(getOfflineDb(userId))).filter(
        (op) => op.kind === "complete_set",
      ),
    ).toHaveLength(0);
  });
});

describe("changing a set", () => {
  it("takes a second, deliberate tap to correct one already recorded", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[0]!;
    await userEvent.click(await screen.findByTestId(`complete-set-${target}`));
    await waitFor(() =>
      expect(screen.getByTestId(`complete-set-${target}`)).toHaveProperty(
        "disabled",
        true,
      ),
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

  it("removes a set, but never the last one standing", async () => {
    await cache(snapshot({ setCount: 1 }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(screen.queryByTestId(`remove-set-${setIds[0]}`)).toBeNull();
  });

  it("removes a set when there is more than one", async () => {
    await cache(snapshot());
    renderLogger();

    const target = setIds[1]!;
    await userEvent.click(await screen.findByTestId(`remove-set-${target}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.map((op) => op.kind)).toEqual(["remove_set"]);
    });
    await waitFor(() => expect(screen.queryByTestId(`set-row-${target}`)).toBeNull());
  });
});

/**
 * §6 halts a group at its first permanently-failed operation, and a workout's
 * group is the whole session — so without a way out, one operation the server
 * will never accept strands every set logged after it.
 */
describe("an operation the server refused", () => {
  async function withFailedOp(): Promise<string> {
    await cache(snapshot());

    const db = getOfflineDb(userId);
    const op = await enqueueOperation(db, {
      operation: {
        operationId: newOperationId(),
        kind: "complete_set",
        entityId: setIds[0]!,
        payload: { completedAt: "2026-08-29T15:20:00.000Z", reps: 5 },
      },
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
    expect(screen.queryByTestId("failed-operations")).toBeNull();

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    const banner = await screen.findByTestId("failed-operations");
    expect(banner.textContent).toContain("complete set");
    // Said once, the moment it happens, as well as left on the row.
    expect(screen.getByTestId("toast").textContent).toBe(
      "One change could not be saved",
    );
    // The engine records the status rather than the body's own message; what
    // matters here is that the row's failure reached the screen at all.
    expect(banner.textContent).toContain("400");
  });

  it("says so, and shows what would be thrown away", async () => {
    const opId = await withFailedOp();
    renderLogger();

    const row = await screen.findByTestId("failed-operations");
    expect(row.textContent).toContain("That set does not exist");

    // §11: the payload has to be visible before it can be discarded.
    await userEvent.click(row);
    expect(await screen.findByTestId("failed-operations-sheet")).toBeDefined();
    expect(screen.getByTestId(`failed-payload-${opId}`).textContent).toContain(
      '"reps": 5',
    );
  });

  it("can retry it, keeping the same operation id", async () => {
    const opId = await withFailedOp();
    renderLogger();

    await userEvent.click(await screen.findByTestId("failed-operations"));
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

    await userEvent.click(await screen.findByTestId("failed-operations"));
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

  it("can discard it, which unblocks the rest of the session", async () => {
    const opId = await withFailedOp();
    renderLogger();

    await userEvent.click(await screen.findByTestId("failed-operations"));
    await userEvent.click(await screen.findByTestId(`discard-${opId}`));
    await userEvent.click(await screen.findByTestId(`discard-confirmed-${opId}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
    });
    await waitFor(() => expect(screen.queryByTestId("failed-operations")).toBeNull());
  });
});
