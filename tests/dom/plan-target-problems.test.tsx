import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CycleEditor } from "@/features/cycles/cycle-editor";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import type { EditableCycle } from "@/server/repositories/cycle-editor";

/**
 * A plan's targets judged on screen by the rule activation applies: a row the
 * exercise cannot record says so where it sits, the editor will not save or
 * start it, and a refusal from the server is listed row by row.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/plan/x",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const CYCLE_ID = "01936b3c-0000-7000-8000-0000000000ff";
const PLANK_ROW = "01936b3c-0000-7000-8000-0000000000e1";
const SQUAT_ROW = "01936b3c-0000-7000-8000-0000000000e2";
const PLANK = "01936b3c-0000-7000-8000-0000000000a1";
const SQUAT = "01936b3c-0000-7000-8000-0000000000a2";

let sent: { url: string; method: string | undefined; body: unknown }[] = [];

type Row = EditableCycle["days"][number]["exercises"][number];

function row(overrides: Partial<Row>): Row {
  return {
    id: SQUAT_ROW,
    exerciseId: SQUAT,
    exerciseName: "Back Squat",
    exerciseSlug: "back-squat",
    groupId: null,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetLoadKg: null,
    targetLoadSource: null,
    loadSourceNote: null,
    modality: "strength",
    trainingMaxKg: null,
    percentOfMax: null,
    targetAssistedLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    restSeconds: 90,
    progressionStrategy: "manual",
    sourceType: "established",
    note: null,
    ...overrides,
  } as Row;
}

/**
 * A draft whose third day holds a plank logged as a bodyweight move, planned
 * as a hold: the combination the plan used to accept and activation refused.
 */
function draftWithTimedPlank(): EditableCycle {
  return {
    id: CYCLE_ID,
    status: "draft",
    revision: 1,
    startsOn: "2026-12-14",
    endsOn: "2026-12-27",
    goal: "Base",
    source: "manual",
    draft: null,
    previousCycleId: null,
    firstCycle: false,
    diff: null,
    days: Array.from({ length: 14 }, (_, dayOffset) => ({
      dayOffset,
      name: dayOffset === 2 ? "Core" : null,
      isRest: false,
      estimatedMinutes: null,
      notes: null,
      groups: [],
      exercises:
        dayOffset === 0
          ? [row({})]
          : dayOffset === 2
            ? [
                row({
                  id: PLANK_ROW,
                  exerciseId: PLANK,
                  exerciseName: "Plank",
                  exerciseSlug: "plank",
                  modality: "bodyweight",
                  repMin: null,
                  repMax: null,
                  targetDurationSeconds: 45,
                  progressionStrategy: "time_progression",
                }),
              ]
            : [],
    })),
  } as EditableCycle;
}

/** The same draft, with the plank row on day three changed as a case needs. */
function draftHolding(overrides: Partial<Row>): EditableCycle {
  const cycle = draftWithTimedPlank();
  return {
    ...cycle,
    days: cycle.days.map((day) =>
      day.dayOffset === 2
        ? {
            ...day,
            exercises: day.exercises.map((held) => ({ ...held, ...overrides })),
          }
        : day,
    ),
  };
}

type SentRow = {
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  targetRir: number | null;
  targetRpe: number | null;
  targetDistanceM: number | null;
  restSeconds: number | null;
  note: string | null;
  plannedSets: {
    items: { role: string; reps: number | null; durationSeconds: number | null }[];
  } | null;
};

/** What the save sent for the row on day three. */
async function savedPlankRow(
  user: ReturnType<typeof userEvent.setup>,
): Promise<SentRow> {
  await user.click(screen.getByTestId("save-cycle"));
  await waitFor(() => expect(sent.length).toBe(1));
  const body = sent[0]?.body as { days: { exercises: SentRow[] }[] };
  return body.days[2]?.exercises[0] as SentRow;
}

function renderEditor(cycle: EditableCycle): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <CycleEditor cycle={cycle} unitSystem="metric" />
      <Sheets />
    </QueryClientProvider>,
  );
}

