import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ImportScreen,
  type CreatedExerciseOffer,
  type InitialImportRun,
} from "@/features/history/import-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import {
  customExerciseHref,
  importReturnHref,
  importRunHref,
  readImportExerciseId,
  readImportReturnContext,
  readImportRunSelection,
  WorkoutImportError,
} from "@/lib/imports/client";
import type * as ImportClient from "@/lib/imports/client";
import type { WorkoutImportRun, WorkoutImportRunSummary } from "@/lib/imports/contract";
import { importKeys, statsKeys, workoutKeys } from "@/lib/query/keys";

/**
 * `/history/import` — the screen's own claims.
 *
 * Three of them are behaviour of the component rather than of the server, which
 * is why they are pinned here: it will not upload nothing, it sends the unit
 * the person selected rather than the one it started with, and it says what the
 * counts add up to before it says anything else. The fourth is that answering
 * one waiting name leaves the others alone — a shared mutation would grey out
 * every row in the list.
 *
 * The rest are about finding a run again. The address bar is the selection:
 * an upload writes `?run=<id>`, the lists open a run by writing it, and back
 * and forward move between them without a request. A run that is not this
 * person's, not there any more, or not a run id at all reads as one "not
 * here" state that names nothing, and always offers the way back to the list.
 *
 * The client module is mocked rather than `fetch`: which call the screen makes
 * with which argument is what matters at this level, and the wire shapes have
 * their own tests on the route side. `WorkoutImportError` and the address
 * helpers are NOT mocked — the screen branches on that class, and the helpers
 * are the one definition of which addresses exist.
 */

const api = vi.hoisted(() => ({
  postWorkoutImport: vi.fn(),
  findWorkoutImport: vi.fn(),
  postWorkoutImportMapping: vi.fn(),
  postWorkoutImportAssistedWeight: vi.fn(),
  deleteWorkoutImportRun: vi.fn(),
  listWorkoutImportRuns: vi.fn(),
}));

vi.mock("@/lib/imports/client", async (importOriginal) => ({
  ...(await importOriginal<typeof ImportClient>()),
  ...api,
}));

