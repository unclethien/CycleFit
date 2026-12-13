import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PreferencesScreen } from "@/features/settings/preferences-screen";
import { Sheets } from "@/features/ui/sheets";
import { resetUi } from "@/features/ui/sheet-store";
import { authKeys, onboardingKeys, workoutKeys } from "@/lib/query/keys";
import {
  DEFAULT_COACH_PREFERENCES,
  type CoachPreferences,
} from "@/lib/coach/preferences";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";

/**
 * The client half of the settings contract; the server half is
 * tests/integration/preferences-route.test.ts.
 *
 * The screen seeds a form from one read and replaces everything with one PUT,
 * so what is worth proving is the seeding, the wire body, and that the caches
 * the logger and `/today` read from are invalidated when the save lands.
 */

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  resetSyncEngine: vi.fn(),
  useSyncEngine: () => ({
    state: { initialized: true, pendingCount: 1, failedCount: 0, reachable: true },
  }),
}));

const signOut = vi.hoisted(() => vi.fn());
vi.mock("@/features/auth/sign-out", () => ({ signOut }));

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
    primaryGoal: "Get stronger",
    trainingExperience: "intermediate",
    timezone: "America/Chicago",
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

let sent: { url: string; method: string | undefined; body: unknown }[] = [];
let putStatus = 200;
let getStatus = 200;
let accountStatus = 200;
/** How the account signs in, as the page reads it on the server. */
let signIn: { hasPassword: boolean; passkeys: number } | null = {
  hasPassword: true,
  passkeys: 1,
};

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
    primaryGoal?: string | undefined;
    trainingExperience?: string | undefined;
    timezone?: string | undefined;
    heightCm?: number | undefined;
    unitSystem?: "imperial" | "metric" | undefined;
  } = {},
): QueryClient {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
        sent.push({ url, method: "PUT", body });

        // The name saves through its own route, because it lives on `users`
        // rather than on the profile the preferences PUT replaces.
        if (url === "/api/settings/account") {
          return Promise.resolve(
            accountStatus === 200
              ? json(
                  {
                    user: {
                      id: "u1",
                      displayName: body.displayName as string,
                      isAdmin: false,
                    },
                  },
                  200,
                )
              : json(
                  { error: { code: "internal", message: "Name already taken." } },
                  500,
                ),
          );
        }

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

      if (url === "/api/settings/export/workouts") {
        sent.push({ url, method: init?.method, body: undefined });
        return Promise.resolve(
          new Response("Date,Exercise\r\n", {
            status: 200,
            headers: {
              "content-type": "text/csv; charset=utf-8",
              "content-disposition":
                'attachment; filename="cyclefit-workouts-2026-12-12.csv"',
            },
          }),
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
        signIn={signIn}
      />
      <Sheets />
    </QueryClientProvider>,
  );

  return queryClient;
}

/** The account the appearance mirror is written for. */
let account: FakeAccount;

beforeEach(() => {
  account = bindFakeAccount("u1");
  resetUi();

  // jsdom has no matchMedia, and the install-help sheet asks whether this
  // document is the installed app.
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );

  sent = [];
  putStatus = 200;
  getStatus = 200;
  accountStatus = 200;
  signIn = { hasPassword: true, passkeys: 1 };
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.accent;
});

