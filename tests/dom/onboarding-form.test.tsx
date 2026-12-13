import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OnboardingForm,
  type OnboardingCatalogs,
  type OnboardingMode,
  WAITING_PACE,
  type WaitingPace,
} from "@/features/onboarding/onboarding-form";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { dayDate } from "@/lib/cycles/describe";
import { MAX_START_OFFSET_DAYS, shiftDate } from "@/lib/cycles/start-date";
import { todayLocalDate } from "@/lib/dates/local-date";
import { ONBOARDING_DRAFT_KEY } from "@/lib/onboarding/draft-storage";
import { onboardingSchema } from "@/lib/onboarding/profile";
import { settingsKeys } from "@/lib/query/keys";
import type { OnboardingState } from "@/server/repositories/profile";

/**
 * The client half of the shared-schema parity FRONTEND_DATA_ARCHITECTURE.md §6
 * requires; the server half is tests/integration/onboarding-route.test.ts.
 *
 * The parity claim only means something if both sides really are the same
 * object, so the last test asserts the schema itself rejects what the form
 * refused — a second, drifting client copy would pass every test above it.
 *
 * The form is four steps over one submit, so a control is only in the document
 * while its own step is showing. Every test therefore walks the steps it needs
 * rather than reaching for a field by id alone.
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
    { id: "e3", name: "Bodyweight", slug: "bodyweight", category: "bodyweight" },
  ],
  movementPatterns: [
    { id: "p1", name: "Vertical Push", slug: "vertical-push" },
    { id: "p2", name: "Horizontal Push", slug: "horizontal-push" },
  ],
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
  includeCardio: false,
  restPreference: "standard",
  equipmentSlugs: [],
  restrictions: [],
};

/** 5 ft 10 in, in the centimetres the wire carries. */
const HEIGHT_CM = 178;
/** 176 lb, in the kilograms the wire carries. */
const WEIGHT_KG = 79.83;

let sent: { url: string; method: string | undefined; body: unknown }[] = [];

function renderForm(
  state: OnboardingState = BLANK_STATE,
  pace: WaitingPace = WAITING_PACE,
  queryClient: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
  mode: OnboardingMode = "first-run",
): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={queryClient}>
      <OnboardingForm state={state} catalogs={CATALOGS} pace={pace} mode={mode} />
      <Sheets />
    </QueryClientProvider>,
  );
}