const picker = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("@/features/cycles/exercise-picker", () => ({
  openExercisePicker: picker.open,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/**
 * `useSearchParams` as the App Router gives it: the document's own query
 * string, updated by `history.pushState`/`replaceState` and by `popstate`.
 * Next documents that integration for the native History API; this is the
 * same contract, so the screen is tested against the address bar rather than
 * against a prop the test hands it.
 */
const router = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock("next/navigation", async () => {
  const React = await import("react");
  const subscribe = (notify: () => void) => {
    window.addEventListener("popstate", notify);
    window.addEventListener("test:locationchange", notify);
    return () => {
      window.removeEventListener("popstate", notify);
      window.removeEventListener("test:locationchange", notify);
    };
  };
  return {
    useRouter: () => router,
    useSearchParams: () => {
      const search = React.useSyncExternalStore(
        subscribe,
        () => window.location.search,
      );
      return React.useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

const RUN_ID = "01936b3c-0000-7000-8000-0000000e0001";
const SESSION_ID = "01936b3c-0000-7000-8000-0000000e0002";
const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000e0003";
const OTHER_RUN_ID = "01936b3c-0000-7000-8000-0000000e0004";
const CREATED_ID = "01936b3c-0000-7000-8000-0000000e0005";
const SECOND_SESSION_ID = "01936b3c-0000-7000-8000-0000000e0006";

function run(overrides: Partial<WorkoutImportRun> = {}): WorkoutImportRun {
  return {
    id: RUN_ID,
    fileName: "strong.csv",
    status: "completed",
    startedAt: "2026-09-08T10:00:00.000Z",
    counts: { rowsSeen: 13, imported: 5, pending: 5, skipped: 0, failed: 3 },
    pendingNames: [
      {
        sourceName: "Cable Woodchopper Pro",
        slug: "cable-woodchopper-pro",
        rows: 2,
        matches: [
          {
            exerciseId: EXERCISE_ID,
            name: "Cable Woodchopper",
            rung: "fuzzy",
            score: 0.82,
          },
        ],
      },
    ],
    pendingAssisted: [],
    problems: [{ row: 5, reason: "rest_timer", error: "A rest timer, not a set." }],
    sessions: [
      {
        id: SESSION_ID,
        title: "Leg Day",
        startedAt: "2026-08-05T23:03:00.000Z",
        setCount: 3,
      },
    ],
    ...overrides,
  };
}

function summary(
  overrides: Partial<WorkoutImportRunSummary> = {},
): WorkoutImportRunSummary {
  return {
    id: RUN_ID,
    fileName: "strong.csv",
    startedAt: "2026-09-08T10:00:00.000Z",
    status: "completed",
    counts: { rowsSeen: 13, imported: 5, pending: 5, skipped: 0, failed: 3 },
    workouts: 2,
    sets: 5,
    ...overrides,
  };
}

function csvFile(): File {
  return new File(["Date,Workout Name\n"], "strong.csv", { type: "text/csv" });
}

type ScreenProps = {
  unitSystem?: "imperial" | "metric";
  initialRun?: InitialImportRun | null;
  createdExercise?: CreatedExerciseOffer | null;
};

/** What the page hands over for the address it was requested with, read now. */
function served(runId: string, answer: WorkoutImportRun | null): InitialImportRun {
  return { runId, run: answer, loadedAt: Date.now() };
}

function renderScreen(props: ScreenProps = {}): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      // The app's clients hold an answer for a minute
      // (`src/lib/query/client.ts`); "reads nothing twice" is a claim
      // about that configuration, not about an always-stale cache.
      queries: { retry: false, staleTime: 60_000 },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <ImportScreen
        unitSystem={props.unitSystem ?? "imperial"}
        initialRun={props.initialRun ?? null}
        createdExercise={props.createdExercise ?? null}
      />
      <Sheets />
    </QueryClientProvider>,
  );
  return client;
}

/**
 * Lets the effects and the mutations they might start run to the end, so an
 * assertion that nothing was sent is about the screen settled, not about the
 * instant after it rendered.
 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

const JUST_CREATED: CreatedExerciseOffer = {
  runId: RUN_ID,
  exerciseId: CREATED_ID,
  name: "Cable Woodchopper Pro",
  sourceName: "Cable Woodchopper Pro",
};

const CREATED_ADDRESS = `/history/import?run=${RUN_ID}&sourceName=Cable+Woodchopper+Pro&created=${CREATED_ID}`;

/** Puts the document on `path`, as a person arriving by that address would. */
function visit(path: string): void {
  window.history.replaceState(null, "", path);
}

/** Chooses the fixture and submits it, leaving the summary on screen. */
async function upload(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.upload(screen.getByTestId("import-file"), csvFile());
  await user.click(screen.getByTestId("import-submit"));
  await screen.findByTestId("import-summary");
}

const nativePush = window.history.pushState.bind(window.history);
const nativeReplace = window.history.replaceState.bind(window.history);

beforeEach(() => {
  // The App Router re-renders on these two; the mock above listens for this.
  vi.spyOn(window.history, "pushState").mockImplementation((...args) => {
    nativePush(...args);
    window.dispatchEvent(new Event("test:locationchange"));
  });
  vi.spyOn(window.history, "replaceState").mockImplementation((...args) => {
    nativeReplace(...args);
    window.dispatchEvent(new Event("test:locationchange"));
  });
  visit("/history/import");

  api.postWorkoutImport.mockResolvedValue(run());
  api.findWorkoutImport.mockResolvedValue(run());
  api.postWorkoutImportMapping.mockResolvedValue(
    run({
      counts: { rowsSeen: 13, imported: 10, pending: 0, skipped: 0, failed: 3 },
      pendingNames: [],
    }),
  );
  api.deleteWorkoutImportRun.mockResolvedValue(undefined);
  api.listWorkoutImportRuns.mockResolvedValue({ runs: [], nextCursor: null });
});

afterEach(() => {
  onlineManager.setOnline(true);
  resetUi();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("choosing a file", () => {
  it("will not upload before a file is chosen", async () => {
    const user = userEvent.setup();
    renderScreen();

    expect(screen.getByTestId("import-submit").getAttribute("disabled")).not.toBeNull();

    await user.upload(screen.getByTestId("import-file"), csvFile());

    expect(screen.getByTestId("import-submit").getAttribute("disabled")).toBeNull();
  });

  it("uploads the file in the unit the profile works in", async () => {
    const user = userEvent.setup();
    renderScreen({ unitSystem: "imperial" });

    await upload(user);

    expect(api.postWorkoutImport).toHaveBeenCalledTimes(1);
    const [body] = api.postWorkoutImport.mock.calls[0] as [
      { file: File; unit: string },
    ];
    expect(body.file.name).toBe("strong.csv");
    expect(body.unit).toBe("lb");
  });

  it("starts a metric profile on kilograms", async () => {
    const user = userEvent.setup();
    renderScreen({ unitSystem: "metric" });

    await upload(user);

    const [body] = api.postWorkoutImport.mock.calls[0] as [{ unit: string }];
    expect(body.unit).toBe("kg");
  });

  it("uploads in the unit the person chose instead", async () => {
    const user = userEvent.setup();
    renderScreen({ unitSystem: "imperial" });

    await user.click(
      within(screen.getByTestId("import-unit")).getByTestId("pick-import-unit-kg"),
    );
    await upload(user);

    const [body] = api.postWorkoutImport.mock.calls[0] as [{ unit: string }];
    expect(body.unit).toBe("kg");
  });

  it("says a file is too large in the words the person needs", async () => {
    const user = userEvent.setup();
    api.postWorkoutImport.mockRejectedValue(
      new WorkoutImportError(413, "That file is larger than an import accepts.", null),
    );
    renderScreen();

    await user.upload(screen.getByTestId("import-file"), csvFile());
    await user.click(screen.getByTestId("import-submit"));

    const error = await screen.findByTestId("import-error");
    expect(error.textContent).toContain("5 MB");
    expect(screen.queryByTestId("import-summary")).toBeNull();
    expect(window.location.search).toBe("");
  });

  it("passes on the reason the server gave for refusing a file", async () => {
    const user = userEvent.setup();
    api.postWorkoutImport.mockRejectedValue(
      new WorkoutImportError(
        409,
        "You have already imported that file.",
        "already_imported",
      ),
    );
    renderScreen();

    await user.upload(screen.getByTestId("import-file"), csvFile());
    await user.click(screen.getByTestId("import-submit"));

    expect((await screen.findByTestId("import-error")).textContent).toContain(
      "already imported",
    );
  });
});

describe("the address of a run", () => {
  it("writes the run's own address once an upload succeeds, and reads nothing twice", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);

    expect(window.location.pathname).toBe("/history/import");
    expect(window.location.search).toBe(`?run=${RUN_ID}`);
    // The upload's answer is the run: the screen shows it from the cache it
    // primed rather than asking the server for what it was just told.
    expect(api.findWorkoutImport).not.toHaveBeenCalled();
  });

  it("opens the run the server loaded for the address it was given", async () => {
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, run()) });

    expect(screen.getByTestId("import-summary")).toBeDefined();
    expect(screen.getByTestId("import-mapping-cable-woodchopper-pro")).toBeDefined();
    expect(api.findWorkoutImport).not.toHaveBeenCalled();
    expect(api.listWorkoutImportRuns).not.toHaveBeenCalled();
  });

  it("says a run is not here, and names nothing, when the server found none", async () => {
    visit(`/history/import?run=${OTHER_RUN_ID}`);
    renderScreen({ initialRun: served(OTHER_RUN_ID, null) });

    const missing = screen.getByTestId("import-run-missing");
    expect(missing.textContent).not.toContain("strong.csv");
    expect(screen.queryByTestId("import-summary")).toBeNull();
    const back = within(missing).getByTestId("import-run-missing-back");
    expect(back.getAttribute("href")).toBe("/history/import");
    expect(back.textContent).toBe("All imports");
    expect(api.findWorkoutImport).not.toHaveBeenCalled();
  });

  it("says it could not open a run the server refused to read, with the way back", async () => {
    visit(`/history/import?run=${RUN_ID}`);
    api.findWorkoutImport.mockRejectedValue(
      new WorkoutImportError(403, "You are signed in as someone else.", null),
    );
    renderScreen();

    const back = await screen.findByTestId("import-run-error-back");
    expect(
      screen.getByRole("heading", { name: "Could not open this import" }),
    ).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain(
      "signed in as someone else",
    );
    expect(back.textContent).toBe("All imports");
    expect(back.getAttribute("href")).toBe("/history/import");
  });

  it("says a run is loading where a screen reader hears it", () => {
    visit(`/history/import?run=${RUN_ID}`);
    api.findWorkoutImport.mockReturnValue(new Promise(() => undefined));
    renderScreen();

    const loading = screen.getByTestId("import-run-loading");
    expect(loading.getAttribute("role")).toBe("status");
    expect(loading.textContent).toBe("Loading the import\u2026");
  });

  it("reads a run again once its cached copy is gone, rather than reviving the page's as fresh", async () => {
    const user = userEvent.setup();
    visit(`/history/import?run=${RUN_ID}`);
    const client = renderScreen({ initialRun: served(RUN_ID, run()) });
    expect(api.findWorkoutImport).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("import-all-runs"));
    await screen.findByTestId("import-no-runs");

    // Eleven minutes on, the cache has let the run go, as it does after ten.
    // What the page loaded is that old too, and must not pass for fresh.
    const now = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => now() + 11 * 60_000);
    client.removeQueries({ queryKey: importKeys.run(RUN_ID), exact: true });

    act(() => {
      window.history.back();
    });
    expect(await screen.findByTestId("import-summary")).toBeDefined();
    await waitFor(() => {
      expect(api.findWorkoutImport).toHaveBeenCalledTimes(1);
    });
    expect(api.findWorkoutImport).toHaveBeenCalledWith(RUN_ID, expect.anything());
  });

  it("never shows the run the page was loaded with under another run's address", async () => {
    const user = userEvent.setup();
    visit(`/history/import?run=${RUN_ID}`);
    api.listWorkoutImportRuns.mockResolvedValue({
      runs: [summary({ id: OTHER_RUN_ID, fileName: "older.csv" })],
      nextCursor: null,
    });
    let answer: (value: WorkoutImportRun) => void = () => undefined;
    api.findWorkoutImport.mockImplementation(
      () =>
        new Promise<WorkoutImportRun>((resolve) => {
          answer = resolve;
        }),
    );
    renderScreen({ initialRun: served(RUN_ID, run()) });

    await user.click(screen.getByTestId("import-all-runs"));
    await user.click(await screen.findByTestId(`import-recent-run-${OTHER_RUN_ID}`));

    expect(window.location.search).toBe(`?run=${OTHER_RUN_ID}`);
    // The page's answer describes the run it was opened on. This one is still
    // being read, and says so rather than borrowing it.
    expect(screen.getByTestId("import-run-loading")).toBeDefined();
    expect(screen.queryByTestId("import-summary")).toBeNull();

    act(() => {
      answer(
        run({
          id: OTHER_RUN_ID,
          fileName: "older.csv",
          counts: { rowsSeen: 4, imported: 4, pending: 0, skipped: 0, failed: 0 },
          pendingNames: [],
          problems: [],
          sessions: [],
        }),
      );
    });
    expect((await screen.findByTestId("import-counts")).textContent).toContain(
      "4 rows read",
    );
    expect(api.findWorkoutImport).toHaveBeenCalledWith(OTHER_RUN_ID, expect.anything());
  });

  it("rewrites an upper-case run id to the run's one address, keeping the rest", () => {
    visit(
      `/history/import?run=${RUN_ID.toUpperCase()}&sourceName=Row&created=${CREATED_ID}`,
    );
    renderScreen({ initialRun: served(RUN_ID, run()) });

    expect(window.location.search).toBe(
      `?run=${RUN_ID}&sourceName=Row&created=${CREATED_ID}`,
    );
    expect(window.history.pushState).not.toHaveBeenCalled();
    expect(screen.getByTestId("import-summary")).toBeDefined();
  });

  it("treats an address that is not a run id as a run that is not here", () => {
    visit("/history/import?run=../../settings");
    renderScreen();

    expect(screen.getByTestId("import-run-missing")).toBeDefined();
    expect(api.findWorkoutImport).not.toHaveBeenCalled();
    expect(api.listWorkoutImportRuns).not.toHaveBeenCalled();
  });

  it("reads a run it was not handed, and shows no such run as not here", async () => {
    visit(`/history/import?run=${OTHER_RUN_ID}`);
    api.findWorkoutImport.mockResolvedValue(null);
    renderScreen();

    expect(await screen.findByTestId("import-run-missing")).toBeDefined();
    expect(api.findWorkoutImport).toHaveBeenCalledWith(OTHER_RUN_ID, expect.anything());
  });
});

