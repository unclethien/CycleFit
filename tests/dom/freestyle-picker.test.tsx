import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreestyleStart } from "@/features/workouts/freestyle-picker";
import { Sheets } from "@/features/ui/sheets";
import { resetUi } from "@/features/ui/sheet-store";
import {
  createOfflineDb,
  readSnapshot,
  writeSnapshot,
  type OfflineDb,
} from "@/lib/offline/db";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

/**
 * "Log a workout": the entry button, the sheet that assembles the exercises,
 * and the one durable start that follows.
 *
 * What is worth pinning: the phone's own list is shown in the server's order
 * without rows that are gone or retired; the tap order is the workout order;
 * the cap holds; a search online lists the library and a search that cannot be
 * asked falls back to the phone's list without a request; and Start queues
 * exactly one `start_session` and then opens the logger.
 */

const router = { push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const sync = vi.hoisted(() => ({
  db: null as unknown,
  engine: {
    refreshState: vi.fn(async () => ({})),
    triggerDrain: vi.fn(async () => {}),
  },
  state: { reachable: true } as { reachable?: boolean },
  queueOwnerId: "owner" as string | null,
}));
vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

// The sheet reads the saved copy as it is at the moment it draws, so a test can
// swap what is on disk while the sheet is open.
const saved = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/features/workouts/use-workout-snapshot", () => ({
  useCachedSnapshot: () => saved.value,
}));

const id = (n: number) => `01936b3c-0000-7000-8000-${String(n).padStart(12, "0")}`;

type NameRow = WorkoutSnapshotPayload["exerciseNames"][number];

function nameRow(n: number, overrides: Partial<NameRow> = {}): NameRow {
  return {
    id: id(n),
    name: `Exercise ${String(n)}`,
    modality: "strength",
    laterality: null,
    substitutionFor: [],
    mediaGifPath: null,
    mediaImagePath: null,
    ...overrides,
  };
}

function snapshotOf(
  names: NameRow[],
  freestyleExerciseIds: string[] | undefined,
  extra: { todayPlan?: boolean; upcoming?: boolean } = {},
): WorkoutSnapshotPayload {
  return {
    activeSession: null,
    todayPlan: extra.todayPlan === true ? ({} as never) : null,
    exerciseNames: names,
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      timezone: "America/Chicago",
      ...(extra.upcoming === true ? { upcomingCycleStartsOn: "2026-11-01" } : {}),
      ...(freestyleExerciseIds === undefined ? {} : { freestyleExerciseIds }),
    },
  } as WorkoutSnapshotPayload;
}

/** What the library search answers, by the typed text. */
let library: {
  id: string;
  name: string;
  modality: string;
  slug?: string;
  laterality?: string;
  assisted?: boolean;
}[] = [];
/** Holds the next library answers back until released, to see the state in between. */
let holdSearch: Promise<void> | null = null;
let searchFails = false;
let fetched: string[] = [];

let db: OfflineDb;
let dbCount = 0;

function renderStart(snapshot: WorkoutSnapshotPayload | null) {
  saved.value = snapshot;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <FreestyleStart />
      <Sheets />
    </QueryClientProvider>,
  );
}

async function openPicker(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("freestyle-start"));
  return screen.findByTestId("freestyle-picker");
}

/** The one queued start, read back through the contract the server parses. */
async function queuedStart() {
  const ops = await db.pendingOps.toArray();
  expect(ops).toHaveLength(1);
  const op = ops[0]!;
  const parsed = workoutOperationSchema.parse({
    operationId: op.opId,
    kind: op.kind,
    entityId: op.entityId,
    payload: op.payload,
  });
  if (parsed.kind !== "start_session") throw new Error("expected a start");
  return parsed;
}

const rowIds = (): string[] =>
  screen
    .queryAllByTestId(/^freestyle-pick-/)
    .map((row) => row.getAttribute("data-testid")!.replace("freestyle-pick-", ""));

beforeEach(() => {
  dbCount += 1;
  db = createOfflineDb(`freestyle-picker-${String(dbCount)}`);
  sync.db = db;
  sync.state = { reachable: true };
  sync.engine.refreshState.mockClear();
  sync.engine.triggerDrain.mockClear();
  router.push.mockClear();
  library = [];
  searchFails = false;
  holdSearch = null;
  fetched = [];

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      fetched.push(url);
      const answer = () =>
        searchFails
          ? new Response("{}", { status: 500 })
          : new Response(JSON.stringify({ rows: library }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
      return holdSearch === null ? Promise.resolve(answer()) : holdSearch.then(answer);
    }),
  );
});

