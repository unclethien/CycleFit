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
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * A superset as the logger draws it (PRODUCT_SPEC §13).
 *
 * The rest between partners was already correct before this — `rest-timer.ts`
 * owes zero until the last exercise of a group — so what is tested here is the
 * half that was missing: that the workout LOOKS like the one thing the user
 * walks through, and that the nudge to the next partner arrives when the set is
 * done rather than standing there permanently.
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

const GROUP_ID = "01936b3c-0000-7000-8000-00000000b001";

let userId: string;
let sessionId: string;
let logIds: string[];
let setIds: string[];
/** Every set of every exercise, in order. */
let roundSetIds: string[][];

function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

type Row = {
  name: string;
  /** Null leaves the exercise ungrouped. */
  groupPosition: number | null;
};

function snapshot(options: {
  rows: Row[];
  kind?: "superset" | "circuit" | "normal";
  label?: string | null;
  rounds?: number | null;
  /** Sets per exercise; one by default. */
  setCount?: number;
  /** Sets for each exercise in turn, where they differ. */
  setCounts?: number[];
  /** Every partner's modality; strength by default. */
  modality?: "strength" | "timed";
}): WorkoutSnapshotPayload {
  const { rows } = options;
  const exerciseIds = rows.map(() => newOperationId());
  const plannedIds = rows.map(() => newOperationId());

  logIds = rows.map(() => newOperationId());
  const setCount = options.setCount ?? 1;
  const setsOf = (index: number) => options.setCounts?.[index] ?? setCount;
  const modality = options.modality ?? "strength";
  roundSetIds = rows.map((_, index) =>
    Array.from({ length: setsOf(index) }, () => newOperationId()),
  );
  setIds = roundSetIds.map((ids) => ids[0]!);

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
      exerciseLogs: rows.map((_, index) => ({
        id: logIds[index]!,
        plannedExerciseId: plannedIds[index]!,
        exerciseId: exerciseIds[index]!,
        position: index,
        substituted: false,
        substitutionReason: null,
        painFlag: false,
        notes: null,
        setLogs: roundSetIds[index]!.map((id, at) => ({
          id,
          exerciseLogId: logIds[index]!,
          setNumber: at + 1,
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
      })),
    },
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: newOperationId(),
      name: "Upper",
      isRest: false,
      estimatedMinutes: 45,
      notes: null,
      groups: [
        {
          id: GROUP_ID,
          kind: options.kind ?? "superset",
          label: options.label ?? null,
          rounds: options.rounds ?? null,
          restSecondsAfter: 120,
          position: 0,
        },
      ],
      plannedExercises: rows.map((row, index) => ({
        id: plannedIds[index]!,
        exerciseId: exerciseIds[index]!,
        position: index,
        groupId: row.groupPosition === null ? null : GROUP_ID,
        groupPosition: row.groupPosition,
        sets: setsOf(index),
        repMin: modality === "timed" ? null : 8,
        repMax: null,
        targetLoadKg: null,
        targetRir: null,
        targetRpe: null,
        targetDurationSeconds: modality === "timed" ? 30 : null,
        targetDistanceM: null,
        targetAssistedLoadKg: null,
        restSeconds: 120,
        progressionStrategy: "manual",
        note: null,
        previousPerformance: null,
        prescription: null,
      })),
    },
    exerciseNames: rows.map((row, index) => ({
      id: exerciseIds[index]!,
      name: row.name,
      modality,
      laterality: "bilateral",
      substitutionFor: [],
      mediaGifPath: null,
      mediaImagePath: null,
    })),
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: false,
    },
  };
}

const PAIR: Row[] = [
  { name: "Bench press", groupPosition: 0 },
  { name: "Dumbbell row", groupPosition: 1 },
];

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