describe("finding an import again", () => {
  it("lists the runs still waiting on a name, and every recent one", async () => {
    api.listWorkoutImportRuns.mockImplementation((filter: string) =>
      Promise.resolve({
        runs:
          filter === "pending"
            ? [summary()]
            : [summary(), summary({ id: OTHER_RUN_ID, fileName: "older.csv" })],
        nextCursor: null,
      }),
    );
    renderScreen();

    const pending = await screen.findByTestId("import-pending-runs");
    const waiting = within(pending).getByTestId(`import-pending-run-${RUN_ID}`);
    expect(waiting.textContent).toContain("strong.csv");
    expect(waiting.textContent).toContain("5 waiting for an answer");
    expect(waiting.getAttribute("href")).toBe(`/history/import?run=${RUN_ID}`);

    const recent = screen.getByTestId("import-recent-runs");
    expect(within(recent).getAllByTestId(/^import-recent-run-/)).toHaveLength(2);
    expect(api.listWorkoutImportRuns).toHaveBeenCalledWith(
      "pending",
      null,
      expect.anything(),
    );
    expect(api.listWorkoutImportRuns).toHaveBeenCalledWith(
      "recent",
      null,
      expect.anything(),
    );
  });

  it("says the lists are loading where a screen reader hears it", () => {
    api.listWorkoutImportRuns.mockReturnValue(new Promise(() => undefined));
    renderScreen();

    const recent = screen.getByTestId("import-recent-runs");
    expect(within(recent).getByRole("status").textContent).toBe("Loading\u2026");
  });

  it("says so when there is nothing to list", async () => {
    renderScreen();

    expect(await screen.findByTestId("import-no-runs")).toBeDefined();
    expect(screen.queryByTestId("import-pending-runs")).toBeNull();
  });

  it("asks for the next page with the cursor the last one gave", async () => {
    const user = userEvent.setup();
    api.listWorkoutImportRuns.mockImplementation(
      (filter: string, cursor: string | null) =>
        Promise.resolve(
          filter === "pending"
            ? { runs: [], nextCursor: null }
            : cursor === null
              ? { runs: [summary()], nextCursor: "cursor-2" }
              : {
                  runs: [summary({ id: OTHER_RUN_ID, fileName: "older.csv" })],
                  nextCursor: null,
                },
        ),
    );
    renderScreen();

    await user.click(await screen.findByTestId("import-recent-runs-more"));

    await waitFor(() => {
      expect(screen.getAllByTestId(/^import-recent-run-/)).toHaveLength(2);
    });
    expect(api.listWorkoutImportRuns).toHaveBeenCalledWith(
      "recent",
      "cursor-2",
      expect.anything(),
    );
    // The last page says there is no more, so there is no button.
    expect(screen.queryByTestId("import-recent-runs-more")).toBeNull();
  });

  it("starts the list again from page one when a cursor is refused", async () => {
    const user = userEvent.setup();
    api.listWorkoutImportRuns.mockImplementation(
      (filter: string, cursor: string | null) => {
        if (filter === "pending")
          return Promise.resolve({ runs: [], nextCursor: null });
        if (cursor === null) {
          return Promise.resolve({ runs: [summary()], nextCursor: "retired-cursor" });
        }
        return Promise.reject(
          new WorkoutImportError(
            400,
            "That page of imports cannot be continued.",
            null,
          ),
        );
      },
    );
    renderScreen();

    await user.click(await screen.findByTestId("import-recent-runs-more"));

    // A cursor dies when the server's secret rotates; the answer is the first
    // page again, not an error about something the person never saw.
    await waitFor(() => {
      const recentCalls = api.listWorkoutImportRuns.mock.calls.filter(
        ([filter]) => filter === "recent",
      );
      expect(recentCalls.map(([, cursor]) => cursor as string | null)).toEqual([
        null,
        "retired-cursor",
        null,
      ]);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId(/^import-recent-run-/)).toHaveLength(1);
    });
    expect(screen.queryByTestId("import-list-error")).toBeNull();

    // Settled, and still three: one restart, not a list that keeps asking.
    await settle();
    expect(
      api.listWorkoutImportRuns.mock.calls.filter(([filter]) => filter === "recent"),
    ).toHaveLength(3);
  });

  it("opens a listed run in place, and back and forward keep the selection", async () => {
    const user = userEvent.setup();
    api.listWorkoutImportRuns.mockImplementation((filter: string) =>
      Promise.resolve({
        runs: filter === "pending" ? [summary()] : [summary()],
        nextCursor: null,
      }),
    );
    renderScreen();

    await user.click(await screen.findByTestId(`import-pending-run-${RUN_ID}`));

    expect(window.location.search).toBe(`?run=${RUN_ID}`);
    expect(await screen.findByTestId("import-summary")).toBeDefined();
    expect(api.findWorkoutImport).toHaveBeenCalledTimes(1);

    act(() => {
      window.history.back();
    });
    await waitFor(() => {
      expect(window.location.search).toBe("");
    });
    expect(await screen.findByTestId("import-recent-runs")).toBeDefined();
    expect(screen.queryByTestId("import-summary")).toBeNull();

    act(() => {
      window.history.forward();
    });
    expect(await screen.findByTestId("import-summary")).toBeDefined();
    expect(window.location.search).toBe(`?run=${RUN_ID}`);
    // Coming back is a cache read, not a second request for the same run.
    expect(api.findWorkoutImport).toHaveBeenCalledTimes(1);
  });

  it("goes back to the list from a run", async () => {
    const user = userEvent.setup();
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, run()) });

    await user.click(screen.getByTestId("import-all-runs"));

    expect(window.location.search).toBe("");
    expect(await screen.findByTestId("import-no-runs")).toBeDefined();
  });
});

describe("the summary", () => {
  it("leads with the counts", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);

    const counts = screen.getByTestId("import-counts").textContent ?? "";
    expect(counts).toContain("13 rows read");
    expect(counts).toContain("5 imported");
    expect(counts).toContain("3 reported");
  });

  it("lists the workouts it wrote, each labelled as imported", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);

    const session = screen.getByTestId(`import-session-${SESSION_ID}`);
    expect(session.textContent).toContain("Leg Day");
    expect(session.textContent).toContain("3 sets");
    expect(within(session).getByTestId(`history-imported-${SESSION_ID}`)).toBeDefined();

    // One row per written workout and nothing else under that prefix: the
    // workouts still waiting for an answer are not in this list, and counting by
    // the prefix is how the browser journey tells the two apart.
    expect(screen.getAllByTestId(/^import-session-/)).toHaveLength(1);
  });

  it("says what each reported row was, by row number", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);

    expect(screen.getByTestId("import-problem-5").textContent).toContain(
      "A rest timer, not a set.",
    );
  });

  it("says so when nothing is waiting for an answer", async () => {
    const user = userEvent.setup();
    const complete = run({
      counts: { rowsSeen: 13, imported: 10, pending: 0, skipped: 0, failed: 3 },
      pendingNames: [],
    });
    api.postWorkoutImport.mockResolvedValue(complete);
    api.findWorkoutImport.mockResolvedValue(complete);
    renderScreen();

    await upload(user);

    expect(screen.getByTestId("import-nothing-pending")).toBeDefined();
    expect(screen.queryByTestId("import-mapping-cable-woodchopper-pro")).toBeNull();
  });
});

