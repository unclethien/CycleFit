import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OnboardingForm,
  type OnboardingCatalogs,
} from "@/features/onboarding/onboarding-form";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { onboardingSchema } from "@/lib/onboarding/profile";
import type { OnboardingState } from "@/server/repositories/profile";

/**
 * The client half of the shared-schema parity FRONTEND_DATA_ARCHITECTURE.md §6
 * requires; the server half is tests/integration/onboarding-route.test.ts.
 *
 * The parity claim only means something if both sides really are the same
 * object, so the last test asserts the schema itself rejects what the form
 * refused — a second, drifting client copy would pass every test above it.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/onboarding",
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

const CATALOGS: OnboardingCatalogs = {
  equipment: [
    { id: "e1", name: "Barbell", slug: "barbell", category: "commercial-gym" },
    { id: "e2", name: "Dumbbell", slug: "dumbbell", category: "commercial-gym" },
  ],
  movementPatterns: [{ id: "p1", name: "Vertical Push", slug: "vertical-push" }],
};

const BLANK_STATE: OnboardingState = {
  onboardedAt: null,
  unitSystem: "imperial",
  heightCm: null,
  bodyweightKg: null,
  bodyweightMeasuredOn: null,
  effortScale: "rir",
  noveltyPreference: "balanced",
  primaryGoal: null,
  trainingExperience: null,
  availableDays: null,
  maxWorkoutMinutes: null,
  equipmentSlugs: [],
  restrictions: [],
};

let sent: { url: string; method: string | undefined; body: unknown }[] = [];

function renderForm(state: OnboardingState = BLANK_STATE): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <OnboardingForm state={state} catalogs={CATALOGS} />
      <Sheets />
    </QueryClientProvider>,
  );
}

/** Fills every field the schema requires, leaving the caller's gap unfilled. */
async function fillValidForm(
  user: ReturnType<typeof userEvent.setup>,
  skip: { days?: boolean; goal?: boolean } = {},
): Promise<void> {
  if (!skip.goal) {
    await user.type(screen.getByTestId("goal-input"), "Squat 405");
  }
  await user.click(screen.getByTestId("experience-select-intermediate"));
  if (!skip.days) {
    await user.click(screen.getByTestId("pick-day-1"));
    await user.click(screen.getByTestId("pick-day-4"));
  }
  await user.clear(screen.getByTestId("max-minutes-input-value"));
  await user.type(screen.getByTestId("max-minutes-input-value"), "75");
}

beforeEach(() => {
  resetUi();
  sent = [];
  router.push.mockClear();

  vi.stubGlobal("fetch", answering({ cycles: [] }));
});

/**
 * The form makes three requests on a good submit: the PUT, the cycles read
 * that decides where to land, and the generate call. `cyclesBody` is what the
 * read answers with, which is the only one a test ever needs to vary.
 */