describe("a superset on the logger", () => {
  it("draws its partners inside one group", async () => {
    await cache(snapshot({ rows: PAIR }));
    renderLogger();

    const block = await screen.findByTestId(`group-${GROUP_ID}`);

    expect(block.querySelector(`[data-testid="exercise-${logIds[0]}"]`)).toBeTruthy();
    expect(block.querySelector(`[data-testid="exercise-${logIds[1]}"]`)).toBeTruthy();
  });

  it("labels the partners A1 and A2", async () => {
    await cache(snapshot({ rows: PAIR }));
    renderLogger();

    expect((await screen.findByTestId(`partner-${logIds[0]}`)).textContent).toBe("A1");
    expect(screen.getByTestId(`partner-${logIds[1]}`).textContent).toBe("A2");
  });

  it("letters the partners of a group named with a word rather than gluing a number to its name", async () => {
    await cache(snapshot({ rows: PAIR, label: "Finisher" }));
    renderLogger();

    expect((await screen.findByTestId(`partner-${logIds[0]}`)).textContent).toBe("A");
    expect(screen.getByTestId(`partner-${logIds[1]}`).textContent).toBe("B");
    expect(screen.getByTestId(`group-label-${GROUP_ID}`).textContent).toBe("Finisher");
  });

  it("names each partner in full for a screen reader", async () => {
    await cache(snapshot({ rows: PAIR, label: "Finisher" }));
    renderLogger();

    const heading = await screen.findByTestId(`exercise-name-${logIds[0]}`);
    expect(heading.textContent).toContain("Superset Finisher, exercise 1 of 2: ");
    expect(screen.getByTestId(`partner-${logIds[0]}`).getAttribute("aria-hidden")).toBe(
      "true",
    );
  });

  /**
   * The symptom the label fallback exists to prevent.
   *
   * A label typed and then cleared reaches the snapshot as `""`, not null, so a
   * null-only fallback rendered every partner as a bare "1" and "2".
   */
  it("still letters the partners when the label was cleared to empty", async () => {
    await cache(snapshot({ rows: PAIR, label: "" }));
    renderLogger();

    expect((await screen.findByTestId(`partner-${logIds[0]}`)).textContent).toBe("A1");
    expect(screen.getByTestId(`partner-${logIds[1]}`).textContent).toBe("A2");
  });

  it("says how many rounds the group is", async () => {
    await cache(snapshot({ rows: PAIR, rounds: 3 }));
    renderLogger();

    const block = await screen.findByTestId(`group-${GROUP_ID}`);
    expect(block.textContent).toContain("3 rounds");
    expect(block.textContent).toContain("Superset");
  });

  it("calls a circuit a circuit", async () => {
    await cache(snapshot({ rows: PAIR, kind: "circuit" }));
    renderLogger();

    const block = await screen.findByTestId(`group-${GROUP_ID}`);
    expect(block.textContent).toContain("Circuit");
  });

  /**
   * The flat list every ungrouped workout has always had.
   *
   * The regression this guards is the one worth having: grouping must not put a
   * header round exercises nobody grouped.
   */
  it("leaves ungrouped exercises flat", async () => {
    await cache(
      snapshot({
        rows: [
          { name: "Back squat", groupPosition: null },
          { name: "Leg curl", groupPosition: null },
        ],
      }),
    );
    renderLogger();

    await screen.findByTestId(`exercise-${logIds[0]}`);

    expect(screen.queryByTestId(`group-${GROUP_ID}`)).toBeNull();
    expect(screen.queryByTestId(`partner-${logIds[0]}`)).toBeNull();

    // Two ungrouped exercises are two units, so the second is a page away in
    // the focused view. Walked to explicitly rather than assumed on screen.
    await userEvent.click(screen.getByTestId("focus-next"));

    expect(screen.getByTestId(`exercise-${logIds[1]}`).hidden).toBe(false);
    expect(screen.queryByTestId(`partner-${logIds[1]}`)).toBeNull();
  });

  it("does not group a normal group", async () => {
    await cache(snapshot({ rows: PAIR, kind: "normal" }));
    renderLogger();

    await screen.findByTestId(`exercise-${logIds[0]}`);
    expect(screen.queryByTestId(`group-${GROUP_ID}`)).toBeNull();
  });
});

/**
 * The steppers follow the turn. Sets alternate inside a superset, so the
 * partner owed the next set is the one that opens, not the first exercise with
 * anything left.
 */