describe("reading an assisted exercise's weight", () => {
  const QUESTION = {
    sourceName: "Band Assisted Pull Up",
    slug: "band-assisted-pull-up",
    exerciseName: "Superband Assisted Bar Chin Up",
    rows: 3,
    sampleWeight: { kg: 20.41, unit: "lb" as const },
  };

  /** A run whose only wait is the weight of one assisted name. */
  function asking(overrides: Partial<WorkoutImportRun> = {}): WorkoutImportRun {
    return run({
      counts: { rowsSeen: 13, imported: 7, pending: 3, skipped: 0, failed: 3 },
      pendingNames: [],
      pendingAssisted: [QUESTION],
      ...overrides,
    });
  }

  function answered(): WorkoutImportRun {
    return run({
      counts: { rowsSeen: 13, imported: 10, pending: 0, skipped: 0, failed: 3 },
      pendingNames: [],
      pendingAssisted: [],
    });
  }

  beforeEach(() => {
    api.postWorkoutImportAssistedWeight.mockResolvedValue(answered());
  });

  it("asks which exercise the name became, how many sets list a weight, and an example", () => {
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });

    const row = screen.getByTestId("import-assisted-band-assisted-pull-up");
    expect(row.textContent).toContain("Band Assisted Pull Up");
    expect(row.textContent).toContain("Superband Assisted Bar Chin Up");
    expect(row.textContent).toContain("3 sets list a weight, such as 45 lb.");
    expect(
      within(row).getByTestId("import-assisted-help-band-assisted-pull-up"),
    ).toBeDefined();
    expect(
      within(row).getByTestId("import-assisted-omit-band-assisted-pull-up"),
    ).toBeDefined();
  });

  it("says one set lists a weight, not that one set list it", () => {
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({
      initialRun: served(
        RUN_ID,
        asking({ pendingAssisted: [{ ...QUESTION, rows: 1 }] }),
      ),
    });

    const row = screen.getByTestId("import-assisted-band-assisted-pull-up");
    expect(row.textContent).toContain("1 set lists a weight, such as 45 lb.");
  });

  it("uses the app's word for the help an assisted exercise records", () => {
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });

    const row = screen.getByTestId("import-assisted-band-assisted-pull-up");
    expect(row.textContent).toContain("The number is the assistance");
    expect(row.textContent).not.toMatch(/\bhelp\b/);
    expect(row.textContent).not.toContain("\u2014");
  });

  it("ties each question's buttons to its own exercise", () => {
    const second = {
      ...QUESTION,
      sourceName: "Machine Assisted Dip",
      slug: "machine-assisted-dip",
      exerciseName: "Assisted Triceps Dip",
    };
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({
      initialRun: served(RUN_ID, asking({ pendingAssisted: [QUESTION, second] })),
    });

    for (const question of [QUESTION, second]) {
      const row = screen.getByTestId(`import-assisted-${question.slug}`);
      const group = within(row).getByRole("group", { name: question.sourceName });
      expect(
        within(group).getByTestId(`import-assisted-help-${question.slug}`),
      ).toBeDefined();
      expect(
        within(group).getByTestId(`import-assisted-omit-${question.slug}`),
      ).toBeDefined();
    }
  });

  it("does not say the file is all in the library while a weight is still unread", () => {
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });

    expect(screen.queryByTestId("import-nothing-pending")).toBeNull();
    expect(screen.queryByTestId("import-pending")).toBeNull();
    expect(screen.getByTestId("import-pending-assisted")).toBeDefined();
  });

  it("asks nothing when no assisted name is waiting", () => {
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, run()) });

    expect(screen.queryByTestId("import-pending-assisted")).toBeNull();
  });

  it("posts that the number is the help", async () => {
    const user = userEvent.setup();
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });

    await user.click(screen.getByTestId("import-assisted-help-band-assisted-pull-up"));

    await waitFor(() => {
      expect(api.postWorkoutImportAssistedWeight).toHaveBeenCalledWith(RUN_ID, {
        sourceName: "Band Assisted Pull Up",
        answer: "help",
      });
    });
  });

  it("posts that the weight is left out", async () => {
    const user = userEvent.setup();
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });

    await user.click(screen.getByTestId("import-assisted-omit-band-assisted-pull-up"));

    await waitFor(() => {
      expect(api.postWorkoutImportAssistedWeight).toHaveBeenCalledWith(RUN_ID, {
        sourceName: "Band Assisted Pull Up",
        answer: "omit",
      });
    });
  });

  it("shows the run the answer produced without asking the server again", async () => {
    const user = userEvent.setup();
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });
    api.findWorkoutImport.mockClear();

    await user.click(screen.getByTestId("import-assisted-help-band-assisted-pull-up"));

    await waitFor(() => {
      expect(screen.getByTestId("import-counts").textContent).toContain("10 imported");
    });
    expect(screen.queryByTestId("import-assisted-band-assisted-pull-up")).toBeNull();
    expect(api.findWorkoutImport).not.toHaveBeenCalled();
  });

  it("answers once when the button is pressed twice before the screen catches up", async () => {
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });

    const button = screen.getByTestId("import-assisted-help-band-assisted-pull-up");
    act(() => {
      button.click();
      button.click();
    });

    await settle();
    expect(api.postWorkoutImportAssistedWeight).toHaveBeenCalledTimes(1);
  });

  it("lets a refused answer be tried again", async () => {
    const user = userEvent.setup();
    api.postWorkoutImportAssistedWeight.mockRejectedValueOnce(
      new WorkoutImportError(503, "The server is busy.", null),
    );
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });

    await user.click(screen.getByTestId("import-assisted-help-band-assisted-pull-up"));
    const row = screen.getByTestId("import-assisted-band-assisted-pull-up");
    await waitFor(() => {
      expect(row.textContent).toContain("The server is busy.");
    });

    await user.click(screen.getByTestId("import-assisted-help-band-assisted-pull-up"));

    await waitFor(() => {
      expect(screen.getByTestId("import-counts").textContent).toContain("10 imported");
    });
  });

  it.each([
    ["answered_differently", 409, "That weight was already answered another way."],
    ["unknown_name", 400, "That name is not waiting on an answer in this import."],
  ] as const)(
    "reads the run again, with the server's own sentence, when the refusal is %s",
    async (reason, status, message) => {
      const user = userEvent.setup();
      api.postWorkoutImportAssistedWeight.mockRejectedValueOnce(
        new WorkoutImportError(status, message, reason),
      );
      visit(`/history/import?run=${RUN_ID}`);
      renderScreen({ initialRun: served(RUN_ID, asking()) });
      api.findWorkoutImport.mockClear();
      api.findWorkoutImport.mockResolvedValue(asking());

      await user.click(
        screen.getByTestId("import-assisted-omit-band-assisted-pull-up"),
      );

      const row = screen.getByTestId("import-assisted-band-assisted-pull-up");
      await waitFor(() => {
        expect(row.textContent).toContain(message);
      });
      expect(row.textContent).not.toContain("confirm again");
      await waitFor(() => {
        expect(api.findWorkoutImport).toHaveBeenCalled();
      });
    },
  );

  it("shows a run discarded in another tab as not here", async () => {
    const user = userEvent.setup();
    api.postWorkoutImportAssistedWeight.mockRejectedValueOnce(
      new WorkoutImportError(404, "That import does not exist.", "not_found"),
    );
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, asking()) });

    await user.click(screen.getByTestId("import-assisted-omit-band-assisted-pull-up"));

    expect(await screen.findByTestId("import-run-missing")).toBeDefined();
  });
});

