import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { dayDate } from "@/lib/cycles/describe";
import { WorkoutScreen } from "@/features/workouts/workout-screen";
import { getOfflineDb } from "@/lib/offline/db";
import { listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { TestAccountProvider } from "../fixtures/account-provider";

/**
 * The Start tab with no workout under way.
 *
 * `/workout` is a destination in its own right — the tab bar points at it — so
 * arriving with nothing in progress has to offer the thing the user came to do.
 * It used to say "No workout in progress" and link back to Today, which made
 * the tab a detour rather than a way in.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/workout",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000c2";

let userId: string;

function plannedExercise() {
  return {
    id: newOperationId(),
    exerciseId: EXERCISE_ID,
    position: 0,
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
    restSeconds: 120,
    progressionStrategy: "linear",
    note: null,
    previousPerformance: null,
    prescription: null,
  };
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    activeSession: null,
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      date: "2026-08-29",
      dayOffset: 5,
      workoutDayId: newOperationId(),
      completedToday: null,
      name: "Lower A",
      isRest: false,
      estimatedMinutes: 55,
      notes: null,
      groups: [],
      plannedExercises: [plannedExercise()],
    },
    exerciseNames: [{ id: EXERCISE_ID, name: "Back Squat", modality: "strength" }],
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
    },
    ...overrides,
  };
}

/**
 * The snapshot answers; the operations endpoint does not.
 *
 * Same shape the Today card's suite uses, and for the same reason: a drain that
 * believed it had delivered `start_session` would empty the queue underneath
 * the assertions about what was written.
 */
function renderLogger(body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/workouts/snapshot")) {
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }

      return Promise.reject(new TypeError("Failed to fetch"));
    }),
  );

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

beforeEach(() => {
  router.push.mockClear();
  userId = newOperationId();
  document.cookie = `cyclefit_user=${userId}`;
});

afterEach(() => {
  resetUi();
  document.cookie = "cyclefit_user=; max-age=0";
  resetSyncEngine();
  vi.unstubAllGlobals();
});