afterEach(async () => {
  onlineManager.setOnline(true);
  resetUi();
  vi.unstubAllGlobals();
  db.close();
});

describe("the list on the phone", () => {
  it("keeps the server's order and drops rows that are missing or retired", async () => {
    const user = userEvent.setup();
    const names = [nameRow(1), nameRow(2, { retired: true }), nameRow(3), nameRow(4)];
    // id(9) has no name row at all; id(2) is retired.
    renderStart(snapshotOf(names, [id(3), id(9), id(2), id(1), id(4)]));

    await openPicker(user);

    expect(rowIds()).toEqual([id(3), id(1), id(4)]);
    expect(screen.queryByTestId("freestyle-empty")).toBeNull();
  });

  it.each([
    ["no list", []],
    ["an old snapshot without the field", undefined],
  ])("says so with %s", async (_label, list) => {
    const user = userEvent.setup();
    renderStart(snapshotOf([nameRow(1)], list));

    await openPicker(user);

    expect(screen.getByTestId("freestyle-empty").textContent).toMatch(
      /no exercises saved on this phone yet/i,
    );
    expect(rowIds()).toEqual([]);
  });

  it("says so with no snapshot at all", async () => {
    const user = userEvent.setup();
    renderStart(null);

    await openPicker(user);

    expect(screen.getByTestId("freestyle-empty")).toBeTruthy();
  });
});

describe("choosing exercises", () => {
  it("keeps the tap order, and a second tap removes the pick", async () => {
    const user = userEvent.setup();
    renderStart(
      snapshotOf([nameRow(1), nameRow(2), nameRow(3)], [id(1), id(2), id(3)]),
    );
    await openPicker(user);

    await user.click(screen.getByTestId(`freestyle-pick-${id(3)}`));
    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));
    await user.click(screen.getByTestId(`freestyle-pick-${id(2)}`));
    expect(
      screen.getByTestId(`freestyle-pick-${id(3)}`).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("freestyle-count").textContent).toBe(
      "3 exercises picked",
    );

    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));
    expect(
      screen.getByTestId(`freestyle-pick-${id(1)}`).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(screen.getByTestId("freestyle-count").textContent).toBe(
      "2 exercises picked",
    );

    await user.click(screen.getByTestId("freestyle-begin"));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    const parsed = await queuedStart();
    expect(parsed.payload.exerciseLogs.map((log) => log.exerciseId)).toEqual([
      id(3),
      id(2),
    ]);
  });

  it("holds Start until one exercise is picked", async () => {
    const user = userEvent.setup();
    renderStart(snapshotOf([nameRow(1)], [id(1)]));
    await openPicker(user);

    const begin = screen.getByTestId("freestyle-begin") as HTMLButtonElement;
    expect(begin.disabled).toBe(true);
    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));
    expect(begin.disabled).toBe(false);
  });

  it("stops at forty and disables the rest", async () => {
    const user = userEvent.setup();
    const names = Array.from({ length: 42 }, (_, index) => nameRow(index + 1));
    renderStart(
      snapshotOf(
        names,
        names.map((row) => row.id),
      ),
    );
    await openPicker(user);

    for (let n = 1; n <= 40; n += 1) {
      await user.click(screen.getByTestId(`freestyle-pick-${id(n)}`));
    }

    expect(screen.getByTestId("freestyle-cap").textContent).toMatch(
      /up to 40 exercises/i,
    );
    expect(
      (screen.getByTestId(`freestyle-pick-${id(41)}`) as HTMLButtonElement).disabled,
    ).toBe(true);
    // A pick already made stays toggleable at the cap.
    expect(
      (screen.getByTestId(`freestyle-pick-${id(1)}`) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});

describe("search", () => {
  it("lists the library online and the results can be picked", async () => {
    const user = userEvent.setup();
    library = [{ id: id(50), name: "Cable row", modality: "strength" }];
    renderStart(snapshotOf([nameRow(1)], [id(1)]));
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "cab");

    await screen.findByTestId(`freestyle-pick-${id(50)}`);
    expect(rowIds()).toEqual([id(50)]);
    // One request per query that is long enough, so "ca" and then "cab".
    expect(fetched.every((url) => url.startsWith("/api/exercises?q="))).toBe(true);
    expect(fetched.at(-1)).toContain("q=cab");
    expect(screen.queryByTestId("freestyle-offline-note")).toBeNull();

    await user.click(screen.getByTestId(`freestyle-pick-${id(50)}`));
    await user.click(screen.getByTestId("freestyle-begin"));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    const parsed = await queuedStart();
    expect(parsed.payload.exerciseLogs.map((log) => log.exerciseId)).toEqual([id(50)]);
  });

  it("filters the phone's list and asks for nothing when it cannot reach the server", async () => {
    const user = userEvent.setup();
    sync.state = { reachable: false };
    renderStart(
      snapshotOf(
        [nameRow(1, { name: "Back squat" }), nameRow(2, { name: "Bench press" })],
        [id(1), id(2)],
      ),
    );
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "BEN");

    expect(screen.getByTestId("freestyle-offline-note").textContent).toBe(
      "You’re offline. Only exercises saved on this phone are shown.",
    );
    expect(rowIds()).toEqual([id(2)]);
    expect(fetched).toEqual([]);
  });

  it("falls back to the phone's list when the browser is offline before the engine knows", async () => {
    const user = userEvent.setup();
    onlineManager.setOnline(false);
    renderStart(
      snapshotOf(
        [nameRow(1, { name: "Back squat" }), nameRow(2, { name: "Bench press" })],
        [id(1), id(2)],
      ),
    );
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "ben");

    expect((await screen.findByTestId("freestyle-offline-note")).textContent).toBe(
      "You’re offline. Only exercises saved on this phone are shown.",
    );
    expect(screen.queryByTestId("freestyle-searching")).toBeNull();
    expect(rowIds()).toEqual([id(2)]);
    expect(fetched).toEqual([]);
  });

  it("falls back to the phone's list when the search fails", async () => {
    const user = userEvent.setup();
    searchFails = true;
    renderStart(
      snapshotOf(
        [nameRow(1, { name: "Back squat" }), nameRow(2, { name: "Bench press" })],
        [id(1), id(2)],
      ),
    );
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "squ");

    await screen.findByTestId("freestyle-offline-note");
    expect(screen.getByTestId("freestyle-offline-note").textContent).toMatch(
      /search isn’t working right now/i,
    );
    expect(rowIds()).toEqual([id(1)]);
  });

  it("says when nothing matches", async () => {
    const user = userEvent.setup();
    sync.state = { reachable: false };
    renderStart(snapshotOf([nameRow(1, { name: "Back squat" })], [id(1)]));
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "zzz");

    expect(screen.getByTestId("freestyle-no-match").textContent).toContain("zzz");
  });
});