describe("answering a waiting name", () => {
  it("shows the name, how many sets wait on it, and what the ladder suggests", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);

    const row = screen.getByTestId("import-mapping-cable-woodchopper-pro");
    expect(row.textContent).toContain("Cable Woodchopper Pro");
    expect(row.textContent).toContain("2 sets carry this name.");
    expect(within(row).getByTestId(`import-match-${EXERCISE_ID}`)).toBeDefined();
  });

  it("says one set carries a name, not that one set carry it", () => {
    visit(`/history/import?run=${RUN_ID}`);
    const base = run();
    const [only] = base.pendingNames;
    if (only === undefined) throw new Error("The fixture run has a waiting name.");
    renderScreen({
      initialRun: served(RUN_ID, { ...base, pendingNames: [{ ...only, rows: 1 }] }),
    });

    const row = screen.getByTestId("import-mapping-cable-woodchopper-pro");
    expect(row.textContent).toContain("1 set carries this name.");
  });

  it("posts the suggestion the person picked", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);
    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));

    await waitFor(() => {
      expect(api.postWorkoutImportMapping).toHaveBeenCalledWith(RUN_ID, {
        sourceName: "Cable Woodchopper Pro",
        exerciseId: EXERCISE_ID,
      });
    });
  });

  it("shows the run the answer produced without asking the server again", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);
    api.findWorkoutImport.mockClear();

    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));

    await waitFor(() => {
      expect(screen.getByTestId("import-counts").textContent).toContain("10 imported");
    });
    expect(screen.queryByTestId("import-mapping-cable-woodchopper-pro")).toBeNull();
    expect(api.findWorkoutImport).not.toHaveBeenCalled();
  });

  it("does not let a read that started before an answer undo it", async () => {
    const user = userEvent.setup();
    let answer: (value: WorkoutImportRun) => void = () => undefined;
    api.postWorkoutImportMapping.mockImplementation(
      () =>
        new Promise<WorkoutImportRun>((resolve) => {
          answer = resolve;
        }),
    );
    let reread: (value: WorkoutImportRun) => void = () => undefined;
    api.findWorkoutImport.mockImplementation(
      () =>
        new Promise<WorkoutImportRun>((resolve) => {
          reread = resolve;
        }),
    );
    visit(`/history/import?run=${RUN_ID}`);
    const client = renderScreen({ initialRun: served(RUN_ID, run()) });

    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));
    // Read before the server saved the answer, answered after.
    act(() => {
      void client.refetchQueries({ queryKey: importKeys.run(RUN_ID) });
    });
    await waitFor(() => {
      expect(api.findWorkoutImport).toHaveBeenCalled();
    });
    act(() => {
      answer(
        run({
          counts: { rowsSeen: 13, imported: 10, pending: 0, skipped: 0, failed: 3 },
          pendingNames: [],
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId("import-counts").textContent).toContain("10 imported");
    });
    act(() => {
      reread(run());
    });

    await settle();
    expect(screen.getByTestId("import-counts").textContent).toContain("10 imported");
    expect(screen.queryByTestId("import-mapping-cable-woodchopper-pro")).toBeNull();
  });

  it("opens the library search for a name none of the suggestions fit", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);
    await user.click(screen.getByTestId("import-search-cable-woodchopper-pro"));

    expect(picker.open).toHaveBeenCalledTimes(1);

    // The picker answers with an exercise; the screen posts the same decision
    // it would have posted for a suggestion.
    const [onPick] = picker.open.mock.calls[0] as [(exercise: { id: string }) => void];
    onPick({ id: EXERCISE_ID });

    await waitFor(() => {
      expect(api.postWorkoutImportMapping).toHaveBeenCalledWith(RUN_ID, {
        sourceName: "Cable Woodchopper Pro",
        exerciseId: EXERCISE_ID,
      });
    });
  });

  it("sends a new movement to the library's form with this run and this name", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);

    const href =
      screen.getByTestId("import-create-cable-woodchopper-pro").getAttribute("href") ??
      "";
    const url = new URL(href, "http://localhost");
    expect(url.pathname).toBe("/library/new");
    expect([...url.searchParams.keys()]).toEqual(["importRun", "sourceName"]);
    expect(url.searchParams.get("importRun")).toBe(RUN_ID);
    expect(url.searchParams.get("sourceName")).toBe("Cable Woodchopper Pro");
  });

  it("offers an exercise just created for a name, and applies it only when chosen", async () => {
    const user = userEvent.setup();
    visit(CREATED_ADDRESS);
    renderScreen({ initialRun: served(RUN_ID, run()), createdExercise: JUST_CREATED });

    const row = screen.getByTestId("import-mapping-cable-woodchopper-pro");
    const offer = within(row).getByTestId(`import-created-${CREATED_ID}`);
    expect(offer.textContent).toContain("Cable Woodchopper Pro");
    expect(offer.textContent).toContain("Just created");
    // Creating the exercise is not an answer. Nothing is posted until the
    // person picks it, however long the screen is left, and the counts still
    // say the name is waiting.
    await settle();
    expect(api.postWorkoutImportMapping).not.toHaveBeenCalled();
    expect(screen.getByTestId("import-counts").textContent).toContain(
      "5 waiting for an answer",
    );

    await user.click(offer);

    await waitFor(() => {
      expect(api.postWorkoutImportMapping).toHaveBeenCalledWith(RUN_ID, {
        sourceName: "Cable Woodchopper Pro",
        exerciseId: CREATED_ID,
      });
    });
    await settle();
    expect(api.postWorkoutImportMapping).toHaveBeenCalledTimes(1);
  });

  it("offers it only on the row of the name it was made for", () => {
    visit(CREATED_ADDRESS);
    const [woodchopper] = run().pendingNames;
    if (woodchopper === undefined) throw new Error("the fixture waits on one name");
    renderScreen({
      initialRun: served(
        RUN_ID,
        run({
          pendingNames: [
            woodchopper,
            { sourceName: "Sled Drag", slug: "sled-drag", rows: 1, matches: [] },
          ],
        }),
      ),
      createdExercise: JUST_CREATED,
    });

    expect(screen.getAllByTestId(`import-created-${CREATED_ID}`)).toHaveLength(1);
    expect(
      within(screen.getByTestId("import-mapping-cable-woodchopper-pro")).getByTestId(
        `import-created-${CREATED_ID}`,
      ),
    ).toBeDefined();
    expect(
      within(screen.getByTestId("import-mapping-sled-drag")).queryByTestId(
        `import-created-${CREATED_ID}`,
      ),
    ).toBeNull();
  });

  it("offers it only while the address still says it was just created", async () => {
    const user = userEvent.setup();
    visit(CREATED_ADDRESS);
    api.listWorkoutImportRuns.mockResolvedValue({
      runs: [summary()],
      nextCursor: null,
    });
    renderScreen({ initialRun: served(RUN_ID, run()), createdExercise: JUST_CREATED });
    expect(screen.getByTestId(`import-created-${CREATED_ID}`)).toBeDefined();

    await user.click(screen.getByTestId("import-all-runs"));
    await user.click(await screen.findByTestId(`import-recent-run-${RUN_ID}`));

    // The same run, opened from the list: the address no longer says anything
    // was just created, so nothing is offered as if it had been.
    expect(await screen.findByTestId("import-summary")).toBeDefined();
    expect(window.location.search).toBe(`?run=${RUN_ID}`);
    expect(screen.queryByTestId(`import-created-${CREATED_ID}`)).toBeNull();
  });

  it("answers once when the offer is pressed twice before the screen catches up", async () => {
    visit(CREATED_ADDRESS);
    renderScreen({ initialRun: served(RUN_ID, run()), createdExercise: JUST_CREATED });

    const offer = screen.getByTestId(`import-created-${CREATED_ID}`);
    act(() => {
      offer.click();
      offer.click();
    });

    await settle();
    expect(api.postWorkoutImportMapping).toHaveBeenCalledTimes(1);
  });

  it("lets a refused answer be tried again", async () => {
    const user = userEvent.setup();
    api.postWorkoutImportMapping.mockRejectedValueOnce(
      new WorkoutImportError(503, "The server is busy.", null),
    );
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, run()) });

    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));
    const row = screen.getByTestId("import-mapping-cable-woodchopper-pro");
    await waitFor(() => {
      expect(row.textContent).toContain("The server is busy.");
    });

    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));
    await waitFor(() => {
      expect(api.postWorkoutImportMapping).toHaveBeenCalledTimes(2);
    });
  });

  it("does not offer an exercise created for another run", () => {
    visit(CREATED_ADDRESS);
    renderScreen({
      initialRun: served(RUN_ID, run()),
      createdExercise: {
        runId: OTHER_RUN_ID,
        exerciseId: CREATED_ID,
        name: "Cable Woodchopper Pro",
        sourceName: "Cable Woodchopper Pro",
      },
    });

    expect(screen.queryByTestId(`import-created-${CREATED_ID}`)).toBeNull();
  });

  it("reports a refused answer under the name it was refused for", async () => {
    const user = userEvent.setup();
    api.postWorkoutImportMapping.mockRejectedValue(
      new WorkoutImportError(
        409,
        "An exercise with that name already exists in your library.",
        "slug_taken",
      ),
    );
    renderScreen();

    await upload(user);
    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));

    const row = screen.getByTestId("import-mapping-cable-woodchopper-pro");
    await waitFor(() => {
      expect(row.textContent).toContain("already exists");
    });
  });

  it("says the run is gone when an answer finds it discarded in another tab", async () => {
    const user = userEvent.setup();
    api.postWorkoutImportMapping.mockRejectedValue(
      new WorkoutImportError(404, "That import does not exist.", "not_found"),
    );
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, run()) });

    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));

    const missing = await screen.findByTestId("import-run-missing");
    expect(screen.queryByTestId("import-summary")).toBeNull();

    await user.click(within(missing).getByTestId("import-run-missing-back"));
    expect(window.location.search).toBe("");
    expect(await screen.findByTestId("import-no-runs")).toBeDefined();
  });
});

