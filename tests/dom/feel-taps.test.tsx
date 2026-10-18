import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The "How did it feel?" line under a ticked set: Hard, Right, Easy.
 *
 * A tap is one `edit_set` carrying exactly the rating, so the negative
 * assertions matter as much as the positive ones: nothing is preselected, a
 * second tap on the chosen word files nothing, and ticking a set never carries
 * an effort of its own.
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
const OTHER_EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e3";
const OTHER_PLANNED_ID = "01936b3c-0000-7000-8000-0000000000e4";

type Side = "both" | "left" | "right";

let userId: string;
let sessionId: string;
let logId: string;
let otherLogId: string;
let setIds: string[];
let otherSetIds: string[];

function goOffline(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

function snapshot(
  options: {
    modality?: string;
    laterality?: string;
    effortScale?: "rir" | "rpe";
    /** One entry per row; a unilateral set is two rows sharing a set number. */
    rows?: readonly { setNumber: number; side: Side; isWarmup?: boolean }[];
    /** A second exercise after the first, one row per set, all of it plain strength. */
    otherSets?: number;
    /** A plan that targets an effort must not put anything back on the row. */
    targetRir?: number | null;
  } = {},
): WorkoutSnapshotPayload {
  const rows = options.rows ?? [
    { setNumber: 1, side: "both" },
    { setNumber: 2, side: "both" },
  ];
  setIds = rows.map(() => newOperationId());
  const otherRows = Array.from(
    { length: options.otherSets ?? 0 },
    (_, index) => index + 1,
  );
  otherSetIds = otherRows.map(() => newOperationId());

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
          setLogs: rows.map((row, index) => ({
            id: setIds[index]!,
            exerciseLogId: logId,
            setNumber: row.setNumber,
            isWarmup: row.isWarmup ?? false,
            completed: false,
            side: row.side,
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
        ...(otherRows.length === 0
          ? []
          : [
              {
                id: otherLogId,
                plannedExerciseId: OTHER_PLANNED_ID,
                exerciseId: OTHER_EXERCISE_ID,
                position: 1,
                substituted: false,
                substitutionReason: null,
                painFlag: false,
                notes: null,
                setLogs: otherRows.map((setNumber, index) => ({
                  id: otherSetIds[index]!,
                  exerciseLogId: otherLogId,
                  setNumber,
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
            ]),
      ],
    },
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: newOperationId(),
      name: "Lower",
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
          sets: rows.length,
          repMin: 5,
          repMax: null,
          targetLoadKg: "60.00",
          targetRir: options.targetRir ?? null,
          targetRpe: null,
          targetDurationSeconds: null,
          targetDistanceM: null,
          targetAssistedLoadKg: null,
          restSeconds: 120,
          progressionStrategy: "manual",
          note: null,
          previousPerformance: null,
          prescription: null,
        },
        ...(otherRows.length === 0
          ? []
          : [
              {
                id: OTHER_PLANNED_ID,
                exerciseId: OTHER_EXERCISE_ID,
                position: 1,
                groupId: null,
                groupPosition: null,
                sets: otherRows.length,
                repMin: 5,
                repMax: null,
                targetLoadKg: "40.00",
                targetRir: null,
                targetRpe: null,
                targetDurationSeconds: null,
                targetDistanceM: null,
                targetAssistedLoadKg: null,
                restSeconds: 120,
                progressionStrategy: "manual",
                note: null,
                previousPerformance: null,
                prescription: null,
              },
            ]),
      ],
    },
    exerciseNames: [
      {
        id: EXERCISE_ID,
        name: "The exercise",
        modality: options.modality ?? "strength",
        laterality: options.laterality ?? "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
      ...(otherRows.length === 0
        ? []
        : [
            {
              id: OTHER_EXERCISE_ID,
              name: "The other exercise",
              modality: "strength",
              laterality: "bilateral",
              substitutionFor: [],
              mediaGifPath: null,
              mediaImagePath: null,
            },
          ]),
    ],
    preferences: {
      unitSystem: "metric",
      effortScale: options.effortScale ?? "rir",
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
      </AppSyncProvider>
    </QueryClientProvider>,
    { wrapper: TestAccountProvider },
  );
}

async function ops() {
  return listAllOps(getOfflineDb(userId));
}

async function tick(setId: string): Promise<void> {
  await userEvent.click(await screen.findByTestId(`complete-set-${setId}`));
  await waitFor(() =>
    expect(
      (screen.getByTestId(`set-row-${setId}`) as HTMLElement).dataset.completed,
    ).toBe("true"),
  );
}

/**
 * Whether the browser would draw the element: `hidden` on it or any ancestor
 * takes it off screen. The suite has no jest-dom, so this stands in for
 * `toBeVisible`; presence alone would pass for a line folded away inside a
 * hidden card body.
 */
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

const line = (setId: string) => screen.queryByTestId(`feel-${setId}`);
const tap = (setId: string, feel: "hard" | "right" | "easy") =>
  screen.getByTestId(`feel-${setId}-${feel}`);

beforeEach(() => {
  userId = newOperationId();
  sessionId = newOperationId();
  logId = newOperationId();
  otherLogId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
  goOffline();
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("the feel line under a ticked set", () => {
  it("is not there before the tick, and there is no effort cell on the row", async () => {
    await cache(snapshot({ targetRir: 2 }));
    renderLogger();

    await screen.findByTestId(`set-row-${setIds[0]}`);

    expect(line(setIds[0]!)).toBeNull();
    expect(screen.queryByTestId(`set-effort-${setIds[0]}`)).toBeNull();
    expect(screen.queryByText("How did it feel?")).toBeNull();
  });

  it("appears after the tick with Hard, Right and Easy and nothing chosen", async () => {
    await cache(snapshot());
    renderLogger();

    await tick(setIds[0]!);

    const group = await screen.findByTestId(`feel-${setIds[0]}`);
    expect(within(group).getByText("How did it feel?")).toBeTruthy();
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Hard",
      "Right",
      "Easy",
    ]);
    for (const button of buttons) {
      expect(button.getAttribute("aria-pressed")).toBe("false");
    }
    // Ticking is a plain complete_set: it carries no effort of its own.
    const [complete, ...rest] = await ops();
    expect(rest).toHaveLength(0);
    expect(complete?.kind).toBe("complete_set");
    expect(complete?.payload).not.toHaveProperty("rir");
    expect(complete?.payload).not.toHaveProperty("rpe");
    expect(complete?.payload).not.toHaveProperty("effortScale");
  });

  it("files one edit_set of exactly the rating, whatever scale the profile used", async () => {
    await cache(snapshot({ effortScale: "rpe" }));
    renderLogger();

    await tick(setIds[0]!);
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]}-hard`));

    await waitFor(async () => expect(await ops()).toHaveLength(2));
    const edit = (await ops()).find((op) => op.kind === "edit_set");
    expect(edit?.entityId).toBe(setIds[0]);
    expect(edit?.payload).toEqual({ rir: 0, effortScale: "rir" });
    await waitFor(() =>
      expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("true"),
    );
  });

  it("saves Right as 2 and Easy as 4", async () => {
    await cache(snapshot());
    renderLogger();

    await tick(setIds[0]!);
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]}-right`));
    await waitFor(async () => expect(await ops()).toHaveLength(2));
    await waitFor(() =>
      expect(tap(setIds[0]!, "right").getAttribute("aria-pressed")).toBe("true"),
    );
    await userEvent.click(tap(setIds[0]!, "easy"));
    await waitFor(async () => expect(await ops()).toHaveLength(3));

    const edits = (await ops()).filter((op) => op.kind === "edit_set");
    expect(edits.map((op) => op.payload)).toEqual([
      { rir: 2, effortScale: "rir" },
      { rir: 4, effortScale: "rir" },
    ]);
  });

  it("files nothing when the chosen word is tapped again, and one op per switch", async () => {
    await cache(snapshot());
    renderLogger();

    await tick(setIds[0]!);
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]}-hard`));
    await waitFor(() =>
      expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("true"),
    );
    expect(await ops()).toHaveLength(2);

    await userEvent.click(tap(setIds[0]!, "hard"));
    expect(await ops()).toHaveLength(2);
    // Chosen stays chosen: a tap switches, it never clears.
    expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(tap(setIds[0]!, "easy"));
    await waitFor(async () => expect(await ops()).toHaveLength(3));
    await waitFor(() => {
      expect(tap(setIds[0]!, "easy").getAttribute("aria-pressed")).toBe("true");
      expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("false");
    });
  });

  it("moves to the newest tick and leaves the earlier row's word to reopen it", async () => {
    await cache(snapshot());
    renderLogger();

    await tick(setIds[0]!);
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]}-hard`));
    await waitFor(() =>
      expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("true"),
    );

    await tick(setIds[1]!);
    // The last set is ticked and unrated: its card stays open with the line in it.
    expect(onScreen(await screen.findByTestId(`feel-${setIds[1]}`))).toBe(true);

    // Set 1's line folds into its word; set 2 has the line, still empty.
    expect(line(setIds[0]!)).toBeNull();
    const word = screen.getByTestId(`feel-word-${setIds[0]}`);
    expect(word.textContent).toBe("Hard");
    expect(screen.queryByTestId(`feel-word-${setIds[1]}`)).toBeNull();

    await userEvent.click(word);
    expect(await screen.findByTestId(`feel-${setIds[0]}`)).toBeTruthy();
    // The newest row, still unrated, keeps its line beside the reopened one.
    expect(line(setIds[1]!)).not.toBeNull();
    expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(tap(setIds[0]!, "easy"));
    await waitFor(async () => {
      expect((await ops()).filter((op) => op.kind === "edit_set")).toHaveLength(2);
    });
    const last = (await ops()).filter((op) => op.kind === "edit_set").at(-1);
    expect(last?.entityId).toBe(setIds[0]);
    expect(last?.payload).toEqual({ rir: 4, effortScale: "rir" });
  });

  it("gives each side of a unilateral set its own line", async () => {
    await cache(
      snapshot({
        laterality: "unilateral",
        rows: [
          { setNumber: 1, side: "left" },
          { setNumber: 1, side: "right" },
        ],
      }),
    );
    renderLogger();

    await tick(setIds[0]!);
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]}-hard`));
    await waitFor(() =>
      expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("true"),
    );

    await tick(setIds[1]!);
    expect(onScreen(await screen.findByTestId(`feel-${setIds[1]}`))).toBe(true);
    await userEvent.click(await screen.findByTestId(`feel-${setIds[1]}-easy`));
    await waitFor(async () => {
      expect((await ops()).filter((op) => op.kind === "edit_set")).toHaveLength(2);
    });

    const edits = (await ops()).filter((op) => op.kind === "edit_set");
    expect(edits.map((op) => [op.entityId, op.payload])).toEqual([
      [setIds[0], { rir: 0, effortScale: "rir" }],
      [setIds[1], { rir: 4, effortScale: "rir" }],
    ]);
    expect(screen.getByTestId(`feel-word-${setIds[0]}`).textContent).toBe("Hard");
  });

  it("keeps the last set's card open with its line, and folds once a word is tapped", async () => {
    await cache(snapshot());
    renderLogger();

    await tick(setIds[0]!);
    await tick(setIds[1]!);

    const card = await screen.findByTestId(`exercise-${logId}`);
    expect(card.dataset.folded).toBe("false");
    expect(onScreen(await screen.findByTestId(`feel-${setIds[1]}`))).toBe(true);

    await userEvent.click(tap(setIds[1]!, "hard"));

    await waitFor(() => expect(card.dataset.folded).toBe("true"));
    expect(onScreen(screen.getByTestId(`feel-${setIds[1]}`))).toBe(false);
  });

  it("lets the lifter hide and show the sets by hand while the last set is unrated", async () => {
    await cache(snapshot());
    renderLogger();

    await tick(setIds[0]!);
    await tick(setIds[1]!);

    const card = await screen.findByTestId(`exercise-${logId}`);
    const toggle = within(card).getByRole("button", { name: "Hide sets" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    await userEvent.click(toggle);
    expect(card.dataset.folded).toBe("true");
    expect(onScreen(screen.getByTestId(`feel-${setIds[1]}`))).toBe(false);

    await userEvent.click(within(card).getByRole("button", { name: "Show sets" }));
    expect(card.dataset.folded).toBe("false");
    expect(onScreen(screen.getByTestId(`feel-${setIds[1]}`))).toBe(true);
  });

  it("folds the first card once a set is ticked in another exercise", async () => {
    await cache(snapshot({ otherSets: 2 }));
    renderLogger();

    await tick(setIds[0]!);
    await tick(setIds[1]!);

    const first = await screen.findByTestId(`exercise-${logId}`);
    expect(first.dataset.folded).toBe("false");
    expect(onScreen(await screen.findByTestId(`feel-${setIds[1]}`))).toBe(true);

    // The workout shows one exercise at a time: walk to the next and tick there.
    await userEvent.click(screen.getByTestId("focus-next"));
    await tick(otherSetIds[0]!);
    expect(onScreen(await screen.findByTestId(`feel-${otherSetIds[0]}`))).toBe(true);

    await userEvent.click(screen.getByTestId("focus-previous"));
    expect(first.dataset.folded).toBe("true");
    expect(onScreen(screen.getByTestId(`set-row-${setIds[1]}`))).toBe(false);
    // Its line went with the newest tick.
    expect(line(setIds[1]!)).toBeNull();
  });

  it("shows the auto line only in the card holding the workout's newest tick", async () => {
    await cache(snapshot({ otherSets: 2 }));
    renderLogger();

    await tick(setIds[0]!);
    expect(await screen.findByTestId(`feel-${setIds[0]}`)).toBeTruthy();

    await userEvent.click(screen.getByTestId("focus-next"));
    await tick(otherSetIds[0]!);
    await screen.findByTestId(`feel-${otherSetIds[0]}`);

    // The first exercise is no longer where the newest tick is.
    expect(line(setIds[0]!)).toBeNull();
  });

  it("keeps the newest row's line open next to a reopened earlier row", async () => {
    await cache(
      snapshot({
        rows: [1, 2, 3].map((n) => ({ setNumber: n, side: "both" as const })),
      }),
    );
    renderLogger();

    await tick(setIds[0]!);
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]}-hard`));
    await waitFor(() =>
      expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("true"),
    );
    await tick(setIds[1]!);
    await screen.findByTestId(`feel-${setIds[1]}`);

    // Set 2 is left unrated; reopening set 1 must not strand it.
    await userEvent.click(screen.getByTestId(`feel-word-${setIds[0]}`));

    expect(await screen.findByTestId(`feel-${setIds[0]}`)).toBeTruthy();
    expect(screen.getByTestId(`feel-${setIds[1]}`)).toBeTruthy();

    await userEvent.click(tap(setIds[1]!, "right"));
    await waitFor(async () => {
      expect((await ops()).filter((op) => op.kind === "edit_set")).toHaveLength(2);
    });
    const last = (await ops()).filter((op) => op.kind === "edit_set").at(-1);
    expect(last?.entityId).toBe(setIds[1]);
    expect(last?.payload).toEqual({ rir: 2, effortScale: "rir" });
  });

  it("moves focus into the reopened line, and not on a tick", async () => {
    await cache(
      snapshot({
        rows: [1, 2, 3].map((n) => ({ setNumber: n, side: "both" as const })),
      }),
    );
    renderLogger();

    await tick(setIds[0]!);
    // The line opened because of a tick: focus stays where the lifter tapped.
    await screen.findByTestId(`feel-${setIds[0]}`);
    expect(document.activeElement).not.toBe(tap(setIds[0]!, "hard"));
    expect(
      screen.getByTestId(`feel-${setIds[0]}`).contains(document.activeElement),
    ).toBe(false);

    await userEvent.click(tap(setIds[0]!, "easy"));
    await waitFor(() =>
      expect(tap(setIds[0]!, "easy").getAttribute("aria-pressed")).toBe("true"),
    );
    await tick(setIds[1]!);
    await screen.findByTestId(`feel-${setIds[1]}`);

    await userEvent.click(screen.getByTestId(`feel-word-${setIds[0]}`));

    // The word unmounted under the tap; focus lands on the chosen word's button.
    await waitFor(() => expect(document.activeElement).toBe(tap(setIds[0]!, "easy")));
  });

  it("focuses the first word when the reopened row has no choice yet", async () => {
    await cache(
      snapshot({
        rows: [1, 2, 3].map((n) => ({ setNumber: n, side: "both" as const })),
      }),
    );
    renderLogger();

    await tick(setIds[0]!);
    await userEvent.click(await screen.findByTestId(`feel-${setIds[0]}-hard`));
    await waitFor(() =>
      expect(tap(setIds[0]!, "hard").getAttribute("aria-pressed")).toBe("true"),
    );
    await tick(setIds[1]!);
    await screen.findByTestId(`feel-${setIds[1]}`);

    await userEvent.click(screen.getByTestId(`feel-word-${setIds[0]}`));

    await waitFor(() => expect(document.activeElement).toBe(tap(setIds[0]!, "hard")));
    // The newest row's line, open beside it, did not take the focus.
    expect(document.activeElement).not.toBe(tap(setIds[1]!, "hard"));
  });

  it("asks nothing under a warm-up tick, and a warm-up does not take the line away", async () => {
    await cache(
      snapshot({
        rows: [
          { setNumber: 1, side: "both", isWarmup: true },
          { setNumber: 2, side: "both" },
          { setNumber: 3, side: "both" },
        ],
      }),
    );
    renderLogger();

    // The working set first, then the warm-up above it: the later tick is a
    // warm-up, which the engine ignores, so it neither asks nor moves the line.
    await tick(setIds[1]!);
    expect(await screen.findByTestId(`feel-${setIds[1]}`)).toBeTruthy();

    await tick(setIds[0]!);
    expect(line(setIds[0]!)).toBeNull();
    expect(screen.queryByTestId(`feel-word-${setIds[0]}`)).toBeNull();
    expect(onScreen(screen.getByTestId(`feel-${setIds[1]}`))).toBe(true);
  });

  it("is not offered on a variant that records no effort", async () => {
    await cache(snapshot({ modality: "timed" }));
    renderLogger();

    // A timed set with no time entered asks before it counts as done.
    await userEvent.click(await screen.findByTestId(`complete-set-${setIds[0]}`));
    await userEvent.click(await screen.findByTestId(`empty-set-${setIds[0]}-confirm`));
    await waitFor(() =>
      expect(
        (screen.getByTestId(`set-row-${setIds[0]}`) as HTMLElement).dataset.completed,
      ).toBe("true"),
    );

    expect(line(setIds[0]!)).toBeNull();
    expect(screen.queryByText("How did it feel?")).toBeNull();
  });
});