describe("the trained-day note", () => {
  it.each([
    ["a plan for today", { todayPlan: true }, true],
    ["a cycle that is waiting", { upcoming: true }, true],
    ["neither", {}, false],
  ])("with %s", async (_label, extra, shown) => {
    const user = userEvent.setup();
    renderStart(snapshotOf([nameRow(1)], [id(1)], extra));

    await openPicker(user);

    expect(screen.queryByTestId("freestyle-trained-note") !== null).toBe(shown);
  });
});

describe("starting", () => {
  it("queues exactly one start, then refreshes, drains and opens the logger", async () => {
    const user = userEvent.setup();
    renderStart(
      snapshotOf(
        [nameRow(1), nameRow(2, { modality: "bodyweight", name: "Push-up" })],
        [id(1), id(2)],
      ),
    );
    await openPicker(user);
    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));
    await user.click(screen.getByTestId(`freestyle-pick-${id(2)}`));
    await user.click(screen.getByTestId("freestyle-begin"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(sync.engine.refreshState).toHaveBeenCalledTimes(1);
    expect(sync.engine.triggerDrain).toHaveBeenCalledTimes(1);
    // The sheet closes behind the start.
    expect(screen.queryByTestId("freestyle-picker")).toBeNull();

    const parsed = await queuedStart();
    expect(parsed.payload.cycleId).toBeNull();
    expect(parsed.payload.workoutDayId).toBeNull();
    expect(
      parsed.payload.exerciseLogs.map((log) => [log.exerciseId, log.plannedExerciseId]),
    ).toEqual([
      [id(1), null],
      [id(2), null],
    ]);
  });

  it("shows the start as under way while it is, and queues once on a double tap", async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    sync.engine.refreshState.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({}))),
    );
    renderStart(snapshotOf([nameRow(1)], [id(1)]));
    await openPicker(user);
    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));
    await user.click(screen.getByTestId("freestyle-begin"));

    const entry = (await screen.findByTestId("freestyle-start")) as HTMLButtonElement;
    await waitFor(() => expect(entry.textContent).toMatch(/starting/i));
    expect(entry.disabled).toBe(true);
    await user.click(entry);
    expect(screen.queryByTestId("freestyle-picker")).toBeNull();

    await act(async () => release());
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
    expect(await db.pendingOps.count()).toBe(1);
  });

  it("names the missing storage and goes nowhere when the device has no database", async () => {
    const user = userEvent.setup();
    sync.db = null;
    renderStart(snapshotOf([nameRow(1)], [id(1)]));
    await openPicker(user);
    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));
    await user.click(screen.getByTestId("freestyle-begin"));

    const error = await screen.findByTestId("freestyle-error");
    expect(error.textContent).toMatch(/cannot save workouts on this device/i);
    expect(router.push).not.toHaveBeenCalled();
    expect(await db.pendingOps.count()).toBe(0);
    // Nothing is in flight, so the button is usable again.
    expect((screen.getByTestId("freestyle-start") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("says nothing was recorded when the queue write throws", async () => {
    const user = userEvent.setup();
    const broken = {
      pendingOps: {
        add: () => Promise.reject(new Error("quota")),
      },
      transaction: () => Promise.reject(new Error("quota")),
    };
    sync.db = broken;
    renderStart(snapshotOf([nameRow(1)], [id(1)]));
    await openPicker(user);
    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));
    await user.click(screen.getByTestId("freestyle-begin"));

    const error = await screen.findByTestId("freestyle-error");
    expect(error.textContent).toBe(
      "This device could not start the workout. Nothing was recorded.",
    );
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("the entry", () => {
  it("is a plain button, and the sheet holds the only primary one", async () => {
    const user = userEvent.setup();
    renderStart(snapshotOf([nameRow(1)], [id(1)]));

    const entry = screen.getByTestId("freestyle-start");
    expect(entry.textContent).toContain("Log a workout");

    const picker = await openPicker(user);
    expect(within(picker).getByTestId("freestyle-begin").textContent).toBe(
      "Start workout",
    );
  });
});

describe("the list follows the saved copy while the sheet is open", () => {
  it("shows the list and the trained-day note as they are now, not as they were at open", async () => {
    const user = userEvent.setup();
    renderStart(snapshotOf([nameRow(1)], [id(1)]));
    await openPicker(user);
    expect(rowIds()).toEqual([id(1)]);
    expect(screen.queryByTestId("freestyle-trained-note")).toBeNull();

    // The live refresh lands: a new list, and a plan that is waiting.
    saved.value = snapshotOf([nameRow(1), nameRow(2)], [id(2), id(1)], {
      upcoming: true,
    });
    await user.type(screen.getByTestId("freestyle-search"), "x");
    await user.clear(screen.getByTestId("freestyle-search"));

    expect(rowIds()).toEqual([id(2), id(1)]);
    expect(screen.getByTestId("freestyle-trained-note")).toBeTruthy();
  });
});

describe("the picked exercises", () => {
  it("lists them in the order tapped, whatever the search shows, and each can be removed", async () => {
    const user = userEvent.setup();
    library = [{ id: id(50), name: "Cable row", modality: "strength" }];
    renderStart(snapshotOf([nameRow(1), nameRow(2)], [id(1), id(2)]));
    await openPicker(user);
    expect(screen.queryByTestId("freestyle-picked")).toBeNull();

    await user.click(screen.getByTestId(`freestyle-pick-${id(2)}`));
    await user.type(screen.getByTestId("freestyle-search"), "cab");
    await user.click(await screen.findByTestId(`freestyle-pick-${id(50)}`));
    await user.clear(screen.getByTestId("freestyle-search"));
    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));

    // The search has moved on, and the picks are still all there, in order.
    const picked = screen.getByTestId("freestyle-picked");
    expect(
      within(picked)
        .getAllByTestId(/^freestyle-picked-/)
        .map((row) => row.getAttribute("data-testid")),
    ).toEqual([
      `freestyle-picked-${id(2)}`,
      `freestyle-picked-${id(50)}`,
      `freestyle-picked-${id(1)}`,
    ]);

    await user.click(within(picked).getByRole("button", { name: "Remove Cable row" }));

    expect(
      within(screen.getByTestId("freestyle-picked"))
        .getAllByTestId(/^freestyle-picked-/)
        .map((row) => row.getAttribute("data-testid")),
    ).toEqual([`freestyle-picked-${id(2)}`, `freestyle-picked-${id(1)}`]);
    expect(screen.getByTestId("freestyle-count").textContent).toBe(
      "2 exercises picked",
    );

    await user.click(screen.getByTestId("freestyle-begin"));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));
    expect(
      (await queuedStart()).payload.exerciseLogs.map((log) => log.exerciseId),
    ).toEqual([id(2), id(1)]);
  });
});

