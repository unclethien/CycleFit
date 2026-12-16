import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MANUAL_SET_SEQUENCE_REASON } from "@/domain/workouts/planned-set-prescription";
import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The engine's prescription on the card: the row seeds from it ahead of last
 * time, the chip names the verdict, and the why opens in full. Rendered from a
 * cached snapshot with the network gone, which is the cold start the snapshot
 * exists for.
 */

const PLANNED_ID = newOperationId();
const EXERCISE_ID = newOperationId();

let userId: string;
let sessionId: string;
let logId: string;
let setId: string;

type Prescription = NonNullable<
  NonNullable<
    WorkoutSnapshotPayload["todayPlan"]
  >["plannedExercises"][number]["prescription"]
>;

const UP: Prescription = {
  policy: "double",
  kind: "up",
  unit: "kg",
  weight: 65,
  reps: 8,
  sets: null,
  seconds: null,
  why: [
    "Top of the rep range in every set. {0} {1} more, back to {2} reps.",
    5,
    "kg",
    8,
  ],
};

function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

function snapshot(prescription: Prescription | null): WorkoutSnapshotPayload {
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
          exerciseId: EXERCISE_ID,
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
      cycleStartsOn: "2026-08-24",
      progress: { sessionsDone: 1, streakWeeks: 1 },
      date: "2026-09-01",
      dayOffset: 8,
      workoutDayId: newOperationId(),
      name: "Upper A",
      isRest: false,
      estimatedMinutes: 45,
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
          repMin: 8,
          repMax: 12,
          targetLoadKg: "50.00",
          targetRir: null,
          targetRpe: null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          targetAssistedLoadKg: null,
          restSeconds: 120,
          progressionStrategy: "double_progression",
          note: null,
          previousPerformance: {
            exerciseId: EXERCISE_ID,
            sessionId: newOperationId(),
            performedAt: "2026-08-29T15:00:00.000Z",
            sets: [
              {
                setNumber: 1,
                side: "both",
                isWarmup: false,
                loadKg: "60.00",
                addedLoadKg: null,
                assistedLoadKg: null,
                bodyweightKg: null,
                reps: 12,
                durationSeconds: null,
                distanceM: null,
                speedKmh: null,
                inclinePct: null,
                rir: null,
                rpe: null,
                effortScale: null,
                entryUnit: "kg",
              },
            ],
          },
          prescription,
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
      },
    ],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
  };
}

async function renderWith(prescription: Prescription | null): Promise<QueryClient> {
  return renderSnapshot(snapshot(prescription));
}

async function renderSnapshot(payload: WorkoutSnapshotPayload): Promise<QueryClient> {
  await writeSnapshot(getOfflineDb(userId), payload);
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
  return queryClient;
}

beforeEach(() => {
  userId = newOperationId();
  sessionId = newOperationId();
  logId = newOperationId();
  setId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  goOffline();
});