describe("discarding an import", () => {
  /** A run that wrote two workouts, five sets in all, from thirteen rows. */
  function written(overrides: Partial<WorkoutImportRun> = {}): WorkoutImportRun {
    return run({
      sessions: [
        {
          id: SESSION_ID,
          title: "Leg Day",
          startedAt: "2026-08-05T23:03:00.000Z",
          setCount: 3,
        },
        {
          id: SECOND_SESSION_ID,
          title: "Push Day",
          startedAt: "2026-08-03T12:12:00.000Z",
          setCount: 2,
        },
      ],
      ...overrides,
    });
  }

  function openRun(answer: WorkoutImportRun = written()): QueryClient {
    visit(`/history/import?run=${answer.id}`);
    return renderScreen({ initialRun: served(answer.id, answer) });
  }

  function confirmation(): HTMLElement {
    return screen.getByTestId("import-discard-confirm");
  }

  function confirmButton(): HTMLButtonElement {
    return screen.getByTestId("import-discard-confirmed") as HTMLButtonElement;
  }

  it("asks first, and the first tap sends nothing", async () => {
    const user = userEvent.setup();
    openRun();

    await user.click(screen.getByTestId("import-discard"));

    const sheet = confirmation();
    expect(sheet.closest('[role="dialog"]')).not.toBeNull();
    expect(within(sheet).getByTestId("import-discard-file").textContent).toBe(
      "strong.csv",
    );
    // What the run wrote, not what the file held: thirteen rows became two
    // workouts of five sets, and those are what a discard deletes.
    const counts = within(sheet).getByTestId("import-discard-counts").textContent;
    expect(counts).toBe("2 workouts and 5 sets will be deleted from your history.");
    expect(sheet.textContent).not.toContain("13");
    expect(sheet.textContent).toContain("This cannot be undone.");
    expect(sheet.textContent).toContain("Records they set go back to your next best.");
    expect(sheet.textContent).toContain("Remembered exercise mappings remain.");

    await settle();
    expect(api.deleteWorkoutImportRun).not.toHaveBeenCalled();
  });

  it("says a run that wrote nothing has nothing to delete from history", async () => {
    const user = userEvent.setup();
    openRun(written({ sessions: [] }));

    await user.click(screen.getByTestId("import-discard"));

    expect(screen.getByTestId("import-discard-counts").textContent).toBe(
      "No workouts have been written from it yet.",
    );
    expect(confirmation().textContent).not.toContain("Records");
  });

  it("moves focus into the confirmation, onto the way out, and labels the discard", async () => {
    const user = userEvent.setup();
    openRun();

    await user.click(screen.getByTestId("import-discard"));

    const cancel = screen.getByTestId("import-discard-cancel");
    await waitFor(() => {
      expect(document.activeElement).toBe(cancel);
    });
    const confirm = confirmButton();
    expect(confirm.textContent).toBe("Discard import");
    // The order every destructive confirmation uses: the delete on top, the
    // way out under it, and focus on the way out.
    expect(
      confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Discard this import?" })).toBe(
      confirmation().closest('[role="dialog"]'),
    );
    // The counts and the warning are what a screen reader hears with the
    // button, so nobody confirms a number they were never told.
    const described = (confirm.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(described).toContain("2 workouts and 5 sets");
    expect(described).toContain("This cannot be undone.");
    // The way out carries the same, so it is heard wherever focus starts.
    expect(cancel.getAttribute("aria-describedby")).toBe(
      confirm.getAttribute("aria-describedby"),
    );
  });

  it("sends nothing when Enter is held on the button that opened it", async () => {
    const user = userEvent.setup();
    openRun();
    const trigger = screen.getByTestId("import-discard");
    trigger.focus();

    // The press that opens the confirmation keeps repeating inside it.
    await user.keyboard("{Enter>15/}");
    await settle();

    expect(api.deleteWorkoutImportRun).not.toHaveBeenCalled();
  });

  it("keeps the run when the confirmation is cancelled, escaped or dismissed", async () => {
    const user = userEvent.setup();
    openRun();
    const trigger = screen.getByTestId("import-discard");

    await user.click(trigger);
    await user.click(screen.getByTestId("import-discard-cancel"));
    expect(screen.queryByTestId("import-discard-confirm")).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });

    await user.click(trigger);
    confirmation();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("import-discard-confirm")).toBeNull();

    await user.click(trigger);
    confirmation();
    const backdrop = document.querySelector('[data-testid="sheet-backdrop"]');
    if (backdrop === null) throw new Error("the confirmation has no backdrop");
    fireEvent.click(backdrop);
    expect(screen.queryByTestId("import-discard-confirm")).toBeNull();

    await settle();
    expect(api.deleteWorkoutImportRun).not.toHaveBeenCalled();
    expect(screen.getByTestId("import-summary")).toBeDefined();
    expect(window.location.search).toBe(`?run=${RUN_ID}`);
  });

  it("opens one confirmation however fast the button is pressed", async () => {
    openRun();
    const trigger = screen.getByTestId("import-discard");

    act(() => {
      trigger.click();
      trigger.click();
    });

    await settle();
    expect(screen.getAllByTestId("import-discard-confirm")).toHaveLength(1);
  });

  it("deletes the run once when the confirmation is pressed twice before the screen catches up", async () => {
    const user = userEvent.setup();
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    const confirm = confirmButton();
    act(() => {
      confirm.click();
      confirm.click();
    });

    await settle();
    expect(api.deleteWorkoutImportRun).toHaveBeenCalledTimes(1);
    expect(api.deleteWorkoutImportRun).toHaveBeenCalledWith(RUN_ID, {
      workouts: 2,
      sets: 5,
    });
  });

  it("deletes the run it was opened for, even after the address moves to another", async () => {
    const user = userEvent.setup();
    api.findWorkoutImport.mockImplementation((runId: string) =>
      Promise.resolve(
        runId === OTHER_RUN_ID
          ? run({ id: OTHER_RUN_ID, fileName: "older.csv", sessions: [] })
          : written(),
      ),
    );
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    act(() => {
      window.history.pushState(null, "", `/history/import?run=${OTHER_RUN_ID}`);
    });
    await waitFor(() => {
      expect(api.findWorkoutImport).toHaveBeenCalledWith(
        OTHER_RUN_ID,
        expect.anything(),
      );
    });

    // Still the run it was opened for, by name and by what it wrote.
    expect(screen.getByTestId("import-discard-file").textContent).toBe("strong.csv");
    expect(screen.getByTestId("import-discard-counts").textContent).toContain(
      "2 workouts and 5 sets",
    );

    await user.click(confirmButton());

    await waitFor(() => {
      expect(screen.queryByTestId("import-discard-confirm")).toBeNull();
    });
    expect(api.deleteWorkoutImportRun).toHaveBeenCalledTimes(1);
    expect(api.deleteWorkoutImportRun).toHaveBeenCalledWith(RUN_ID, {
      workouts: 2,
      sets: 5,
    });
    // The address names another run now, and that one is not gone.
    expect(window.location.search).toBe(`?run=${OTHER_RUN_ID}`);
  });

  it("keeps the run and says why when the discard is refused, and lets it be tried again", async () => {
    const user = userEvent.setup();
    api.deleteWorkoutImportRun.mockRejectedValueOnce(
      new WorkoutImportError(503, "The server is busy.", null),
    );
    const client = openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    const error = await screen.findByTestId("import-discard-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toContain("The server is busy.");
    expect(confirmation()).toBeDefined();
    expect(confirmButton().disabled).toBe(false);
    expect(window.location.search).toBe(`?run=${RUN_ID}`);
    expect(client.getQueryData(importKeys.run(RUN_ID))).not.toBeNull();
    expect(router.refresh).not.toHaveBeenCalled();

    await user.click(confirmButton());
    await waitFor(() => {
      expect(api.deleteWorkoutImportRun).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(window.location.search).toBe("");
    });
  });

  it("reads fresh counts and asks to confirm again when the run changed underneath it", async () => {
    const user = userEvent.setup();
    api.deleteWorkoutImportRun.mockRejectedValueOnce(
      new WorkoutImportError(409, "Conflict.", "changed"),
    );
    // What the other tab left the run holding: a third workout, five more sets.
    const grown = written({
      sessions: [
        ...written().sessions,
        {
          id: "01936b3c-0000-7000-8000-0000000e0008",
          title: "Conditioning",
          startedAt: "2026-08-07T11:30:00.000Z",
          setCount: 5,
        },
      ],
    });
    api.findWorkoutImport.mockResolvedValueOnce(grown);
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    expect((await screen.findByTestId("import-discard-error")).textContent).toBe(
      "This import changed since you opened it. Check the numbers and confirm again.",
    );
    expect(api.deleteWorkoutImportRun).toHaveBeenNthCalledWith(1, RUN_ID, {
      workouts: 2,
      sets: 5,
    });
    // Read again rather than left showing what it deleted, or refused to.
    await waitFor(() => {
      expect(screen.getByTestId("import-discard-counts").textContent).toBe(
        "3 workouts and 10 sets will be deleted from your history.",
      );
    });
    expect(confirmation()).toBeDefined();

    api.deleteWorkoutImportRun.mockResolvedValueOnce(undefined);
    await user.click(confirmButton());

    await waitFor(() => {
      expect(screen.queryByTestId("import-discard-confirm")).toBeNull();
    });
    expect(api.deleteWorkoutImportRun).toHaveBeenNthCalledWith(2, RUN_ID, {
      workouts: 3,
      sets: 10,
    });
  });

  it("waits for an answer still being saved, and states the counts it leaves", async () => {
    const user = userEvent.setup();
    let answer: (value: WorkoutImportRun) => void = () => undefined;
    api.postWorkoutImportMapping.mockImplementation(
      () =>
        new Promise<WorkoutImportRun>((resolve) => {
          answer = resolve;
        }),
    );
    openRun();

    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));
    await user.click(screen.getByTestId("import-discard"));

    expect(confirmButton().disabled).toBe(true);
    expect(screen.getByTestId("import-discard-waiting").getAttribute("role")).toBe(
      "status",
    );

    act(() => {
      answer(
        written({
          counts: { rowsSeen: 13, imported: 10, pending: 0, skipped: 0, failed: 3 },
          pendingNames: [],
          sessions: [
            ...written().sessions,
            {
              id: "01936b3c-0000-7000-8000-0000000e0007",
              title: "Conditioning",
              startedAt: "2026-08-07T11:30:00.000Z",
              setCount: 5,
            },
          ],
        }),
      );
    });

    await waitFor(() => {
      expect(confirmButton().disabled).toBe(false);
    });
    expect(screen.getByTestId("import-discard-counts").textContent).toBe(
      "3 workouts and 10 sets will be deleted from your history.",
    );
    expect(screen.queryByTestId("import-discard-waiting")).toBeNull();
    expect(api.deleteWorkoutImportRun).not.toHaveBeenCalled();
  });

  it("deletes the run, returns to the list, and refreshes what the run changed", async () => {
    const user = userEvent.setup();
    const client = renderScreen();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await upload(user);
    // The upload refreshes the lists too; only what the discard asks counts.
    invalidate.mockClear();
    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    await waitFor(() => {
      // The plain fixture this run uploaded to: one workout, three sets.
      expect(api.deleteWorkoutImportRun).toHaveBeenCalledWith(RUN_ID, {
        workouts: 1,
        sets: 3,
      });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("import-summary")).toBeNull();
    });
    expect(screen.queryByTestId("import-discard-confirm")).toBeNull();
    expect(window.location.search).toBe("");
    // Replaced, not pushed: the upload's entry is the only one written, so
    // back leads to where the person was before it, never to the gone run.
    expect(window.history.pushState).toHaveBeenCalledTimes(1);
    expect(vi.mocked(window.history.replaceState).mock.calls.at(-1)?.[2]).toBe(
      "/history/import",
    );
    expect(client.getQueryData(importKeys.run(RUN_ID))).toBeNull();

    // Its workouts leave the history and the stats, a record they held goes
    // back to the best that is left, and "last time" may name an older one.
    const invalidated = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(invalidated).toContainEqual(importKeys.lists());
    expect(invalidated).toContainEqual(statsKeys.all);
    expect(invalidated).toContainEqual(workoutKeys.snapshots());
    expect(router.refresh).toHaveBeenCalledTimes(1);
    // The device's own queue is not the server's history, and nothing here
    // touches it.
    expect(
      invalidated.some((key) => Array.isArray(key) && key.includes("pending-ops")),
    ).toBe(false);
  });

  it("holds the confirmation open while the discard is out, and closes it once the run is gone", async () => {
    const user = userEvent.setup();
    let done: () => void = () => undefined;
    api.deleteWorkoutImportRun.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          done = resolve;
        }),
    );
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    expect(confirmButton().textContent).toBe("Discarding…");
    expect(
      (screen.getByTestId("import-discard-cancel") as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.keyboard("{Escape}");
    const backdrop = document.querySelector('[data-testid="sheet-backdrop"]');
    if (backdrop === null) throw new Error("the confirmation has no backdrop");
    fireEvent.click(backdrop);
    await settle();
    expect(confirmation()).toBeDefined();

    act(() => {
      done();
    });

    await waitFor(() => {
      expect(screen.queryByTestId("import-discard-confirm")).toBeNull();
    });
    expect(window.location.search).toBe("");
    expect(api.deleteWorkoutImportRun).toHaveBeenCalledTimes(1);
  });

  it("lets go of the confirmation once a discard is refused, to be tried again or put away", async () => {
    const user = userEvent.setup();
    let refuse: (error: unknown) => void = () => undefined;
    api.deleteWorkoutImportRun.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          refuse = reject;
        }),
    );
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());
    // A browser drops focus to the page when the focused button is disabled;
    // jsdom keeps it there, so it is dropped by hand.
    act(() => {
      const away = document.createElement("button");
      document.body.append(away);
      away.focus();
      away.remove();
    });
    expect(document.activeElement).toBe(document.body);
    act(() => {
      refuse(new WorkoutImportError(500, "The import could not be discarded.", null));
    });

    await screen.findByTestId("import-discard-error");
    expect(
      (screen.getByTestId("import-discard-cancel") as HTMLButtonElement).disabled,
    ).toBe(false);
    await waitFor(() => {
      expect(document.activeElement).toBe(confirmButton());
    });

    await user.click(confirmButton());
    expect(api.deleteWorkoutImportRun).toHaveBeenCalledTimes(2);
    act(() => {
      refuse(new WorkoutImportError(500, "The import could not be discarded.", null));
    });
    await waitFor(() => {
      expect(confirmButton().disabled).toBe(false);
    });

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("import-discard-confirm")).toBeNull();
    expect(window.location.search).toBe(`?run=${RUN_ID}`);
  });

  it("fails at once with no connection, keeps the run, and never discards it later", async () => {
    const user = userEvent.setup();
    // What a browser with no network gives `fetch`.
    api.deleteWorkoutImportRun.mockRejectedValue(new TypeError("Failed to fetch"));
    const client = openRun();
    act(() => {
      onlineManager.setOnline(false);
    });

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    const error = await screen.findByTestId("import-discard-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toBe(
      "Discarding an import needs a connection. Reconnect and try again.",
    );
    expect(confirmButton().textContent).toBe("Discard import");
    expect(confirmButton().disabled).toBe(false);

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("import-discard-confirm")).toBeNull();

    act(() => {
      onlineManager.setOnline(true);
    });
    await settle();
    expect(api.deleteWorkoutImportRun).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe(`?run=${RUN_ID}`);
    expect(client.getQueryData(importKeys.run(RUN_ID))).not.toBeNull();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("says in plain words when CycleFit could not be reached", async () => {
    const user = userEvent.setup();
    api.deleteWorkoutImportRun.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    expect((await screen.findByTestId("import-discard-error")).textContent).toBe(
      "Could not reach CycleFit. Check your connection and try again.",
    );
  });

  it("says in plain words when a proxy answered for the server", async () => {
    const user = userEvent.setup();
    const actual = await vi.importActual<typeof ImportClient>("@/lib/imports/client");
    api.deleteWorkoutImportRun.mockImplementation(actual.deleteWorkoutImportRun);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html><body>Bad Gateway</body></html>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
    );
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    const error = await screen.findByTestId("import-discard-error");
    expect(error.textContent).toBe("Could not reach CycleFit. Try again in a moment.");
    expect(error.textContent).not.toContain("502");
  });

  it("gives no bare status when a proxy refused the request", async () => {
    const user = userEvent.setup();
    const actual = await vi.importActual<typeof ImportClient>("@/lib/imports/client");
    api.deleteWorkoutImportRun.mockImplementation(actual.deleteWorkoutImportRun);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html><body>Too Many Requests</body></html>", {
        status: 429,
        headers: { "content-type": "text/html" },
      }),
    );
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    const error = await screen.findByTestId("import-discard-error");
    expect(error.textContent).toBe(
      "Could not discard that import. Try again in a moment.",
    );
    expect(error.textContent).not.toContain("429");
  });

  it("does not mistake a bare proxy 409 for a run that changed", async () => {
    const user = userEvent.setup();
    const actual = await vi.importActual<typeof ImportClient>("@/lib/imports/client");
    api.deleteWorkoutImportRun.mockImplementation(actual.deleteWorkoutImportRun);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html><body>Conflict</body></html>", {
        status: 409,
        headers: { "content-type": "text/html" },
      }),
    );
    openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    const error = await screen.findByTestId("import-discard-error");
    // The app's own copy for a changed run, not the proxy's bare status: a 409
    // with no reason code is refused like any other status-only failure.
    expect(error.textContent).toBe(
      "Could not discard that import. Try again in a moment.",
    );
    expect(error.textContent).not.toContain("This import changed");
    expect(error.textContent).not.toContain("409");
  });

  it("waits while the run is read again, and says so", async () => {
    const user = userEvent.setup();
    let reread: (value: WorkoutImportRun) => void = () => undefined;
    api.findWorkoutImport.mockImplementation(
      () =>
        new Promise<WorkoutImportRun>((resolve) => {
          reread = resolve;
        }),
    );
    visit(`/history/import?run=${RUN_ID}`);
    // Older than the cache would keep, so the screen reads it again.
    renderScreen({
      initialRun: { runId: RUN_ID, run: written(), loadedAt: Date.now() - 120_000 },
    });

    await user.click(screen.getByTestId("import-discard"));

    expect(confirmButton().disabled).toBe(true);
    const waiting = screen.getByTestId("import-discard-waiting");
    expect(waiting.getAttribute("role")).toBe("status");
    expect(waiting.textContent).toBe("Checking this import…");

    act(() => {
      reread(written());
    });

    await waitFor(() => {
      expect(confirmButton().disabled).toBe(false);
    });
    expect(screen.queryByTestId("import-discard-waiting")).toBeNull();
    expect(api.deleteWorkoutImportRun).not.toHaveBeenCalled();
  });

  it("does not let a read that started before the discard bring the run back", async () => {
    const user = userEvent.setup();
    let done: () => void = () => undefined;
    api.deleteWorkoutImportRun.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          done = resolve;
        }),
    );
    let reread: (value: WorkoutImportRun) => void = () => undefined;
    api.findWorkoutImport.mockImplementation(
      () =>
        new Promise<WorkoutImportRun>((resolve) => {
          reread = resolve;
        }),
    );
    const client = openRun();
    // Something else still reading the run, so its read outlives the screen's.
    const reader = new QueryObserver(client, { queryKey: importKeys.run(RUN_ID) });
    const stopReading = reader.subscribe(() => undefined);

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());
    // Read before the server deleted it, answered after.
    act(() => {
      void client.refetchQueries({ queryKey: importKeys.run(RUN_ID) });
    });
    await waitFor(() => {
      expect(api.findWorkoutImport).toHaveBeenCalled();
    });

    act(() => {
      done();
    });
    await waitFor(() => {
      expect(screen.queryByTestId("import-discard-confirm")).toBeNull();
    });
    act(() => {
      reread(written());
    });

    await settle();
    stopReading();
    expect(client.getQueryData(importKeys.run(RUN_ID))).toBeNull();
  });

  it("treats a run already discarded elsewhere as gone", async () => {
    const user = userEvent.setup();
    api.deleteWorkoutImportRun.mockRejectedValue(
      new WorkoutImportError(404, "That import does not exist.", "not_found"),
    );
    const client = openRun();

    await user.click(screen.getByTestId("import-discard"));
    await user.click(confirmButton());

    await waitFor(() => {
      expect(window.location.search).toBe("");
    });
    expect(screen.queryByTestId("import-discard-confirm")).toBeNull();
    expect(client.getQueryData(importKeys.run(RUN_ID))).toBeNull();
    expect(api.deleteWorkoutImportRun).toHaveBeenCalledTimes(1);
  });
});

