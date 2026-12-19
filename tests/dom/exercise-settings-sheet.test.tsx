import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CycleEditor } from "@/features/cycles/cycle-editor";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";
import type { UnitSystem } from "@/lib/workouts/load-units";

import { catalogModality } from "../fixtures/catalog-hold";

/**
 * The exercise settings sheet, driven the way a user drives it: through the
 * editor, so what the sheet writes is what the save sends.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/plan/new",
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const SQUAT = {
  id: "01936b3c-0000-7000-8000-0000000000a1",
  name: "Back Squat",
  modality: "strength",
};

/** Reps and an added load: no weight for a percentage to be taken of. */
const PUSH_UP = {
  id: "01936b3c-0000-7000-8000-0000000000a2",
  name: "Push-Up",
  modality: "bodyweight",
};

/** A band-assisted move: a set records assistance, so no load is planned for it. */
const ASSISTED_PULL_UP = {
  id: "01936b3c-0000-7000-8000-0000000000a3",
  name: "Assisted Pull-Up",
  modality: "strength",
  assisted: true,
};

/** Held for time: its set row records seconds, never reps or a load. */
const PLANK = {
  id: "01936b3c-0000-7000-8000-0000000000a4",
  name: "Plank",
  modality: "isometric",
};

/**
 * A catalog hold by its real name, with the modality the hold list gives it.
 * Before the list it was filed as bodyweight and planned by reps.
 */
const FOREARM_PLANK = {
  id: "01936b3c-0000-7000-8000-0000000000a5",
  name: "Bodyweight Forearm Plank",
  modality: catalogModality("Bodyweight Forearm Plank"),
};

type SentExercise = {
  plannedSets?: PlannedSets | null;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  targetLoadKg: number | null;
  trainingMaxKg: number | null;
  percentOfMax: number | null;
  restSeconds: number | null;
  targetRir: number | null;
  targetRpe: number | null;
  progressionStrategy: string;
};

let sent: { url: string; body: unknown }[] = [];

/**
 * Metric unless a case says otherwise: most cases here are about the plan's
 * shape, and kilograms are the unit the plan stores, so they read straight.
 */
function renderEditor(unitSystem: UnitSystem = "metric"): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <CycleEditor unitSystem={unitSystem} />
      <Sheets />
    </QueryClientProvider>,
  );
}

async function openSettings(
  user: ReturnType<typeof userEvent.setup>,
  exercise: { id: string; name: string } = SQUAT,
): Promise<void> {
  await user.click(screen.getByTestId("add-exercise-0"));
  await user.type(screen.getByTestId("exercise-search-input"), exercise.name);
  await user.click(await screen.findByTestId(`pick-exercise-${exercise.id}`));
  await user.click(screen.getByTestId("exercise-row-0-0"));
  expect(screen.getByTestId("exercise-settings")).toBeDefined();
}

async function savedExercise(
  user: ReturnType<typeof userEvent.setup>,
): Promise<SentExercise> {
  await user.click(screen.getByTestId("save-cycle"));
  await waitFor(() =>
    expect(sent.some((request) => request.url === "/api/cycles")).toBe(true),
  );
  const body = sent.find((request) => request.url === "/api/cycles")?.body as {
    days: { exercises: SentExercise[] }[];
  };
  return body.days[0]?.exercises[0] as SentExercise;
}