function answering(cyclesBody: { cycles: unknown[] }) {
  return vi.fn((url: string, init?: RequestInit) => {
    sent.push({
      url,
      method: init?.method,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });

    if (url === "/api/cycles") {
      return Promise.resolve(
        new Response(JSON.stringify(cyclesBody), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }

    if (url === "/api/cycles/generate") {
      return Promise.resolve(
        new Response(
          JSON.stringify({ cycleId: "01936b3c-0000-7000-8000-0000000000c1" }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );
    }

    return Promise.resolve(
      new Response(JSON.stringify({ onboardedAt: "2026-08-25T22:00:00.000Z" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("onboarding form", () => {
  it("defaults legacy profiles to every available day without requesting a plan on load", async () => {
    renderForm({ ...BLANK_STATE, availableDays: [1, 3, 5] });
    expect(screen.getByTestId("workouts-per-week").textContent).toContain(
      "Every available day",
    );
    expect(sent).toHaveLength(0);
  });

  it("saves a weekly count independently of availability", async () => {
    const user = userEvent.setup();
    renderForm();
    await fillValidForm(user);
    await user.click(screen.getByTestId("pick-day-6"));
    await user.click(screen.getByTestId("workouts-per-week"));
    for (const count of [2, 3, 4, 5, 6, 7]) {
      expect(
        screen.getByTestId(`pick-workouts-per-week-${String(count)}`),
      ).toBeDefined();
    }
    await user.click(screen.getByTestId("pick-workouts-per-week-2"));
    await user.click(screen.getByTestId("save-onboarding"));
    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({
        availableDays: [1, 4, 6],
        workoutsPerWeek: 2,
      }),
    );
  });

  it("keeps a saved count when removing availability, blocks save, and clears the error when repaired", async () => {
    const user = userEvent.setup();
    renderForm({ ...BLANK_STATE, availableDays: [1, 4, 6], workoutsPerWeek: 3 });
    await fillValidForm(user, { days: true });
    await user.click(screen.getByTestId("pick-day-6"));
    expect(screen.getByTestId("workouts-per-week").textContent).toContain(
      "3 workouts per week",
    );
    expect(screen.getByTestId("frequency-error").textContent).toContain(
      "cannot exceed",
    );
    await user.click(screen.getByTestId("save-onboarding"));
    expect(sent).toHaveLength(0);
    await user.click(screen.getByTestId("pick-day-6"));
    await waitFor(() => expect(screen.queryByTestId("frequency-error")).toBeNull());
    await user.click(screen.getByTestId("workouts-per-week"));
    await user.click(screen.getByTestId("pick-workouts-per-week-every"));
    await user.click(screen.getByTestId("save-onboarding"));
    await waitFor(() => expect(sent[0]?.body).toMatchObject({ workoutsPerWeek: null }));
  });

  it("refuses to submit without a goal", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user, { goal: true });
    await user.click(screen.getByTestId("save-onboarding"));

    expect(await screen.findByTestId("goal-error")).toBeDefined();
    // The point is not the message — it is that nothing was sent.
    expect(sent).toHaveLength(0);
  });

  it("refuses to submit with fewer than two training days", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user, { days: true });
    await user.click(screen.getByTestId("pick-day-1"));
    await user.click(screen.getByTestId("save-onboarding"));

    // A fortnight scheduled on one weekday is two workouts, not a plan.
    expect(await screen.findByTestId("day-error")).toBeDefined();
    expect(sent).toHaveLength(0);
  });

  it("refuses a session length shorter than a warm-up", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    await user.clear(screen.getByTestId("max-minutes-input-value"));
    await user.type(screen.getByTestId("max-minutes-input-value"), "5");
    await user.click(screen.getByTestId("save-onboarding"));

    expect(await screen.findByTestId("max-minutes-error")).toBeDefined();
    expect(sent).toHaveLength(0);
  });

  it("PUTs the answers and opens the cycle it had written", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    // The designed flow: name the gym, then trim what it got wrong.
    await user.click(screen.getByTestId("equipment-gym-commercial"));
    await user.click(screen.getByTestId("pick-equipment-dumbbell"));
    await user.click(screen.getByTestId("save-onboarding"));

    await waitFor(() => expect(sent[0]).toBeDefined());

    expect(sent[0]?.url).toBe("/api/onboarding");
    // PUT, not POST: the same body twice must leave the same rows.
    expect(sent[0]?.method).toBe("PUT");
    expect(sent[0]?.body).toMatchObject({
      primaryGoal: "Squat 405",
      trainingExperience: "intermediate",
      availableDays: [1, 4],
      workoutsPerWeek: null,
      maxWorkoutMinutes: 75,
      equipmentSlugs: ["barbell"],
    });

    // Nothing planned yet, so the answers become a first cycle to review.
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        "/plan/01936b3c-0000-7000-8000-0000000000c1",
      ),
    );
    expect(sent.map((request) => request.url)).toEqual([
      "/api/onboarding",
      "/api/cycles",
      "/api/cycles/generate",
    ]);
  });

  it("sends the device's own time zone with the answers", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("save-onboarding"));

    await waitFor(() => expect(sent[0]).toBeDefined());
    // Nothing on screen asks for it: the device already knows, and every "what
    // is today" decision in the app reads the column this writes.
    expect(sent[0]?.body).toMatchObject({
      timezone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  it("onboards without a zone when the device will not report one", async () => {
    const user = userEvent.setup();
    // A browser whose Intl gives nothing usable. The field is optional so the
    // deployment default registration wrote stands, rather than blocking setup.
    const formatter = vi
      .spyOn(Intl, "DateTimeFormat")
      .mockImplementation(
        () => ({ resolvedOptions: () => ({ timeZone: "" }) }) as Intl.DateTimeFormat,
      );

    try {
      renderForm();

      await fillValidForm(user);
      await user.click(screen.getByTestId("save-onboarding"));

      await waitFor(() => expect(sent[0]).toBeDefined());
      expect(sent[0]?.body).not.toHaveProperty("timezone");
    } finally {
      formatter.mockRestore();
    }
  });

  it("sends someone who already has cycles to today", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", answering({ cycles: [{ id: "existing" }] }));
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("save-onboarding"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    // Re-answering the questions is not a request for another plan.
    expect(sent.some((request) => request.url === "/api/cycles/generate")).toBe(false);
  });

  it("keeps the saved answers when the planning half fails", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", (url: string) =>
      url === "/api/cycles"
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                error: { code: "internal", message: "Could not reach the plan." },
              }),
              { status: 500, headers: { "content-type": "application/json" } },
            ),
          )
        : Promise.resolve(
            new Response(JSON.stringify({ onboardedAt: "2026-08-25T22:00:00.000Z" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ),
    );
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("save-onboarding"));

    const failure = await screen.findByTestId("planning-error");
    expect(failure.textContent).toContain("Could not reach the plan.");
    // The way out is offered rather than left to the browser's back button.
    expect(failure.querySelector('a[href="/plan/new"]')).not.toBeNull();
    expect(screen.queryByTestId("submit-error")).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("sends no equipment when none is picked", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("save-onboarding"));

    await waitFor(() => expect(sent[0]).toBeDefined());
    // Training at home with nothing but the floor is a real answer.
    expect(sent[0]?.body).toMatchObject({ equipmentSlugs: [] });
  });

  it("carries a restriction with no movement pattern", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("add-restriction"));
    await user.type(screen.getByTestId("restriction-description-0"), "No jumping");
    await user.click(screen.getByTestId("save-onboarding"));

    await waitFor(() => expect(sent[0]).toBeDefined());

    const body = sent[0]?.body as { restrictions: Record<string, unknown>[] };
    expect(body.restrictions).toHaveLength(1);
    expect(body.restrictions[0]?.description).toBe("No jumping");
    // An empty select must reach the wire as absent, never as "", which the
    // slug regex would reject with a message about lowercase characters.
    expect(body.restrictions[0]?.movementPatternSlug).toBeUndefined();
  });

  it("carries a restriction mapped to a movement pattern", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("add-restriction"));
    await user.type(screen.getByTestId("restriction-description-0"), "No overhead");
    await user.click(screen.getByTestId("restriction-pattern-0"));
    await user.click(screen.getByTestId("pick-restriction-pattern-0-vertical-push"));
    await user.click(screen.getByTestId("save-onboarding"));

    await waitFor(() => expect(sent[0]).toBeDefined());

    const body = sent[0]?.body as { restrictions: Record<string, unknown>[] };
    expect(body.restrictions[0]?.movementPatternSlug).toBe("vertical-push");
  });

  it("refuses a restriction row left blank", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("add-restriction"));
    await user.click(screen.getByTestId("save-onboarding"));

    expect(await screen.findByTestId("restriction-error-0")).toBeDefined();
    expect(sent).toHaveLength(0);
  });

  it("seeds itself from what was saved last time", async () => {
    renderForm({
      ...BLANK_STATE,
      onboardedAt: new Date("2026-08-01T00:00:00Z"),
      unitSystem: "metric",
      primaryGoal: "Stay healthy",
      trainingExperience: "advanced",
      availableDays: [2, 6],
      maxWorkoutMinutes: 45,
      equipmentSlugs: ["dumbbell"],
      restrictions: [{ description: "No overhead", movementPatternSlug: null }],
    });

    // A blank form here would submit blanks over the saved answers.
    expect(screen.getByTestId<HTMLInputElement>("goal-input").value).toBe(
      "Stay healthy",
    );
    expect(screen.getByTestId<HTMLInputElement>("max-minutes-input-value").value).toBe(
      "45",
    );
    expect(
      screen.getByTestId("pick-unit-system-metric").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId("pick-day-2").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("pick-day-6").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("pick-day-1").getAttribute("aria-pressed")).toBe("false");
    expect(
      screen.getByTestId("pick-equipment-dumbbell").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByTestId<HTMLInputElement>("restriction-description-0").value,
    ).toBe("No overhead");
  });

  it("surfaces a rejected save instead of pretending it worked", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: "bad_request", message: "Unknown slug." } }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("save-onboarding"));

    expect(await screen.findByTestId("submit-error")).toBeDefined();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("is validated by the same schema the Route Handler re-validates with", () => {
    // A second, drifting client copy would pass every test above this one.
    expect(
      onboardingSchema.safeParse({
        unitSystem: "imperial",
        effortScale: "rir",
        primaryGoal: "Squat 405",
        trainingExperience: "intermediate",
        availableDays: [1],
        maxWorkoutMinutes: 75,
        equipmentSlugs: [],
      }).success,
    ).toBe(false);

    expect(
      onboardingSchema.safeParse({
        unitSystem: "imperial",
        effortScale: "rir",
        primaryGoal: "",
        trainingExperience: "intermediate",
        availableDays: [1, 4],
        maxWorkoutMinutes: 75,
        equipmentSlugs: [],
      }).success,
    ).toBe(false);
  });
});