describe("where focus goes", () => {
  function focusedHeading(): string | null {
    const focused = document.activeElement;
    return focused?.tagName === "H2" ? focused.textContent : null;
  }

  it("leaves focus where it is on the first load", () => {
    visit(`/history/import?run=${RUN_ID}`);
    renderScreen({ initialRun: served(RUN_ID, run()) });

    expect(document.activeElement).toBe(document.body);
  });

  it("puts it on the new view's heading after each move in place", async () => {
    const user = userEvent.setup();
    api.listWorkoutImportRuns.mockResolvedValue({
      runs: [summary()],
      nextCursor: null,
    });
    renderScreen();

    // The link pressed leaves the page with the list. The run is still being
    // read then, so its heading takes focus when it arrives.
    await user.click(await screen.findByTestId(`import-recent-run-${RUN_ID}`));
    await waitFor(() => {
      expect(focusedHeading()).toBe("What the import read");
    });
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");

    await user.click(screen.getByTestId("import-all-runs"));
    await waitFor(() => {
      expect(focusedHeading()).toBe("Waiting for an answer");
    });
  });

  it("does not take focus back from what the person moved to while a run was read", async () => {
    const user = userEvent.setup();
    api.listWorkoutImportRuns.mockResolvedValue({
      runs: [summary()],
      nextCursor: null,
    });
    let answer: (value: WorkoutImportRun) => void = () => undefined;
    api.findWorkoutImport.mockImplementation(
      () =>
        new Promise<WorkoutImportRun>((resolve) => {
          answer = resolve;
        }),
    );
    renderScreen();

    await user.click(await screen.findByTestId(`import-recent-run-${RUN_ID}`));
    const file = screen.getByTestId("import-file");
    act(() => {
      file.focus();
    });
    act(() => {
      answer(run());
    });

    expect(await screen.findByTestId("import-summary")).toBeDefined();
    await settle();
    expect(document.activeElement).toBe(file);
  });

  it("puts it on the list's heading when leaving a run that is not here", async () => {
    const user = userEvent.setup();
    visit(`/history/import?run=${OTHER_RUN_ID}`);
    renderScreen({ initialRun: served(OTHER_RUN_ID, null) });

    await user.click(screen.getByTestId("import-run-missing-back"));
    await waitFor(() => {
      expect(focusedHeading()).toBe("Recent imports");
    });
  });
});

