import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PreferencesScreen } from "@/features/settings/preferences-screen";
import { Sheets } from "@/features/ui/sheets";
import { resetUi } from "@/features/ui/sheet-store";
import { onboardingKeys, workoutKeys } from "@/lib/query/keys";
import {
  DEFAULT_COACH_PREFERENCES,
  type CoachPreferences,
} from "@/lib/coach/preferences";

/**
 * The client half of the settings contract; the server half is
 * tests/integration/preferences-route.test.ts.
 *
 * The screen seeds a form from one read and replaces everything with one PUT,
 * so what is worth proving is the seeding, the wire body, and that the caches
 * the logger and `/today` read from are invalidated when the save lands.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  resetSyncEngine: vi.fn(),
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

const PAYLOAD = {
  preferences: {
    unitSystem: "imperial",
    effortScale: "rir",
    restTimerDefaultSeconds: 120,
    wakeLockEnabled: true,
    equipmentSlugs: ["dumbbell"],
    theme: "dark",
    accent: "lime",
  },
  equipment: [
    { id: "e1", name: "Barbell", slug: "barbell", category: "commercial-gym" },
    { id: "e2", name: "Dumbbell", slug: "dumbbell", category: "commercial-gym" },
    {
      id: "e3",
      name: "Resistance Band",
      slug: "resistance-band",
      category: "home-basic",
    },
  ],
};

let sent: { method: string | undefined; body: unknown }[] = [];
let putStatus = 200;
let getStatus = 200;

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderScreen(
  schedule: Partial<CoachPreferences> & {
    availableDays?: number[] | null;
    workoutsPerWeek?: number | null;
  } = {},
): QueryClient {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
        sent.push({ method: "PUT", body });
        return Promise.resolve(
          putStatus === 200
            ? json({ preferences: body }, 200)
            : json(
                { error: { code: "internal", message: "Database unavailable." } },
                500,
              ),
        );
      }

      if (url === "/api/settings/preferences") {
        return Promise.resolve(
          getStatus === 200
            ? json(
                { ...PAYLOAD, preferences: { ...PAYLOAD.preferences, ...schedule } },
                200,
              )
            : json({ error: { code: "internal", message: "offline" } }, 503),
        );
      }

      throw new Error(`unexpected fetch ${url}`);
    }),
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <PreferencesScreen
        displayName="Sam"
        version="0.1.0"
        notice="CycleFit is derived from openGym."
      />
      <Sheets />
    </QueryClientProvider>,
  );

  return queryClient;
}

beforeEach(() => {
  resetUi();
  sent = [];
  putStatus = 200;
  getStatus = 200;
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.accent;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("preferences screen", () => {
  it("defaults old profiles and identifies the upcoming coach as AI", async () => {
    renderScreen();
    expect(
      (await screen.findByRole<HTMLInputElement>("textbox", { name: "Coach name" }))
        .value,
    ).toBe("Kai");
    expect(screen.getByTestId("coach-personality").textContent).toContain("Supportive");
    expect(
      screen
        .getByTestId("pick-coach-response-length-concise")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByText(/Save your preferences for upcoming AI coach chat/),
    ).toBeDefined();
    expect(document.querySelector('a[href="/coach"]')).toBeNull();
  });

  it("renders stored markup as a text value and saves coach choices", async () => {
    const user = userEvent.setup();
    renderScreen({
      coachName: "<img src=x onerror=alert(1)>",
      coachPersonality: "calm",
      coachResponseLength: "detailed",
    });
    const name = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Coach name",
    });
    expect(name.value).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByTestId("coach-personality").textContent).toContain("Calm");
    expect(
      screen
        .getByTestId("pick-coach-response-length-detailed")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await user.clear(name);
    await user.type(name, "  River  ");
    await user.click(screen.getByTestId("coach-personality"));
    await user.click(screen.getByTestId("pick-coach-personality-direct"));
    await user.click(screen.getByTestId("pick-coach-response-length-concise"));
    await user.click(screen.getByTestId("save-preferences"));
    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({
        coachName: "River",
        coachPersonality: "direct",
        coachResponseLength: "concise",
      }),
    );
  });

  it("associates name validation with its field and prevents an empty save", async () => {
    const user = userEvent.setup();
    renderScreen();
    const name = await screen.findByRole("textbox", { name: "Coach name" });
    await user.clear(name);
    await user.click(screen.getByTestId("save-preferences"));
    expect(await screen.findByText("Enter a coach name.")).toBeDefined();
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toBe("coach-name-error");
    expect(sent).toHaveLength(0);
  });

  it("offers training setup for null availability and preserves it when saving other preferences", async () => {
    const user = userEvent.setup();
    renderScreen({ availableDays: null, workoutsPerWeek: null });
    expect(
      (await screen.findByTestId("training-setup-link")).getAttribute("href"),
    ).toBe("/onboarding");
    expect(screen.queryByTestId("preferences-workouts-per-week")).toBeNull();
    expect(screen.queryByTestId("preferences-pick-day-1")).toBeNull();
    await user.click(screen.getByTestId("save-preferences"));
    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({
        availableDays: null,
        workoutsPerWeek: null,
      }),
    );
  });

  it("seeds and saves the weekly count separately from availability", async () => {
    const user = userEvent.setup();
    renderScreen({ availableDays: [1, 3, 5], workoutsPerWeek: 2 });
    expect(
      (await screen.findByTestId("preferences-workouts-per-week")).textContent,
    ).toContain("2 workouts per week");
    expect(
      screen.getByTestId("preferences-pick-day-3").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByText(
        "Schedule changes apply to future drafts only. Your active cycles stay unchanged.",
      ),
    ).toBeDefined();
    await user.click(screen.getByTestId("preferences-pick-day-6"));
    await user.click(screen.getByTestId("save-preferences"));
    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({
        availableDays: [1, 3, 5, 6],
        workoutsPerWeek: 2,
      }),
    );
  });

  it("refuses a count above availability without clamping and supports returning to every available day", async () => {
    const user = userEvent.setup();
    renderScreen({ availableDays: [1, 3, 5], workoutsPerWeek: 3 });
    await user.click(await screen.findByTestId("preferences-pick-day-5"));
    expect(screen.getByTestId("preferences-workouts-per-week").textContent).toContain(
      "3 workouts per week",
    );
    expect(screen.getByTestId("preferences-frequency-error").textContent).toContain(
      "cannot exceed",
    );
    await user.click(screen.getByTestId("save-preferences"));
    expect(sent).toHaveLength(0);
    await user.click(screen.getByTestId("preferences-workouts-per-week"));
    await user.click(screen.getByTestId("pick-preferences-workouts-per-week-every"));
    await waitFor(() =>
      expect(screen.queryByTestId("preferences-frequency-error")).toBeNull(),
    );
    await user.click(screen.getByTestId("save-preferences"));
    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({
        availableDays: [1, 3],
        workoutsPerWeek: null,
      }),
    );
  });

  it("rejects fewer than two available days", async () => {
    const user = userEvent.setup();
    renderScreen({ availableDays: [1, 3], workoutsPerWeek: null });
    await user.click(await screen.findByTestId("preferences-pick-day-3"));
    await user.click(screen.getByTestId("save-preferences"));
    expect(await screen.findByTestId("preferences-day-error")).toBeDefined();
    expect(sent).toHaveLength(0);
  });

  it("seeds every field from the read, equipment included", async () => {
    renderScreen();

    expect(
      (await screen.findByTestId("pick-preferences-unit-system-imperial")).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(
      screen
        .getByTestId("pick-preferences-effort-scale-rir")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByTestId<HTMLInputElement>("preferences-rest-seconds-value").value,
    ).toBe("120");
    expect(
      screen.getByTestId("preferences-wake-lock").getAttribute("aria-checked"),
    ).toBe("true");
    // The saved slug arrives ticked and the whole catalog is on screen beside
    // it, including the buckets the saved answer never touched.
    expect(
      screen.getByTestId("pick-equipment-dumbbell").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByTestId("pick-equipment-barbell").getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      screen.getByTestId("pick-equipment-resistance-band").getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("refuses a rest default outside the bounds without sending", async () => {
    const user = userEvent.setup();
    renderScreen();

    const rest = await screen.findByTestId("preferences-rest-seconds-value");
    await user.clear(rest);
    await user.type(rest, "0");
    await user.click(screen.getByTestId("save-preferences"));

    expect(await screen.findByTestId("rest-seconds-error")).toBeDefined();
    expect(sent).toHaveLength(0);
  });

  it("PUTs the whole answer and invalidates what the logger reads", async () => {
    const user = userEvent.setup();
    const queryClient = renderScreen();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    await user.click(await screen.findByTestId("pick-preferences-unit-system-metric"));
    const rest = screen.getByTestId("preferences-rest-seconds-value");
    await user.clear(rest);
    await user.type(rest, "90");
    await user.click(screen.getByTestId("preferences-wake-lock"));
    await user.click(screen.getByTestId("pick-equipment-barbell"));
    await user.click(screen.getByTestId("pick-theme-light"));
    await user.click(screen.getByTestId("pick-accent-sky"));
    await user.click(screen.getByTestId("save-preferences"));

    await waitFor(() => expect(sent).toHaveLength(1));
    // One PUT with every field, not a patch of what changed.
    expect(sent[0]?.body).toEqual({
      ...DEFAULT_COACH_PREFERENCES,
      unitSystem: "metric",
      effortScale: "rir",
      restTimerDefaultSeconds: 90,
      wakeLockEnabled: false,
      equipmentSlugs: ["barbell", "dumbbell"],
      theme: "light",
      accent: "sky",
    });

    expect(await screen.findByTestId("preferences-saved")).toBeDefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: workoutKeys.snapshots() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: onboardingKeys.all });
  });

  it("previews an appearance pick at once but only mirrors it once saved", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("pick-theme-light"));
    await user.click(screen.getByTestId("pick-accent-sky"));

    // The page recolours as you pick…
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.dataset.accent).toBe("sky");
    expect(screen.getByTestId("pick-accent-sky").getAttribute("aria-checked")).toBe(
      "true",
    );
    // …but a reload would still show the stored choice.
    expect(localStorage.getItem("cyclefit.theme")).toBeNull();

    await user.click(screen.getByTestId("save-preferences"));
    await screen.findByTestId("preferences-saved");

    expect(localStorage.getItem("cyclefit.theme")).toBe("light");
    expect(localStorage.getItem("cyclefit.accent")).toBe("sky");

    // Leaving the screen keeps what was saved, not what was last previewed.
    await user.click(screen.getByTestId("pick-accent-red"));
    expect(document.documentElement.dataset.accent).toBe("red");
    cleanup();
    expect(document.documentElement.dataset.accent).toBe("sky");
  });

  it("surfaces a rejected save instead of pretending it worked", async () => {
    const user = userEvent.setup();
    putStatus = 500;
    renderScreen();

    await screen.findByTestId("preferences-form");
    await user.click(screen.getByTestId("save-preferences"));

    expect(await screen.findByTestId("submit-error")).toBeDefined();
    expect(screen.queryByTestId("preferences-saved")).toBeNull();
  });

  it("shows the read failing rather than an empty form that would save blanks", async () => {
    getStatus = 503;
    renderScreen();

    expect(await screen.findByTestId("preferences-load-error")).toBeDefined();
    expect(screen.queryByTestId("preferences-form")).toBeNull();
  });

  it("keeps the account and about rows whatever the read does", async () => {
    const user = userEvent.setup();
    getStatus = 503;
    renderScreen();

    await screen.findByTestId("preferences-load-error");
    expect(screen.getByText("Sam")).toBeDefined();
    expect(screen.getByTestId("security-link").getAttribute("href")).toBe(
      "/settings/security",
    );
    expect(screen.getByText("0.1.0")).toBeDefined();

    await user.click(screen.getByTestId("licence-row"));
    expect(screen.getByTestId("licence-text").textContent).toBe(
      "CycleFit is derived from openGym.",
    );
    await user.click(screen.getByTestId("close-licence"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
