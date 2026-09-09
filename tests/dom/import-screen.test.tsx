import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImportScreen } from "@/features/history/import-screen";
import { WorkoutImportError } from "@/lib/imports/client";
import type * as ImportClient from "@/lib/imports/client";
import type { WorkoutImportRun } from "@/lib/imports/contract";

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
 * The client module is mocked rather than `fetch`: which call the screen makes
 * with which argument is what matters at this level, and the wire shapes have
 * their own tests on the route side. `WorkoutImportError` is NOT mocked — the
 * screen branches on that class to tell "that file is too large" from "you have
 * already imported that one", and a stub would test a branch that cannot run.
 */

const api = vi.hoisted(() => ({
  postWorkoutImport: vi.fn(),
  getWorkoutImport: vi.fn(),
  postWorkoutImportMapping: vi.fn(),
  deleteWorkoutImportRun: vi.fn(),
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

const RUN_ID = "01936b3c-0000-7000-8000-0000000e0001";
const SESSION_ID = "01936b3c-0000-7000-8000-0000000e0002";
const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000e0003";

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

function csvFile(): File {
  return new File(["Date,Workout Name\n"], "strong.csv", { type: "text/csv" });
}

function renderScreen(unitSystem: "imperial" | "metric" = "imperial"): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <ImportScreen unitSystem={unitSystem} />
    </QueryClientProvider>,
  );
}

/** Chooses the fixture and submits it, leaving the summary on screen. */
async function upload(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.upload(screen.getByTestId("import-file"), csvFile());
  await user.click(screen.getByTestId("import-submit"));
  await screen.findByTestId("import-summary");
}

beforeEach(() => {
  api.postWorkoutImport.mockResolvedValue(run());
  api.getWorkoutImport.mockResolvedValue(run());
  api.postWorkoutImportMapping.mockResolvedValue(
    run({
      counts: { rowsSeen: 13, imported: 10, pending: 0, skipped: 0, failed: 3 },
      pendingNames: [],
    }),
  );
  api.deleteWorkoutImportRun.mockResolvedValue(undefined);
});

afterEach(() => {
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
    renderScreen("imperial");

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
    renderScreen("metric");

    await upload(user);

    const [body] = api.postWorkoutImport.mock.calls[0] as [{ unit: string }];
    expect(body.unit).toBe("kg");
  });

  it("uploads in the unit the person chose instead", async () => {
    const user = userEvent.setup();
    renderScreen("imperial");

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
    // workouts still waiting for a name are not in this list, and counting by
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

  it("says so when nothing is waiting for a name", async () => {
    const user = userEvent.setup();
    const complete = run({
      counts: { rowsSeen: 13, imported: 10, pending: 0, skipped: 0, failed: 3 },
      pendingNames: [],
    });
    api.postWorkoutImport.mockResolvedValue(complete);
    api.getWorkoutImport.mockResolvedValue(complete);
    renderScreen();

    await upload(user);

    expect(screen.getByTestId("import-nothing-pending")).toBeDefined();
    expect(screen.queryByTestId("import-mapping-cable-woodchopper-pro")).toBeNull();
  });
});

describe("answering a waiting name", () => {
  it("shows the name, how many sets wait on it, and what the ladder suggests", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);

    const row = screen.getByTestId("import-mapping-cable-woodchopper-pro");
    expect(row.textContent).toContain("Cable Woodchopper Pro");
    expect(row.textContent).toContain("2 sets");
    expect(within(row).getByTestId(`import-match-${EXERCISE_ID}`)).toBeDefined();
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
    api.getWorkoutImport.mockClear();

    await user.click(screen.getByTestId(`import-match-${EXERCISE_ID}`));

    await waitFor(() => {
      expect(screen.getByTestId("import-counts").textContent).toContain("10 imported");
    });
    expect(screen.queryByTestId("import-mapping-cable-woodchopper-pro")).toBeNull();
    expect(api.getWorkoutImport).not.toHaveBeenCalled();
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

  it("points at the library's own form for a movement nothing resembles", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);

    expect(
      screen.getByTestId("import-create-cable-woodchopper-pro").getAttribute("href"),
    ).toBe("/library/new");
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
});

describe("discarding an import", () => {
  it("deletes the run and takes the summary off the screen", async () => {
    const user = userEvent.setup();
    renderScreen();

    await upload(user);
    await user.click(screen.getByTestId("import-discard"));

    await waitFor(() => {
      expect(api.deleteWorkoutImportRun).toHaveBeenCalledWith(RUN_ID);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("import-summary")).toBeNull();
    });
  });
});