/** A JSON body of the shape `/api/cycles` answers with. */
function cyclesListing(cycles: { id: string }[]): Response {
  return new Response(JSON.stringify({ cycles }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** What a proxy answers when the server has not finished: no JSON, one status. */
function gatewayTimeout(): Response {
  return new Response("<html>524</html>", {
    status: 524,
    headers: { "content-type": "text/html" },
  });
}

/** The reads that recover a plan after a gateway timeout: instant, few. */
const QUICK_PACE: WaitingPace = { slowAfterMs: 0, attempts: 4, intervalMs: 0 };

type User = ReturnType<typeof userEvent.setup>;
type Gap = { days?: boolean; goal?: boolean; measurements?: boolean };

/** Step 1, in the imperial units a blank profile starts in. */
async function fillAboutYou(user: User, skip: Gap = {}): Promise<void> {
  if (!skip.goal) {
    await user.type(screen.getByTestId("goal-input"), "Squat 405");
  }
  await user.click(screen.getByTestId("experience-select-intermediate"));
  if (!skip.measurements) {
    await user.type(screen.getByTestId("height-feet"), "5");
    await user.type(screen.getByTestId("height-inches"), "10");
    await user.type(screen.getByTestId("bodyweight-input"), "176");
  }
}

/** Step 2. */
async function fillYourWeek(user: User, skip: Gap = {}): Promise<void> {
  if (!skip.days) {
    await user.click(screen.getByTestId("pick-day-1"));
    await user.click(screen.getByTestId("pick-day-4"));
  }
  await user.clear(screen.getByTestId("max-minutes-input-value"));
  await user.type(screen.getByTestId("max-minutes-input-value"), "75");
}

async function continueStep(user: User): Promise<void> {
  await user.click(screen.getByTestId("onboarding-next"));
}

/**
 * Fills every field the schema requires and stops on the last step, where the
 * only button is the one that sends. Picks Bodyweight only on step 3 so
 * step 3 advances without opening the empty-equipment confirmation dialog.
 */
async function fillValidForm(user: User, skip: Gap = {}): Promise<void> {
  await fillAboutYou(user, skip);
  await continueStep(user);
  await fillYourWeek(user, skip);
  await continueStep(user);
  await user.click(screen.getByTestId("equipment-gym-bodyweight"));
  await continueStep(user);
}

async function submitForm(user: User): Promise<void> {
  await user.click(screen.getByTestId("save-onboarding"));
}

beforeEach(() => {
  resetUi();
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.cookie = "cyclefit_user=; max-age=0; path=/";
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
    const user = userEvent.setup();
    renderForm({ ...BLANK_STATE, availableDays: [1, 3, 5] });

    await fillAboutYou(user);
    await continueStep(user);

    expect(screen.getByTestId("workouts-per-week").textContent).toContain(
      "Every available day",
    );
    expect(sent).toHaveLength(0);
  });

  it("saves a weekly count independently of availability", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await user.click(screen.getByTestId("pick-day-6"));
    await user.click(screen.getByTestId("workouts-per-week"));
    for (const count of [2, 3, 4, 5, 6, 7]) {
      expect(
        screen.getByTestId(`pick-workouts-per-week-${String(count)}`),
      ).toBeDefined();
    }
    await user.click(screen.getByTestId("pick-workouts-per-week-2"));
    await continueStep(user);
    await user.click(screen.getByTestId("equipment-gym-bodyweight"));
    await continueStep(user);
    await submitForm(user);

    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({
        availableDays: [1, 4, 6],
        workoutsPerWeek: 2,
      }),
    );
  });

  it("keeps a saved count when removing availability, blocks the step, and clears the error when repaired", async () => {
    const user = userEvent.setup();
    renderForm({ ...BLANK_STATE, availableDays: [1, 4, 6], workoutsPerWeek: 3 });

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user, { days: true });
    await user.click(screen.getByTestId("pick-day-6"));

    expect(screen.getByTestId("workouts-per-week").textContent).toContain(
      "3 workouts per week",
    );
    expect(screen.getByTestId("frequency-error").textContent).toContain(
      "cannot exceed",
    );

    await continueStep(user);
    // Still on the step that can fix it, and nothing has been written.
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");
    expect(sent).toHaveLength(0);

    await user.click(screen.getByTestId("pick-day-6"));
    await waitFor(() => expect(screen.queryByTestId("frequency-error")).toBeNull());
    await user.click(screen.getByTestId("workouts-per-week"));
    await user.click(screen.getByTestId("pick-workouts-per-week-every"));
    await continueStep(user);
    await user.click(screen.getByTestId("equipment-gym-bodyweight"));
    await continueStep(user);
    await submitForm(user);

    await waitFor(() => expect(sent[0]?.body).toMatchObject({ workoutsPerWeek: null }));
  });

  it("refuses to leave the first step without a goal", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user, { goal: true });
    await continueStep(user);

    expect(await screen.findByTestId("goal-error")).toBeDefined();
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 1 of 4");
    // The point is not the message — it is that nothing was sent.
    expect(sent).toHaveLength(0);
  });

  it("refuses to leave the first step without both measurements", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user, { measurements: true });
    await continueStep(user);

    expect(await screen.findByTestId("height-error")).toBeDefined();
    expect(screen.getByTestId("bodyweight-error")).toBeDefined();
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 1 of 4");
    expect(sent).toHaveLength(0);
  });

  it("refuses a height no person has", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user, { measurements: true });
    // Inches typed into the feet box: the classic entry slip, and 70 ft is the
    // one bound a form can be sure about.
    await user.type(screen.getByTestId("height-feet"), "70");
    await user.type(screen.getByTestId("bodyweight-input"), "176");
    await continueStep(user);

    expect((await screen.findByTestId("height-error")).textContent).toContain(
      "outside the range",
    );
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 1 of 4");
    expect(sent).toHaveLength(0);
  });

  it("carries twelve inches or more into feet", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("height-feet"), "6");
    await user.type(screen.getByTestId("height-inches"), "14");

    // 6 ft 14 in is 7 ft 2 in, which is the height the boxes now read.
    expect(screen.getByTestId<HTMLInputElement>("height-feet").value).toBe("7");
    expect(screen.getByTestId<HTMLInputElement>("height-inches").value).toBe("2");
  });

  it("refuses fewer than two training days", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user, { days: true });
    await user.click(screen.getByTestId("pick-day-1"));
    await continueStep(user);

    // A fortnight scheduled on one weekday is two workouts, not a plan.
    expect(await screen.findByTestId("day-error")).toBeDefined();
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");
    expect(sent).toHaveLength(0);
  });

  it("re-enters a refused step quiet after Back", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user, { days: true });
    await user.click(screen.getByTestId("pick-day-1"));
    await continueStep(user);
    expect(await screen.findByTestId("day-error")).toBeDefined();

    // Leaving the step takes its errors with it: coming back is a fresh look,
    // not a page that is still shouting about a fix it cannot see yet.
    await user.click(screen.getByTestId("onboarding-back"));
    await continueStep(user);
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");
    expect(screen.queryByTestId("day-error")).toBeNull();
  });

  it("refuses a session length shorter than a warm-up", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await user.clear(screen.getByTestId("max-minutes-input-value"));
    await user.type(screen.getByTestId("max-minutes-input-value"), "5");
    await continueStep(user);

    expect(await screen.findByTestId("max-minutes-error")).toBeDefined();
    expect(sent).toHaveLength(0);
  });

  it("counts the steps as it goes and walks back without losing anything", async () => {
    const user = userEvent.setup();
    renderForm();

    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 1 of 4");
    await user.click(screen.getByTestId("pick-unit-system-metric"));
    await user.type(screen.getByTestId("goal-input"), "Squat 405");
    await user.click(screen.getByTestId("experience-select-intermediate"));
    await user.type(screen.getByTestId("height-cm"), "178");
    await user.type(screen.getByTestId("bodyweight-input"), "80");
    await continueStep(user);

    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");
    await fillYourWeek(user);
    await continueStep(user);
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 3 of 4");

    await user.click(screen.getByTestId("onboarding-back"));
    await user.click(screen.getByTestId("onboarding-back"));

    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 1 of 4");
    expect(screen.getByTestId<HTMLInputElement>("goal-input").value).toBe("Squat 405");
    expect(screen.getByTestId<HTMLInputElement>("height-cm").value).toBe("178");
    expect(screen.getByTestId<HTMLInputElement>("bodyweight-input").value).toBe("80");
    expect(
      screen.getByTestId("pick-unit-system-metric").getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("converts what is on screen once when the units change", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("height-feet"), "5");
    await user.type(screen.getByTestId("height-inches"), "10");
    await user.type(screen.getByTestId("bodyweight-input"), "176");
    await user.click(screen.getByTestId("pick-unit-system-metric"));

    // The stored value is what is shown again, rather than a number converted
    // out of and back into the boxes on every keystroke.
    expect(screen.getByTestId<HTMLInputElement>("height-cm").value).toBe("178");
    expect(screen.getByTestId<HTMLInputElement>("bodyweight-input").value).toBe(
      String(WEIGHT_KG),
    );
  });

  it("treats Enter on an earlier step as Continue and sends nothing", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await user.type(screen.getByTestId("goal-input"), "{Enter}");

    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");
    expect(sent).toHaveLength(0);
  });

  it("PUTs the answers and opens the cycle it had written", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    // No rating scale is asked for: every set is rated Hard, Right or Easy.
    expect(screen.queryByTestId("effort-scale")).toBeNull();
    expect(screen.queryByText("Effort per set")).toBeNull();
    await fillYourWeek(user);
    await continueStep(user);
    // The designed flow: name the gym, then trim what it got wrong.
    await user.click(screen.getByTestId("equipment-gym-commercial"));
    await user.click(screen.getByTestId("pick-equipment-dumbbell"));
    await continueStep(user);
    await submitForm(user);

    await waitFor(() => expect(sent[0]).toBeDefined());

    expect(sent[0]?.url).toBe("/api/onboarding");
    // PUT, not POST: the same body twice must leave the same rows.
    expect(sent[0]?.method).toBe("PUT");
    expect(sent[0]?.body).toMatchObject({
      primaryGoal: "Squat 405",
      trainingExperience: "intermediate",
      heightCm: HEIGHT_CM,
      bodyweightKg: WEIGHT_KG,
      availableDays: [1, 4],
      workoutsPerWeek: null,
      maxWorkoutMinutes: 75,
      equipmentSlugs: ["barbell", "bodyweight"],
    });
    // The stored scale is not the app's to send: omission keeps what is stored.
    expect(sent[0]?.body).not.toHaveProperty("effortScale");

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
    expect(sent[2]?.body).toMatchObject({ startsOn: todayLocalDate() });
  });

  it("marks the Settings read stale once the answers are saved", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    // What the app layout fetched before the answers existed.
    queryClient.setQueryData(settingsKeys.preferences(), { primaryGoal: null });
    renderForm(BLANK_STATE, WAITING_PACE, queryClient);

    await fillValidForm(user);
    await submitForm(user);

    await waitFor(() =>
      expect(queryClient.getQueryState(settingsKeys.preferences())?.isInvalidated).toBe(
        true,
      ),
    );
  });

  it("opens the cycle on the day the user picked", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    fireEvent.change(screen.getByTestId("onboarding-starts-on"), {
      target: { value: shiftDate(todayLocalDate(), 7) },
    });
    await submitForm(user);

    await waitFor(() =>
      expect(
        sent.find((request) => request.url === "/api/cycles/generate")?.body,
      ).toBeDefined(),
    );
    expect(
      sent.find((request) => request.url === "/api/cycles/generate")?.body,
    ).toMatchObject({ startsOn: shiftDate(todayLocalDate(), 7) });
  });

  it("says how long the first cycle runs and where it ends", async () => {
    const user = userEvent.setup();
    renderForm();
    await fillValidForm(user);

    /** The first date after today that falls on this Sunday-based weekday. */
    function next(weekday: number): string {
      for (let days = 1; ; days += 1) {
        const date = shiftDate(todayLocalDate(), days);
        if (new Date(`${date}T00:00:00Z`).getUTCDay() === weekday) return date;
      }
    }

    const cases = [
      { startsOn: next(3), days: 19, explained: true },
      { startsOn: next(4), days: 18, explained: true },
      { startsOn: next(5), days: 17, explained: true },
      { startsOn: next(2), days: 13, explained: true },
      { startsOn: next(1), days: 14, explained: false },
    ];

    for (const { startsOn, days, explained } of cases) {
      fireEvent.change(screen.getByTestId("onboarding-starts-on"), {
        target: { value: startsOn },
      });

      const note = screen.getByTestId("onboarding-cycle-length").textContent ?? "";
      const sunday = shiftDate(startsOn, days - 1);
      expect(new Date(`${sunday}T00:00:00Z`).getUTCDay()).toBe(0);
      expect(note).toContain(
        `Your first cycle runs ${String(days)} days, through ${dayDate(startsOn, days - 1)}`,
      );
      expect(note.includes("so the next one starts on a Monday")).toBe(explained);
      expect(note).toContain("Today is fine");
    }
  });

  it("refuses a start date in the past, and sends nothing", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    fireEvent.change(screen.getByTestId("onboarding-starts-on"), {
      target: { value: shiftDate(todayLocalDate(), -1) },
    });
    await submitForm(user);

    expect(
      (await screen.findByTestId("onboarding-starts-on-error")).textContent,
    ).toContain("cannot start in the past");
    expect(sent).toHaveLength(0);
  });

  it("refuses a start date past the horizon, and sends nothing", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    fireEvent.change(screen.getByTestId("onboarding-starts-on"), {
      target: { value: shiftDate(todayLocalDate(), MAX_START_OFFSET_DAYS + 1) },
    });
    await submitForm(user);

    expect(
      (await screen.findByTestId("onboarding-starts-on-error")).textContent,
    ).toContain("within the next 30 days");
    expect(sent).toHaveLength(0);
  });

  it("sends one PUT however often the button is pressed", async () => {
    const user = userEvent.setup();
    // The save is held open, which is the state a second press arrives in on a
    // real connection and the only state in which the guards mean anything.
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = answering({ cycles: [] });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url === "/api/onboarding"
        ? held.then(() => answer(url, init))
        : answer(url, init),
    );
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByTestId("save-onboarding"));

    expect(screen.getByTestId("save-onboarding").hasAttribute("disabled")).toBe(true);
    // Enter reaches the same handler without touching the disabled button, so
    // the guard that counts is the one inside it.
    fireEvent.submit(screen.getByTestId("onboarding-form"));
    release();

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        "/plan/01936b3c-0000-7000-8000-0000000000c1",
      ),
    );
    // A profile written twice is harmless — a cycle generated twice is not.
    expect(sent.filter((request) => request.url === "/api/onboarding")).toHaveLength(1);
  });

  it("sends the device's own time zone with the answers", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    await submitForm(user);

    await waitFor(() => expect(sent[0]).toBeDefined());
    // Nothing on screen asks for it: the device already knows, and every "what
    // is today" decision in the app reads the column this writes.
    expect(sent[0]?.body).toMatchObject({
      timezone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  it("onboards without a zone when the device will not report one", async () => {
    const user = userEvent.setup();
    // A browser whose Intl reports no zone. The field is optional so the
    // deployment default registration wrote stands, rather than blocking setup.
    // It still formats dates, which the start step's copy does.
    const RealDateTimeFormat = Intl.DateTimeFormat;
    const formatter = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      const real = new RealDateTimeFormat(locales, options);
      return {
        format: (date?: Date | number) => real.format(date),
        resolvedOptions: () => ({ ...real.resolvedOptions(), timeZone: "" }),
      } as Intl.DateTimeFormat;
    });

    try {
      renderForm();

      await fillValidForm(user);
      await submitForm(user);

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
    await submitForm(user);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/today"));
    // Re-answering the questions is not a request for another plan, so the day
    // they picked describes a cycle nobody is generating and is never sent.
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
    await submitForm(user);

    const failure = await screen.findByTestId("planning-error");
    expect(failure.textContent).toContain("Could not reach the plan.");
    expect(failure.textContent).not.toContain("plan..");
    // The way out is offered rather than left to the browser's back button.
    expect(failure.querySelector('a[href="/plan/new"]')).not.toBeNull();
    expect(screen.queryByTestId("submit-error")).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("lets a refused generate be answered with another date", async () => {
    const user = userEvent.setup();
    let refuse = true;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        sent.push({
          url,
          method: init?.method,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        });

        if (url === "/api/cycles") {
          return Promise.resolve(
            new Response(JSON.stringify({ cycles: [] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }

        if (url === "/api/cycles/generate") {
          if (refuse) {
            refuse = false;
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  error: {
                    code: "bad_request",
                    message: "A cycle cannot start in the past.",
                  },
                }),
                { status: 400, headers: { "content-type": "application/json" } },
              ),
            );
          }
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
      }),
    );
    renderForm();

    await fillValidForm(user);
    await submitForm(user);

    expect((await screen.findByTestId("planning-error")).textContent).toContain(
      "cannot start in the past",
    );

    fireEvent.change(screen.getByTestId("onboarding-starts-on"), {
      target: { value: shiftDate(todayLocalDate(), 3) },
    });
    await submitForm(user);

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        "/plan/01936b3c-0000-7000-8000-0000000000c1",
      ),
    );
    // The profile is written again on the way through, which is what a PUT of
    // the same answers is for: the second save replaces the first.
    expect(sent.at(-1)?.body).toMatchObject({
      startsOn: shiftDate(todayLocalDate(), 3),
    });
  });

  it("asks before continuing with no equipment and selects bodyweight only when confirmed", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await continueStep(user);
    await continueStep(user);

    const dialog = await screen.findByRole("dialog", {
      name: "Plan with bodyweight exercises only?",
    });
    const chooseBtn = within(dialog).getByTestId("bodyweight-confirm-choose");
    const bodyweightBtn = within(dialog).getByTestId("bodyweight-confirm-continue");
    expect(document.activeElement).toBe(chooseBtn);

    // Choose equipment stays on the equipment step.
    await user.click(chooseBtn);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 3 of 4");

    // Confirming Bodyweight only selects bodyweight and moves on.
    await continueStep(user);
    await user.click(await screen.findByTestId("bodyweight-confirm-continue"));
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 4 of 4");
    expect(screen.getByTestId("onboarding-answers").textContent).toContain(
      "Bodyweight only",
    );

    await submitForm(user);
    await waitFor(() => expect(sent[0]).toBeDefined());
    expect(sent[0]?.body).toMatchObject({ equipmentSlugs: ["bodyweight"] });
    expect(bodyweightBtn).toBeDefined();
  });

  it("carries a free-text note with no movement pattern and never matches automatically", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await continueStep(user);
    await user.click(screen.getByTestId("equipment-gym-bodyweight"));
    await user.click(screen.getByTestId("add-restriction"));
    expect(screen.getByTestId("restriction-note-hint-0").textContent).toBe(
      "Recorded only, does not filter.",
    );
    await user.type(screen.getByTestId("restriction-description-0"), "No jumping");
    await continueStep(user);
    expect(screen.getByTestId("answers-notes").textContent).toContain("Notes:");
    expect(screen.getByTestId("answers-notes").textContent).toContain("No jumping");
    expect(screen.queryByTestId("answers-kept-out")).toBeNull();
    await submitForm(user);

    await waitFor(() => expect(sent[0]).toBeDefined());

    const body = sent[0]?.body as { restrictions: Record<string, unknown>[] };
    expect(body.restrictions).toHaveLength(1);
    expect(body.restrictions[0]?.description).toBe("No jumping");
    expect(body.restrictions[0]?.movementPatternSlug).toBeUndefined();
  });

  it("carries a restriction mapped to a movement pattern from the picker and examples", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await continueStep(user);
    await user.click(screen.getByTestId("equipment-gym-bodyweight"));
    await user.click(screen.getByTestId("restriction-example-no-overhead-pressing"));
    expect(screen.getByTestId("selected-restriction-patterns").textContent).toContain(
      "Overhead pressing (Vertical Push)",
    );
    expect(
      screen
        .getByTestId("pick-restriction-pattern-vertical-push")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await continueStep(user);
    expect(screen.getByTestId("answers-kept-out").textContent).toContain(
      "Kept out of your plans:",
    );
    expect(screen.getByTestId("answers-kept-out").textContent).toContain(
      "Overhead pressing",
    );
    await submitForm(user);

    await waitFor(() => expect(sent[0]).toBeDefined());

    const body = sent[0]?.body as { restrictions: Record<string, unknown>[] };
    expect(body.restrictions[0]?.movementPatternSlug).toBe("vertical-push");
  });

  it("refuses a restriction row left blank", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await continueStep(user);
    await user.click(screen.getByTestId("add-restriction"));
    await continueStep(user);

    const error = await screen.findByTestId("restriction-error-0");
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 3 of 4");
    expect(sent).toHaveLength(0);

    // The refusal is tied to the note it is about, beside the note's own hint.
    const note = screen.getByTestId("restriction-description-0");
    expect(note.getAttribute("aria-invalid")).toBe("true");
    const described = (note.getAttribute("aria-describedby") ?? "").split(" ");
    expect(described).toContain(error.id);
    expect(described).toContain(screen.getByTestId("restriction-note-hint-0").id);
  });

  it("seeds itself from what was saved last time", async () => {
    const user = userEvent.setup();
    renderForm({
      ...BLANK_STATE,
      onboardedAt: new Date("2026-08-01T00:00:00Z"),
      unitSystem: "metric",
      heightCm: 181,
      bodyweightKg: 80.5,
      bodyweightMeasuredOn: todayLocalDate(),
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
    expect(
      screen.getByTestId("pick-unit-system-metric").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByTestId<HTMLInputElement>("height-cm").value).toBe("181");
    expect(screen.getByTestId<HTMLInputElement>("bodyweight-input").value).toBe("80.5");

    await continueStep(user);
    expect(screen.getByTestId<HTMLInputElement>("max-minutes-input-value").value).toBe(
      "45",
    );
    expect(screen.getByTestId("pick-day-2").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("pick-day-6").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("pick-day-1").getAttribute("aria-pressed")).toBe("false");

    await continueStep(user);
    expect(
      screen.getByTestId("pick-equipment-dumbbell").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByTestId<HTMLInputElement>("restriction-description-0").value,
    ).toBe("No overhead");
  });

  it("leaves the weight blank when the last weigh-in was not today", async () => {
    renderForm({
      ...BLANK_STATE,
      onboardedAt: new Date("2026-08-01T00:00:00Z"),
      unitSystem: "metric",
      heightCm: 181,
      bodyweightKg: 80.5,
      bodyweightMeasuredOn: shiftDate(todayLocalDate(), -14),
    });

    // Saving stamps today's date on whatever weight is in the box, so seeding
    // an older reading would file a fortnight-old number as today's.
    expect(screen.getByTestId<HTMLInputElement>("bodyweight-input").value).toBe("");
    expect(screen.getByTestId<HTMLInputElement>("height-cm").value).toBe("181");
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
    await submitForm(user);

    expect(await screen.findByTestId("submit-error")).toBeDefined();
    expect(router.push).not.toHaveBeenCalled();
    // Still on the last step, with every answer where it was left.
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 4 of 4");
    await user.click(screen.getByTestId("onboarding-back"));
    // The refusal is still in sight off the answers box it was raised in.
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 3 of 4");
    expect(screen.getByTestId("submit-error")).toBeDefined();
    await user.click(screen.getByTestId("onboarding-back"));
    await user.click(screen.getByTestId("onboarding-back"));
    expect(screen.getByTestId<HTMLInputElement>("goal-input").value).toBe("Squat 405");
    expect(screen.getByTestId<HTMLInputElement>("height-feet").value).toBe("5");
  });

  it("reads every finished step back on the last one, and Edit returns to it", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);

    const answers = screen.getByTestId("onboarding-answers");
    expect(answers.textContent).toContain(
      "5 ft 10 in · 176 lb · A few years in · Squat 405",
    );
    expect(answers.textContent).toContain("Mon Thu");
    expect(answers.textContent).toContain("75 min");
    expect(answers.textContent).toContain("no restrictions");

    await user.click(screen.getByRole("button", { name: "Edit Your week" }));
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");
    // Nothing was lost on the way back, and one Continue returns to the answers
    // rather than walking through Equipment again.
    expect(screen.getByTestId<HTMLInputElement>("max-minutes-input-value").value).toBe(
      "75",
    );
    await continueStep(user);
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 4 of 4");
    expect(screen.getByTestId("onboarding-answers")).toBeDefined();
  });

  it("walks the steps again once Back leaves the step Edit opened", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Edit Equipment" }));
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 3 of 4");

    // Back is a move of its own: the shortcut to the answers is given up.
    await user.click(screen.getByTestId("onboarding-back"));
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");
    await continueStep(user);
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 3 of 4");
  });

  it("an edited step that is refused, then fixed, still returns to the last step", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    // Now on step 4 with answers displayed
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 4 of 4");

    // Edit Your week (step 2)
    await user.click(screen.getByRole("button", { name: "Edit Your week" }));
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");

    // Break the step by removing all days (invalid: need at least 2)
    await user.click(screen.getByTestId("pick-day-1"));
    await user.click(screen.getByTestId("pick-day-4"));
    expect(screen.getByTestId<HTMLInputElement>("max-minutes-input-value").value).toBe(
      "75",
    );

    // Try to continue - should fail
    await continueStep(user);
    expect(await screen.findByTestId("day-error")).toBeDefined();
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 2 of 4");

    // Fix it by adding two days
    await user.click(screen.getByTestId("pick-day-1"));
    await user.click(screen.getByTestId("pick-day-4"));
    await waitFor(() => expect(screen.queryByTestId("day-error")).toBeNull());

    // Continue - should go back to step 4 (the last step), not step 3
    await continueStep(user);
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 4 of 4");
    expect(screen.getByTestId("onboarding-answers")).toBeDefined();
  });

  it("Edit on About you returns to the last step after one Continue", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 4 of 4");

    // Edit About you (step 1)
    await user.click(screen.getByRole("button", { name: "Edit About you" }));
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 1 of 4");

    // Verify the data is still there
    expect(screen.getByTestId<HTMLInputElement>("goal-input").value).toBe("Squat 405");

    // One Continue should return to step 4, not walk through steps 2 and 3
    await continueStep(user);
    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 4 of 4");
    expect(screen.getByTestId("onboarding-answers")).toBeDefined();
  });

  it("replaces the Continue button rather than relabelling it", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await continueStep(user);
    await user.click(screen.getByTestId("equipment-gym-bodyweight"));
    const beforeLastStep = screen.getByTestId("onboarding-next");
    await continueStep(user);

    /*
     * Reusing the element would hand the last step's submit button to a finger
     * that is still on Continue: a browser decides what a click did after the
     * handlers have run, reads the type it has by then, and saves the profile
     * a step early.
     */
    expect(beforeLastStep.isConnected).toBe(false);
    expect(screen.getByTestId("save-onboarding")).not.toBe(beforeLastStep);
  });

  it("is validated by the same schema the Route Handler re-validates with", () => {
    // A second, drifting client copy would pass every test above this one.
    expect(
      onboardingSchema.safeParse({
        unitSystem: "imperial",
        effortScale: "rir",
        primaryGoal: "Squat 405",
        trainingExperience: "intermediate",
        heightCm: HEIGHT_CM,
        bodyweightKg: WEIGHT_KG,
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
        heightCm: HEIGHT_CM,
        bodyweightKg: WEIGHT_KG,
        availableDays: [1, 4],
        maxWorkoutMinutes: 75,
        equipmentSlugs: [],
      }).success,
    ).toBe(false);

    // The wizard's own reason for existing: an answer with no measurements is
    // refused by the schema both screens share, not only by the two boxes.
    expect(
      onboardingSchema.safeParse({
        unitSystem: "imperial",
        effortScale: "rir",
        primaryGoal: "Squat 405",
        trainingExperience: "intermediate",
        availableDays: [1, 4],
        maxWorkoutMinutes: 75,
        equipmentSlugs: [],
      }).success,
    ).toBe(false);
  });
  it("shows the cycle being written while the plan is generating, then opens it", async () => {
    const user = userEvent.setup();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = answering({ cycles: [] });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url === "/api/cycles/generate"
        ? held.then(() => answer(url, init))
        : answer(url, init),
    );
    renderForm();

    await fillValidForm(user);
    await submitForm(user);

    const waiting = await screen.findByTestId("plan-waiting");
    expect(waiting.getAttribute("role")).toBe("status");
    // Busy belongs on the form, not on the live region, whose changes some
    // assistive tech would otherwise hold back until it cleared.
    expect(waiting.getAttribute("aria-busy")).toBeNull();
    expect(screen.getByTestId("onboarding-form").getAttribute("aria-busy")).toBe(
      "true",
    );
    // The pressed button is gone; the heading has the focus it would have dropped.
    expect(document.activeElement).toBe(waiting.querySelector("h2"));
    expect(waiting.getAttribute("data-mood")).toBe("writing");
    expect(waiting.querySelector("h2")?.textContent).toBe("Writing your first cycle");
    // The start step already said how long the cycle runs; the wait does not
    // say it again in other numbers.
    expect(waiting.textContent).not.toMatch(/\b(?:seven|\d+) days\b/i);
    expect(waiting.textContent).not.toMatch(/\bweek\b/i);
    // The last step and its buttons give way to it; nothing is left to press.
    expect(screen.queryByTestId("onboarding-step")).toBeNull();
    expect(screen.queryByTestId("onboarding-starts-on")).toBeNull();
    expect(screen.queryByTestId("save-onboarding")).toBeNull();
    // Seven days: the shape of what is being written.
    expect(within(waiting).getAllByTestId("planwait-day")).toHaveLength(7);

    release();
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        "/plan/01936b3c-0000-7000-8000-0000000000c1",
      ),
    );
  });

  it("stops promising a quick answer once the wait runs long", async () => {
    const user = userEvent.setup();
    const answer = answering({ cycles: [] });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url === "/api/cycles/generate"
        ? new Promise<Response>(() => undefined)
        : answer(url, init),
    );
    renderForm(BLANK_STATE, { ...WAITING_PACE, slowAfterMs: 0 });

    await fillValidForm(user);
    await submitForm(user);

    await waitFor(() =>
      expect(screen.getByTestId("plan-waiting").getAttribute("data-mood")).toBe("slow"),
    );
    expect(screen.getByTestId("plan-waiting").textContent).toContain(
      "up to two minutes",
    );
    expect(screen.getByTestId("plan-waiting").textContent).not.toMatch(/\bweek\b/i);
  });

  it("reads the plan back when the connection gave up before the server did", async () => {
    const user = userEvent.setup();
    let releaseListing = (): void => undefined;
    const heldListing = new Promise<void>((resolve) => {
      releaseListing = resolve;
    });
    let cyclesReads = 0;
    vi.stubGlobal("fetch", (url: string) => {
      if (url === "/api/cycles/generate") return Promise.resolve(gatewayTimeout());
      if (url === "/api/cycles") {
        cyclesReads += 1;
        // The read that decided to generate, then the first read-back, both
        // empty; the one after that is held so the recovering state is on
        // screen long enough to be seen, and then lists the plan.
        if (cyclesReads <= 2) return Promise.resolve(cyclesListing([]));
        return heldListing.then(() => cyclesListing([{ id: "landed-anyway" }]));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ onboardedAt: "2026-08-25T22:00:00.000Z" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    renderForm(BLANK_STATE, QUICK_PACE);

    await fillValidForm(user);
    await submitForm(user);

    await waitFor(() =>
      expect(screen.getByTestId("plan-waiting").getAttribute("data-mood")).toBe(
        "recovering",
      ),
    );
    expect(screen.getByTestId("plan-waiting").querySelector("h2")?.textContent).toBe(
      "Still checking for your plan",
    );

    releaseListing();
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/plan/landed-anyway"),
    );
    // The plan is there, so there is nothing to report and nothing to plan by hand.
    expect(screen.queryByTestId("planning-error")).toBeNull();
  });

  it("maps a gateway timeout to a plain planning failure message with a Retry button", async () => {
    const user = userEvent.setup();
    let cyclesReads = 0;
    let generateCalls = 0;
    let shouldSucceed = false;
    vi.stubGlobal("fetch", (url: string) => {
      if (url === "/api/cycles/generate") {
        generateCalls += 1;
        if (shouldSucceed) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ cycleId: "01936b3c-0000-7000-8000-0000000000c9" }),
              { status: 201, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(gatewayTimeout());
      }
      if (url === "/api/cycles") {
        cyclesReads += 1;
        return Promise.resolve(cyclesListing([]));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ onboardedAt: "2026-08-25T22:00:00.000Z" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    renderForm(BLANK_STATE, QUICK_PACE);

    await fillValidForm(user);
    await submitForm(user);

    const failure = await screen.findByTestId("planning-error");
    expect(failure.textContent).toContain(
      "We could not build your plan. Check your connection and try again. Your answers are saved.",
    );
    expect(failure.textContent).not.toContain("Request failed (524)");
    expect(failure.querySelector('a[href="/plan/new"]')).not.toBeNull();
    // One read decided to generate; the pace's worth of reads looked for the plan.
    expect(cyclesReads).toBe(1 + QUICK_PACE.attempts);
    expect(router.push).not.toHaveBeenCalled();
    // The form is back for another go, with the answers it was given.
    expect(screen.queryByTestId("plan-waiting")).toBeNull();
    expect(screen.getByTestId("save-onboarding")).toBeDefined();
    expect((screen.getByTestId("onboarding-starts-on") as HTMLInputElement).value).toBe(
      todayLocalDate(),
    );

    // Clicking Retry repeats the planning request and routes once it succeeds.
    shouldSucceed = true;
    await user.click(screen.getByTestId("retry-planning"));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        "/plan/01936b3c-0000-7000-8000-0000000000c9",
      ),
    );
    expect(generateCalls).toBe(2);
  });

  it("stops reading back and routes nowhere once the screen is gone", async () => {
    const user = userEvent.setup();
    let cyclesReads = 0;
    let releaseListing = (): void => undefined;
    const heldListing = new Promise<void>((resolve) => {
      releaseListing = resolve;
    });
    vi.stubGlobal("fetch", (url: string) => {
      if (url === "/api/cycles/generate") return Promise.resolve(gatewayTimeout());
      if (url === "/api/cycles") {
        cyclesReads += 1;
        if (cyclesReads <= 2) return Promise.resolve(cyclesListing([]));
        return heldListing.then(() => cyclesListing([{ id: "landed-later" }]));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ onboardedAt: "2026-08-25T22:00:00.000Z" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    const view = renderForm(BLANK_STATE, QUICK_PACE);

    await fillValidForm(user);
    await submitForm(user);
    await waitFor(() =>
      expect(screen.getByTestId("plan-waiting").getAttribute("data-mood")).toBe(
        "recovering",
      ),
    );

    // The user has left for another screen while the list was being read.
    view.unmount();
    releaseListing();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Whatever that read answered, nobody is routed away from where they went.
    expect(router.push).not.toHaveBeenCalled();
    expect(cyclesReads).toBeLessThanOrEqual(3);
  });

  it("does not read back after a refusal the server made itself", async () => {
    const user = userEvent.setup();
    let cyclesReads = 0;
    vi.stubGlobal("fetch", (url: string) => {
      if (url === "/api/cycles/generate") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "conflict", message: "You already have an active cycle." },
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url === "/api/cycles") {
        cyclesReads += 1;
        return Promise.resolve(cyclesListing([]));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ onboardedAt: "2026-08-25T22:00:00.000Z" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    renderForm(BLANK_STATE, QUICK_PACE);

    await fillValidForm(user);
    await submitForm(user);

    expect((await screen.findByTestId("planning-error")).textContent).toContain(
      "You already have an active cycle.",
    );
    // The server answered; nothing is being written, so nothing is waited for.
    expect(cyclesReads).toBe(1);
  });
});

describe("cardio after lifting", () => {
  const cardioSwitch = (): HTMLElement => screen.getByTestId("include-cardio");

  /** The Cardio section's footer is the only explanation the switch carries. */
  const cardioFooter = (): string =>
    cardioSwitch().closest("section")?.querySelector(".nx-box-foot")?.textContent ?? "";

  async function setMinutes(user: User, minutes: number): Promise<void> {
    await user.clear(screen.getByTestId("max-minutes-input-value"));
    await user.type(screen.getByTestId("max-minutes-input-value"), String(minutes));
  }

  it("sends no cardio when the switch is left alone", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillValidForm(user);
    expect(screen.getByTestId("onboarding-answers").textContent).not.toContain(
      "cardio",
    );
    await submitForm(user);

    await waitFor(() => expect(sent[0]).toBeDefined());
    expect(sent[0]?.body).toMatchObject({ includeCardio: false });
  });

  it("sends cardio once it is switched on in a session long enough for it", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);

    expect(cardioSwitch().getAttribute("aria-checked")).toBe("false");
    expect(cardioSwitch().hasAttribute("disabled")).toBe(false);
    expect(cardioFooter()).toContain("The lifting fills the other 45 minutes");

    await user.click(
      screen.getByRole("switch", { name: "Add 30 min cardio after lifting" }),
    );
    expect(cardioSwitch().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Low-impact on leg days")).toBeDefined();

    await continueStep(user);
    await user.click(screen.getByTestId("equipment-gym-bodyweight"));
    await continueStep(user);
    expect(screen.getByTestId("onboarding-answers").textContent).toContain(
      "75 min · 30 min cardio",
    );
    await submitForm(user);

    await waitFor(() => expect(sent[0]).toBeDefined());
    expect(sent[0]?.body).toMatchObject({ maxWorkoutMinutes: 75, includeCardio: true });
  });

  it("shows a saved cardio answer switched on", async () => {
    const user = userEvent.setup();
    renderForm({
      ...BLANK_STATE,
      availableDays: [1, 4],
      maxWorkoutMinutes: 90,
      includeCardio: true,
    });

    await fillAboutYou(user);
    await continueStep(user);

    expect(cardioSwitch().getAttribute("aria-checked")).toBe("true");
    expect(cardioFooter()).toContain("The lifting fills the other 60 minutes");
  });

  it("holds the switch off below the minimum session and gives the answer back when it lengthens", async () => {
    const user = userEvent.setup();
    renderForm({
      ...BLANK_STATE,
      availableDays: [1, 4],
      maxWorkoutMinutes: 90,
      includeCardio: true,
    });

    await fillAboutYou(user);
    await continueStep(user);
    await setMinutes(user, 60);

    expect(cardioSwitch().hasAttribute("disabled")).toBe(true);
    expect(cardioSwitch().getAttribute("aria-checked")).toBe("false");
    expect(cardioFooter()).toContain("Needs a session of at least 75 minutes");

    await setMinutes(user, 80);

    expect(cardioSwitch().hasAttribute("disabled")).toBe(false);
    // The answer was kept underneath, so it comes back as it was saved.
    expect(cardioSwitch().getAttribute("aria-checked")).toBe("true");
    expect(cardioFooter()).toContain("The lifting fills the other 50 minutes");
  });

  it("cannot be switched on while the session is too short", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await setMinutes(user, 60);

    await user.click(cardioSwitch());
    expect(cardioSwitch().getAttribute("aria-checked")).toBe("false");

    await setMinutes(user, 75);
    expect(cardioSwitch().hasAttribute("disabled")).toBe(false);
    expect(cardioSwitch().getAttribute("aria-checked")).toBe("false");
  });
});

describe("rest between sets", () => {
  const choice = (value: string): HTMLElement =>
    screen.getByTestId(`rest-preference-${value}`);

  it("starts on the standard rest and says what the choice is for", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);

    expect(choice("standard").getAttribute("aria-pressed")).toBe("true");
    expect(choice("short").getAttribute("aria-pressed")).toBe("false");
    expect(choice("long").getAttribute("aria-pressed")).toBe("false");
    // Each option shows its seconds, for the level chosen on the first step.
    expect(choice("short").textContent).toContain("30 seconds between sets");
    expect(choice("standard").textContent).toContain(
      "90 seconds after your main lifts, 60 on the rest",
    );
    expect(choice("long").textContent).toContain(
      "150 seconds after your main lifts, 90 on the rest",
    );
    // The rest timer in Settings is a different thing, and the screen says so.
    expect(
      screen.getByTestId("rest-preference").parentElement?.textContent ?? "",
    ).toContain("rest timer in Settings");
  });

  it("shows the longer rest an advanced lifter is given", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByTestId("goal-input"), "Squat 405");
    await user.click(screen.getByTestId("experience-select-advanced"));
    await user.type(screen.getByTestId("height-feet"), "5");
    await user.type(screen.getByTestId("height-inches"), "10");
    await user.type(screen.getByTestId("bodyweight-input"), "176");
    await continueStep(user);

    expect(choice("standard").textContent).toContain(
      "120 seconds after your main lifts",
    );
    expect(choice("long").textContent).toContain("180 seconds after your main lifts");
  });

  it("sends the chosen rest and reads it back on the last step", async () => {
    const user = userEvent.setup();
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);
    await user.click(choice("short"));
    expect(choice("short").getAttribute("aria-pressed")).toBe("true");
    expect(choice("standard").getAttribute("aria-pressed")).toBe("false");

    await continueStep(user);
    await user.click(screen.getByTestId("equipment-gym-bodyweight"));
    await continueStep(user);
    expect(screen.getByTestId("onboarding-answers").textContent).toContain(
      "short rests",
    );
    await submitForm(user);

    await waitFor(() => expect(sent[0]).toBeDefined());
    expect(sent[0]?.body).toMatchObject({ restPreference: "short" });
  });

  it("shows a saved choice when the form is opened again", async () => {
    const user = userEvent.setup();
    renderForm({ ...BLANK_STATE, availableDays: [1, 4], restPreference: "long" });

    await fillAboutYou(user);
    await continueStep(user);

    expect(choice("long").getAttribute("aria-pressed")).toBe("true");
    expect(choice("standard").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("step focus, scroll and session draft", () => {
  it("scrolls to top and moves focus to the step heading on every step change", async () => {
    const user = userEvent.setup();
    const scrollSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    renderForm();

    await fillAboutYou(user);
    await continueStep(user);

    expect(scrollSpy).toHaveBeenCalledWith(0, 0);
    const stepHeading = screen.getByTestId("onboarding-step");
    expect(stepHeading.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(stepHeading);

    scrollSpy.mockClear();
    await user.click(screen.getByTestId("onboarding-back"));
    expect(scrollSpy).toHaveBeenCalledWith(0, 0);
    expect(document.activeElement).toBe(screen.getByTestId("onboarding-step"));
    scrollSpy.mockRestore();
  });

  it("restores answers across refresh from sessionStorage for the same account and clears on save", async () => {
    const user = userEvent.setup();
    document.cookie = "cyclefit_user=account-1; path=/";
    const first = renderForm();

    await fillAboutYou(user);
    await continueStep(user);
    await fillYourWeek(user);

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeTruthy();

    first.unmount();

    // Re-mounting simulates a browser refresh for the same account.
    renderForm();
    await waitFor(() =>
      expect(screen.getByTestId("onboarding-step").textContent).toContain(
        "Step 2 of 4",
      ),
    );
    expect(screen.getByTestId("pick-day-1").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId<HTMLInputElement>("max-minutes-input-value").value).toBe(
      "75",
    );

    // Completing the wizard clears the stored draft.
    await continueStep(user);
    await user.click(screen.getByTestId("equipment-gym-bodyweight"));
    await continueStep(user);
    await submitForm(user);

    await waitFor(() =>
      expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeNull(),
    );
  });

  it("ignores a draft stored by another account", async () => {
    const user = userEvent.setup();
    // Account A leaves a real draft behind, started from the same saved answers.
    document.cookie = "cyclefit_user=account-a; path=/";
    const first = renderForm();
    await user.type(screen.getByTestId("goal-input"), "Someone else's private goal");
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).not.toBeNull();
    first.unmount();

    document.cookie = "cyclefit_user=account-b; path=/";
    renderForm();

    expect(screen.getByTestId("onboarding-step").textContent).toContain("Step 1 of 4");
    expect(screen.getByTestId<HTMLInputElement>("goal-input").value).toBe("");
  });
});

describe("editing training setup from Settings", () => {
  const SAVED_STATE: OnboardingState = {
    ...BLANK_STATE,
    onboardedAt: new Date("2026-10-01T00:00:00Z"),
    unitSystem: "metric",
    heightCm: 180,
    bodyweightKg: 82,
    bodyweightMeasuredOn: todayLocalDate(),
    primaryGoal: "Build strength",
    trainingExperience: "intermediate",
    availableDays: [1, 3, 5],
    workoutsPerWeek: 3,
    maxWorkoutMinutes: 60,
    equipmentSlugs: ["barbell", "dumbbell"],
    restrictions: [],
  };

  it("lets sections open in any order, hides the start date, and saves back to Settings without generating a plan", async () => {
    const user = userEvent.setup();
    renderForm(SAVED_STATE, WAITING_PACE, undefined, "settings");

    expect(screen.getByTestId("setup-edit-notice").textContent).toContain(
      "Your current plan stays as it is. New plans use this setup.",
    );

    // Jump straight from About you (0) to Equipment (2), then to Variety (3).
    await user.click(screen.getByTestId("setup-section-2"));
    expect(screen.getByTestId("onboarding-step").textContent).toBe("Equipment");
    await user.click(screen.getByTestId("restriction-example-no-bench-pressing"));
    // Can untick the pattern selected by the example, then re-tick overhead pressing.
    await user.click(screen.getByTestId("pick-restriction-pattern-horizontal-push"));
    expect(
      screen
        .getByTestId("pick-restriction-pattern-horizontal-push")
        .getAttribute("aria-pressed"),
    ).toBe("false");
    await user.click(screen.getByTestId("restriction-example-no-overhead-pressing"));

    await user.click(screen.getByTestId("setup-section-3"));
    expect(screen.queryByTestId("onboarding-starts-on")).toBeNull();
    const saveButton = screen.getByTestId("save-onboarding");
    expect(saveButton.textContent).toBe("Save training setup");

    await user.click(saveButton);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/settings"));
    expect(sent.map((call) => call.url)).toEqual(["/api/onboarding"]);
    expect(sent[0]?.body).toMatchObject({
      restrictions: [
        { description: "No overhead pressing", movementPatternSlug: "vertical-push" },
      ],
    });
  });
});

describe("the stored draft and the saved answers", () => {
  const SAVED: OnboardingState = {
    ...BLANK_STATE,
    onboardedAt: new Date("2026-10-01T00:00:00Z"),
    unitSystem: "metric",
    heightCm: 180,
    bodyweightKg: 82,
    bodyweightMeasuredOn: todayLocalDate(),
    primaryGoal: "Build strength",
    trainingExperience: "intermediate",
    availableDays: [1, 3, 5],
    workoutsPerWeek: 3,
    maxWorkoutMinutes: 60,
    equipmentSlugs: ["barbell", "dumbbell"],
    restrictions: [],
  };

  beforeEach(() => {
    document.cookie = "cyclefit_user=account-1; path=/";
  });

  it("stores nothing when setup sections are only looked at", async () => {
    const user = userEvent.setup();
    renderForm(SAVED, WAITING_PACE, undefined, "settings");

    await user.click(screen.getByTestId("setup-section-2"));
    await user.click(screen.getByTestId("setup-section-3"));
    await user.click(screen.getByTestId("setup-section-0"));

    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeNull();
  });

  it("forgets the draft when an answer is changed back to the saved one", async () => {
    const user = userEvent.setup();
    renderForm(SAVED, WAITING_PACE, undefined, "settings");

    const goal = screen.getByTestId<HTMLInputElement>("goal-input");
    await user.clear(goal);
    await user.type(goal, "Run a half marathon");
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).not.toBeNull();

    await user.clear(goal);
    await user.type(goal, "Build strength");
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeNull();
  });

  it("drops a draft once the saved answers it started from have changed", async () => {
    const user = userEvent.setup();
    const first = renderForm(SAVED, WAITING_PACE, undefined, "settings");

    const goal = screen.getByTestId<HTMLInputElement>("goal-input");
    await user.clear(goal);
    await user.type(goal, "Unsaved wizard goal");
    first.unmount();

    // Settings saved a newer goal in the meantime; the wizard opens on it.
    renderForm(
      { ...SAVED, primaryGoal: "Run a half marathon" },
      WAITING_PACE,
      undefined,
      "settings",
    );

    expect(screen.getByTestId<HTMLInputElement>("goal-input").value).toBe(
      "Run a half marathon",
    );
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).toBeNull();
  });

  it("keeps the draft through the first paint of a refreshed page", async () => {
    const user = userEvent.setup();
    const first = renderForm(SAVED, WAITING_PACE, undefined, "settings");
    const goal = screen.getByTestId<HTMLInputElement>("goal-input");
    await user.clear(goal);
    await user.type(goal, "Unsaved wizard goal");
    first.unmount();

    // A refresh: the server paints the page without session storage, and the
    // browser hydrates that markup before it can read the stored draft.
    const page = (
      <QueryClientProvider client={new QueryClient()}>
        <OnboardingForm state={SAVED} catalogs={CATALOGS} mode="settings" />
      </QueryClientProvider>
    );
    const container = document.createElement("div");
    container.innerHTML = renderToString(page);
    document.body.appendChild(container);
    render(page, { container, hydrate: true });

    await waitFor(() =>
      expect(screen.getByTestId<HTMLInputElement>("goal-input").value).toBe(
        "Unsaved wizard goal",
      ),
    );
    expect(window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY)).not.toBeNull();
  });

  it("opens on a draft with wrongly typed answers using the saved ones instead", async () => {
    const user = userEvent.setup();
    const first = renderForm(SAVED, WAITING_PACE, undefined, "settings");
    const goal = screen.getByTestId<HTMLInputElement>("goal-input");
    await user.clear(goal);
    await user.type(goal, "Unsaved wizard goal");
    first.unmount();

    const stored = JSON.parse(
      window.sessionStorage.getItem(ONBOARDING_DRAFT_KEY) ?? "{}",
    ) as { step: number; values: Record<string, unknown> };
    stored.step = 2;
    stored.values = { ...stored.values, equipmentSlugs: null, restrictions: "old" };
    window.sessionStorage.setItem(ONBOARDING_DRAFT_KEY, JSON.stringify(stored));

    renderForm(SAVED, WAITING_PACE, undefined, "settings");

    expect(screen.getByTestId("onboarding-step").textContent).toBe("Equipment");
    expect(
      screen.getByTestId("pick-equipment-barbell").getAttribute("aria-pressed"),
    ).toBe("true");
    await user.click(screen.getByTestId("setup-section-0"));
    expect(screen.getByTestId<HTMLInputElement>("goal-input").value).toBe(
      "Unsaved wizard goal",
    );
  });

  it("turns a restriction on a pattern that no longer exists into a note, and drops unknown equipment", async () => {
    const user = userEvent.setup();
    renderForm(
      {
        ...SAVED,
        equipmentSlugs: ["barbell", "retired-gear"],
        restrictions: [
          { description: "No weird move", movementPatternSlug: "removed-pattern" },
          { description: "No overhead pressing", movementPatternSlug: "vertical-push" },
        ],
      },
      WAITING_PACE,
      undefined,
      "settings",
    );

    await user.click(screen.getByTestId("setup-section-2"));
    expect(
      screen.getByTestId("selected-restriction-patterns").textContent,
    ).not.toContain("removed-pattern");
    expect(
      screen.getByTestId<HTMLInputElement>("restriction-description-0").value,
    ).toBe("No weird move");

    await user.click(screen.getByTestId("setup-section-3"));
    await user.click(screen.getByTestId("save-onboarding"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/settings"));
    const body = sent[0]?.body as { equipmentSlugs: unknown; restrictions: unknown };
    expect(body.equipmentSlugs).toEqual(["barbell"]);
    expect(body.restrictions).toEqual([
      { description: "No weird move" },
      { description: "No overhead pressing", movementPatternSlug: "vertical-push" },
    ]);
  });

  it("reads a pattern pill's plain name and catalogue term as two words apart", async () => {
    const user = userEvent.setup();
    renderForm(SAVED, WAITING_PACE, undefined, "settings");

    await user.click(screen.getByTestId("setup-section-2"));
    expect(
      screen.getByTestId("pick-restriction-pattern-vertical-push").textContent,
    ).toBe("Overhead pressing Vertical Push");
  });
});