describe("the open set in a superset", () => {
  const open = (setId: string | undefined): string | null =>
    screen.getByTestId(`set-row-${setId}`).getAttribute("data-open");

  it("opens the first partner's first set, and only that one", async () => {
    await cache(snapshot({ rows: PAIR, setCount: 2 }));
    renderLogger();

    await screen.findByTestId(`exercise-${logIds[0]}`);
    expect(open(roundSetIds[0]![0])).toBe("true");
    expect(open(roundSetIds[1]![0])).toBe("false");
  });

  it("hands the steppers to the partner owed the same round", async () => {
    await cache(snapshot({ rows: PAIR, setCount: 2 }));
    renderLogger();

    await userEvent.click(
      await screen.findByTestId(`complete-set-${roundSetIds[0]![0]}`),
    );

    await waitFor(() => expect(open(roundSetIds[1]![0])).toBe("true"));
    expect(open(roundSetIds[0]![1])).toBe("false");
  });

  it("comes back to the first partner's next set when the round is level", async () => {
    await cache(snapshot({ rows: PAIR, setCount: 2 }));
    renderLogger();

    await userEvent.click(
      await screen.findByTestId(`complete-set-${roundSetIds[0]![0]}`),
    );
    await waitFor(() => expect(open(roundSetIds[1]![0])).toBe("true"));
    await userEvent.click(screen.getByTestId(`complete-set-${roundSetIds[1]![0]}`));

    await waitFor(() => expect(open(roundSetIds[0]![1])).toBe("true"));
    expect(open(roundSetIds[1]![1])).toBe("false");
  });
});

/**
 * The cue, which is the whole point of showing a superset as a superset.
 *
 * It is deliberately NOT on the timer (a D3 decision) — the timer is counting a
 * rest that between partners is zero anyway, and an instruction belongs on the
 * card the user is looking at.
 */