function answerWith(status: number, body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      sent.push({
        url,
        method: init?.method,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
}

const PLANK_MESSAGE = "Day 3, Plank: this exercise is planned by reps, not time.";

beforeEach(() => {
  sent = [];
  router.push.mockReset();
  answerWith(200, { cycleId: CYCLE_ID, activatedAt: "2026-12-14T06:00:00.000Z" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetUi();
});

describe("a draft holding a target its exercise cannot record", () => {
  it("opens with the reason at the row, and leaves the row as it was", () => {
    renderEditor(draftWithTimedPlank());

    expect(screen.getByTestId("exercise-error-2-0").textContent).toBe(PLANK_MESSAGE);
    expect(screen.getByTestId("exercise-row-2-0").textContent).toContain("45 s");
    expect(screen.queryByTestId("exercise-error-0-0")).toBeNull();
    // Nothing was rewritten, so nothing is waiting to be saved.
    expect(screen.getByText("Saved as a draft")).toBeDefined();
  });

  it("ties the reason to its row, so the row is read out with it", async () => {
    const user = userEvent.setup();
    renderEditor(draftWithTimedPlank());

    const row = screen.getByTestId("exercise-row-2-0");
    const error = screen.getByTestId("exercise-error-2-0");
    expect(error.id).not.toBe("");
    expect(row.getAttribute("aria-describedby")).toBe(error.id);
    expect(row.getAttribute("aria-invalid")).toBe("true");
    // A row with nothing wrong points at nothing.
    const fine = screen.getByTestId("exercise-row-0-0");
    expect(fine.getAttribute("aria-describedby")).toBeNull();
    expect(fine.getAttribute("aria-invalid")).toBeNull();

    await user.click(row);
    await user.click(screen.getByTestId("pick-target-mode-2-0-reps"));
    await user.click(screen.getByTestId("exercise-settings-done-2-0"));
    expect(
      screen.getByTestId("exercise-row-2-0").getAttribute("aria-describedby"),
    ).toBeNull();
    expect(
      screen.getByTestId("exercise-row-2-0").getAttribute("aria-invalid"),
    ).toBeNull();
  });

  it("will not start it: lists the row and takes the person to it", async () => {
    const user = userEvent.setup();
    renderEditor(draftWithTimedPlank());

    await user.click(screen.getByTestId("activate-cycle"));

    const list = await screen.findByTestId("plan-problems");
    expect(screen.getByTestId("plan-problem-0").textContent).toBe(PLANK_MESSAGE);
    expect(list.textContent).toContain("until this is fixed");
    expect(sent).toEqual([]);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("exercise-row-2-0")),
    );
  });

  it("will not save it either", async () => {
    const user = userEvent.setup();
    renderEditor(draftWithTimedPlank());

    await user.type(screen.getByTestId("cycle-goal-input"), " block");
    await user.click(screen.getByTestId("save-cycle"));

    expect((await screen.findByTestId("plan-problem-0")).textContent).toBe(
      PLANK_MESSAGE,
    );
    expect(sent).toEqual([]);
  });

  it("is put right by switching the row to the kind it records", async () => {
    const user = userEvent.setup();
    renderEditor(draftWithTimedPlank());

    await user.click(screen.getByTestId("exercise-row-2-0"));
    expect(screen.getByTestId("exercise-settings-problem-2-0").textContent).toBe(
      "This exercise is planned by reps, not time.",
    );
    // The time it holds stays on offer so it can be seen and switched away from.
    await user.click(screen.getByTestId("pick-target-mode-2-0-reps"));
    expect(screen.queryByTestId("exercise-settings-problem-2-0")).toBeNull();
    // Once it holds the kind it records, there is nothing left to switch to.
    expect(screen.queryByTestId("pick-target-mode-2-0-reps")).toBeNull();
    expect(screen.queryByTestId("pick-target-mode-2-0-time")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-2-0"));
    expect(screen.queryByTestId("exercise-error-2-0")).toBeNull();

    await user.click(screen.getByTestId("save-cycle"));
    await waitFor(() => expect(sent.length).toBe(1));
    const body = sent[0]?.body as {
      days: {
        exercises: {
          repMin: number | null;
          repMax: number | null;
          targetDurationSeconds: number | null;
        }[];
      }[];
    };
    expect(body.days[2]?.exercises[0]).toMatchObject({
      repMin: 8,
      repMax: 12,
      targetDurationSeconds: null,
    });
  });
});

describe("a stored row holding a target the sheet has no control for", () => {
  it("clears a leftover effort target on a hold, and nothing else", async () => {
    const user = userEvent.setup();
    renderEditor(
      draftHolding({
        modality: "isometric",
        targetRir: 2,
        sets: 4,
        restSeconds: 60,
        note: "Brace hard",
      }),
    );

    await user.click(screen.getByTestId("exercise-row-2-0"));
    expect(screen.getByTestId("exercise-settings-problem-2-0").textContent).toContain(
      "This exercise has no effort to plan.",
    );
    await user.click(screen.getByTestId("exercise-settings-clear-unsupported-2-0"));
    expect(screen.queryByTestId("exercise-settings-problem-2-0")).toBeNull();
    expect(screen.queryByTestId("exercise-settings-clear-unsupported-2-0")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-2-0"));
    expect(screen.queryByTestId("exercise-error-2-0")).toBeNull();

    expect(await savedPlankRow(user)).toMatchObject({
      targetRir: null,
      targetRpe: null,
      targetDurationSeconds: 45,
      sets: 4,
      restSeconds: 60,
      note: "Brace hard",
    });
  });

  it("clears a stray time beside the reps of a rep-only move", async () => {
    const user = userEvent.setup();
    renderEditor(draftHolding({ repMin: 8, repMax: 12, targetDurationSeconds: 45 }));

    await user.click(screen.getByTestId("exercise-row-2-0"));
    expect(screen.getByTestId("exercise-settings-problem-2-0")).toBeDefined();
    // Reps are its kind already, so there is no switch that would clear the time.
    expect(screen.queryByTestId("duration-2-0")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-clear-unsupported-2-0"));
    expect(screen.queryByTestId("exercise-settings-problem-2-0")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-2-0"));

    expect(await savedPlankRow(user)).toMatchObject({
      repMin: 8,
      repMax: 12,
      targetDurationSeconds: null,
    });
  });

  it("offers no clearing on a row with nothing to clear", async () => {
    const user = userEvent.setup();
    renderEditor(draftWithTimedPlank());

    // This row's problem is its kind, which the switch puts right.
    await user.click(screen.getByTestId("exercise-row-0-0"));
    expect(screen.queryByTestId("exercise-settings-clear-unsupported-0-0")).toBeNull();
  });
});

describe("switching kind on a row with individual set targets", () => {
  it("keeps every set and its role, each given the new kind's target", async () => {
    const user = userEvent.setup();
    renderEditor(
      draftHolding({
        sets: 3,
        plannedSets: {
          version: 1,
          items: [
            {
              setNumber: 1,
              role: "warmup",
              reps: null,
              durationSeconds: 20,
              tempo: null,
            },
            {
              setNumber: 2,
              role: "working",
              reps: null,
              durationSeconds: 45,
              tempo: null,
            },
            {
              setNumber: 3,
              role: "working",
              reps: null,
              durationSeconds: 45,
              tempo: null,
            },
          ],
        },
        progressionStrategy: "manual",
      }),
    );

    await user.click(screen.getByTestId("exercise-row-2-0"));
    await user.click(screen.getByTestId("pick-target-mode-2-0-reps"));
    expect(screen.queryByTestId("exercise-settings-problem-2-0")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-2-0"));
    expect(screen.queryByTestId("exercise-error-2-0")).toBeNull();

    const saved = await savedPlankRow(user);
    expect(saved.plannedSets?.items).toEqual([
      expect.objectContaining({ role: "warmup", reps: 8, durationSeconds: null }),
      expect.objectContaining({ role: "working", reps: 8, durationSeconds: null }),
      expect.objectContaining({ role: "working", reps: 8, durationSeconds: null }),
    ]);
  });
});

describe("a start the server refuses", () => {
  function cleanDraft(): EditableCycle {
    const cycle = draftWithTimedPlank();
    return {
      ...cycle,
      days: cycle.days.map((day) =>
        day.dayOffset === 2 ? { ...day, exercises: [] } : day,
      ),
    };
  }

  it("lists every problem it names, at the rows and above them", async () => {
    const user = userEvent.setup();
    answerWith(400, {
      error: {
        code: "bad_request",
        message:
          "Day 1, Back Squat: this exercise has been retired from the library. Replace it or remove it. 1 more thing needs fixing.",
        details: {
          reason: "invalid",
          problems: [
            {
              dayIndex: 0,
              dayName: null,
              plannedExerciseId: SQUAT_ROW,
              exerciseName: "Back Squat",
              reason:
                "this exercise has been retired from the library. Replace it or remove it.",
            },
            {
              dayIndex: null,
              dayName: null,
              plannedExerciseId: null,
              exerciseName: null,
              reason:
                "your training profile is not complete. Finish setting it up, then start the plan.",
            },
          ],
        },
      },
    });
    renderEditor(cleanDraft());

    await user.click(screen.getByTestId("activate-cycle"));

    const first = await screen.findByTestId("plan-problem-0");
    expect(first.textContent).toBe(
      "Day 1, Back Squat: this exercise has been retired from the library. Replace it or remove it.",
    );
    expect(screen.getByTestId("plan-problem-1").textContent).toBe(
      "Your training profile is not complete. Finish setting it up, then start the plan.",
    );
    expect(screen.getByTestId("plan-problems").textContent).toContain(
      "these 2 things are fixed",
    );
    // The list says it all; the refusal's one-line message is not repeated.
    expect(screen.queryByTestId("activate-error")).toBeNull();
    expect(screen.getByTestId("exercise-error-0-0").textContent).toBe(
      "Day 1, Back Squat: this exercise has been retired from the library. Replace it or remove it.",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("exercise-row-0-0")),
    );

    // Each line that points at a row goes back to it.
    (document.activeElement as HTMLElement).blur();
    await user.click(first);
    expect(document.activeElement).toBe(screen.getByTestId("exercise-row-0-0"));
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the message of a refusal that names no rows", async () => {
    const user = userEvent.setup();
    answerWith(409, {
      error: { code: "conflict", message: "You already have an active cycle." },
    });
    renderEditor(cleanDraft());

    await user.click(screen.getByTestId("activate-cycle"));

    expect((await screen.findByTestId("activate-error")).textContent).toContain(
      "You already have an active cycle.",
    );
    expect(screen.queryByTestId("plan-problems")).toBeNull();
  });
});