afterEach(() => {
  cleanup();
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("a prescribed exercise", () => {
  it("seeds the row from the prescription ahead of last time", async () => {
    await renderWith(UP);

    // Last time was 60 × 12; the engine said 65 × 8, and that is what shows.
    expect(
      ((await screen.findByTestId(`set-load-${setId}`)) as HTMLInputElement).value,
    ).toBe("65");
    expect((screen.getByTestId(`set-reps-${setId}`) as HTMLInputElement).value).toBe(
      "8",
    );
  });

  it("names the verdict and opens the why in full", async () => {
    await renderWith(UP);

    expect((await screen.findByTestId(`prescription-${logId}`)).textContent).toContain(
      "Up",
    );

    await userEvent.click(screen.getByTestId(`why-${logId}`));

    const sheet = await screen.findByTestId(`why-sheet-${logId}`);
    expect(sheet.textContent).toContain("8 reps · 65 kg");
    expect(sheet.textContent).toContain(
      "Top of the rep range in every set. 5 kg more, back to 8 reps.",
    );
  });

  it("reads as plain logging when progression is off", async () => {
    await renderWith({
      policy: "off",
      kind: "off",
      unit: "kg",
      weight: null,
      reps: null,
      sets: null,
      seconds: null,
      why: null,
    });

    // Last time's numbers, no chip, no why.
    expect(
      ((await screen.findByTestId(`set-load-${setId}`)) as HTMLInputElement).value,
    ).toBe("60");
    expect(screen.queryByTestId(`prescription-${logId}`)).toBeNull();
    expect(screen.queryByTestId(`why-${logId}`)).toBeNull();
  });

  it("reads as plain logging from a snapshot cached before prescriptions existed", async () => {
    await renderWith(null);

    expect(
      ((await screen.findByTestId(`set-load-${setId}`)) as HTMLInputElement).value,
    ).toBe("60");
    expect(screen.queryByTestId(`prescription-${logId}`)).toBeNull();
  });

  it("re-seeds a row when a refreshed snapshot changes the prescription", async () => {
    // The screen waits for the first live copy, but a refresh after mount — the
    // queue draining, say — replaces the snapshot under rows already on screen.
    let live: Prescription | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (!String(input).includes("/api/workouts/snapshot")) {
          throw new TypeError("Failed to fetch");
        }
        return { ok: true, status: 200, json: async () => snapshot(live) };
      }),
    );
    const queryClient = await renderWith(null);

    expect(
      ((await screen.findByTestId(`set-load-${setId}`)) as HTMLInputElement).value,
    ).toBe("60");

    live = UP;
    await queryClient.invalidateQueries();
    await waitFor(() =>
      expect((screen.getByTestId(`set-load-${setId}`) as HTMLInputElement).value).toBe(
        "65",
      ),
    );
  });

  it("renders deload with warn tone", async () => {
    // Deload signals caution; the CSS class records the tone.
    const DELOAD: Prescription = { ...UP, kind: "deload" };
    await renderWith(DELOAD);
    const deloadChip = (await screen.findByTestId(
      `prescription-${logId}`,
    )) as HTMLElement;
    expect(deloadChip.className).toContain("warn");
  });

  it("calls a step down for two Hard workouts a step down, not a deload", async () => {
    const DROP: Prescription = {
      ...UP,
      kind: "deload",
      why: ["Hard two workouts running. Down {0} {1}.", 2.5, "kg"],
    };
    await renderWith(DROP);
    const chip = (await screen.findByTestId(`prescription-${logId}`)) as HTMLElement;
    expect(chip.textContent).toBe("↓ Down a step");
    // Still a caution in the same tone: the weight does come down.
    expect(chip.className).toContain("warn");
  });

  it("renders hold with plain tone, no warn", async () => {
    // Hold is neutral and carries no warn tone.
    const HOLD: Prescription = { ...UP, kind: "hold" };
    await renderWith(HOLD);
    const holdChip = (await screen.findByTestId(
      `prescription-${logId}`,
    )) as HTMLElement;
    expect(holdChip.className).not.toContain("warn");
  });

  it("converts a prescription in lb to the user's metric display unit", async () => {
    // A prescription was made in the snapshot's unit. User profile is metric
    // (unitSystem: "metric"), but prescription is in lb. The row shows kg.
    const LB_PRESCRIPTION: Prescription = {
      policy: "double",
      kind: "up",
      unit: "lb",
      weight: 135,
      reps: 8,
      sets: null,
      seconds: null,
      why: ["Top of the rep range. {0} lb more", 5],
    };

    await renderWith(LB_PRESCRIPTION);

    // 135 lb ≈ 61.23 kg; the input must show the converted value.
    const loadInput = (await screen.findByTestId(
      `set-load-${setId}`,
    )) as HTMLInputElement;
    // The decimal format depends on the row's own formatter; check it rounds to ~61.
    expect(parseFloat(loadInput.value)).toBeCloseTo(61.23, 1);
  });
});