describe("the logger with no workout in progress", () => {
  it("offers today's planned workout instead of a way back to Today", async () => {
    renderLogger(snapshot());

    expect(await screen.findByTestId("workout-none")).toBeDefined();
    expect(await screen.findByTestId("today-workout")).toBeDefined();
    expect(screen.getByText("Lower A")).toBeDefined();
    expect(screen.getByText("Back Squat")).toBeDefined();
  });

  it("starts the workout from here, durably, before it navigates", async () => {
    renderLogger(snapshot());

    await userEvent.click(await screen.findByTestId("start-workout"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    const queued = await listAllOps(getOfflineDb(userId));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.kind).toBe("start_session");
  });

  it("offers the same shorter-version question Today does", async () => {
    renderLogger(snapshot());

    const start = await screen.findByTestId("start-workout");
    const shorter = screen.getByTestId("workout-duration-open");

    // The two entry points draw one surface, so the chooser cannot exist on
    // Today and be missing from the tab the Start button lives in.
    expect(
      start.compareDocumentPosition(shorter) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await userEvent.click(start);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));

    const [queued] = await listAllOps(getOfflineDb(userId));
    const payload = queued?.payload as { startContext: { version: number } };
    expect(payload.startContext.version).toBe(1);
  });

  it("says a rest day is a rest day rather than offering a workout", async () => {
    renderLogger(
      snapshot({
        todayPlan: { ...snapshot().todayPlan, isRest: true, plannedExercises: [] },
      }),
    );

    expect(await screen.findByTestId("today-workout-rest")).toBeDefined();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("offers a workout of your own on a rest day, and on a day with no plan", async () => {
    renderLogger(
      snapshot({
        todayPlan: { ...snapshot().todayPlan, isRest: true, plannedExercises: [] },
      }),
    );

    expect(await screen.findByTestId("freestyle-start")).toBeDefined();
  });

  it("does not offer it beside a workout that is waiting to be started", async () => {
    renderLogger(snapshot());

    await screen.findByTestId("start-workout");

    expect(screen.queryByTestId("freestyle-start")).toBeNull();
  });

  it("offers it beside Start when the day to start holds no exercises", async () => {
    renderLogger(
      snapshot({ todayPlan: { ...snapshot().todayPlan, plannedExercises: [] } }),
    );

    expect(await screen.findByTestId("freestyle-start")).toBeDefined();
    expect(screen.getByTestId("start-workout")).toBeDefined();
  });

  it("points at planning a cycle when there is no plan at all", async () => {
    renderLogger(snapshot({ todayPlan: null }));

    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    expect(screen.getByText("Plan a cycle").closest("a")?.getAttribute("href")).toBe(
      "/plan",
    );
  });

  it("names the day a waiting cycle begins instead of offering to plan again", async () => {
    renderLogger(
      snapshot({
        todayPlan: null,
        preferences: {
          ...snapshot().preferences,
          upcomingCycleStartsOn: "2027-01-04",
        },
      }),
    );

    // A plan exists and starts on Monday; "nothing planned" would read as a
    // fault and offer to plan over it.
    const waiting = await screen.findByTestId("today-workout-upcoming");
    // The app's one plain-date formatter, so the day reads the same here as it
    // does on the plan the cycle belongs to.
    expect(waiting.textContent).toContain(dayDate("2027-01-04", 0));
    expect(waiting.textContent).toContain("Your first cycle starts");
    expect(waiting.textContent).toContain("Nothing to log until then.");
    expect(screen.queryByTestId("today-workout-none")).toBeNull();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("calls a waiting cycle the new plan when an earlier plan sits behind it", async () => {
    renderLogger(
      snapshot({
        todayPlan: null,
        preferences: {
          ...snapshot().preferences,
          upcomingCycleStartsOn: "2027-01-04",
          upcomingCycleHasEarlierPlan: true,
        },
      }),
    );

    const waiting = await screen.findByTestId("today-workout-upcoming");
    expect(waiting.textContent).toContain(
      `Your new plan starts ${dayDate("2027-01-04", 0)}`,
    );
    // "Nothing to log" would be false: only planned work waits, and the user
    // can still log a workout of their own.
    expect(waiting.textContent).toContain("No planned workout until then.");
    expect(waiting.textContent).not.toContain("Nothing to log");
    expect(waiting.textContent).not.toContain("first cycle");
  });

  /**
   * The regression this route's first attempt shipped with.
   *
   * Reusing the whole Today card here meant a second `useActiveSession` under a
   * branch gated on the first one's `isPending`: mounting it put the live
   * snapshot query back to `pending`, the loading branch unmounted it, and the
   * screen never settled. The assertion is simply that it does settle.
   */
  it("settles rather than cycling between loading and the chooser", async () => {
    renderLogger(snapshot());

    const start = await screen.findByTestId("start-workout");

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(start.isConnected).toBe(true);
    expect(screen.queryByText("Loading your workout…")).toBeNull();
  });
});

/**
 * The Start tab's own layout of a day to start: the whole day, nothing folded,
 * with where it sits in the cycle and what the engine decided for each lift.
 */
describe("the Start tab's briefing", () => {
  const OTHER_ID = "01936b3c-0000-7000-8000-0000000000c3";

  function longDay() {
    const names = [
      "Back Squat",
      "Romanian Deadlift",
      "Walking Lunge",
      "Leg Press",
      "Seated Leg Curl",
      "Standing Calf Raise",
    ];
    const ids = names.map((_, index) =>
      index === 0
        ? EXERCISE_ID
        : `01936b3c-0000-7000-8000-0000000001${String(index).padStart(2, "0")}`,
    );
    return snapshot({
      todayPlan: {
        ...snapshot().todayPlan,
        progress: { sessionsDone: 2, streakWeeks: 2 },
        plannedExercises: ids.map((exerciseId, position) => ({
          ...plannedExercise(),
          exerciseId,
          position,
        })),
      },
      exerciseNames: ids.map((id, index) => ({
        id,
        name: names[index],
        modality: "strength",
      })),
    });
  }

  it("titles the page with the day and lists every exercise, unfolded", async () => {
    renderLogger(longDay());

    expect(
      await screen.findByRole("heading", { level: 1, name: "Lower A" }),
    ).toBeDefined();
    expect(screen.getByTestId("start-meta").textContent).toBe(
      "~55 min · 6 exercises · 18 sets",
    );
    expect(screen.getAllByTestId(/^today-exercise-(?!list)/)).toHaveLength(6);
    expect(screen.queryByRole("button", { name: /more/ })).toBeNull();
  });

  it("says where the day sits in the cycle, from the snapshot's progress", async () => {
    renderLogger(longDay());

    const cycle = await screen.findByTestId("start-cycle");
    expect(within(cycle).getByTestId("start-cycle-day").textContent).toBe("6 of 14");
    expect(within(cycle).getByTestId("start-cycle-session").textContent).toBe(
      "3 this cycle",
    );
    expect(within(cycle).getByTestId("start-cycle-streak").textContent).toBe("2 weeks");
    // Decorative here: the Day line beside it is what assistive tech reads.
    const strip = within(cycle).getByTestId("start-cycle-strip");
    expect(strip.getAttribute("aria-hidden")).toBe("true");
    expect(strip.children).toHaveLength(14);
  });

  it("leaves the streak out until there is one", async () => {
    renderLogger(snapshot());

    const cycle = await screen.findByTestId("start-cycle");
    expect(within(cycle).getByTestId("start-cycle-session").textContent).toBe(
      "1 this cycle",
    );
    expect(within(cycle).queryByTestId("start-cycle-streak")).toBeNull();
  });

  it("prints the engine's verdict and the target the logger will open with", async () => {
    const base = snapshot();
    const up = {
      ...plannedExercise(),
      prescription: {
        policy: "linear",
        kind: "up",
        unit: "lb",
        weight: 225,
        reps: 5,
        sets: 3,
        seconds: null,
        why: ["Up to {0} lb.", 225],
      },
    };
    const plain = { ...plannedExercise(), exerciseId: OTHER_ID, position: 1 };
    renderLogger(
      snapshot({
        todayPlan: { ...base.todayPlan, plannedExercises: [up, plain] },
        exerciseNames: [
          { id: EXERCISE_ID, name: "Back Squat", modality: "strength" },
          { id: OTHER_ID, name: "Leg Press", modality: "strength" },
        ],
      }),
    );

    const upRow = await screen.findByTestId(`today-exercise-${up.id}`);
    expect(within(upRow).getByTestId(`start-kind-${up.id}`).textContent).toBe("↑ Up");
    expect(upRow.textContent).toContain("3 × 5 · 225 lb");
    expect(screen.getByTestId("start-kinds").textContent).toBe("1 up");

    // No verdict, no chip: the plan's own opening numbers.
    const plainRow = screen.getByTestId(`today-exercise-${plain.id}`);
    expect(within(plainRow).queryByTestId(`start-kind-${plain.id}`)).toBeNull();
    expect(plainRow.textContent).toContain("3 × 5");

    // The preview repeats the row's numbers rather than restating the plan.
    await userEvent.click(upRow);
    const preview = await screen.findByTestId("exercise-preview");
    expect(
      within(preview).getByTestId("exercise-preview-target").textContent,
    ).toContain("3 × 5 · 225 lb");
  });

  it("counts a step down for two Hard workouts apart from a stalled deload", async () => {
    const base = snapshot();
    const prescribed = (kind: string, why: [string, ...(string | number)[]]) => ({
      ...plannedExercise(),
      prescription: {
        policy: "linear",
        kind,
        unit: "kg",
        weight: 90,
        reps: 5,
        sets: 3,
        seconds: null,
        why,
      },
    });
    const stalled = prescribed("deload", [
      "Stalled {0} sessions. Deload to {1} {2}.",
      3,
      90,
      "kg",
    ]);
    const stepped = {
      ...prescribed("deload", ["Hard two workouts running. Down {0} {1}.", 2.5, "kg"]),
      exerciseId: OTHER_ID,
      position: 1,
    };
    renderLogger(
      snapshot({
        todayPlan: { ...base.todayPlan, plannedExercises: [stalled, stepped] },
        exerciseNames: [
          { id: EXERCISE_ID, name: "Back Squat", modality: "strength" },
          { id: OTHER_ID, name: "Leg Press", modality: "strength" },
        ],
      }),
    );

    const stalledRow = await screen.findByTestId(`today-exercise-${stalled.id}`);
    expect(within(stalledRow).getByTestId(`start-kind-${stalled.id}`).textContent).toBe(
      "↓ Deload",
    );
    const steppedRow = screen.getByTestId(`today-exercise-${stepped.id}`);
    expect(within(steppedRow).getByTestId(`start-kind-${stepped.id}`).textContent).toBe(
      "↓ Down a step",
    );
    expect(screen.getByTestId("start-kinds").textContent).toBe(
      "1 deload · 1 step down",
    );
  });

  it("says it is checking the day while the server has not said whether it is done", async () => {
    const copy = longDay();
    // A copy cached before the server reported completion says nothing either way.
    const { completedToday: _unsaid, ...todayPlan } = copy.todayPlan;
    renderLogger({ ...copy, todayPlan });

    const dock = await screen.findByTestId("start-dock");
    const start = within(dock).getByTestId("start-workout") as HTMLButtonElement;
    expect(start.textContent).toBe("Checking today’s plan…");
    expect(start.disabled).toBe(true);
  });

  it("leaves the way home to the tab bar instead of a header link", async () => {
    renderLogger(longDay());

    await screen.findByRole("heading", { level: 1, name: "Lower A" });
    expect(screen.queryByRole("link", { name: "Back to today" })).toBeNull();
    expect(document.querySelector('header a[href="/today"]')).toBeNull();
  });

  it("says a one-sided exercise's sets are done on each side, and only that one", async () => {
    const body = longDay();
    renderLogger({
      ...body,
      exerciseNames: body.exerciseNames.map((row) =>
        row.name === "Walking Lunge" ? { ...row, laterality: "unilateral" } : row,
      ),
    });

    const rows = await screen.findAllByTestId(/^today-exercise-(?!list)/);
    const lunge = rows.find((row) => row.textContent?.includes("Walking Lunge"));
    const squat = rows.find((row) => row.textContent?.includes("Back Squat"));
    expect(lunge?.textContent).toMatch(/· each side/);
    expect(squat?.textContent).not.toMatch(/each side/);
  });

  it("pins Start in the dock, ahead of the alternatives", async () => {
    renderLogger(longDay());

    const dock = await screen.findByTestId("start-dock");
    const start = within(dock).getByTestId("start-workout");
    expect(start.textContent).toBe("Start workout");
    expect(
      start.compareDocumentPosition(screen.getByTestId("workout-duration-open")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
