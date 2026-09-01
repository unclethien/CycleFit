import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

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

function snapshot(options: { candidates?: boolean } = {}) {
  setId = newOperationId();
  const withCandidates = options.candidates ?? true;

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
          painFlag: false,
          notes: null,
          setLogs: [
            {
              id: setId,
              exerciseLogId: logId,
              setNumber: 1,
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
            },
          ],
        },
      ],
    },
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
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
      },
      {
        id: CANDIDATE_A,
        name: "Band Pull-up",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: withCandidates ? [PLANNED_EXERCISE] : [],
      },
      {
        id: CANDIDATE_B,
        name: "Lat Pulldown",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: withCandidates ? [PLANNED_EXERCISE] : [],
      },
      {
        id: OTHER_CANDIDATE,
        name: "Front Squat",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [OTHER_ANCHOR],
      },
    ],
    preferences: {
      unitSystem: "imperial" as const,
      effortScale: "rir" as const,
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
      <WorkoutScreen />
    </QueryClientProvider>,
  );
}

async function openPicker(): Promise<void> {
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

    await waitFor(() => {
      expect(screen.getByTestId(`exercise-${logId}`).textContent).toContain(
        "Band Pull-up",
      );
    });
    expect(screen.getByTestId(`exercise-${logId}`).textContent).not.toContain(
      "Assisted Pull-up",
    );
    expect(screen.getByTestId(`substituted-${logId}`)).toBeDefined();

    const ops = await listAllOps(getOfflineDb(userId));
    const swap = ops.find((op) => op.kind === "substitute_exercise");

    expect(swap?.entityId).toBe(logId);
    expect(swap?.payload).toEqual({ exerciseId: CANDIDATE_A });
    expect(swap?.queueGroup).toBe(`session:${sessionId}`);
  });

  /**
   * The invariant that makes substituting safe mid-exercise.
   *
   * The row's controls come from the exercise's modality and laterality, and the
   * assist target comes from the plan row. Both survive, so the set the user is
   * part-way through does not change shape underneath them.
   */
  it("leaves the set row's controls exactly as they were", async () => {
    await cache(snapshot());
    renderLogger();

    const before = (await screen.findByTestId(`set-row-${setId}`)).innerHTML;

    await openPicker();
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-${logId}`).textContent).toContain(
        "Band Pull-up",
      );
    });

    expect(screen.getByTestId(`set-row-${setId}`).innerHTML).toBe(before);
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
   * An empty reason is omitted, not sent as "".
   *
   * The server writes `substitution_reason` only when the field is present, so a
   * blank string would erase a reason already on the row rather than leave it.
   */
  it("omits the reason rather than sending an empty one", async () => {
    await cache(snapshot());
    renderLogger();
    await openPicker();

    // Typed and then cleared, which is the case a trimmed-to-empty string comes
    // from — not merely an untouched field.
    await userEvent.type(screen.getByTestId(`substitute-reason-${logId}`), "  ");
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_A}`));

    await waitFor(async () => {
      const ops = await listAllOps(getOfflineDb(userId));
      expect(ops.find((op) => op.kind === "substitute_exercise")).toBeDefined();
    });

    const ops = await listAllOps(getOfflineDb(userId));
    expect(
      ops.find((op) => op.kind === "substitute_exercise")?.payload,
    ).not.toHaveProperty("reason");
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
    expect(screen.getByTestId(`exercise-${logId}`).textContent).toContain(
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
      expect(screen.getByTestId(`exercise-${logId}`).textContent).toContain(
        "Band Pull-up",
      );
    });

    // A second swap, still offline and still with nothing drained.
    await openPicker();
    expect(screen.getByTestId(`substitute-with-${CANDIDATE_B}`)).toBeDefined();
    await userEvent.click(screen.getByTestId(`substitute-with-${CANDIDATE_B}`));
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-${logId}`).textContent).toContain(
        "Lat Pulldown",
      );
    });

    // And back to what the plan asked for.
    await openPicker();
    await userEvent.click(screen.getByTestId(`substitute-revert-${logId}`));
    await waitFor(() => {
      expect(screen.getByTestId(`exercise-${logId}`).textContent).toContain(
        "Assisted Pull-up",
      );
    });

    const kinds = (await listAllOps(getOfflineDb(userId)))
      .filter((op) => op.kind === "substitute_exercise")
      .map((op) => (op.payload as { exerciseId: string }).exerciseId);

    expect(kinds).toEqual([CANDIDATE_A, CANDIDATE_B, PLANNED_EXERCISE]);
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