describe("a started exercise's header", () => {
  /** The session as starting it builds one, with the targets captured into each log. */
  async function started(
    base: WorkoutSnapshotPayload = snapshot(UP),
  ): Promise<{ payload: WorkoutSnapshotPayload; id: string }> {
    const { materializeSession, sessionSnapshotFrom } =
      await import("@/lib/workouts/materialize-session");
    const active = sessionSnapshotFrom(
      materializeSession(base.todayPlan!, {
        now: new Date("2026-09-01T15:00:00Z"),
        timezone: "America/Chicago",
        exerciseNames: base.exerciseNames,
      }),
    );
    return {
      payload: { ...base, activeSession: active },
      id: active.exerciseLogs[0]!.id,
    };
  }

  it("states the captured target and no count of its own", async () => {
    const { payload, id } = await started();
    await renderSnapshot(payload);

    expect((await screen.findByTestId(`exercise-target-${id}`)).textContent).toBe(
      "3 × 8 · 65 kg",
    );
  });

  it("gives the engine's reason once, on the line that opens it", async () => {
    const { payload, id } = await started();
    await renderSnapshot(payload);

    const reason = "Top of the rep range in every set. 5 kg more, back to 8 reps.";
    expect((await screen.findByTestId(`why-${id}`)).textContent).toContain(reason);
    expect(
      screen.getByTestId(`exercise-${id}`).textContent?.split(reason),
    ).toHaveLength(2);
  });

  it("gives a workout started with the em-dash wording its reason once, in the current words", async () => {
    // What a workout started before the wording changed froze: the old template
    // in its prescription and the old finished sentence beside it.
    const oldWhy = [
      "Top of the rep range in every set — {0} {1} more, back to {2} reps.",
      5,
      "kg",
      8,
    ] as const;
    const { payload, id } = await started(snapshot({ ...UP, why: [...oldWhy] }));
    const log = payload.activeSession!.exerciseLogs[0]!;
    log.targetSnapshot = {
      ...log.targetSnapshot!,
      reason: "Top of the rep range in every set — 5 kg more, back to 8 reps.",
    };
    await renderSnapshot(payload);

    const reason = "Top of the rep range in every set. 5 kg more, back to 8 reps.";
    expect((await screen.findByTestId(`why-${id}`)).textContent).toContain(reason);
    const text = screen.getByTestId(`exercise-${id}`).textContent ?? "";
    expect(text.split(reason)).toHaveLength(2);
    expect(text).not.toContain("—");

    // Opened in full, the sheet reads the reason once too: the frozen old
    // sentence is the same reason, not a second one of the workout's own.
    await userEvent.click(screen.getByTestId(`why-${id}`));
    const sheet = await screen.findByTestId(`why-sheet-${id}`);
    expect(sheet.textContent?.split(reason)).toHaveLength(2);
    expect(sheet.textContent).not.toContain("—");
  });

  it("gives sets with targets of their own their reason once, in a lifter's words", async () => {
    // A workout started before the wording changed: the old sentence is both
    // the engine's reason and the one frozen beside the target.
    const old =
      "Individual warm-up or varying set targets use manual progression so one repeated target cannot replace the sequence.";
    const { payload, id } = await started(
      snapshot({
        policy: "off",
        kind: "off",
        unit: "kg",
        weight: null,
        reps: null,
        sets: null,
        seconds: null,
        why: [old],
      }),
    );
    const log = payload.activeSession!.exerciseLogs[0]!;
    log.targetSnapshot = { ...log.targetSnapshot!, reason: old };
    await renderSnapshot(payload);

    await userEvent.click(await screen.findByTestId(`why-${id}`));
    const sheet = await screen.findByTestId(`why-sheet-${id}`);
    expect(sheet.textContent?.split(MANUAL_SET_SEQUENCE_REASON)).toHaveLength(2);
    expect(sheet.textContent).not.toMatch(/manual progression/i);
  });

  it("reads a reason frozen in old words once, beside the engine's reason in new ones", async () => {
    const { payload, id } = await started();
    const log = payload.activeSession!.exerciseLogs[0]!;
    log.targetSnapshot = {
      ...log.targetSnapshot!,
      reason: "Top of the rep range in every set — 5 kg more, back to 8 reps.",
    };
    await renderSnapshot(payload);

    await userEvent.click(await screen.findByTestId(`why-${id}`));
    const sheet = await screen.findByTestId(`why-sheet-${id}`);
    expect(
      sheet.textContent?.split(
        "Top of the rep range in every set. 5 kg more, back to 8 reps.",
      ),
    ).toHaveLength(2);
    expect(sheet.textContent).not.toContain("every set — 5 kg");
  });

  it("reads a reason frozen in old words in new ones when the engine gave no verdict", async () => {
    const { payload, id } = await started(snapshot(null));
    const log = payload.activeSession!.exerciseLogs[0]!;
    log.targetSnapshot = {
      ...log.targetSnapshot!,
      reason: "Stalled 3 sessions — deload to 55 kg.",
    };
    await renderSnapshot(payload);

    await userEvent.click(await screen.findByTestId(`why-${id}`));
    const sheet = await screen.findByTestId(`why-sheet-${id}`);
    expect(sheet.textContent).toContain("Stalled 3 workouts. Deload to 55 kg.");
    expect(sheet.textContent).not.toMatch(/sessions/i);
  });

  it("does not repeat the target in a notice under the header", async () => {
    const { payload, id } = await started();
    await renderSnapshot(payload);

    await screen.findByTestId(`exercise-target-${id}`);
    expect(screen.queryByTestId(`captured-target-${id}`)).toBeNull();
    expect(screen.getByTestId(`exercise-${id}`).textContent).not.toMatch(
      /Captured target|Inherited target|Original target unknown/,
    );
  });

  it("opens the full reason from the why line", async () => {
    const { payload, id } = await started();
    await renderSnapshot(payload);

    await userEvent.click(await screen.findByTestId(`why-${id}`));

    expect((await screen.findByTestId(`why-sheet-${id}`)).textContent).toContain(
      "Top of the rep range in every set",
    );
  });

  it("labels the why line briefly when the engine gave no verdict, and keeps the reason in the sheet", async () => {
    const reason =
      "Held at the coach's number after a missed week, so the first sets are a re-entry, not a test.";
    const { payload, id } = await started(snapshot(null));
    const log = payload.activeSession!.exerciseLogs[0]!;
    log.targetSnapshot = { ...log.targetSnapshot!, reason };
    await renderSnapshot(payload);

    const why = await screen.findByTestId(`why-${id}`);
    expect(why.textContent).toBe("Why this target");
    expect(screen.getByTestId(`exercise-${id}`).textContent).not.toContain(reason);

    await userEvent.click(why);

    expect((await screen.findByTestId(`why-sheet-${id}`)).textContent).toContain(
      reason,
    );
  });

  it("says a tempo every set shares with the target, in one line", async () => {
    const base = snapshot(UP);
    base.todayPlan!.plannedExercises[0]!.plannedSets = {
      version: 1,
      items: [1, 2, 3].map((setNumber) => ({
        setNumber,
        role: "working" as const,
        reps: 8,
        durationSeconds: null,
        tempo: "3010",
      })),
    };
    const { payload, id } = await started(base);
    await renderSnapshot(payload);

    const head = await screen.findByTestId(`exercise-target-${id}`);
    expect(head.textContent).toBe("3 × 8 · 65 kg · Tempo 3010");
    expect(head.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
      "3 sets of 8 at 65 kilograms at tempo 3 0 1 0",
    );
  });

  it("keeps the working sets' tempo on the head when a warm-up has none", async () => {
    const base = snapshot(UP);
    base.todayPlan!.plannedExercises[0]!.plannedSets = {
      version: 1,
      items: [
        {
          setNumber: 1,
          role: "warmup" as const,
          reps: 8,
          durationSeconds: null,
          tempo: null,
        },
        ...[2, 3, 4].map((setNumber) => ({
          setNumber,
          role: "working" as const,
          reps: 8,
          durationSeconds: null,
          tempo: "3010",
        })),
      ],
    };
    const { payload, id } = await started(base);
    await renderSnapshot(payload);

    const head = await screen.findByTestId(`exercise-target-${id}`);
    expect(head.textContent).toContain("Tempo 3010");
  });

  it("puts no effort on the head or in a column when the plan targets one", async () => {
    const base = snapshot(UP);
    base.todayPlan!.plannedExercises[0]!.targetRir = 2;
    const { payload, id } = await started(base);
    await renderSnapshot(payload);

    const target = (await screen.findByTestId(`exercise-target-${id}`)).textContent;
    expect(target).toBe("3 × 8 · 65 kg");
    const card = screen.getByTestId(`exercise-${id}`);
    expect(
      card.querySelector(`[data-testid="set-cols-${id}"]`)?.textContent,
    ).not.toContain("RIR");
    expect(card.querySelector('[data-testid^="set-effort-"]')).toBeNull();
  });

  it("says nothing about an unknown original target when none was captured", async () => {
    await renderWith(UP);

    await screen.findByTestId(`exercise-${logId}`);
    expect(document.body.textContent).not.toContain("Original target unknown");
  });
});

describe("the effort cell", () => {
  it("is never on the row, even when the plan targets an effort", async () => {
    const base = snapshot(UP);
    base.todayPlan!.plannedExercises[0]!.targetRir = 2;
    await renderSnapshot(base);

    await screen.findByTestId(`set-load-${setId}`);
    expect(screen.queryByTestId(`set-effort-${setId}`)).toBeNull();
  });

  it("gives an exercise that already holds a recorded rating its word, not a cell", async () => {
    const payload = snapshot(UP);
    const set = payload.activeSession!.exerciseLogs[0]!.setLogs[0]!;
    set.completed = true;
    set.loadKg = "65.00";
    set.reps = 8;
    set.rir = 2;
    set.effortScale = "rir";
    set.entryUnit = "kg";
    await renderSnapshot(payload);

    await screen.findByTestId(`set-load-${setId}`);
    expect(screen.queryByTestId(`set-effort-${setId}`)).toBeNull();
    // Nothing was ticked in this session, so no row holds the newest tick: the
    // rating shows as its word, which opens the taps again.
    expect((await screen.findByTestId(`feel-word-${setId}`)).textContent).toBe("Right");
    expect(screen.queryByTestId(`feel-${setId}`)).toBeNull();
  });
});