afterEach(() => {
  account.unbind();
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
    ).toBe("/onboarding?from=settings");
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
    renderScreen({ heightCm: 178 });

    expect(
      (await screen.findByTestId("pick-preferences-unit-system-imperial")).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    // No lifter picks a rating scale: every set is rated Hard, Right or Easy.
    expect(screen.queryByTestId("preferences-effort-scale")).toBeNull();
    expect(screen.queryByText("Effort per set")).toBeNull();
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
    // Imperial profile, so the stored centimetres arrive split into the two
    // fields this screen is currently showing.
    expect(screen.getByTestId<HTMLInputElement>("preferences-height-feet").value).toBe(
      "5",
    );
    expect(
      screen.getByTestId<HTMLInputElement>("preferences-height-inches").value,
    ).toBe("10");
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
    expect(sent[0]?.url).toBe("/api/settings/preferences");
    expect(sent[0]?.body).toEqual({
      ...DEFAULT_COACH_PREFERENCES,
      unitSystem: "metric",
      restTimerDefaultSeconds: 90,
      wakeLockEnabled: false,
      equipmentSlugs: ["barbell", "dumbbell"],
      theme: "light",
      accent: "sky",
      primaryGoal: "Get stronger",
      trainingExperience: "intermediate",
      timezone: "America/Chicago",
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

  it("seeds the profile section from the read and carries it in the PUT", async () => {
    const user = userEvent.setup();
    renderScreen({ heightCm: 178 });

    const goal = await screen.findByTestId<HTMLInputElement>("preferences-goal");
    expect(goal.value).toBe("Get stronger");
    expect(screen.getByTestId("preferences-height-feet").getAttribute("value")).toBe(
      "5",
    );
    expect(screen.getByTestId("preferences-experience").textContent).toContain(
      "A few years in",
    );
    expect(screen.getByTestId("preferences-timezone").textContent).toContain(
      "America/Chicago",
    );

    await user.clear(goal);
    await user.type(goal, "  Squat 405  ");
    await user.click(screen.getByTestId("preferences-experience"));
    await user.click(screen.getByTestId("pick-preferences-experience-advanced"));
    await user.click(screen.getByTestId("preferences-timezone"));
    await user.click(screen.getByTestId("pick-preferences-timezone-Europe/Berlin"));
    await user.click(screen.getByTestId("save-preferences"));

    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({
        primaryGoal: "Squat 405",
        trainingExperience: "advanced",
        timezone: "Europe/Berlin",
        heightCm: 178,
      }),
    );
  });

  it("composes feet and inches into the centimetres it sends", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.type(await screen.findByTestId("preferences-height-feet"), "5");
    await user.type(screen.getByTestId("preferences-height-inches"), "10");
    await user.click(screen.getByTestId("save-preferences"));

    await waitFor(() => expect(sent).toHaveLength(1));
    // The crossing happens here, once, exactly as every load in the app does
    // it: the wire carries centimetres, never feet and inches.
    expect(sent[0]?.body).toMatchObject({ heightCm: 178 });
  });

  it("sends a metric height as the number that was typed", async () => {
    const user = userEvent.setup();
    renderScreen({ unitSystem: "metric" });

    await user.type(await screen.findByTestId("preferences-height-cm"), "178");
    await user.click(screen.getByTestId("save-preferences"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ heightCm: 178 });
  });

  it("treats a blank height as preserve rather than blocking the save", async () => {
    const user = userEvent.setup();
    renderScreen({ heightCm: 178, unitSystem: "metric" });

    await user.clear(await screen.findByTestId("preferences-height-cm"));
    await user.click(screen.getByTestId("save-preferences"));

    await waitFor(() => expect(sent).toHaveLength(1));
    // Omitted, which the Route Handler reads as "leave the stored height
    // alone" — the same rule the goal above follows.
    expect(sent[0]?.body).not.toHaveProperty("heightCm");
    expect(screen.queryByTestId("height-error")).toBeNull();
  });

  it("refuses a height outside the recorded range without sending", async () => {
    const user = userEvent.setup();
    renderScreen({ unitSystem: "metric" });

    await user.type(await screen.findByTestId("preferences-height-cm"), "300");
    await user.click(screen.getByTestId("save-preferences"));

    const error = await screen.findByTestId("height-error");
    expect(error.textContent).toContain("outside the range");
    expect(
      screen.getByTestId("preferences-height-cm").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(sent).toHaveLength(0);
  });

  it("treats a cleared goal as preserve rather than blocking every other change", async () => {
    const user = userEvent.setup();
    renderScreen();

    // Blank is an omission, which the Route Handler reads as "leave it alone";
    // sending "" would fail validation and lock the whole screen for a profile
    // that never answered the question.
    const goal = await screen.findByTestId<HTMLTextAreaElement>("preferences-goal");
    expect(goal.tagName).toBe("TEXTAREA");
    await user.clear(goal);
    expect(screen.getByTestId("primary-goal-note").textContent).toContain(
      "keeps your saved goal",
    );
    expect(screen.getByTestId("primary-goal-note").textContent).toContain(
      "Get stronger",
    );
    await user.click(screen.getByTestId("save-preferences"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).not.toHaveProperty("primaryGoal");
    expect(screen.queryByTestId("goal-error")).toBeNull();
  });

  it("links the goal validation error by id only while the error is shown", async () => {
    const user = userEvent.setup();
    renderScreen();

    const goal = await screen.findByTestId<HTMLTextAreaElement>("preferences-goal");
    expect(goal.getAttribute("aria-describedby")).not.toContain("goal-error");
    for (const id of (goal.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter(Boolean)) {
      expect(document.getElementById(id)).not.toBeNull();
    }

    fireEvent.change(goal, { target: { value: "a".repeat(201) } });
    await user.click(screen.getByTestId("save-preferences"));

    const error = await screen.findByTestId("goal-error");
    expect(error.id).toBe("goal-error");
    expect(goal.getAttribute("aria-invalid")).toBe("true");
    expect(goal.getAttribute("aria-describedby")?.split(/\s+/)).toContain("goal-error");
    expect(document.getElementById("goal-error")).toBe(error);
    expect(sent).toHaveLength(0);

    fireEvent.change(goal, { target: { value: "Squat 405" } });
    await waitFor(() => expect(screen.queryByTestId("goal-error")).toBeNull());
    expect(goal.getAttribute("aria-describedby")).not.toContain("goal-error");
  });

  it("shows a docked save bar on the first change, saves or discards, and updates dock clearance", async () => {
    const user = userEvent.setup();
    renderScreen({ heightCm: 178 });

    await screen.findByTestId("preferences-form");
    expect(screen.queryByTestId("settings-save-bar")).toBeNull();
    expect(screen.getByTestId("settings-dirty-status").textContent).toBe("");
    expect(document.documentElement.style.getPropertyValue("--nx-dock-clearance")).toBe(
      "",
    );

    // First edit brings up the bar, announces it, and publishes dock clearance.
    await user.click(screen.getByTestId("pick-theme-light"));
    await user.click(screen.getByTestId("pick-accent-sky"));
    await user.clear(screen.getByTestId("preferences-height-feet"));
    await user.type(screen.getByTestId("preferences-height-feet"), "6");

    const bar = await screen.findByTestId("settings-save-bar");
    expect(bar.className).toContain("nx-startdock");
    expect(screen.getByTestId("settings-dirty-status").getAttribute("role")).toBe(
      "status",
    );
    expect(screen.getByTestId("settings-dirty-status").textContent).toContain(
      "Unsaved changes",
    );
    expect(
      document.documentElement.style.getPropertyValue("--nx-dock-clearance"),
    ).toMatch(/^\d+px$/);
    expect(document.documentElement.dataset.theme).toBe("light");

    // Discard restores fields, appearance preview, and height inputs without saving.
    await user.click(screen.getByTestId("settings-discard-changes"));
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());
    expect(sent).toHaveLength(0);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.accent).toBe("lime");
    expect(screen.getByTestId<HTMLInputElement>("preferences-height-feet").value).toBe(
      "5",
    );
    expect(document.documentElement.style.getPropertyValue("--nx-dock-clearance")).toBe(
      "",
    );

    // Editing again and saving from the bar submits and dismisses the bar.
    await user.click(screen.getByTestId("pick-preferences-unit-system-metric"));
    await screen.findByTestId("settings-save-bar");
    await user.click(screen.getByTestId("settings-save-changes"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ unitSystem: "metric" });
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());
    expect(document.documentElement.style.getPropertyValue("--nx-dock-clearance")).toBe(
      "",
    );
  });

  it("hands focus to the form's Save button when the bar goes, scrolling only after a key press", async () => {
    const user = userEvent.setup();
    renderScreen({ heightCm: 178 });
    await screen.findByTestId("preferences-form");

    // Discard from the keyboard: the bar leaves and focus lands on Save.
    await user.click(screen.getByTestId("pick-theme-light"));
    const discard = await screen.findByTestId("settings-discard-changes");
    discard.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("save-preferences"));

    // Save from the keyboard does the same once the save lands.
    await user.click(screen.getByTestId("pick-theme-light"));
    (await screen.findByTestId("settings-save-changes")).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("save-preferences"));

    // A click that focused the bar's button keeps focus too, without scrolling.
    const focus = vi.spyOn(screen.getByTestId("save-preferences"), "focus");
    await user.click(screen.getByTestId("pick-accent-sky"));
    await user.click(await screen.findByTestId("settings-discard-changes"));
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });

    // A tap that never focused the bar (a phone) moves nothing.
    focus.mockClear();
    await user.click(screen.getByTestId("pick-accent-sky"));
    const discardAgain = await screen.findByTestId("settings-discard-changes");
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(discardAgain);
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());
    expect(focus).not.toHaveBeenCalled();
  });

  it("discards cleanly on an account with no saved goal", async () => {
    const user = userEvent.setup();
    renderScreen({ primaryGoal: undefined });
    await screen.findByTestId("preferences-form");

    await user.click(screen.getByTestId("pick-theme-light"));
    await user.click(await screen.findByTestId("settings-discard-changes"));
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());

    await user.type(screen.getByTestId("preferences-goal"), "Run a 5k");
    await user.click(await screen.findByTestId("settings-discard-changes"));
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());
    expect(screen.getByTestId<HTMLTextAreaElement>("preferences-goal").value).toBe("");
  });

  it("keeps focus on the bar through a failed save and does not pull it away later", async () => {
    const user = userEvent.setup();
    putStatus = 500;
    renderScreen();
    await screen.findByTestId("preferences-form");

    await user.click(screen.getByTestId("pick-theme-light"));
    const saveChanges = await screen.findByTestId("settings-save-changes");
    saveChanges.focus();
    await user.keyboard("{Enter}");
    await screen.findByTestId("settings-save-bar-error");
    // Still a real, focused button: a disabled one would have dropped focus.
    expect(document.activeElement).toBe(screen.getByTestId("settings-save-changes"));
    expect(screen.getByTestId("settings-save-changes").hasAttribute("disabled")).toBe(
      false,
    );

    // Putting the change back by hand cleans the form; focus stays put.
    const dark = screen.getByTestId("pick-theme-dark");
    await user.click(dark);
    await waitFor(() => expect(screen.queryByTestId("settings-save-bar")).toBeNull());
    expect(document.activeElement).not.toBe(screen.getByTestId("save-preferences"));
  });

  it("takes a save the form refuses to the first message, wherever the bar was pressed", async () => {
    const user = userEvent.setup();
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      renderScreen();
      const rest = await screen.findByTestId("preferences-rest-seconds-value");
      await user.clear(rest);
      await user.type(rest, "0");
      await user.click(await screen.findByTestId("settings-save-changes"));

      const message = await screen.findByTestId("rest-seconds-error");
      await waitFor(() => expect(scrolled).toHaveBeenCalled());
      expect(scrolled.mock.contexts[0]).toBe(message);
      expect(sent).toHaveLength(0);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("clears dock clearance when unmounting with unsaved changes", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("pick-preferences-unit-system-metric"));
    await screen.findByTestId("settings-save-bar");
    expect(
      document.documentElement.style.getPropertyValue("--nx-dock-clearance"),
    ).toMatch(/^\d+px$/);

    cleanup();
    expect(document.documentElement.style.getPropertyValue("--nx-dock-clearance")).toBe(
      "",
    );
  });

  it("keeps the save bar visible with the failure message when a dirty save fails", async () => {
    const user = userEvent.setup();
    putStatus = 500;
    renderScreen();

    await user.click(await screen.findByTestId("pick-preferences-unit-system-metric"));
    await user.click(await screen.findByTestId("settings-save-changes"));

    expect(
      (await screen.findByTestId("settings-save-bar-error")).textContent,
    ).toContain("Database unavailable.");
    expect(screen.getByTestId("settings-save-bar")).toBeDefined();
  });

  it("offers the stored zone even when the canonical list omits it", async () => {
    const user = userEvent.setup();
    renderScreen({ timezone: "US/Central" });

    expect((await screen.findByTestId("preferences-timezone")).textContent).toContain(
      "US/Central",
    );
    await user.click(screen.getByTestId("preferences-timezone"));
    expect(
      screen
        .getByTestId("pick-preferences-timezone-US/Central")
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("renames the account from its own row, refusing a blank name first", async () => {
    const user = userEvent.setup();
    const queryClient = renderScreen();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");

    await user.click(await screen.findByTestId("account-name"));
    const name = await screen.findByTestId<HTMLInputElement>("account-name-input");
    expect(name.value).toBe("Sam");

    // Refused by the shared schema before anything is sent.
    await user.clear(name);
    await user.click(screen.getByTestId("save-account-name"));
    expect(await screen.findByTestId("account-name-error")).toBeDefined();
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(sent).toHaveLength(0);

    await user.type(name, "  Thien  ");
    await user.click(screen.getByTestId("save-account-name"));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      url: "/api/settings/account",
      method: "PUT",
      body: { displayName: "Thien" },
    });
    // `/today` greets from the session read, so it is the cache that must go.
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: authKeys.all }),
    );
    await waitFor(() => expect(screen.queryByTestId("account-name-input")).toBeNull());
  });

  it("keeps the rename sheet open and says why when the save fails", async () => {
    const user = userEvent.setup();
    accountStatus = 500;
    renderScreen();

    await user.click(await screen.findByTestId("account-name"));
    await user.click(await screen.findByTestId("save-account-name"));

    expect(await screen.findByText("Name already taken.")).toBeDefined();
    expect(screen.getByTestId("account-name-input")).toBeDefined();
  });

  it("describes how the account signs in from its real methods", async () => {
    signIn = { hasPassword: true, passkeys: 0 };
    renderScreen();
    const passwordOnly = screen.getByTestId("account-name").textContent ?? "";
    expect(passwordOnly).toContain("Signs in with a password");
    expect(passwordOnly.toLowerCase()).not.toContain("passkey");
    expect(screen.getByTestId("security-link").textContent).toContain(
      "Sign-in and security",
    );
    cleanup();

    signIn = { hasPassword: false, passkeys: 2 };
    renderScreen();
    const passkeysOnly = screen.getByTestId("account-name").textContent ?? "";
    expect(passkeysOnly).toContain("Signs in with 2 passkeys");
    expect(passkeysOnly.toLowerCase()).not.toContain("password");
    cleanup();

    signIn = { hasPassword: true, passkeys: 1 };
    renderScreen();
    expect(screen.getByTestId("account-name").textContent).toContain(
      "Signs in with a password and a passkey",
    );
    cleanup();

    // Unread, the row claims no method at all.
    signIn = null;
    renderScreen();
    expect(screen.getByTestId("account-name").textContent).toContain("Tap to rename");
    expect(screen.getByTestId("account-name").textContent).not.toMatch(/Signs in/);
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

  it("asks before signing out and names the change still waiting on the device", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(screen.getByTestId("sign-out"));
    const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
    expect(dialog.textContent).toContain("One change has not synced yet");
    // Staying is the focused answer, and nothing was sent by asking.
    expect(document.activeElement).toBe(screen.getByTestId("sign-out-sheet-cancel"));
    expect(sent).toEqual([]);

    await user.click(screen.getByTestId("sign-out-sheet-cancel"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers training setup to a fully onboarded profile too", async () => {
    renderScreen({ availableDays: [1, 3, 5], workoutsPerWeek: 3 });

    const link = await screen.findByTestId("training-setup-link");
    expect(link.getAttribute("href")).toBe("/onboarding?from=settings");
    // The schedule fields stay where they were; the link is an addition.
    expect(screen.getByTestId("preferences-workouts-per-week")).toBeDefined();
    expect(screen.queryByTestId("training-setup-unsaved")).toBeNull();
  });

  it("warns before training setup carries unsaved settings away", async () => {
    const user = userEvent.setup();
    renderScreen({ availableDays: [1, 3, 5], workoutsPerWeek: 3 });

    await screen.findByTestId("preferences-wake-lock");
    await user.click(screen.getByTestId("preferences-wake-lock"));

    expect(await screen.findByTestId("training-setup-unsaved")).toBeDefined();
    // The link is still there: the warning explains, it does not block.
    expect(screen.getByTestId("training-setup-link").getAttribute("href")).toBe(
      "/onboarding?from=settings",
    );
  });

  it("re-opens install help without touching the dismissal flag", async () => {
    const user = userEvent.setup();
    localStorage.setItem("cyclefit:a2hs-dismissed", "1");
    renderScreen();

    await screen.findByTestId("install-help-row");
    await user.click(screen.getByTestId("install-help-row"));

    expect(await screen.findByRole("dialog")).toBeDefined();
    expect(localStorage.getItem("cyclefit:a2hs-dismissed")).toBe("1");

    await user.click(screen.getByTestId("close-install-help"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(localStorage.getItem("cyclefit:a2hs-dismissed")).toBe("1");
  });

  it("keeps install help reachable when the preferences read fails", async () => {
    const user = userEvent.setup();
    getStatus = 503;
    renderScreen();

    await screen.findByTestId("preferences-load-error");
    await user.click(screen.getByTestId("install-help-row"));
    expect(await screen.findByRole("dialog")).toBeDefined();
  });

  it("does not lose an unsaved edit while install help is open", async () => {
    const user = userEvent.setup();
    renderScreen({ availableDays: [1, 3, 5], workoutsPerWeek: 3 });

    await screen.findByTestId("preferences-wake-lock");
    await user.click(screen.getByTestId("preferences-wake-lock"));
    const before = screen
      .getByTestId("preferences-wake-lock")
      .getAttribute("aria-checked");

    await user.click(screen.getByTestId("install-help-row"));
    await screen.findByRole("dialog");
    await user.click(screen.getByTestId("close-install-help"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(
      screen.getByTestId("preferences-wake-lock").getAttribute("aria-checked"),
    ).toBe(before);
    expect(sent).toEqual([]);
  });

  it("downloads the workout history outside the form, without saving or asking about an unsaved edit", async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:http://localhost/history");
    URL.revokeObjectURL = vi.fn();
    renderScreen({ availableDays: [1, 3, 5], workoutsPerWeek: 3 });

    // The file link's click, as the page sees it once the unsaved-changes guard
    // has had its turn: whether the guard held it, and the name it saves under.
    // Registered after the screen mounted, so it runs after the guard; it then
    // stops jsdom from trying to follow the link.
    const downloads: { download: string; held: boolean }[] = [];
    const observe = (event: MouseEvent) => {
      if (!(event.target instanceof HTMLAnchorElement)) return;
      if (!event.target.hasAttribute("download")) return;
      downloads.push({ download: event.target.download, held: event.defaultPrevented });
      event.preventDefault();
    };
    document.addEventListener("click", observe, true);

    await screen.findByTestId("preferences-wake-lock");
    await user.click(screen.getByTestId("preferences-wake-lock"));
    const before = screen
      .getByTestId("preferences-wake-lock")
      .getAttribute("aria-checked");

    try {
      await user.click(screen.getByTestId("export-history"));

      await waitFor(() => {
        expect(downloads).toEqual([
          { download: "cyclefit-workouts-2026-12-12.csv", held: false },
        ]);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(sent).toEqual([
        { url: "/api/settings/export/workouts", method: undefined, body: undefined },
      ]);
      expect(
        screen.getByTestId("preferences-wake-lock").getAttribute("aria-checked"),
      ).toBe(before);
    } finally {
      document.removeEventListener("click", observe, true);
    }
  });

  it("keeps the history download when the preferences read fails", async () => {
    getStatus = 503;
    renderScreen();

    await screen.findByTestId("preferences-load-error");
    const row = screen.getByTestId("export-history") as HTMLButtonElement;
    expect(row.disabled).toBe(false);
    expect(row.textContent).toContain("Download workout history");
  });
});

/**
 * Clicks and reports whether the unsaved-changes guard held the click. The
 * guard stops the event in the capture phase at the document; the observer sits
 * beside it (registered later, so it runs after) and then stops jsdom from
 * trying to navigate.
 */
function clickHeld(target: HTMLElement): boolean {
  let held = false;
  const observe = (event: MouseEvent) => {
    held = event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener("click", observe, true);
  fireEvent.click(target);
  document.removeEventListener("click", observe, true);
  return held;
}

describe("leaving the settings page", () => {
  beforeEach(() => {
    router.push.mockClear();
    window.history.replaceState(null, "", "/settings");
    vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    vi.spyOn(window.history, "go").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lets a clean page go without asking", async () => {
    renderScreen();

    await screen.findByTestId("preferences-wake-lock");

    expect(clickHeld(screen.getByTestId("training-setup-link"))).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    const unloading = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unloading);
    expect(unloading.defaultPrevented).toBe(false);
  });

  it("asks before a link takes unsaved changes away, and keeps them on Keep editing", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("pick-preferences-unit-system-metric"));

    expect(clickHeld(screen.getByTestId("training-setup-link"))).toBe(true);
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(dialog.textContent).toContain("This page has changes that are not saved");
    expect(dialog.textContent).not.toContain("plan");
    expect(router.push).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("unsaved-guard-cancel"));
    expect(router.push).not.toHaveBeenCalled();
    expect(
      screen
        .getByTestId("pick-preferences-unit-system-metric")
        .getAttribute("aria-pressed"),
    ).toBe("true");

    expect(clickHeld(screen.getByTestId("training-setup-link"))).toBe(true);
    await user.click(await screen.findByTestId("unsaved-guard-confirm"));
    expect(router.push).toHaveBeenCalledWith("/onboarding?from=settings");
  });

  it("counts a changed equipment pick as a change", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("pick-equipment-barbell"));

    expect(clickHeld(screen.getByTestId("training-setup-link"))).toBe(true);
    const unloading = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unloading);
    expect(unloading.defaultPrevented).toBe(true);
  });

  it("stops asking once the changes are saved", async () => {
    const user = userEvent.setup();
    renderScreen();

    await user.click(await screen.findByTestId("pick-preferences-unit-system-metric"));
    expect(await screen.findByTestId("training-setup-unsaved")).toBeDefined();
    await user.click(screen.getByTestId("save-preferences"));
    await screen.findByTestId("preferences-saved");

    await waitFor(() =>
      expect(screen.queryByTestId("training-setup-unsaved")).toBeNull(),
    );
    expect(clickHeld(screen.getByTestId("training-setup-link"))).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps asking when the save is refused", async () => {
    const user = userEvent.setup();
    putStatus = 500;
    renderScreen();

    await user.click(await screen.findByTestId("pick-preferences-unit-system-metric"));
    await user.click(screen.getByTestId("save-preferences"));
    await screen.findByTestId("submit-error");

    expect(clickHeld(screen.getByTestId("training-setup-link"))).toBe(true);
  });

  describe("signing out with unsaved changes", () => {
    beforeEach(() => signOut.mockReset());

    /** Whether the browser's own "Leave site?" would be asked right now. */
    function leaveSitePrompt(): boolean {
      const unloading = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unloading);
      return unloading.defaultPrevented;
    }

    async function confirmSignOut(): Promise<void> {
      const user = userEvent.setup();
      await user.click(
        await screen.findByTestId("pick-preferences-unit-system-metric"),
      );
      expect(leaveSitePrompt()).toBe(true);
      await user.click(screen.getByTestId("sign-out"));
      await user.click(await screen.findByTestId("sign-out-sheet-confirm"));
    }

    it("does not ask the browser's question on top of its own, which the document is about to leave", async () => {
      let promptedAsItLeft: boolean | null = null;
      signOut.mockImplementation(() => {
        promptedAsItLeft = leaveSitePrompt();
        return Promise.resolve({ signedOut: true });
      });
      renderScreen();

      await confirmSignOut();

      await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
      expect(promptedAsItLeft).toBe(false);
    });

    it("asks again if signing out did not happen and the page stays", async () => {
      signOut.mockResolvedValue({ signedOut: false, message: "offline" });
      renderScreen();

      await confirmSignOut();

      await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(leaveSitePrompt()).toBe(true));
    });
  });
});