beforeEach(() => {
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      sent.push({
        url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (url.startsWith("/api/exercises")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rows: [SQUAT, PUSH_UP, ASSISTED_PULL_UP, PLANK, FOREARM_PLANK],
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ cycleId: "new-cycle-id" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetUi();
});

describe("exercise settings sheet", () => {
  it("saves an explicit sequence without inventing targets from its rep range", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);
    await user.click(screen.getByRole("button", { name: "Set individual targets" }));
    expect(screen.getByLabelText("Set 1 reps")).toHaveProperty("value", "");
    for (const [index, reps] of [12, 10, 8].entries())
      await user.type(screen.getByLabelText(`Set ${index + 1} reps`), String(reps));
    await user.selectOptions(screen.getByLabelText("Set 1 role"), "warmup");
    await user.type(screen.getByLabelText("Set 2 tempo"), "3010");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));
    const exercise = await savedExercise(user);
    expect(exercise.plannedSets?.items.map((item) => item.reps)).toEqual([12, 10, 8]);
    expect(exercise.plannedSets?.items[0]?.role).toBe("warmup");
    expect(exercise.plannedSets?.items[1]?.tempo).toBe("3010");
    expect(exercise.progressionStrategy).toBe("manual");
    expect(exercise.repMin).toBe(8);
    expect(exercise.repMax).toBe(12);
    expect(screen.getByTestId("exercise-row-0-0").textContent).toContain(
      "10 reps @ 3010",
    );
  });

  it("clears individual targets only on an explicit action", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);
    await user.click(screen.getByRole("button", { name: "Set individual targets" }));
    await user.click(screen.getByRole("button", { name: "Clear individual targets" }));
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));
    expect((await savedExercise(user)).plannedSets).toBeNull();
  });
  it("steps sets, load and rest into the plan and shows them on the row", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);

    // Sets → 4; load → 2.5 (one step up from nothing); rest → 15.
    for (const [stepper, buttonName] of [
      ["sets-0-0", "Increase sets"],
      ["load-0-0", "Increase load (kg)"],
      ["rest-0-0", "Increase rest (s)"],
    ] as const) {
      await user.click(
        within(screen.getByTestId(stepper)).getByRole("button", { name: buttonName }),
      );
    }
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    expect(screen.getByTestId("exercise-row-0-0").textContent).toContain(
      "4 × 8–12 · 2.5 kg · rest 0:15",
    );

    const exercise = await savedExercise(user);
    expect(exercise.sets).toBe(4);
    expect(exercise.targetLoadKg).toBe(2.5);
    expect(exercise.restSeconds).toBe(15);
  });

  it("takes an imperial lifter's load in pounds and stores it in kilograms", async () => {
    const user = userEvent.setup();
    renderEditor("imperial");
    await openSettings(user);

    const load = screen.getByTestId("load-0-0");
    expect(load.parentElement?.textContent).toContain("Load (lb)");
    expect(load.parentElement?.textContent).not.toContain("kg");

    await user.type(screen.getByTestId("load-0-0-value"), "135");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    // The row under the day says the same number the sheet took.
    const row = screen.getByTestId("exercise-row-0-0").textContent;
    expect(row).toContain("135 lb");
    expect(row).not.toContain("kg");

    // Opened again, the stored kilograms read back as the pounds typed.
    await user.click(screen.getByTestId("exercise-row-0-0"));
    expect(screen.getByTestId("load-0-0-value")).toHaveProperty("value", "135");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.targetLoadKg).toBeCloseTo(61.23, 2);
  });

  it("steps an imperial load by 5 lb", async () => {
    const user = userEvent.setup();
    renderEditor("imperial");
    await openSettings(user);

    const increase = within(screen.getByTestId("load-0-0")).getByRole("button", {
      name: "Increase load (lb)",
    });
    await user.click(increase);
    await user.click(increase);
    expect(screen.getByTestId("load-0-0-value")).toHaveProperty("value", "10");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.targetLoadKg).toBeCloseTo(4.54, 2);
  });

  it("takes an imperial training max in pounds and stores it in kilograms", async () => {
    const user = userEvent.setup();
    renderEditor("imperial");
    await openSettings(user);

    await user.click(screen.getByTestId("progression-0-0"));
    await user.click(screen.getByTestId("pick-progression-0-0-training_max"));
    const max = screen.getByTestId("training-max-0-0");
    expect(max.parentElement?.textContent).toContain("Training max (lb)");

    await user.type(screen.getByTestId("training-max-0-0-value"), "225");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.trainingMaxKg).toBeCloseTo(102.06, 2);
  });

  it("labels a metric lifter's load and training max in kilograms", async () => {
    const user = userEvent.setup();
    renderEditor("metric");
    await openSettings(user);

    expect(screen.getByTestId("load-0-0").parentElement?.textContent).toContain(
      "Load (kg)",
    );
    await user.click(screen.getByTestId("progression-0-0"));
    await user.click(screen.getByTestId("pick-progression-0-0-training_max"));
    expect(screen.getByTestId("training-max-0-0").parentElement?.textContent).toContain(
      "Training max (kg)",
    );
  });

  it("offers only the target kind the exercise records", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);

    // A squat is planned by reps: there is no Time to pick, so no kind control.
    expect(screen.queryByTestId("pick-target-mode-0-0-reps")).toBeNull();
    expect(screen.queryByTestId("pick-target-mode-0-0-time")).toBeNull();
    expect(screen.getByTestId("rep-min-0-0-value")).toHaveProperty("value", "8");
    expect(screen.queryByTestId("duration-0-0")).toBeNull();
    expect(screen.queryByTestId("exercise-settings-problem-0-0")).toBeNull();
  });

  it("adds a held exercise as a hold, with nothing but seconds to plan", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, PLANK);

    expect(screen.getByTestId("duration-0-0-value")).toHaveProperty("value", "45");
    expect(screen.queryByTestId("rep-min-0-0")).toBeNull();
    expect(screen.queryByTestId("pick-target-mode-0-0-reps")).toBeNull();
    expect(screen.queryByTestId("pick-target-mode-0-0-time")).toBeNull();
    // A plank's set row has no weight box, so no load is offered to plan.
    expect(screen.queryByTestId("load-0-0")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));
    expect(screen.getByTestId("exercise-row-0-0").textContent).toContain("3 × 45 s");
    expect(screen.queryByTestId("exercise-error-0-0")).toBeNull();
  });

  it("plans a listed catalog hold by time only, with no weight and no effort", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, FOREARM_PLANK);

    expect(screen.getByTestId("duration-0-0-value")).toHaveProperty("value", "45");
    expect(screen.queryByTestId("rep-min-0-0")).toBeNull();
    expect(screen.queryByTestId("pick-target-mode-0-0-reps")).toBeNull();
    expect(screen.queryByTestId("pick-target-mode-0-0-time")).toBeNull();
    // A hold may log added weight, but a plan carries no weight target for it.
    expect(screen.queryByTestId("load-0-0")).toBeNull();
    expect(screen.queryByTestId("exercise-settings-problem-0-0")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));
    expect(screen.getByTestId("exercise-row-0-0").textContent).toContain("3 × 45 s");

    const exercise = await savedExercise(user);
    expect(exercise).toMatchObject({
      targetDurationSeconds: 45,
      repMin: null,
      repMax: null,
      targetLoadKg: null,
      targetRir: null,
      targetRpe: null,
    });
  });

  it("keeps a hold planned by time while its seconds are retyped", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, PLANK);

    // Clearing the box to type a new number leaves it empty for a moment; a
    // plank is still planned by time then, not switched over to reps.
    await user.clear(screen.getByTestId("duration-0-0-value"));
    expect(screen.getByTestId("duration-0-0-value")).toHaveProperty("value", "");
    expect(screen.queryByTestId("rep-min-0-0")).toBeNull();
    expect(screen.queryByTestId("pick-target-mode-0-0-reps")).toBeNull();
    expect(screen.queryByTestId("pick-target-mode-0-0-time")).toBeNull();

    await user.type(screen.getByTestId("duration-0-0-value"), "60");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));
    const exercise = await savedExercise(user);
    expect(exercise.targetDurationSeconds).toBe(60);
    expect(exercise.repMin).toBeNull();
  });

  it("keeps a timed target free of reps when saved", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, PLANK);
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.targetDurationSeconds).toBe(45);
    expect(exercise.repMin).toBeNull();
    expect(exercise.repMax).toBeNull();
  });

  it("offers each set only the field its exercise records", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, PLANK);
    await user.click(screen.getByRole("button", { name: "Set individual targets" }));

    expect(screen.getByLabelText("Set 1 seconds")).toBeDefined();
    expect(screen.queryByLabelText("Set 1 reps")).toBeNull();
    expect(screen.queryByLabelText("Set 1 tempo")).toBeNull();
  });

  it("offers no effort target controls", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);

    // How a set felt is rated after it is done, never planned as a number.
    expect(screen.queryByText("Effort target")).toBeNull();
    expect(screen.queryByText("Reps in reserve")).toBeNull();
    expect(screen.queryByTestId("pick-effort-scale-0-0-rir")).toBeNull();
    expect(screen.queryByTestId("effort-0-0-value")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.targetRir).toBeNull();
    expect(exercise.targetRpe).toBeNull();
  });

  it("picks a progression rule and shows it as a chip on the row", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);

    await user.click(screen.getByTestId("progression-0-0"));
    await user.click(screen.getByTestId("pick-progression-0-0-double_progression"));
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    expect(screen.getByTestId("exercise-row-0-0").textContent).toContain(
      "Reps, then weight",
    );

    const exercise = await savedExercise(user);
    expect(exercise.progressionStrategy).toBe("double_progression");
  });

  it("takes a training max for the rules that read one, and no share", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);

    await user.click(screen.getByTestId("progression-0-0"));
    await user.click(screen.getByTestId("pick-progression-0-0-training_max"));

    // A training max is the reference the percentages are taken of; the share
    // itself is fixed for this rule, so no share picker appears.
    expect(screen.queryByTestId("percent-of-max-0-0")).toBeNull();
    await user.type(screen.getByTestId("training-max-0-0-value"), "100");
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.progressionStrategy).toBe("training_max");
    expect(exercise.trainingMaxKg).toBe(100);
    expect(exercise.percentOfMax).toBeNull();
  });

  it("picks a share of the max for a percentage rule, and no training max", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);

    await user.click(screen.getByTestId("progression-0-0"));
    await user.click(screen.getByTestId("pick-progression-0-0-percentage_based"));

    expect(screen.queryByTestId("training-max-0-0")).toBeNull();
    await user.click(screen.getByTestId("percent-of-max-0-0"));
    await user.click(screen.getByTestId("pick-percent-of-max-0-0-80"));
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.progressionStrategy).toBe("percentage_based");
    expect(exercise.percentOfMax).toBe(0.8);
    expect(exercise.trainingMaxKg).toBeNull();
  });

  it("keeps the percentage rules away from a hold measured in seconds", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, PLANK);

    // A share of a maximum for a number of reps says nothing about a plank.
    await user.click(screen.getByTestId("progression-0-0"));
    expect(screen.queryByTestId("pick-progression-0-0-wave_531")).toBeNull();
    expect(screen.queryByTestId("pick-progression-0-0-percentage_based")).toBeNull();
    await user.click(screen.getByTestId("pick-progression-0-0-time_progression"));
    expect(screen.queryByTestId("training-max-0-0")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.progressionStrategy).toBe("time_progression");
    expect(exercise.trainingMaxKg).toBeNull();
  });

  it("withholds the percentage rules from an exercise that logs no weight", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, PUSH_UP);

    await user.click(screen.getByTestId("progression-0-0"));
    // The builder offering a rule the cycle gates then refuse is how a plan
    // reached activation only to be turned away there.
    for (const rule of [
      "percentage_based",
      "training_max",
      "volume_progression",
      "wave_531",
    ]) {
      expect(screen.queryByTestId(`pick-progression-0-0-${rule}`)).toBeNull();
    }

    await user.click(screen.getByTestId("pick-progression-0-0-bodyweight_progression"));
    expect(screen.queryByTestId("training-max-0-0")).toBeNull();
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    const exercise = await savedExercise(user);
    expect(exercise.progressionStrategy).toBe("bodyweight_progression");
    expect(exercise.trainingMaxKg).toBeNull();
  });

  it("offers a load field for a plain strength exercise and none for an assisted one", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, SQUAT);
    expect(screen.getByTestId("load-0-0")).toBeDefined();
    await user.click(screen.getByTestId("exercise-settings-done-0-0"));

    await user.click(screen.getByTestId("add-exercise-0"));
    await user.type(screen.getByTestId("exercise-search-input"), ASSISTED_PULL_UP.name);
    await user.click(await screen.findByTestId(`pick-exercise-${ASSISTED_PULL_UP.id}`));
    await user.click(screen.getByTestId("exercise-row-0-1"));

    expect(screen.getByTestId("exercise-settings")).toBeDefined();
    // Typed here it would be saved, then read back empty by the editor.
    expect(screen.queryByTestId("load-0-1")).toBeNull();
    expect(screen.getByTestId("sets-0-1")).toBeDefined();
    expect(screen.getByTestId("rest-0-1")).toBeDefined();
  });

  it("withholds the percentage rules from an assisted exercise", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user, ASSISTED_PULL_UP);

    await user.click(screen.getByTestId("progression-0-0"));
    // An assisted set records assistance, so there is no weight to take a share
    // of: the rule would prescribe a load the logger has no field for.
    for (const rule of [
      "percentage_based",
      "training_max",
      "volume_progression",
      "wave_531",
    ]) {
      expect(screen.queryByTestId(`pick-progression-0-0-${rule}`)).toBeNull();
    }
    expect(screen.getByTestId("pick-progression-0-0-double_progression")).toBeDefined();
  });

  it("says when a search matches nothing rather than showing an empty list", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ rows: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );
    renderEditor();

    await user.click(screen.getByTestId("add-exercise-0"));
    // One character searches nothing: below two, every query returns most of the
    // catalog, which is a slow way to show the user nothing they wanted.
    await user.type(screen.getByTestId("exercise-search-input"), "z");
    expect(screen.queryByTestId("picker-empty")).toBeNull();

    await user.type(screen.getByTestId("exercise-search-input"), "zz");
    expect(await screen.findByTestId("picker-empty")).toBeDefined();
  });

  it("reports a failed catalog search inside the picker", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("Network is down."))),
    );
    renderEditor();

    await user.click(screen.getByTestId("add-exercise-0"));
    await user.type(screen.getByTestId("exercise-search-input"), "bench");

    const error = await screen.findByTestId("picker-error");
    expect(error.textContent).toContain("Network is down.");
    // The sheet stays open so the search can be retried.
    expect(screen.getByTestId("exercise-picker")).toBeDefined();
  });

  it("removes the exercise from its day", async () => {
    const user = userEvent.setup();
    renderEditor();
    await openSettings(user);

    await user.click(screen.getByTestId("remove-exercise-0-0"));

    expect(screen.queryByTestId("exercise-settings")).toBeNull();
    expect(screen.queryByTestId("exercise-row-0-0")).toBeNull();
  });
});