describe("a search in flight", () => {
  it("says it is searching, with no list and no offline note, until the answer comes", async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    holdSearch = new Promise<void>((resolve) => (release = resolve));
    library = [{ id: id(50), name: "Cable row", modality: "strength" }];
    renderStart(snapshotOf([nameRow(1)], [id(1)]));
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "cab");

    expect((await screen.findByTestId("freestyle-searching")).textContent).toBe(
      "Searching…",
    );
    expect(rowIds()).toEqual([]);
    expect(screen.queryByTestId("freestyle-offline-note")).toBeNull();
    expect(screen.queryByTestId("freestyle-no-match")).toBeNull();

    await act(async () => release());
    await screen.findByTestId(`freestyle-pick-${id(50)}`);
    expect(screen.queryByTestId("freestyle-searching")).toBeNull();
  });

  it("keeps the note up while the next query is asked after a failed one", async () => {
    const user = userEvent.setup();
    searchFails = true;
    renderStart(snapshotOf([nameRow(1, { name: "Back squat" })], [id(1)]));
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "squ");
    await screen.findByTestId("freestyle-offline-note");

    let release: () => void = () => {};
    holdSearch = new Promise<void>((resolve) => (release = resolve));
    await user.type(screen.getByTestId("freestyle-search"), "a");

    // The new query is out and unanswered: the note neither blinks off nor is
    // replaced by a searching line, and the phone's list is still filtered.
    expect(screen.getByTestId("freestyle-offline-note")).toBeTruthy();
    expect(screen.queryByTestId("freestyle-searching")).toBeNull();
    expect(rowIds()).toEqual([id(1)]);
    await act(async () => release());
  });
});

