import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import {
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { SessionDetailScreen } from "@/features/history/session-detail";
import { useStartToday } from "@/features/today/use-start-today";
import { WorkoutDurationControl } from "@/features/today/workout-duration-control";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { TimeBudgetPreflightError } from "@/features/workouts/start-workout";
import type * as StartWorkoutModule from "@/features/workouts/start-workout";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import {
  serializePreparationFacts,
  type WorkoutPreparationFacts,
} from "@/lib/workouts/workout-preparation";
import {
  workoutSnapshotSchema,
  type SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";
import type { SessionDetail } from "@/server/repositories/session-history";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * Choosing a shorter version of today's workout, and living with the choice.
 *
 * Three surfaces, one story, kept in one file because the assertions only mean
 * anything together: the panel that decides the shorter version, the logger
 * header and finish summary that say the session IS one, and the history page
 * that still knows what was set aside. A test that pinned the chooser alone
 * would let an accepted session read as an abandoned one everywhere afterwards.
 *
 * The estimates below are the real ones. Three exercises of three sets of eight
 * with a minute of rest cost 4.2 minutes each, and the whole-day figure adds a
 * three-minute warm-up: 16 minutes for all three, 11 for the first two, 7 for
 * the first alone. Every budget in this file is chosen against those numbers.
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/today",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

/**
 * The real start path, with one seam.
 *
 * Accepting has to write the operation this test then reads back, so the module
 * runs for real; the seam exists for the two failures the control has to speak
 * for and cannot cause on its own — the pre-flight refusing a variant it cannot
 * re-derive, and the device failing to write at all.
 */
const startFailure = vi.hoisted(() => ({
  error: null as Error | null,
  /** Held open to inspect the panel while a start is still in flight. */
  hold: null as Promise<void> | null,
}));
vi.mock("@/features/workouts/start-workout", async (importOriginal) => {
  const actual = await importOriginal<typeof StartWorkoutModule>();
  return {
    ...actual,
    startWorkout: async (...args: Parameters<typeof actual.startWorkout>) => {
      if (startFailure.error) throw startFailure.error;
      if (startFailure.hold) await startFailure.hold;
      return actual.startWorkout(...args);
    },
  };
});

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000c1";
const DAY_ID = "01936b3c-0000-7000-8000-0000000000d1";
const OTHER_DAY_ID = "01936b3c-0000-7000-8000-0000000000d2";
const SLOT = [
  "01936b3c-0000-7000-8000-000000000001",
  "01936b3c-0000-7000-8000-000000000002",
  "01936b3c-0000-7000-8000-000000000003",
] as const;
const EXERCISE = [
  "01936b3c-0000-7000-8000-0000000000e1",
  "01936b3c-0000-7000-8000-0000000000e2",
  "01936b3c-0000-7000-8000-0000000000e3",
] as const;
const NAMES = ["Back Squat", "Plank", "Biceps Curl"] as const;
/** Only the first is a protected pattern; the other two may be deferred. */
const BUCKETS = ["push", "core", "arms"] as const;

let userId: string;

function plannedExercise(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: SLOT[index]!,
    exerciseId: EXERCISE[index]!,
    position: index,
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
    restSeconds: 60,
    progressionStrategy: "linear",
    note: null,
    previousPerformance: null,
    prescription: null,
    ...overrides,
  };
}

/** Exercises a test makes one-sided; reset before each test. */
let oneSided = new Set<string>();

function exerciseNames() {
  return EXERCISE.map((id, index) => ({
    id,
    name: NAMES[index]!,
    modality: "strength",
    laterality: oneSided.has(id) ? "unilateral" : "bilateral",
    substitutionFor: [],
    mediaGifPath: null,
    mediaImagePath: null,
  }));
}

function facts(
  overrides: Partial<WorkoutPreparationFacts> = {},
): WorkoutPreparationFacts {
  return {
    version: 1,
    userId: "01936b3c-0000-7000-8000-0000000000a1",
    cycleId: CYCLE_ID,
    workoutDayId: DAY_ID,
    planRevision: 4,
    plannedFor: "2026-09-13",
    selectorVersion: 1,
    protectionPolicyVersion: 1,
    durationEstimatorVersion: 1,
    groups: [],
    slots: SLOT.map((id, index) => ({
      id,
      exerciseId: EXERCISE[index]!,
      position: index,
      groupId: null,
      patternBucket: BUCKETS[index]!,
    })),
    ...overrides,
  };
}

/**
 * A token body the device can read.
 *
 * Unsigned on purpose: only the server holds the key, and the preview decodes
 * the body without verifying it — a tampered body buys a wrong preview and a
 * start the server refuses, which is exactly what these tests exercise.
 */
function token(body: WorkoutPreparationFacts = facts()): string {
  return `${Buffer.from(serializePreparationFacts(body), "utf8").toString("base64url")}.${Buffer.from(
    "the-signature-belongs-to-the-server",
  ).toString("base64url")}`;
}

function plan(overrides: Partial<SnapshotTodayPlanPayload> = {}) {
  return {
    cycleId: CYCLE_ID,
    planRevision: 4,
    cycleStartsOn: "2026-09-07",
    date: "2026-09-13",
    dayOffset: 6,
    workoutDayId: DAY_ID,
    name: "Full body A",
    isRest: false,
    estimatedMinutes: 16,
    notes: null,
    preparation: token(),
    groups: [],
    plannedExercises: [plannedExercise(0), plannedExercise(1), plannedExercise(2)],
    progress: { sessionsDone: 0, streakWeeks: 0 },
    ...overrides,
  } as SnapshotTodayPlanPayload;
}

/** Nothing reachable: the whole chooser is a local decision. */
function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

/** The control as a screen mounts it: beside the Start button's own gate. */
function Harness({
  plan: current,
  zone = null,
}: {
  plan: SnapshotTodayPlanPayload;
  zone?: string | null;
}) {
  const startToday = useStartToday(current, exerciseNames(), { zone });
  return (
    <WorkoutDurationControl
      plan={current}
      exerciseNames={exerciseNames()}
      startToday={startToday}
    />
  );
}

function renderControl(
  today: SnapshotTodayPlanPayload = plan(),
  zone: string | null = null,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  const tree = (current: SnapshotTodayPlanPayload) => (
    <QueryClientProvider client={queryClient}>
      <SyncEngineProvider userId={userId}>
        <Harness plan={current} zone={zone} />
      </SyncEngineProvider>
    </QueryClientProvider>
  );

  const view = render(tree(today));
  return { rerender: (next: SnapshotTodayPlanPayload) => view.rerender(tree(next)) };
}

/** The server is reachable and has not answered yet, as in the first moments after a wake. */
function serverNotAnswering(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
}

async function open(): Promise<void> {
  await userEvent.click(await screen.findByTestId("workout-duration-open"));
}

async function previewFor(minutes: string): Promise<void> {
  await open();
  await userEvent.clear(screen.getByTestId("workout-duration-minutes"));
  await userEvent.type(screen.getByTestId("workout-duration-minutes"), minutes);
  await userEvent.click(screen.getByTestId("workout-duration-preview"));
}

async function queued(): Promise<{ kind: string; payload: unknown }[]> {
  return listAllOps(getOfflineDb(userId));
}

beforeEach(() => {
  oneSided = new Set();
  userId = newOperationId();
  router.push.mockClear();
  startFailure.error = null;
  startFailure.hold = null;
  document.cookie = `cyclefit_user=${userId}`;
  goOffline();
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("the duration chooser", () => {
  it("is a collapsed question that opens onto the minutes field", async () => {
    renderControl();

    const trigger = await screen.findByTestId("workout-duration-open");
    expect(trigger.textContent).toContain("Short on time?");
    expect(screen.queryByTestId("workout-duration-panel")).toBeNull();

    await userEvent.click(trigger);

    expect(screen.getByTestId("workout-duration-panel")).toBeDefined();
    // Opening moves the keyboard to the one thing the panel asks for.
    expect(document.activeElement).toBe(screen.getByTestId("workout-duration-minutes"));
  });

  it("asks for one online refresh when the plan carries no proof", async () => {
    renderControl(plan({ preparation: null }));
    await open();

    expect(screen.getByTestId("workout-duration-unavailable").textContent).toBe(
      "Refresh once online to enable a shorter version.",
    );
    expect(screen.queryByTestId("workout-duration-preview")).toBeNull();
    expect(screen.queryByTestId("workout-duration-minutes")).toBeNull();
  });

  it("refuses to decide when the proof describes another day", async () => {
    renderControl(plan({ preparation: token(facts({ workoutDayId: OTHER_DAY_ID })) }));
    await open();

    expect(screen.getByTestId("workout-duration-mismatch").textContent).toContain(
      "refresh online",
    );
    expect(screen.queryByTestId("workout-duration-preview")).toBeNull();
  });

  it("names the bounds rather than previewing an impossible budget", async () => {
    renderControl();
    await previewFor("3");

    const error = screen.getByTestId("workout-duration-error");
    expect(error.textContent).toBe(
      "Enter a whole number of minutes between 5 and 240.",
    );
    // The message is reachable from the field that caused it, alongside the
    // range the field asks for — the input is a text field, so the bounds are
    // written out rather than left to inert numeric attributes.
    const field = screen.getByTestId("workout-duration-minutes");
    const described = (field.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter((id) => id !== "")
      .map((id) => document.getElementById(id));
    expect(described.length).toBeGreaterThan(0);
    expect(described.some((node) => node?.contains(error) === true)).toBe(true);
    expect(field.getAttribute("min")).toBeNull();
    expect(field.getAttribute("max")).toBeNull();

    const range = screen.getByTestId("workout-duration-range");
    expect(range.textContent).toBe("5–240 minutes");
    expect(described).toContain(range);
    expect(screen.queryByTestId("workout-duration-variant")).toBeNull();
  });

  it("sends a budget the whole workout already fits in back to Start", async () => {
    renderControl();
    await previewFor("20");

    expect(screen.getByTestId("workout-duration-fits").textContent).toBe(
      "Everything fits in 16 min. Use Start.",
    );
    expect(screen.queryByTestId("workout-duration-accept")).toBeNull();
  });

  it("scores the day with the estimator its proof was issued under", async () => {
    // Setup per exercise and warm-up sets for the opening push lift: the same
    // three exercises are 23 minutes under the second estimator, 16 under the first.
    renderControl(plan({ preparation: token(facts({ durationEstimatorVersion: 2 })) }));
    await previewFor("40");

    expect(screen.getByTestId("workout-duration-fits").textContent).toBe(
      "Everything fits in 23 min. Use Start.",
    );
  });

  it("states the minimum the protected work needs when nothing fits", async () => {
    renderControl();
    await previewFor("5");

    expect(screen.getByTestId("workout-duration-infeasible").textContent).toContain(
      "about 7 min",
    );
    expect(screen.queryByTestId("workout-duration-accept")).toBeNull();
  });

  it("names the exercises it cannot measure instead of guessing at them", async () => {
    renderControl(
      plan({
        plannedExercises: [
          plannedExercise(0),
          plannedExercise(1),
          plannedExercise(2, { sets: null }),
        ],
      }),
    );
    await previewFor("12");

    const message = screen.getByTestId("workout-duration-unmeasurable").textContent;
    expect(message).toContain("Biceps Curl");
    expect(screen.queryByTestId("workout-duration-accept")).toBeNull();
  });

  it("shows what would be kept, what would wait, and how rough the figures are", async () => {
    renderControl();
    await previewFor("12");

    const variant = screen.getByTestId("workout-duration-variant");
    expect(variant.textContent).toContain("About 11 min instead of 16 min");

    const kept = screen.getByTestId("workout-duration-kept");
    expect(kept.textContent).toContain("Back Squat");
    expect(kept.textContent).toContain("Plank");
    expect(kept.textContent).toContain("3 × 5–8");
    expect(kept.textContent).not.toContain("Biceps Curl");

    const deferred = screen.getByTestId("workout-duration-deferred");
    expect(deferred.textContent).toContain("Biceps Curl");
    expect(deferred.textContent).not.toContain("Back Squat");

    expect(screen.getByTestId("workout-duration-uncertainty").textContent).toContain(
      "setup",
    );
    // The preview itself is announced rather than silently replacing the panel.
    expect(
      screen.getByTestId("workout-duration-result").getAttribute("aria-live"),
    ).toBe("polite");
  });

  it("writes each row's target as every screen does, one-sided work and the words a reader hears included", async () => {
    oneSided = new Set([EXERCISE[0]!, EXERCISE[2]!]);
    renderControl();
    await previewFor("12");

    const rows = [
      ...screen
        .getByTestId("workout-duration-kept")
        .querySelectorAll(".nx-daylist-what"),
      ...screen
        .getByTestId("workout-duration-deferred")
        .querySelectorAll(".nx-daylist-what"),
    ];
    const squat = rows.find((row) => row.textContent?.startsWith("3 × 5–8"));
    expect(squat?.textContent).toBe("3 × 5–8 · each side");
    expect(squat?.getAttribute("aria-label")).toBe("3 sets of 5 to 8, each side");
    expect(rows.filter((row) => row.getAttribute("role") === "img")).toHaveLength(
      rows.length,
    );
  });

  it("keeps the cardio block and sets the core circuit aside when the proof states cardio last", async () => {
    // The proof marks the last slot as cardio, as the server does for an
    // exercise whose modality is cardio. Without the protection the same
    // budget would keep Back Squat and Plank and set that last slot aside.
    const cardioProof = facts({
      protectionPolicyVersion: 2,
      durationEstimatorVersion: 3,
      slots: facts().slots.map((slot, index) => ({ ...slot, cardio: index === 2 })),
    });
    renderControl(plan({ preparation: token(cardioProof) }));
    await previewFor("16");

    const kept = screen.getByTestId("workout-duration-kept");
    expect(kept.textContent).toContain("Back Squat");
    expect(kept.textContent).toContain("Biceps Curl");
    expect(kept.textContent).not.toContain("Plank");

    const deferred = screen.getByTestId("workout-duration-deferred");
    expect(deferred.textContent).toContain("Plank");
    expect(deferred.textContent).not.toContain("Biceps Curl");
  });

  it("queues one shortened start and then navigates", async () => {
    renderControl();
    await previewFor("12");
    await userEvent.click(screen.getByTestId("workout-duration-accept"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    const ops = await queued();
    expect(ops).toHaveLength(1);
    expect(ops[0]?.kind).toBe("start_session");

    const payload = ops[0]?.payload as {
      startContext: {
        version: number;
        acceptedSlotIds: string[];
        baseSlots: { id: string; exerciseLogId: string | null }[];
        timeBudget: { budgetMinutes: number; deferredUnitIds: string[] };
      };
      exerciseLogs: unknown[];
    };
    expect(payload.startContext.version).toBe(2);
    expect(payload.startContext.timeBudget.budgetMinutes).toBe(12);
    expect(payload.startContext.acceptedSlotIds).toEqual([SLOT[0], SLOT[1]]);
    expect(payload.startContext.timeBudget.deferredUnitIds).toEqual([SLOT[2]]);
    // The whole day is frozen, and only the accepted work is materialized.
    expect(payload.startContext.baseSlots).toHaveLength(3);
    expect(payload.startContext.baseSlots[2]?.exerciseLogId).toBeNull();
    expect(payload.exerciseLogs).toHaveLength(2);
  });

  it("leaves Cancel usable while the start it is running is in flight", async () => {
    let release = (): void => {};
    startFailure.hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    renderControl();
    await previewFor("12");
    await userEvent.click(screen.getByTestId("workout-duration-accept"));

    const accept = await screen.findByTestId("workout-duration-accept");
    await waitFor(() => expect(accept.textContent).toContain("Starting"));

    // Only the control that would start a second workout is out of reach; the
    // way back out of the panel is not.
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    const cancel = screen.getByTestId("workout-duration-cancel");
    expect((cancel as HTMLButtonElement).disabled).toBe(false);
    expect(cancel.closest("fieldset[disabled]")).toBeNull();

    release();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));
  });

  it("refuses a preview of a plan that has since moved on", async () => {
    const view = renderControl();
    await previewFor("12");

    // The plan was revised while the panel was open, and the server reissued
    // its proof for the new revision.
    view.rerender(
      plan({ planRevision: 5, preparation: token(facts({ planRevision: 5 })) }),
    );

    await userEvent.click(screen.getByTestId("workout-duration-accept"));

    expect(screen.getByTestId("workout-duration-error").textContent).toContain(
      "changed while this was open",
    );
    expect(await queued()).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("sends the user to Start when the device cannot verify its own choice", async () => {
    startFailure.error = new TimeBudgetPreflightError();
    renderControl();
    await previewFor("12");
    await userEvent.click(screen.getByTestId("workout-duration-accept"));

    await waitFor(() =>
      expect(screen.getByTestId("workout-duration-error").textContent).toContain(
        "Use Start",
      ),
    );
    expect(await queued()).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("says nothing was recorded when the write itself fails", async () => {
    startFailure.error = new Error("QuotaExceededError");
    renderControl();
    await previewFor("12");
    await userEvent.click(screen.getByTestId("workout-duration-accept"));

    await waitFor(() =>
      expect(screen.getByTestId("workout-duration-error").textContent).toContain(
        "Nothing was recorded",
      ),
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("waits like Start does while the day is not yet known to be done", async () => {
    serverNotAnswering();
    renderControl(plan({ completedToday: undefined }));
    await previewFor("12");

    const accept = (await screen.findByTestId(
      "workout-duration-accept",
    )) as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    expect(screen.getByTestId("workout-duration-waiting").textContent).toMatch(
      /checking today.s plan/i,
    );
    expect(await queued()).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("waits like Start does while the saved plan is for another day", async () => {
    serverNotAnswering();
    // Dated 2026-09-13 and judged in a zone, so it is yesterday's plan, not today's.
    renderControl(plan({ completedToday: null }), "America/Chicago");
    await previewFor("12");

    const accept = (await screen.findByTestId(
      "workout-duration-accept",
    )) as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    expect(screen.getByTestId("workout-duration-waiting").textContent).toMatch(
      /plan is for another day/i,
    );
    expect(await queued()).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("changes nothing when the preview is cancelled", async () => {
    renderControl();
    await previewFor("12");
    await userEvent.click(screen.getByTestId("workout-duration-cancel"));

    expect(screen.queryByTestId("workout-duration-panel")).toBeNull();
    expect(screen.getByTestId("workout-duration-open")).toBeDefined();
    expect(await queued()).toHaveLength(0);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("offers nothing on a rest day", () => {
    renderControl(plan({ isRest: true, plannedExercises: [] }));

    expect(screen.queryByTestId("workout-duration")).toBeNull();
  });
});

/**
 * The logger and the finish summary, for a session that was accepted short.
 *
 * Rendered through the real screen rather than against the helpers, because
 * what is under test is that the frozen context reaches the two places a person
 * looks during and at the end of the workout.
 */
describe("an accepted shorter workout, while it is being performed", () => {
  const SESSION_ID = "01936b3c-0000-7000-8000-0000000000f1";
  const LOG_ID = "01936b3c-0000-7000-8000-0000000000f2";

  function frozenSlot(index: number, logId: string | null) {
    return {
      id: SLOT[index]!,
      exerciseId: EXERCISE[index]!,
      exerciseLogId: logId,
      laterality: "bilateral",
      name: NAMES[index]!,
      modality: "strength",
      position: index,
      groupId: null,
      groupPosition: null,
      sets: 3,
      plannedSets: null,
      repMin: 5,
      repMax: 8,
      targetLoadKg: null,
      targetRir: null,
      targetRpe: null,
      targetDurationSeconds: null,
      targetDistanceM: null,
      targetAssistedLoadKg: null,
      restSeconds: 60,
      progressionStrategy: "linear",
      note: null,
      workingSets: [1, 2, 3].map((setNumber) => ({
        setNumber,
        sides: ["both"] as const,
      })),
    };
  }

  function startContext() {
    return {
      version: 2,
      cycleId: CYCLE_ID,
      workoutDayId: DAY_ID,
      planRevision: 4,
      plannedFor: "2026-09-13",
      name: "Full body A",
      groups: [],
      baseSlots: [frozenSlot(0, LOG_ID), frozenSlot(1, null), frozenSlot(2, null)],
      acceptedSlotIds: [SLOT[0]!],
      timeBudget: {
        budgetMinutes: 8,
        selectorVersion: 1,
        protectionPolicyVersion: 1,
        durationEstimatorVersion: 1,
        proof: token(),
        baseEstimatedMinutes: 16,
        acceptedEstimatedMinutes: 7,
        retainedUnitIds: [SLOT[0]!],
        deferredUnitIds: [SLOT[1]!, SLOT[2]!],
      },
    };
  }

  async function cacheShortenedSession(): Promise<void> {
    const payload = workoutSnapshotSchema.parse({
      activeSession: {
        id: SESSION_ID,
        startContext: startContext(),
        cycleId: CYCLE_ID,
        workoutDayId: DAY_ID,
        startedAt: "2026-09-13T15:00:00.000Z",
        timezone: "America/Chicago",
        energy: null,
        soreness: null,
        notes: null,
        exerciseLogs: [
          {
            id: LOG_ID,
            plannedExerciseId: SLOT[0]!,
            exerciseId: EXERCISE[0]!,
            position: 0,
            substituted: false,
            substitutionReason: null,
            painFlag: false,
            notes: null,
            setLogs: [1, 2, 3].map((setNumber) => ({
              id: `01936b3c-0000-7000-8000-00000000010${String(setNumber)}`,
              exerciseLogId: LOG_ID,
              setNumber,
              isWarmup: false,
              completed: true,
              side: "both",
              loadKg: null,
              addedLoadKg: null,
              assistedLoadKg: null,
              bodyweightKg: null,
              reps: 8,
              durationSeconds: null,
              distanceM: null,
              speedKmh: null,
              inclinePct: null,
              rir: null,
              rpe: null,
              effortScale: null,
              entryUnit: null,
              completedAt: "2026-09-13T15:20:00.000Z",
            })),
          },
        ],
      },
      todayPlan: plan(),
      exerciseNames: exerciseNames(),
      preferences: {
        unitSystem: "metric",
        effortScale: "rir",
        bodyweightKg: null,
        bodyweightRecordedOn: null,
        restTimerDefaultSeconds: 120,
        wakeLockEnabled: true,
      },
    });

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
        </AppSyncProvider>
      </QueryClientProvider>,
      { wrapper: TestAccountProvider },
    );
  }

  it("marks the header and lists the deferred work at the finish", async () => {
    await cacheShortenedSession();
    renderLogger();

    expect(await screen.findByTestId("workout-time-budget")).toHaveProperty(
      "textContent",
      "Shortened to 8 min · 2 exercises deferred",
    );

    await userEvent.click(await screen.findByTestId("finish-workout"));

    const line = (await screen.findByTestId("finish-deferred")).textContent ?? "";
    // Six of the nine sets the day originally prescribed, named.
    expect(line).toContain("6 of 9 planned sets deferred");
    expect(line).toContain("Plank");
    expect(line).toContain("Biceps Curl");
  });
});

/**
 * Reading the same session back weeks later.
 *
 * The deferred exercises have no logs — nothing was performed, so nothing was
 * materialized — which is why history has to read the frozen context to have
 * anything to show at all.
 */
describe("an accepted shorter workout, in history", () => {
  function detail(startContext: SessionDetail["startContext"]): SessionDetail {
    return {
      id: "01936b3c-0000-7000-8000-0000000000f1",
      status: "completed",
      startedAt: new Date("2026-09-13T15:00:00.000Z"),
      completedAt: new Date("2026-09-13T15:40:00.000Z"),
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      dayName: "Full body A",
      startContext,
      exercises: [],
    };
  }

  function shortenedContext(): SessionDetail["startContext"] {
    const slot = (index: number, logId: string | null) => ({
      id: SLOT[index]!,
      exerciseId: EXERCISE[index]!,
      exerciseLogId: logId,
      name: NAMES[index]!,
      modality: "strength",
      position: index,
      groupId: null,
      groupPosition: null,
      sets: 3,
      plannedSets: null,
      repMin: 5,
      repMax: 8,
      targetLoadKg: null,
      targetRir: null,
      targetRpe: null,
      targetDurationSeconds: null,
      targetDistanceM: null,
      targetAssistedLoadKg: null,
      restSeconds: 60,
      progressionStrategy: "linear",
      note: null,
      workingSets: [1, 2, 3].map((setNumber) => ({
        setNumber,
        sides: ["both" as const],
      })),
    });

    return {
      version: 2,
      cycleId: CYCLE_ID,
      workoutDayId: DAY_ID,
      planRevision: 4,
      plannedFor: "2026-09-13",
      name: "Full body A",
      groups: [],
      baseSlots: [
        slot(0, "01936b3c-0000-7000-8000-0000000000f2"),
        slot(1, null),
        slot(2, null),
      ],
      acceptedSlotIds: [SLOT[0]!],
      timeBudget: {
        budgetMinutes: 8,
        selectorVersion: 1,
        protectionPolicyVersion: 1,
        durationEstimatorVersion: 1,
        proof: token(),
        baseEstimatedMinutes: 16,
        acceptedEstimatedMinutes: 7,
        retainedUnitIds: [SLOT[0]!],
        deferredUnitIds: [SLOT[1]!, SLOT[2]!],
      },
    };
  }

  it("says the session was shortened and names what was left", () => {
    render(
      <SessionDetailScreen session={detail(shortenedContext())} unitSystem="metric" />,
    );

    const marker = screen.getByTestId("detail-time-budget").textContent ?? "";
    expect(marker).toContain("Shortened to 8 min");
    expect(marker).toContain("About 7 min of work was accepted");
    expect(marker).toContain("estimated at 16 min");

    const deferred = screen.getByTestId("detail-deferred").textContent ?? "";
    expect(deferred).toContain("Plank");
    expect(deferred).toContain("Biceps Curl");
    expect(deferred).toContain("3 sets");
    expect(screen.queryByTestId(`detail-deferred-${SLOT[0]!}`)).toBeNull();
  });

  it("says nothing about time budgets for an ordinary workout", () => {
    render(<SessionDetailScreen session={detail(null)} unitSystem="metric" />);

    expect(screen.queryByTestId("detail-time-budget")).toBeNull();
  });
});