describe("the nudge to the next partner", () => {
  it("says nothing until a set has been completed", async () => {
    await cache(snapshot({ rows: PAIR }));
    renderLogger();

    await screen.findByTestId(`exercise-${logIds[0]}`);
    expect(screen.queryByTestId(`cue-${logIds[0]}`)).toBeNull();
  });

  it("names the next partner on a button once the first one's set is done", async () => {
    await cache(snapshot({ rows: PAIR }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    const cue = await screen.findByTestId(`cue-${logIds[0]}`);
    expect(cue.tagName).toBe("BUTTON");
    expect(cue.textContent).toBe("Next: Dumbbell row");
  });

  it("takes focus to the partner's open set when the cue is tapped, and only then", async () => {
    await cache(snapshot({ rows: PAIR }));
    renderLogger();
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId(`cue-${logIds[0]}`);
    // The tick itself never moves the page.
    expect(scrollTo).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId(`cue-${logIds[0]}`));

    const row = screen.getByTestId(`set-row-${setIds[1]}`);
    expect(row.contains(document.activeElement)).toBe(true);
    scrollTo.mockRestore();
  });

  /**
   * Nothing follows the last partner, so nothing is suggested.
   *
   * This is the assertion that stops the cue becoming a permanent label: it
   * appears on the card whose set was just completed AND only while a partner
   * remains.
   */
  it("says nothing after the last partner of the group's final round", async () => {
    await cache(snapshot({ rows: PAIR }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId(`cue-${logIds[0]}`);
    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));

    await waitFor(() =>
      expect(
        screen.getByTestId(`set-row-${setIds[1]}`).getAttribute("data-completed"),
      ).toBe("true"),
    );
    expect(screen.queryByTestId(`cue-${logIds[1]}`)).toBeNull();
  });

  it("points back to the first partner's next set after the last partner of a round", async () => {
    await cache(snapshot({ rows: PAIR, setCount: 2 }));
    renderLogger();

    await userEvent.click(
      await screen.findByTestId(`complete-set-${roundSetIds[0]![0]}`),
    );
    await screen.findByTestId(`cue-${logIds[0]}`);
    await userEvent.click(screen.getByTestId(`complete-set-${roundSetIds[1]![0]}`));

    const cue = await screen.findByTestId(`cue-${logIds[1]}`);
    expect(cue.textContent).toBe("Next: Bench press");

    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    await userEvent.click(cue);
    expect(
      screen
        .getByTestId(`set-row-${roundSetIds[0]![1]}`)
        .contains(document.activeElement),
    ).toBe(true);
    scrollTo.mockRestore();
  });

  it("moves to the partner whose set was completed most recently", async () => {
    await cache(snapshot({ rows: PAIR }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await screen.findByTestId(`cue-${logIds[0]}`);

    await userEvent.click(screen.getByTestId(`complete-set-${setIds[1]}`));

    await waitFor(() => expect(screen.queryByTestId(`cue-${logIds[0]}`)).toBeNull());
  });

  it("suggests nothing for an exercise that is not in a group", async () => {
    await cache(
      snapshot({
        rows: [
          { name: "Back squat", groupPosition: null },
          { name: "Leg curl", groupPosition: null },
        ],
      }),
    );
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    expect(screen.queryByTestId(`cue-${logIds[0]}`)).toBeNull();
  });
});

/** Whether anything above the element hides it. */
function onScreen(element: HTMLElement): boolean {
  for (
    let node: HTMLElement | null = element;
    node !== null;
    node = node.parentElement
  ) {
    if (node.hidden) return false;
  }
  return true;
}

describe("the nudge and the way on when a partner folds", () => {
  it("keeps the cue in sight and hands it focus when a partner folds on the final round", async () => {
    await cache(snapshot({ rows: PAIR, setCount: 2 }));
    renderLogger();

    await userEvent.click(
      await screen.findByTestId(`complete-set-${roundSetIds[0]![0]}`),
    );
    await userEvent.click(screen.getByTestId(`complete-set-${roundSetIds[1]![0]}`));
    await userEvent.click(screen.getByTestId(`complete-set-${roundSetIds[0]![1]}`));
    await userEvent.click(
      await screen.findByTestId(`feel-${roundSetIds[0]![1]}-right`),
    );

    const card = screen.getByTestId(`exercise-${logIds[0]}`);
    await waitFor(() => expect(card.getAttribute("data-folded")).toBe("true"));
    const cue = screen.getByTestId(`cue-${logIds[0]}`);
    expect(cue.textContent).toBe("Next: Dumbbell row");
    expect(onScreen(cue)).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(cue));
  });

  it("keeps the cue in sight when a timed partner folds on its tick", async () => {
    await cache(snapshot({ rows: PAIR, modality: "timed" }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));

    const card = screen.getByTestId(`exercise-${logIds[0]}`);
    await waitFor(() => expect(card.getAttribute("data-folded")).toBe("true"));
    const cue = await screen.findByTestId(`cue-${logIds[0]}`);
    expect(onScreen(cue)).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(cue));
  });

  it("hands focus to the way on when the group finishes on a partner before the last", async () => {
    await cache(snapshot({ rows: PAIR, setCounts: [2, 1] }));
    renderLogger();

    await userEvent.click(
      await screen.findByTestId(`complete-set-${roundSetIds[0]![0]}`),
    );
    await userEvent.click(screen.getByTestId(`complete-set-${roundSetIds[1]![0]}`));
    await userEvent.click(
      await screen.findByTestId(`feel-${roundSetIds[1]![0]}-right`),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId(`exercise-${logIds[1]}`).getAttribute("data-folded"),
      ).toBe("true"),
    );

    await userEvent.click(screen.getByTestId(`complete-set-${roundSetIds[0]![1]}`));
    await userEvent.click(
      await screen.findByTestId(`feel-${roundSetIds[0]![1]}-right`),
    );

    const finish = await screen.findByTestId(`card-finish-${logIds[1]}`);
    expect(onScreen(finish)).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(finish));
  });

  it("leaves focus on the tick that ended the group when an earlier partner folds", async () => {
    await cache(snapshot({ rows: PAIR }));
    renderLogger();

    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    const tick = screen.getByTestId(`complete-set-${setIds[1]}`);
    await userEvent.click(tick);

    await waitFor(() =>
      expect(
        screen.getByTestId(`exercise-${logIds[0]}`).getAttribute("data-folded"),
      ).toBe("true"),
    );
    expect(await screen.findByTestId(`feel-${setIds[1]}-right`)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(tick);
  });
});

describe("the cue's arrow", () => {
  const UP = "m5.6 14.6 6.4-6.2 6.4 6.2";
  const arrow = (cue: HTMLElement) => cue.querySelector("svg path")?.getAttribute("d");

  it("points down to a partner below and up to a partner above", async () => {
    await cache(snapshot({ rows: PAIR, setCount: 2 }));
    renderLogger();

    await userEvent.click(
      await screen.findByTestId(`complete-set-${roundSetIds[0]![0]}`),
    );
    expect(arrow(await screen.findByTestId(`cue-${logIds[0]}`))).not.toBe(UP);

    await userEvent.click(screen.getByTestId(`complete-set-${roundSetIds[1]![0]}`));
    expect(arrow(await screen.findByTestId(`cue-${logIds[1]}`))).toBe(UP);
  });
});
