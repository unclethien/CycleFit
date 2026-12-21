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
import { loadIncrement } from "@/lib/workouts/load-units";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * Which controls a set row poses, per modality (PRODUCT_SPEC §9, §13).
 *
 * The negative assertions carry the weight. The wire format is wide-nullable by
 * design, so a treadmill row that offered a LOAD box would serialise, store and
 * read back with no complaint from anything — the only place that mistake is
 * catchable is here, against what the user could actually see and send.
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

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e1";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000e2";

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
  laterality?: string;
  /** The exercise's own assisted flag, as the snapshot names it. */
  assisted?: boolean;
  targetAssistedLoadKg?: string | null;
  /** A target the modality does not show — the shape a substitution leaves behind. */
  targetLoadKg?: string | null;
  /** A planned effort puts nothing on a row: ratings are tapped after the tick. */
  targetRir?: number | null;
  repMin?: number | null;
  bodyweightKg?: string | null;
  /** One entry per row; a unilateral set is two rows sharing a set number. */
  sides?: readonly ("both" | "left" | "right")[];
  targetDurationSeconds?: number | null;
  unitSystem?: "metric" | "imperial";
}): WorkoutSnapshotPayload {
  const sides = options.sides ?? ["both"];
  setIds = sides.map(() => newOperationId());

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
            setNumber: 1,
            isWarmup: false,
            completed: false,
            side: sides[index] ?? ("both" as const),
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
          sets: 1,
          repMin: options.repMin ?? null,
          repMax: null,
          targetLoadKg: options.targetLoadKg ?? null,
          targetRir: options.targetRir ?? null,
          targetRpe: null,
          targetDurationSeconds: options.targetDurationSeconds ?? null,
          targetDistanceM: null,
          targetAssistedLoadKg: options.targetAssistedLoadKg ?? null,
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
        laterality: options.laterality ?? "bilateral",
        assisted: options.assisted ?? false,
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
    ],
    preferences: {
      unitSystem: options.unitSystem ?? "imperial",
      effortScale: "rir",
      bodyweightKg: options.bodyweightKg ?? null,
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

/** The stepper test ids a row currently offers. */
function controlsOn(setId: string): string[] {
  const row = screen.getByTestId(`set-row-${setId}`);

  return [...row.querySelectorAll("input[data-testid]")].map(
    (input) => input.getAttribute("data-testid")?.replace(`-${setId}`, "") ?? "",
  );
}

/**
 * A finished exercise opens folded, its sets hidden, so a lifter opens it before
 * correcting a done set. The cells cannot take focus until then.
 */
async function showSets() {
  const card = await screen.findByTestId(`exercise-${logId}`);
  await userEvent.click(within(card).getByRole("button", { name: "Show sets" }));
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

describe("the controls a modality poses", () => {
  it("shows cached individual targets and tempo without replacing recorded reps", async () => {
    const payload = snapshot({ modality: "strength", repMin: 5 });
    payload.todayPlan!.plannedExercises[0]!.plannedSets = {
      version: 1,
      items: [
        {
          setNumber: 1,
          role: "warmup",
          reps: 12,
          durationSeconds: null,
          tempo: "30X0",
        },
      ],
    };
    payload.activeSession!.exerciseLogs[0]!.setLogs[0]!.isWarmup = true;
    payload.activeSession!.exerciseLogs[0]!.setLogs[0]!.reps = 7;
    await cache(payload);
    renderLogger();
    await screen.findByTestId(`set-row-${setIds[0]}`);
    // The target is the cell's own value, and the tempo is said once, on the
    // exercise, instead of on a line under every set.
    expect(screen.queryByTestId(`planned-set-${setIds[0]}`)).toBeNull();
    expect(screen.getByTestId(`exercise-target-${logId}`).textContent).toContain(
      "Tempo 30X0",
    );
    expect(
      screen
        .getByTestId(`exercise-target-${logId}`)
        .querySelector('[role="img"]')
        ?.getAttribute("aria-label"),
    ).toBe("Tempo 3 0 X 0");
    expect(
      (screen.getByTestId(`set-reps-${setIds[0]}`) as HTMLInputElement).value,
    ).toBe("7");
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
  });

  it("hides rep and tempo instructions when a substitution is timed", async () => {
    const payload = snapshot({ modality: "timed" });
    payload.todayPlan!.plannedExercises[0]!.plannedSets = {
      version: 1,
      items: [
        {
          setNumber: 1,
          role: "working",
          reps: 12,
          durationSeconds: null,
          tempo: "3010",
        },
      ],
    };
    await cache(payload);
    renderLogger();
    await screen.findByTestId(`set-row-${setIds[0]}`);
    expect(screen.queryByTestId(`planned-set-${setIds[0]}`)).toBeNull();
    expect(
      screen.queryByTestId(`exercise-target-${logId}`)?.textContent ?? "",
    ).not.toContain("Tempo");
  });
  it("gives a strength set a load and reps, and no effort cell", async () => {
    await cache(snapshot({ modality: "strength" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-load", "set-reps"]);
    expect(screen.queryByTestId(`set-effort-${setIds[0]}`)).toBeNull();
  });

  it("poses no effort cell even once the plan targets one", async () => {
    await cache(snapshot({ modality: "strength", targetRir: 2 }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-load", "set-reps"]);
    expect(screen.queryByTestId(`set-effort-${setIds[0]}`)).toBeNull();
  });

  it("asks a timed set for a duration and nothing else", async () => {
    await cache(snapshot({ modality: "timed" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-duration"]);
    expect(screen.queryByTestId(`set-effort-${setIds[0]}`)).toBeNull();
  });

  it("measures an isometric hold in seconds first, then added weight, and never by load", async () => {
    await cache(snapshot({ modality: "isometric", targetDurationSeconds: 45 }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-duration", "set-added-load"]);
    expect(screen.queryByTestId(`set-effort-${setIds[0]}`)).toBeNull();

    // The open row's steppers: seconds move by 5, and the added weight's
    // waits, hidden, for a first value, as a bodyweight set's does.
    const duration = screen.getByTestId(
      `set-duration-${setIds[0]}`,
    ) as HTMLInputElement;
    expect(duration.value).toBe("45");
    await userEvent.click(screen.getByTestId(`set-duration-${setIds[0]}-up`));
    expect(duration.value).toBe("50");

    const addedUp = screen.getByTestId(`set-added-load-${setIds[0]}-up`);
    expect(addedUp.closest(".nx-stepper")?.hasAttribute("hidden")).toBe(true);
    await userEvent.type(screen.getByTestId(`set-added-load-${setIds[0]}`), "10");
    expect(addedUp.closest(".nx-stepper")?.hasAttribute("hidden")).toBe(false);
    await userEvent.click(addedUp);
    expect(
      (screen.getByTestId(`set-added-load-${setIds[0]}`) as HTMLInputElement).value,
    ).toBe(String(10 + loadIncrement({ unitSystem: "imperial" })));
  });

  it("puts no load box in front of a cardio set", async () => {
    await cache(snapshot({ modality: "cardio" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual([
      "set-duration",
      "set-distance",
      "set-speed",
      "set-incline",
    ]);
    expect(screen.queryByTestId(`set-load-${setIds[0]}`)).toBeNull();
  });

  it("asks a distance set for how far and how long", async () => {
    await cache(snapshot({ modality: "distance" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-distance", "set-duration"]);
  });

  /** Bodyweight is not zero load (§9): what is added to the body is its own field. */
  it("asks a bodyweight set what was added, not what was lifted", async () => {
    await cache(snapshot({ modality: "bodyweight" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-reps", "set-added-load"]);
    expect(screen.queryByTestId(`set-load-${setIds[0]}`)).toBeNull();
  });

  /**
   * Assisted is not a modality (DATA_MODEL.md) — it is the plan carrying a
   * target assisted load, so the same exercise is an assisted row on one day
   * and a bodyweight row on another.
   */
  it("turns a bodyweight row assisted when the plan put a band on it", async () => {
    await cache(snapshot({ modality: "bodyweight", targetAssistedLoadKg: "18.00" }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-reps", "set-assisted-load"]);
    expect(
      screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-variant"),
    ).toBe("assisted");
  });

  /**
   * The flag on the exercise, not the plan, is what makes a band-assisted move
   * pose Assist: a plan that never carried an assisted target still gets it,
   * and no Load cell is offered beside it.
   */
  it("poses Assist and no Load for a flagged strength exercise with no assisted target", async () => {
    await cache(snapshot({ modality: "strength", assisted: true }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-reps", "set-assisted-load"]);
    expect(screen.queryByTestId(`set-load-${setIds[0]}`)).toBeNull();
    expect(
      screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-variant"),
    ).toBe("assisted");
  });

  it("poses Assist, not Load, when the plan still holds a stale load target", async () => {
    await cache(
      snapshot({ modality: "strength", assisted: true, targetLoadKg: "60.00" }),
    );
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-reps", "set-assisted-load"]);
  });

  it("leaves an unflagged strength exercise on Load", async () => {
    await cache(snapshot({ modality: "strength", assisted: false }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-load", "set-reps"]);
  });

  it("ignores the flag on a modality assistance cannot apply to", async () => {
    await cache(snapshot({ modality: "timed", assisted: true }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(controlsOn(setIds[0]!)).toEqual(["set-duration"]);
  });
});

describe("what a row is allowed to record", () => {
  it("snapshots the best known bodyweight with bodyweight work", async () => {
    await cache(snapshot({ modality: "bodyweight", bodyweightKg: "82.50", repMin: 8 }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op?.payload).toMatchObject({ bodyweightKg: 82.5 });
  });

  /**
   * The negative half of the contract. Nothing downstream would object to a
   * treadmill set carrying a load: the column is nullable, the schema is wide,
   * and it would read back as a fact about a workout that never happened.
   */
  it("sends a cardio set's own measurements and no load", async () => {
    /**
     * The plan deliberately carries a load and a rep target the cardio row never
     * renders — the state a substitution leaves behind when it changes an
     * exercise's modality but not its planning row. The prefill fills every
     * field it can regardless of what is on screen, so without the variant
     * filter these would ride along into the payload as measurements the user
     * was never shown and never confirmed.
     */
    await cache(snapshot({ modality: "cardio", targetLoadKg: "61.23", repMin: 5 }));
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-duration-${setIds[0]}`),
      "1200",
    );
    await userEvent.type(screen.getByTestId(`set-speed-${setIds[0]}`), "11.5");
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    // With no time target, a 20-minute entry asks before it is saved.
    await userEvent.click(
      await screen.findByTestId(`duration-check-${setIds[0]}-confirm`),
    );
    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    const payload = op?.payload as Record<string, unknown>;

    expect(payload.durationSeconds).toBe(1200);
    expect(payload.speedKmh).toBe(11.5);
    expect(payload).not.toHaveProperty("loadKg");
    expect(payload).not.toHaveProperty("reps");
    expect(payload).not.toHaveProperty("rir");
  });

  it("records an assisted set's assistance as assistance, not as load", async () => {
    await cache(
      snapshot({
        modality: "bodyweight",
        targetAssistedLoadKg: "18.00",
        bodyweightKg: "82.50",
      }),
    );
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    const payload = op?.payload as Record<string, unknown>;

    /**
     * The plan's 18 kg target, prefilled into a pound box and sent back as
     * kilograms: 39.7 lb, and so 18.01 kg. The hundredth is the documented cost
     * of a kilogram column read through a pound quantum (`load-units.ts`), not
     * a rounding fault — and it is finer than any band is manufactured to.
     */
    expect(payload.assistedLoadKg).toBe(18.01);
    expect(payload.bodyweightKg).toBe(82.5);
    expect(payload).not.toHaveProperty("loadKg");
    expect(payload).not.toHaveProperty("addedLoadKg");
  });

  it("keeps the bodyweight snapshot when correcting completed bodyweight work", async () => {
    const payload = snapshot({ modality: "bodyweight", bodyweightKg: "82.50" });
    payload.activeSession!.exerciseLogs[0]!.setLogs[0]!.completed = true;
    payload.activeSession!.exerciseLogs[0]!.setLogs[0]!.reps = 5;
    await cache(payload);
    renderLogger();

    const reps = await screen.findByTestId(`set-reps-${setIds[0]}`);
    await showSets();
    await userEvent.clear(reps);
    await userEvent.type(reps, "6");
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(1);
    });

    const [op] = await listAllOps(getOfflineDb(userId));
    expect(op).toMatchObject({
      kind: "edit_set",
      payload: { reps: 6, bodyweightKg: 82.5 },
    });
  });
});

/**
 * A hold takes an optional added weight: a plate on the back, a bell in the
 * hands. A tap saves both measurements, asks the question a bodyweight set asks
 * about an implausible weight, and asks before saving a time far past the
 * target. A hold with no weight saves at once, with nothing sent for the weight.
 */
describe("ticking a hold", () => {
  const hold = () =>
    snapshot({
      modality: "isometric",
      targetDurationSeconds: 45,
      unitSystem: "metric",
    });

  const box = (field: string): HTMLInputElement =>
    screen.getByTestId(`set-${field}-${setIds[0]}`) as HTMLInputElement;

  async function opsNow() {
    return listAllOps(getOfflineDb(userId));
  }

  it("saves 45 seconds and 10 kg added in one tap", async () => {
    await cache(hold());
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-added-load-${setIds[0]}`),
      "10",
    );
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      expect(await opsNow()).toHaveLength(1);
    });
    const [op] = await opsNow();
    expect(op?.kind).toBe("complete_set");
    const payload = op?.payload as Record<string, unknown>;
    expect(payload).toMatchObject({
      durationSeconds: 45,
      addedLoadKg: 10,
      entryUnit: "kg",
    });
    expect(payload).not.toHaveProperty("loadKg");
    expect(payload).not.toHaveProperty("reps");
    expect(payload).not.toHaveProperty("bodyweightKg");
    expect(payload).not.toHaveProperty("rir");
  });

  it("saves a hold with no added weight at once, sending none rather than 0", async () => {
    await cache(hold());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      expect(await opsNow()).toHaveLength(1);
    });
    const [op] = await opsNow();
    expect(op?.payload).toMatchObject({ durationSeconds: 45 });
    expect(op?.payload).not.toHaveProperty("addedLoadKg");
    expect(screen.queryByTestId(`no-weight-${setIds[0]}`)).toBeNull();
    expect(screen.queryByTestId(`load-check-${setIds[0]}`)).toBeNull();
  });

  it("clears a stored added weight to null when the cell is emptied on a done hold", async () => {
    const payload = hold();
    const stored = payload.activeSession!.exerciseLogs[0]!.setLogs[0]!;
    stored.completed = true;
    stored.completedAt = "2026-08-29T15:10:00.000Z";
    stored.durationSeconds = 45;
    stored.addedLoadKg = "10.00";
    stored.entryUnit = "kg";
    await cache(payload);
    renderLogger();

    await screen.findByTestId(`set-added-load-${setIds[0]}`);
    await showSets();
    await userEvent.clear(box("added-load"));
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      expect(await opsNow()).toHaveLength(1);
    });
    const [op] = await opsNow();
    expect(op).toMatchObject({ kind: "edit_set", payload: { addedLoadKg: null } });
  });

  it("asks about +400 kg before saving, and saves nothing on Change it", async () => {
    await cache(hold());
    renderLogger();

    await userEvent.type(
      await screen.findByTestId(`set-added-load-${setIds[0]}`),
      "400",
    );
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    const question = await screen.findByTestId(`load-check-${setIds[0]}`);
    expect(question.textContent).toContain("Is 400 kg added right?");

    await userEvent.click(screen.getByTestId(`load-check-${setIds[0]}-cancel`));
    expect(box("added-load").value).toBe("400");
    expect(await opsNow()).toHaveLength(0);

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));
    await userEvent.click(await screen.findByTestId(`load-check-${setIds[0]}-confirm`));

    await waitFor(async () => {
      expect(await opsNow()).toHaveLength(1);
    });
    expect((await opsNow())[0]?.payload).toMatchObject({
      durationSeconds: 45,
      addedLoadKg: 400,
    });
  });

  it("asks before saving a typed time far past the target", async () => {
    await cache(hold());
    renderLogger();

    await screen.findByTestId(`set-duration-${setIds[0]}`);
    await userEvent.clear(box("duration"));
    await userEvent.type(box("duration"), "720");
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    expect(
      (await screen.findByTestId(`duration-check-${setIds[0]}`)).textContent,
    ).toContain("That's 12:00. Keep it?");
    await userEvent.click(screen.getByTestId(`duration-check-${setIds[0]}-cancel`));
    expect(box("duration").value).toBe("720");
    expect(await opsNow()).toHaveLength(0);
  });

  it("does not ask about a long time again when a done hold's weight is corrected", async () => {
    const payload = hold();
    const stored = payload.activeSession!.exerciseLogs[0]!.setLogs[0]!;
    stored.completed = true;
    stored.completedAt = "2026-08-29T15:10:00.000Z";
    stored.durationSeconds = 720;
    stored.addedLoadKg = "10.00";
    stored.entryUnit = "kg";
    await cache(payload);
    renderLogger();

    await screen.findByTestId(`set-added-load-${setIds[0]}`);
    await showSets();
    await userEvent.clear(box("added-load"));
    await userEvent.type(box("added-load"), "12");
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[0]}`));

    await waitFor(async () => {
      expect(await opsNow()).toHaveLength(1);
    });
    expect(screen.queryByTestId(`duration-check-${setIds[0]}`)).toBeNull();
    expect((await opsNow())[0]).toMatchObject({
      kind: "edit_set",
      payload: { addedLoadKg: 12 },
    });
  });
});

describe("a unilateral exercise", () => {
  const unilateral = () =>
    snapshot({
      modality: "strength",
      laterality: "unilateral",
      sides: ["left", "right"],
      repMin: 8,
    });

  it("shows a left row and a right row for the one set", async () => {
    await cache(unilateral());
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(screen.getByTestId(`set-side-${setIds[0]}`).textContent).toBe("L");
    expect(screen.getByTestId(`set-side-${setIds[1]}`).textContent).toBe("R");
  });

  /**
   * Two rows are what make "eight on the left, six on the right" representable,
   * so completing one must not complete the other.
   */
  it("completes one side without touching the other", async () => {
    await cache(unilateral());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setIds[0]}`).getAttribute("data-completed"),
      ).toBe("true"),
    );

    expect(
      screen.getByTestId(`set-row-${setIds[1]}`).getAttribute("data-completed"),
    ).toBe("false");
  });

  it("adds a left and a right row when a set is added mid-workout", async () => {
    await cache(unilateral());
    renderLogger();

    await userEvent.click(await screen.findByTestId(`add-set-${logId}`));

    await waitFor(async () => {
      expect(await listAllOps(getOfflineDb(userId))).toHaveLength(2);
    });

    const ops = await listAllOps(getOfflineDb(userId));
    const payloads = ops.map((op) => op.payload as Record<string, unknown>);

    expect(ops.every((op) => op.kind === "add_set")).toBe(true);
    expect(payloads.map((payload) => payload.side)).toEqual(["left", "right"]);
    // Sharing a set number is the convention; distinct ids are what let the two
    // sides record different work.
    expect(payloads.every((payload) => payload.setNumber === 2)).toBe(true);
    expect(new Set(ops.map((op) => op.entityId)).size).toBe(2);
  });

  /**
   * Removal pops the last logical set, and for a unilateral exercise that is a
   * pair: one control, named for what it takes away, and none at all while the
   * only pair left is the one that would empty the exercise.
   */
  it("offers one removal control, for the last logical pair", async () => {
    await cache(unilateral());
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    // The control lives in the exercise's menu, a sheet that Escape closes.
    await userEvent.click(await screen.findByTestId(`menu-${logId}`));
    await screen.findByTestId(`videos-${logId}`);
    expect(screen.queryByRole("button", { name: "Remove both sides" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId(`videos-${logId}`)).toBeNull());

    await userEvent.click(screen.getByTestId(`add-set-${logId}`));
    await waitFor(() => expect(screen.getAllByTestId(/^set-row-/)).toHaveLength(4));

    await userEvent.click(screen.getByTestId(`menu-${logId}`));
    expect(
      await screen.findAllByRole("button", { name: "Remove both sides" }),
    ).toHaveLength(1);
  });
});