describe("reading one run", () => {
  function answer(status: number, body: unknown): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answers null for a run the server does not have for this user", async () => {
    const real = await vi.importActual<typeof ImportClient>("@/lib/imports/client");
    answer(404, {
      error: { code: "not_found", message: "That import does not exist." },
    });

    await expect(real.findWorkoutImport(OTHER_RUN_ID)).resolves.toBeNull();
  });

  it("still throws for any other refusal", async () => {
    const real = await vi.importActual<typeof ImportClient>("@/lib/imports/client");
    answer(500, { error: { code: "internal_error", message: "Something broke." } });

    await expect(real.findWorkoutImport(RUN_ID)).rejects.toBeInstanceOf(
      real.WorkoutImportError,
    );
  });
});

describe("the addresses the import screen reads", () => {
  it("reads a run id only when there is exactly one and it is a UUID", () => {
    expect(readImportRunSelection(undefined)).toEqual({ kind: "none" });
    expect(readImportRunSelection([])).toEqual({ kind: "none" });
    expect(readImportRunSelection(RUN_ID)).toEqual({ kind: "run", runId: RUN_ID });
    expect(readImportRunSelection(RUN_ID.toUpperCase())).toEqual({
      kind: "run",
      runId: RUN_ID,
    });
    expect(readImportRunSelection("not-a-run")).toEqual({ kind: "unreadable" });
    expect(readImportRunSelection([RUN_ID, OTHER_RUN_ID])).toEqual({
      kind: "unreadable",
    });
  });

  it("reads a return context only from a run id and a bounded name", () => {
    expect(readImportReturnContext(RUN_ID, "Cable Woodchopper Pro")).toEqual({
      runId: RUN_ID,
      sourceName: "Cable Woodchopper Pro",
    });
    expect(readImportReturnContext("https://evil.example", "Row")).toBeNull();
    expect(readImportReturnContext("../../settings", "Row")).toBeNull();
    expect(readImportReturnContext([RUN_ID, RUN_ID], "Row")).toBeNull();
    expect(readImportReturnContext(RUN_ID, undefined)).toBeNull();
    expect(readImportReturnContext(RUN_ID, "   ")).toBeNull();
    expect(readImportReturnContext(RUN_ID, ["Row", "Other"])).toBeNull();
    expect(readImportReturnContext(RUN_ID, "x".repeat(201))).toBeNull();
    expect(readImportReturnContext(undefined, "Row")).toBeNull();
  });

  it("reads a created exercise id only when it is one UUID", () => {
    expect(readImportExerciseId(CREATED_ID)).toBe(CREATED_ID);
    expect(readImportExerciseId("sled-push")).toBeNull();
    expect(readImportExerciseId([CREATED_ID, CREATED_ID])).toBeNull();
    expect(readImportExerciseId(undefined)).toBeNull();
  });

  it("builds only this app's own paths, from the validated fields alone", () => {
    const context = { runId: RUN_ID, sourceName: "Row & Press?/#x" };

    expect(importRunHref(RUN_ID)).toBe(`/history/import?run=${RUN_ID}`);

    const create = new URL(customExerciseHref(context), "http://localhost");
    expect(create.origin).toBe("http://localhost");
    expect(create.pathname).toBe("/library/new");
    expect(create.searchParams.get("sourceName")).toBe("Row & Press?/#x");
    expect(create.hash).toBe("");

    const back = new URL(importReturnHref(context, CREATED_ID), "http://localhost");
    expect(back.origin).toBe("http://localhost");
    expect(back.pathname).toBe("/history/import");
    expect([...back.searchParams.keys()]).toEqual(["run", "sourceName", "created"]);
    expect(back.searchParams.get("run")).toBe(RUN_ID);
    expect(back.searchParams.get("created")).toBe(CREATED_ID);

    expect(importReturnHref(context)).toBe(`/history/import?run=${RUN_ID}`);
  });
});
