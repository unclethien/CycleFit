import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
 * Substituting an exercise mid-workout, with no network.
 *
 * The shortlist comes from the snapshot, so the picker works offline — which is
 * the point, because the moment a substitution is wanted is the moment the rack
 * is occupied. Two properties matter beyond "the tap enqueues something":
 *
 * - the card renders the NEW name, off the projected `exerciseId`;
 * - the set rows keep their shape, because every candidate shares the anchor's
 *   modality and laterality. A substitution that changed the controls under a
 *   set already in progress would be worse than no substitution at all.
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

const PLANNED_EXERCISE = "01936b3c-0000-7000-8000-0000000000f1";
const PLANNED_ID = "01936b3c-0000-7000-8000-0000000000f2";
const CANDIDATE_A = "01936b3c-0000-7000-8000-0000000000f3";
const CANDIDATE_B = "01936b3c-0000-7000-8000-0000000000f4";
/** Somebody else's candidate: never offered here, and never named on this card. */
const OTHER_CANDIDATE = "01936b3c-0000-7000-8000-0000000000f5";
const OTHER_ANCHOR = "01936b3c-0000-7000-8000-0000000000f6";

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

function snapshot(
  options: { candidates?: boolean; completedSets?: number; painFlag?: boolean } = {},
) {
  setId = newOperationId();
  const withCandidates = options.candidates ?? true;
  const recorded = options.completedSets ?? 0;

  return {
    activeSession: {
      id: sessionId,
      cycleId: null,
      workoutDayId: null,
      startedAt: "2026-09-01T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: [
        {
          id: logId,
          plannedExerciseId: PLANNED_ID,
          exerciseId: PLANNED_EXERCISE,
          position: 0,
          substituted: false,
          substitutionReason: null,
          painFlag: options.painFlag ?? false,
          notes: null,
          setLogs: [
            {
              id: setId,
              exerciseLogId: logId,
              setNumber: 1,
              isWarmup: false,
              completed: recorded > 0,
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
              completedAt: recorded > 0 ? "2026-09-01T15:05:00.000Z" : null,
            },
            // Extra recorded rows so the notice counts something real rather
            // than reporting the one row every case already has.
            ...Array.from({ length: Math.max(0, recorded - 1) }, (_unused, index) => ({
              id: newOperationId(),
              exerciseLogId: logId,
              setNumber: index + 2,
              isWarmup: false,
              completed: true,
              side: "both" as const,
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
              completedAt: "2026-09-01T15:05:00.000Z",
            })),
          ],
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
      name: "Upper A",
      isRest: false,
      estimatedMinutes: 55,
      notes: null,
      groups: [],
      plannedExercises: [
        {
          id: PLANNED_ID,
          exerciseId: PLANNED_EXERCISE,
          position: 0,
          groupId: null,
          groupPosition: null,
          sets: 1,
          repMin: 5,
          repMax: 8,
          targetLoadKg: null,
          targetRir: null,
          targetRpe: null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          // A 20 kg assist, so the row renders assisted controls. If a
          // substitution lost the plan link, this would go and the row would
          // silently become a bodyweight row.
          targetAssistedLoadKg: "20.00",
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
        id: PLANNED_EXERCISE,
        name: "Assisted Pull-up",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
      {
        id: CANDIDATE_A,
        name: "Band Pull-up",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: withCandidates ? [PLANNED_EXERCISE] : [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
      {
        id: CANDIDATE_B,
        name: "Lat Pulldown",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: withCandidates ? [PLANNED_EXERCISE] : [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
      {
        id: OTHER_CANDIDATE,
        name: "Front Squat",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [OTHER_ANCHOR],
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

async function openPicker(): Promise<void> {
  await userEvent.click(await screen.findByTestId(`menu-${logId}`));
  await userEvent.click(await screen.findByTestId(`substitute-${logId}`));
  await screen.findByTestId(`substitute-picker-${logId}`);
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

describe("substituting an exercise", () => {
  it("offers the shortlist the snapshot carries, and nothing else", async () => {
    await cache(snapshot());
    renderLogger();
    await openPicker();

    expect(screen.getByTestId(`substitute-with-${CANDIDATE_A}`)).toBeDefined();
    expect(screen.getByTestId(`substitute-with-${CANDIDATE_B}`)).toBeDefined();
    // Another exercise's candidate, sharing this one's modality and laterality.
    // A picker filtering on those two columns would offer it.
    expect(screen.queryByTestId(`substitute-with-${OTHER_CANDIDATE}`)).toBeNull();
    // And never the exercise being replaced.
    expect(screen.queryByTestId(`substitute-with-${PLANNED_EXERCISE}`)).toBeNull();
  });

  it("enqueues the swap and shows the new name on the card", async () => {
    await cache(snapshot());
    renderLogger();
    await openPicker();

    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));

    // Asserted on the NAME, not the card: the picker renders inside the card, so
    // a candidate button labelled "Band Pull-up" satisfies a card-wide check the
    // instant the picker opens, proving nothing about the name.
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
        "Band Pull-up",
      );
    });
    expect(screen.getByTestId(`exercise-name-${logId}`).textContent).not.toContain(
      "Assisted Pull-up",
    );
    expect(screen.getByTestId(`substituted-${logId}`)).toBeDefined();

    const ops = await listAllOps(getOfflineDb(userId));
    const swap = ops.find((op) => op.kind === "substitute_exercise");

    expect(swap?.entityId).toBe(logId);
    expect(swap?.payload).toEqual({
      exerciseId: CANDIDATE_A,
      reason: "",
      substitutedAt: expect.any(String),
    });
    // Stamped at the tap on the clock a tick uses, so the two compare.
    const { substitutedAt } = swap?.payload as { substitutedAt: string };
    expect(Math.abs(Date.parse(substitutedAt) - Date.now())).toBeLessThan(60_000);
    expect(swap?.queueGroup).toBe(`session:${sessionId}`);
  });

  /**
   * The invariant that makes substituting safe mid-exercise.
   *
   * The row's controls come from the exercise's modality and laterality, and
   * whether it records assistance comes from the plan row. Both survive, so the
   * set the user is part-way through does not change shape underneath them.
   * The replaced exercise's assist weight does not: it was another lift's, and
   * the cell is left for the lifter to fill.
   */
  it("keeps the set row's controls and drops the replaced exercise's assist weight", async () => {
    await cache(snapshot());
    renderLogger();

    // The row's description names the exercise, so it follows the swap; the
    // controls around it must not change at all. Values are compared apart, and
    // so is whether a stepper shows, which follows whether its cell holds a number.
    const controls = (row: HTMLElement): string => {
      const copy = row.cloneNode(true) as HTMLElement;
      copy.querySelector(`#set-about-${setId}`)?.remove();
      return copy.innerHTML.replace(/ value="[^"]*"| hidden=""/g, "");
    };
    const assist = () =>
      (screen.getByTestId(`set-assisted-load-${setId}`) as HTMLInputElement).value;
    // The comparison above ignores `hidden`, so the drawer's own state is
    // checked apart: a swap must not fold the row the lifter has open.
    const drawerHidden = (): boolean | undefined =>
      screen
        .getByTestId(`set-row-${setId}`)
        .querySelector(".nx-set-drawer")
        ?.hasAttribute("hidden");
    const before = controls(await screen.findByTestId(`set-row-${setId}`));
    const drawerHiddenBefore = drawerHidden();
    expect(drawerHiddenBefore).toBeDefined();
    expect(assist()).toBe("44.1");

    await openPicker();
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
        "Band Pull-up",
      );
    });

    expect(controls(screen.getByTestId(`set-row-${setId}`))).toBe(before);
    expect(drawerHidden()).toBe(drawerHiddenBefore);
    expect(document.getElementById(`set-about-${setId}`)?.textContent).toContain(
      "Band Pull-up",
    );
    await waitFor(() => {
      expect(assist()).toBe("");
    });
    expect((screen.getByTestId(`set-reps-${setId}`) as HTMLInputElement).value).toBe(
      "5",
    );
  });

  /**
   * The slot keeps its sets and reps; the replaced exercise's weights, last
   * time and verdict are another lift's and leave the card with it.
   */
  it("shows none of the replaced exercise's weight, last time or verdict after a swap", async () => {
    const base = snapshot();
    const lastSession = newOperationId();
    const lastTime = {
      exerciseId: PLANNED_EXERCISE,
      sessionId: lastSession,
      performedAt: "2026-08-25T15:00:00.000Z",
      sets: [
        {
          setNumber: 1,
          side: "both" as const,
          isWarmup: false,
          loadKg: "60",
          addedLoadKg: null,
          assistedLoadKg: null,
          bodyweightKg: null,
          reps: 10,
          durationSeconds: null,
          distanceM: null,
          speedKmh: null,
          inclinePct: null,
          rir: null,
          rpe: null,
          effortScale: null,
          entryUnit: "kg" as const,
        },
      ],
    };
    const hold = {
      policy: "linear" as const,
      kind: "hold" as const,
      unit: "kg" as const,
      weight: 60,
      reps: 10,
      sets: 1,
      seconds: null,
      why: null,
    };
    const [log] = base.activeSession.exerciseLogs;
    const [row] = base.todayPlan.plannedExercises;
    const payload: WorkoutSnapshotPayload = {
      ...base,
      activeSession: {
        ...base.activeSession,
        exerciseLogs: [
          {
            ...log!,
            targetSnapshot: {
              version: 1,
              exerciseId: PLANNED_EXERCISE,
              plannedExerciseId: PLANNED_ID,
              modality: "strength",
              manual: false,
              reason: null,
              previousSessionId: lastSession,
              displayPreviousPerformance: lastTime,
              displayPrescription: hold,
              sets: [
                {
                  setNumber: 1,
                  side: "both",
                  isWarmup: false,
                  values: {
                    loadKg: 60,
                    addedLoadKg: null,
                    assistedLoadKg: null,
                    reps: 10,
                    durationSeconds: null,
                    distanceM: null,
                    speedKmh: null,
                    inclinePct: null,
                    rir: null,
                    rpe: null,
                  },
                  sources: {
                    loadKg: "progression",
                    addedLoadKg: "unknown",
                    assistedLoadKg: "unknown",
                    reps: "progression",
                    durationSeconds: "unknown",
                    distanceM: "unknown",
                    speedKmh: "unknown",
                    inclinePct: "unknown",
                    rir: "unknown",
                    rpe: "unknown",
                  },
                },
              ],
            },
          },
        ],
      },
      todayPlan: {
        ...base.todayPlan,
        plannedExercises: [
          {
            ...row!,
            targetLoadKg: "60",
            targetAssistedLoadKg: null,
            previousPerformance: lastTime,
            prescription: hold,
          },
        ],
      },
    };
    await cache(payload);
    renderLogger();

    const load = async () =>
      ((await screen.findByTestId(`set-load-${setId}`)) as HTMLInputElement).value;
    const lastCell = () =>
      screen.getByTestId(`set-last-${setId}`).getAttribute("aria-label");
    expect(await load()).not.toBe("");
    expect(screen.getByTestId(`exercise-target-${logId}`).textContent).toContain("lb");
    expect(screen.queryByTestId(`prescription-${logId}`)).not.toBeNull();
    expect(lastCell()).not.toBe("No previous set");

    await openPicker();
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
        "Band Pull-up",
      );
    });

    await waitFor(async () => {
      expect(await load()).toBe("");
    });
    // The 10 reps were earned on the replaced exercise; the slot plans 5 to 8,
    // which the target states, while the cell starts on the low end.
    expect(screen.getByTestId(`exercise-target-${logId}`).textContent).toBe("1 × 5–8");
    expect(screen.queryByTestId(`prescription-${logId}`)).toBeNull();
    expect(lastCell()).toBe("No previous set");
    expect((screen.getByTestId(`set-reps-${setId}`) as HTMLInputElement).value).toBe(
      "5",
    );
  });

  it("carries a reason when the user gives one", async () => {
    await cache(snapshot());
    renderLogger();
    await openPicker();

    await userEvent.type(
      screen.getByTestId(`substitute-reason-${logId}`),
      "Rack was taken",
    );
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_B}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.find((op) => op.kind === "substitute_exercise")?.payload).toEqual({
        exerciseId: CANDIDATE_B,
        reason: "Rack was taken",
        substitutedAt: expect.any(String),
      });
    });

    // Waited for, not asserted straight after the queue check. Enqueuing is a
    // durable write plus an engine refresh, so the projected re-render lands on
    // a later tick — asserting immediately passes on an idle machine and fails
    // under the full suite, which is what it did once here.
    await waitFor(() =>
      expect(screen.getByTestId(`substituted-${logId}`).textContent).toContain(
        "Rack was taken",
      ),
    );
  });

  /**
   * A reason belongs to ONE swap, so a blank one clears rather than inherits.
   *
   * The opposite of the rule the pain note follows, deliberately: an absent field
   * leaves the column alone, which is right for a durable annotation and wrong
   * here. Without this, substituting with "rack was taken" and then substituting
   * again without a reason leaves that sentence displayed under a third exercise
   * it was never about.
   */
  it("clears a previous swap's reason when the next one gives none", async () => {
    await cache(snapshot());
    renderLogger();

    await openPicker();
    await userEvent.type(
      screen.getByTestId(`substitute-reason-${logId}`),
      "Rack was taken",
    );
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));
    await waitFor(() =>
      expect(screen.getByTestId(`substituted-${logId}`).textContent).toContain(
        "Rack was taken",
      ),
    );

    // A second swap, reason left blank.
    await openPicker();
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_B}`));
    await waitFor(() =>
      expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
        "Lat Pulldown",
      ),
    );

    expect(screen.getByTestId(`substituted-${logId}`).textContent).not.toContain(
      "Rack was taken",
    );

    const payloads = (await listAllOps(getOfflineDb(userId)))
      .filter((op) => op.kind === "substitute_exercise")
      .map((op) => op.payload);

    expect(payloads).toEqual([
      {
        exerciseId: CANDIDATE_A,
        reason: "Rack was taken",
        substitutedAt: expect.any(String),
      },
      { exerciseId: CANDIDATE_B, reason: "", substitutedAt: expect.any(String) },
    ]);
  });

  /**
   * §17: history is never silently modified.
   *
   * The log keeps its set rows while its exercise changes, and previous
   * performance is attributed by the log's exercise — so sets already recorded
   * start counting for whatever is chosen. The user's own act, so it is said
   * rather than prevented.
   */
  it("says how many recorded sets the swap will reattribute", async () => {
    await cache(snapshot({ completedSets: 3 }));
    renderLogger();
    await openPicker();

    expect(screen.getByTestId(`substitute-history-${logId}`).textContent).toContain(
      "3 sets already recorded",
    );
  });

  /**
   * A one-sided exercise: every set is a left and a right row sharing its
   * number, with the right side ticked on the first `rightDone` sets only.
   */
  function oneSided(
    payload: ReturnType<typeof snapshot>,
    rightDone: number,
  ): WorkoutSnapshotPayload {
    const log = payload.activeSession.exerciseLogs[0]!;
    const setLogs = log.setLogs.flatMap((row, index) => [
      { ...row, side: "left" as const },
      {
        ...row,
        id: newOperationId(),
        side: "right" as const,
        completed: index < rightDone,
        completedAt: index < rightDone ? row.completedAt : null,
      },
    ]);
    return {
      ...payload,
      activeSession: {
        ...payload.activeSession,
        exerciseLogs: [{ ...log, setLogs }],
      },
    };
  }

  it("counts a one-sided set once, when both of its sides are in", async () => {
    await cache(oneSided(snapshot({ completedSets: 3 }), 3));
    renderLogger();
    await openPicker();

    expect(screen.getByTestId(`substitute-history-${logId}`).textContent).toBe(
      "3 sets already recorded here will count for whatever you pick.",
    );
  });

  it("says so in plain words when only one side of a set is in", async () => {
    await cache(oneSided(snapshot({ completedSets: 1 }), 0));
    renderLogger();
    await openPicker();

    expect(screen.getByTestId(`substitute-history-${logId}`).textContent).toBe(
      "One side of a set already recorded here will count for whatever you pick.",
    );
  });

  it("names whole sets and a set with one side in apart", async () => {
    await cache(oneSided(snapshot({ completedSets: 3 }), 2));
    renderLogger();
    await openPicker();

    expect(screen.getByTestId(`substitute-history-${logId}`).textContent).toBe(
      "2 sets and one side of another already recorded here will count for whatever you pick.",
    );
  });

  it("says nothing about history when no set has been recorded", async () => {
    await cache(snapshot());
    renderLogger();
    await openPicker();

    expect(screen.queryByTestId(`substitute-history-${logId}`)).toBeNull();
  });

  /**
   * A snapshot cached before the shortlist existed, which reads back as `[]`.
   *
   * Said plainly rather than drawn as an empty list: offline, "none stored" is a
   * real answer and not a failure.
   */
  it("says so when this device has no substitutes stored", async () => {
    await cache(snapshot({ candidates: false }));
    renderLogger();
    await openPicker();

    expect(screen.getByTestId(`substitute-none-${logId}`)).toBeDefined();
    expect(screen.queryByTestId(`substitute-with-${CANDIDATE_A}`)).toBeNull();
  });

  /** The swap is durable, so it survives the screen being thrown away. */
  it("still shows the substitution after the screen is rebuilt", async () => {
    await cache(snapshot());
    renderLogger();
    await openPicker();

    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));
    await waitFor(() => {
      expect(screen.getByTestId(`substituted-${logId}`)).toBeDefined();
    });

    cleanup();
    resetSyncEngine();
    renderLogger();

    expect(await screen.findByTestId(`substituted-${logId}`)).toBeDefined();
    expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
      "Band Pull-up",
    );
  });

  /**
   * The rack frees up, which is the day-one scenario the first version could not
   * serve.
   *
   * Keyed on the log's own exercise, the picker went empty after one swap and the
   * original was never in its own shortlist, so the swap was one-way. Keyed on
   * the plan slot, both the shortlist and a way back survive.
   */
  it("can swap again, and swap back, with no network in between", async () => {
    await cache(snapshot());
    renderLogger();
    await openPicker();

    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
        "Band Pull-up",
      );
    });

    // A second swap, still offline and still with nothing drained.
    await openPicker();
    expect(screen.getByTestId(`substitute-with-${CANDIDATE_B}`)).toBeDefined();
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_B}`));
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
        "Lat Pulldown",
      );
    });

    // And back to what the plan asked for.
    await openPicker();
    await userEvent.click(screen.getByTestId(`substitute-revert-${logId}`));
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
        "Assisted Pull-up",
      );
    });

    const kinds = (await listAllOps(getOfflineDb(userId)))
      .filter((op) => op.kind === "substitute_exercise")
      .map((op) => (op.payload as { exerciseId: string }).exerciseId);

    expect(kinds).toEqual([CANDIDATE_A, CANDIDATE_B, PLANNED_EXERCISE]);
  });

  /**
   * A pain flag outlives a substitution, so the card must stop calling it this
   * exercise's.
   *
   * Neither the projection nor the server clears `pain_flag` on a swap, and that
   * is deliberate: substituting is often the remedy FOR the pain, so staying
   * conservative in the slot is the safe reading. But pain felt doing back squats
   * is not an observation about the leg press that replaced it, and a card saying
   * otherwise would be reporting something nobody performed.
   */
  it("stops calling the pain flag this exercise's once something else is in the slot", async () => {
    await cache(snapshot({ painFlag: true }));
    renderLogger();

    expect((await screen.findByTestId(`pain-flagged-${logId}`)).textContent).toContain(
      "This exercise will not be progressed",
    );

    await openPicker();
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));
    await waitFor(() =>
      expect(screen.getByTestId(`exercise-name-${logId}`).textContent).toContain(
        "Band Pull-up",
      ),
    );

    const marker = screen.getByTestId(`pain-flagged-${logId}`).textContent ?? "";

    // Still flagged, and no longer claimed of the exercise now being performed.
    expect(marker).toContain("earlier in this slot");
    expect(marker).not.toContain("this exercise will not be progressed");
  });

  it("closes without enqueuing anything when cancelled", async () => {
    await cache(snapshot());
    renderLogger();
    await openPicker();

    await userEvent.click(screen.getByTestId(`substitute-cancel-${logId}`));

    await waitFor(() =>
      expect(screen.queryByTestId(`substitute-picker-${logId}`)).toBeNull(),
    );
    expect(await listAllOps(getOfflineDb(userId))).toHaveLength(0);
  });
});