describe("a pick found by search", () => {
  it("adds what the card needs to the saved list of names once the start is queued", async () => {
    const user = userEvent.setup();
    const base = snapshotOf([nameRow(1)], [id(1)]);
    await writeSnapshot(db, base);
    library = [
      {
        id: id(60),
        name: "Band chin up",
        slug: "band-chin-up",
        modality: "bodyweight",
        laterality: "bilateral",
        assisted: true,
      },
      {
        id: id(61),
        name: "Split squat",
        slug: "split-squat",
        modality: "strength",
        laterality: "unilateral",
      },
    ];
    renderStart(base);
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "chin");
    await user.click(await screen.findByTestId(`freestyle-pick-${id(60)}`));
    await user.clear(screen.getByTestId("freestyle-search"));
    await user.click(screen.getByTestId(`freestyle-pick-${id(1)}`));
    await user.type(screen.getByTestId("freestyle-search"), "split");
    await user.click(await screen.findByTestId(`freestyle-pick-${id(61)}`));
    await user.click(screen.getByTestId("freestyle-begin"));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    const names = new Map(
      (await readSnapshot(db))!.exerciseNames.map((row) => [row.id, row]),
    );
    // Already named: left exactly as the server wrote it.
    expect(names.get(id(1))).toMatchObject({ name: "Exercise 1", substitutionFor: [] });
    expect(names.get(id(60))).toMatchObject({
      name: "Band chin up",
      slug: "band-chin-up",
      modality: "bodyweight",
      laterality: "bilateral",
      assisted: true,
      substitutionFor: [],
    });
    expect(names.get(id(61))).toMatchObject({
      name: "Split squat",
      modality: "strength",
      laterality: "unilateral",
      assisted: false,
      substitutionFor: [],
    });
    expect([...names.keys()]).toEqual([id(1), id(60), id(61)]);
  });

  it("still starts when there is no saved copy to add the names to", async () => {
    const user = userEvent.setup();
    library = [{ id: id(60), name: "Band chin up", modality: "bodyweight" }];
    renderStart(null);
    await openPicker(user);

    await user.type(screen.getByTestId("freestyle-search"), "chin");
    await user.click(await screen.findByTestId(`freestyle-pick-${id(60)}`));
    await user.click(screen.getByTestId("freestyle-begin"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));
    expect(await readSnapshot(db)).toBeNull();
    expect(await db.pendingOps.count()).toBe(1);
  });
});
