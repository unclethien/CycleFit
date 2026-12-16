import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getSyncEngine,
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { TodayScreen } from "@/features/today/today-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { todayLocalDate } from "@/lib/dates/local-date";
import { newOperationId } from "@/lib/offline/uuid";
import { isoDay } from "@/lib/stats/heatmap-grid";
import { greetingFor } from "@/lib/today/greeting";
import {
  accountWrapper,
  answerSession,
  resetTestAccount,
  TestAccountProvider,
} from "../fixtures/account-provider";
import { clearCheckinFlags, seedCheckinDone } from "../fixtures/checkin-local-state";

/**
 * What `/today` does before it has anything to show.
 *
 * The route is `force-static` so its shell can be precached and opened in
 * airplane mode (PWA.md §2), which means the onboarding check cannot be a
 * Server Component redirect and has to happen after hydration. Everything below
 * is a consequence of that.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

// Which workout copy a device holds is not what this suite is about, and the
// worker its readiness probe asks does not exist here.
vi.mock("@/lib/offline/shell-readiness", () => ({
  probeShellReadiness: () =>
    Promise.resolve({
      status: "checked",
      buildId: "build-1",
      entries: [
        { url: "/today", kind: "route", cached: true },
        { url: "/workout", kind: "route", cached: true },
        { url: "/~offline", kind: "route", cached: true },
      ],
      missing: [],
      complete: true,
    }),
  REQUIRED_SHELL_ROUTES: ["/today", "/workout", "/~offline"] as const,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/today",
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

const USER = {
  id: "01936b3c-0000-7000-8000-0000000000d1",
  displayName: "Planner",
  isAdmin: false,
};

/** What `/api/onboarding/status` says about the coach, when it says anything. */
type CoachStatus = { coachName?: string; aiEnabled: boolean };

/** The profile half of the snapshot, which a day with a plan cannot be read without. */
const PREFERENCES = {
  unitSystem: "metric",
  effortScale: "rir",
  bodyweightKg: null,
  bodyweightRecordedOn: null,
  restTimerDefaultSeconds: 120,
  wakeLockEnabled: true,
  // The zone the plan's dates are written in, which is the device's here.
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};

/** As much of a cycle as the ended-cycle card reads. */
type ListedCycle = { id: string; status: string; endsOn: string };

/** What the server knows beyond the profile: today's plan and the training history. */
type World = {
  /** The snapshot's `todayPlan`; null, the default, is nothing planned. */
  plan?: Record<string, unknown> | null;
  /** Days with a workout, for the graph. */
  trained?: { date: string; sessions: number; sets: number; volumeKg: number }[];
};

function respond(
  url: string,
  onboarded: boolean | "error",
  coach: CoachStatus | null,
  cycles: ListedCycle[],
  world: World,
): Response {
  if (url.startsWith("/api/workouts/snapshot")) {
    // Nothing planned unless a case says so: most of this suite is about what
    // /today does before there is a cycle. The workout card's own states are
    // covered in workout-card.test.tsx.
    return new Response(
      JSON.stringify({
        activeSession: null,
        todayPlan: world.plan ?? null,
        exerciseNames: [],
        preferences: PREFERENCES,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }

  if (url.startsWith("/api/stats/heatmap")) {
    return new Response(
      JSON.stringify({ weeks: 26, since: "2026-01-01", days: world.trained ?? [] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }

  if (url.startsWith("/api/cycles")) {
    return new Response(JSON.stringify({ cycles }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  if (onboarded === "error") {
    return new Response(JSON.stringify({ error: { message: "offline" } }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }

  return new Response(
    JSON.stringify({ onboarded, unitSystem: "metric", ...(coach ?? {}) }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function renderScreen(
  onboarded: boolean | "error",
  coach: CoachStatus | null = null,
  user: typeof USER | null = USER,
  cycles: ListedCycle[] = [],
  world: World = {},
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(respond(url, onboarded, coach, cycles, world)),
    ),
  );

  // The session endpoint's answer reaches the screen through the account, as
  // it does in the app: the device names this user, and the server either
  // confirms them or says nobody is signed in.
  answerSession({
    kind: "session",
    user: user === null ? null : { username: "planner", ...user },
  });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      {/* The queue is opened by the `(app)` layout, above this screen; the
          cards below read it through context. Named explicitly rather than via
          the cookie so the screen's own signed-in branch is what these tests
          exercise. */}
      <SyncEngineProvider userId={user?.id ?? USER.id}>
        <TodayScreen />
      </SyncEngineProvider>
    </QueryClientProvider>,
    { wrapper: accountWrapper(user?.id ?? USER.id) },
  );
}

beforeEach(() => {
  router.replace.mockClear();

  /**
   * This user already checked in today, on this device.
   *
   * Unanswered, the check-in renders as its recommendation card instead of the
   * row, and the cases below are about the workout card, the offline badge and
   * the profile gate rather than about which of the two is showing. The cases
   * that ARE about the card clear the flag themselves.
   */
  clearCheckinFlags(USER.id);
  seedCheckinDone(USER.id, todayLocalDate());
  // The install hint is on until it is put away; each case starts with it on.
  localStorage.removeItem("cyclefit:a2hs-dismissed");

  // jsdom has no matchMedia, and the install hint asks it whether the app is
  // running standalone. Not-standalone is the state this screen is normally in.
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  // Unmounted before the browser stubs go, or a late render reads a
  // `matchMedia` that is no longer there.
  cleanup();
  resetTestAccount();
  resetSyncEngine();
  resetUi();
  vi.unstubAllGlobals();
});

/**
 * One page title, no heading level skipped, and no heading that repeats the
 * one right above it.
 */
function expectSensibleOutline(): void {
  const headings = Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6"));
  expect(headings.filter((heading) => heading.tagName === "H1")).toHaveLength(1);
  headings.forEach((heading, index) => {
    if (index === 0) return expect(heading.tagName).toBe("H1");
    const previous = headings[index - 1]!;
    expect(Number(heading.tagName[1])).toBeLessThanOrEqual(
      Number(previous.tagName[1]) + 1,
    );
    expect(heading.textContent).not.toBe(previous.textContent);
  });
}

describe("today screen", () => {
  it("sends a user who has not onboarded to the setup form", async () => {
    renderScreen(false);

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/onboarding"));
  });

  it("shows nothing to click while that redirect is in flight", async () => {
    renderScreen(false);

    await waitFor(() =>
      expect(screen.getByTestId("today-onboarding-redirect")).toBeDefined(),
    );

    /**
     * A client-side replace cannot run before hydration, so the ordinary screen
     * would be interactive for a moment while it is about to be navigated away
     * from — and a tap in that window lands on a link that is detached before
     * the click resolves. Leaving the nav up here is how a user ends up
     * somewhere they did not choose.
     */
    expect(screen.queryByTestId("settings-link")).toBeNull();
    expect(screen.queryByTestId("today-plan-link")).toBeNull();
    expect(screen.queryByTestId("today-workout-none")).toBeNull();
    expect(screen.queryByTestId("start-workout")).toBeNull();
    expect(screen.queryByTestId("checkin")).toBeNull();
  });

  it("asks the server for no plan before the user has onboarded, so the one it fetches later is fresh", async () => {
    renderScreen(false);

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/onboarding"));

    // A plan-less answer fetched now would be what the screen is still showing
    // when the user comes back from activating their first cycle. The device's
    // database opens a beat after the first render, which is when an early
    // request would go out, so give it that beat.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const fetched = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(fetched.filter((url) => url.startsWith("/api/workouts/snapshot"))).toEqual(
      [],
    );
  });

  it("keeps a user who has onboarded, and offers the check-in", async () => {
    renderScreen(true);

    expect(await screen.findByTestId("checkin")).toBeDefined();
    // Settings is the general screen, not the security sub-page.
    expect(screen.getByTestId("settings-link").getAttribute("href")).toBe("/settings");
    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    // A queue with nothing in it is not worth a line.
    expect(screen.queryByTestId("today-sync-badge")).toBeNull();
    // The way to a first cycle lives on the empty card itself.
    expect(screen.getByTestId("today-plan-link").getAttribute("href")).toBe("/plan");
    // Nothing planned means no cycle to report progress on.
    expect(screen.queryByTestId("cycle-progress")).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("still shows the plain empty state for a copy cached before cycles could wait", async () => {
    renderScreen(true);

    // The snapshot this suite answers with carries no `upcomingCycleStartsOn`,
    // which is the shape of every copy cached before the field existed.
    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    expect(screen.queryByTestId("today-workout-upcoming")).toBeNull();
  });

  it("says an offline phone holds no workout yet, without gating the way into training", async () => {
    // A user this suite has not cached a snapshot for.
    const owner = newOperationId();
    answerSession({ kind: "unreachable" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SyncEngineProvider userId={owner}>
          <TodayScreen />
        </SyncEngineProvider>
      </QueryClientProvider>,
      { wrapper: accountWrapper(owner) },
    );

    // This device has no saved copy for the account yet, which is a different
    // statement from anything the queue says.
    await waitFor(() =>
      expect(screen.getByTestId("today-offline-notice").textContent).toContain(
        "Today's workout isn't saved on this phone yet.",
      ),
    );
    // Nothing saved and nobody to ask is "could not load", never the server's
    // "nothing planned": a person with a plan must not be told they have none.
    expect(await screen.findByTestId("today-workout-load-failed")).toBeDefined();
    expect(screen.queryByTestId("today-workout-none")).toBeNull();
  });

  it("greets the user on a small line above the title, by time of day and name, over a date the device wrote", async () => {
    renderScreen(true);

    // The device's clock decides the bucket, here as in the screen; which hour
    // falls in which bucket is greeting.test.ts's business.
    const phrase = greetingFor(new Date().getHours());

    // Exact, not a substring: the name is a block-level node of its own, so the
    // only thing standing between "Good morning, Planner" and the heading a
    // screen reader announces as "Good morning,Planner" is the space between
    // the two nodes, and nothing but an equality catches its loss.
    await waitFor(() =>
      expect(screen.getByTestId("today-greeting").textContent).toBe(
        `${phrase}, Planner`,
      ),
    );
    expect(screen.getByTestId("today-greeting-name").textContent).toBe("Planner");
    // The greeting is a line, not the heading: the heading is the day.
    expect(screen.getByTestId("today-greeting").tagName).toBe("P");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 }).textContent).not.toContain(phrase);
    await waitFor(() =>
      expect(screen.getByTestId("today-greeting").parentElement?.textContent).toContain(
        new Date().toLocaleDateString(undefined, { weekday: "long" }),
      ),
    );
  });

  it("renders no clock into the static shell, so any device can hydrate it", () => {
    // The shell is built once and precached (PWA.md §2); a greeting decided by
    // the build machine's hour would mismatch every device that opens it at
    // another hour, and React would throw the tree away. The server render
    // therefore titles the page "Today" and leaves the greeting line empty;
    // the greeting, like the day's workout, is the client's business.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const queryClient = new QueryClient();

    const html = renderToStaticMarkup(
      <TestAccountProvider>
        <QueryClientProvider client={queryClient}>
          <TodayScreen />
        </QueryClientProvider>
      </TestAccountProvider>,
    );

    expect(html).toContain('data-testid="today-greeting"></p>');
    expect(html).toContain('data-testid="today-title">Today</h1>');
    expect(html).not.toContain("Good ");
  });

  it("greets with the bare phrase when there is no name to use", async () => {
    // Signed out — and offline, where the session read fails outright — there
    // is no name on this device, and the greeting is the time of day alone.
    renderScreen(true, null, null);

    // The bare phrase and nothing else: no comma, no trailing space left over
    // from the name that is not there, and no line for it to have sat on.
    await waitFor(() =>
      expect(screen.getByTestId("today-greeting").textContent).toBe(
        greetingFor(new Date().getHours()),
      ),
    );
    expect(screen.queryByTestId("today-greeting-name")).toBeNull();
  });

  it("leaves the coach to the bubble every screen carries, with a model behind it or not", async () => {
    renderScreen(true, { coachName: "Coach Mai", aiEnabled: true });

    // Once the check-in is up, the status read behind the old entry point has
    // landed too, so its absence is a decision and not a pending query.
    expect(await screen.findByTestId("checkin")).toBeDefined();
    expect(screen.queryByTestId("today-coach-entry")).toBeNull();
    expect(screen.queryByText(/Ask Coach Mai/)).toBeNull();
  });

  it("offers the review of a cycle whose fourteen days are behind the user", async () => {
    const cycleId = "01936b3c-0000-7000-8000-0000000000c1";
    renderScreen(true, null, USER, [
      { id: cycleId, status: "active", endsOn: "2020-01-01" },
    ]);

    const card = await screen.findByTestId("cycle-ended");
    expect(card.textContent).toContain("Your cycle finished");
    // The tap is the request to measure, so the review opens already asked.
    expect(screen.getByTestId("cycle-ended-link").getAttribute("href")).toBe(
      `/review/${cycleId}?measure=1`,
    );
  });

  it("marks the review link while the server is out of reach, and keeps it a link", async () => {
    const cycleId = "01936b3c-0000-7000-8000-0000000000c1";
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      renderScreen(true, null, USER, [
        { id: cycleId, status: "active", endsOn: "2020-01-01" },
      ]);

      const link = await screen.findByTestId("cycle-ended-link");
      await waitFor(() =>
        expect(link.hasAttribute("data-needs-connection")).toBe(true),
      );
      expect(link.textContent).toContain("Needs connection");
      expect(link.getAttribute("href")).toBe(`/review/${cycleId}?measure=1`);
    } finally {
      online.mockRestore();
    }
  });

  it("offers a workout of your own under the review card, since no plan is waiting", async () => {
    renderScreen(true, null, USER, [
      {
        id: "01936b3c-0000-7000-8000-0000000000c1",
        status: "active",
        endsOn: "2020-01-01",
      },
    ]);

    const card = await screen.findByTestId("cycle-ended");
    const entry = await screen.findByTestId("freestyle-start");

    expect(entry.textContent).toContain("Log a workout");
    expect(
      card.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("says nothing about a review while the cycle is still running", async () => {
    renderScreen(true, null, USER, [
      {
        id: "01936b3c-0000-7000-8000-0000000000c2",
        status: "active",
        endsOn: "2999-01-01",
      },
      // A measured cycle is already completed, and the plan list is where its
      // review is offered; Today is about what to do next.
      {
        id: "01936b3c-0000-7000-8000-0000000000c3",
        status: "completed",
        endsOn: "2020-01-01",
      },
    ]);

    expect(await screen.findByTestId("checkin")).toBeDefined();
    expect(screen.queryByTestId("cycle-ended")).toBeNull();
  });

  it("names the settings button as needing a connection while the server is out of reach", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      renderScreen(true);

      const gear = await screen.findByTestId("settings-link");
      await waitFor(() =>
        expect(gear.getAttribute("aria-label")).toBe("Settings, needs connection"),
      );
      expect(gear.hasAttribute("data-needs-connection")).toBe(true);
      expect(gear.getAttribute("href")).toBe("/settings");
    } finally {
      online.mockRestore();
    }
  });

  it("marks the settings button the moment the phone goes offline with Today open, and clears it on reconnect", async () => {
    renderScreen(true);
    const gear = await screen.findByTestId("settings-link");
    await waitFor(() =>
      expect(getSyncEngine(USER.id)?.getState().initialized).toBe(true),
    );
    expect(gear.getAttribute("aria-label")).toBe("Settings");

    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      window.dispatchEvent(new Event("offline"));
      await waitFor(() =>
        expect(gear.getAttribute("aria-label")).toBe("Settings, needs connection"),
      );
    } finally {
      online.mockRestore();
    }

    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(gear.getAttribute("aria-label")).toBe("Settings"));
  });

  it("marks the settings button whenever the status row says offline, even with the radio on", async () => {
    // The browser reports a connection, nothing is queued, and the server
    // does not answer: a captive portal or a dead upstream.
    answerSession({ kind: "unreachable" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SyncEngineProvider userId={USER.id}>
          <TodayScreen />
        </SyncEngineProvider>
      </QueryClientProvider>,
      { wrapper: accountWrapper(USER.id) },
    );

    await waitFor(() =>
      expect(screen.getByTestId("today-offline-notice").textContent).toContain(
        "Offline.",
      ),
    );
    expect(navigator.onLine).toBe(true);
    expect(screen.getByTestId("settings-link").getAttribute("aria-label")).toBe(
      "Settings, needs connection",
    );
  });

  it("names the settings button plainly while the server answers", async () => {
    renderScreen(true);

    const gear = await screen.findByTestId("settings-link");
    expect(gear.getAttribute("aria-label")).toBe("Settings");
    expect(gear.hasAttribute("data-needs-connection")).toBe(false);
  });

  it("stays put when the status cannot be read", async () => {
    renderScreen("error");

    // Onboarding is a network write, so bouncing an offline user to a form they
    // cannot submit would take away the cached workout they opened the app for.
    expect(await screen.findByTestId("today-greeting")).toBeDefined();
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe("the check-in recommendation on today", () => {
  /** Whether `first` stands before `second` in the rendered document. */
  function precedes(first: Element, second: Element): boolean {
    return Boolean(
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  }

  it("puts today's workout above the check-in, which stays a recommendation and never a gate", async () => {
    clearCheckinFlags(USER.id);
    renderScreen(true);

    const prompt = await screen.findByTestId("checkin-prompt");
    const workout = await screen.findByTestId("today-workout-none");
    // The order is the point: the way into training is the first thing on the
    // screen, and the check-in is offered under it rather than in front of it.
    expect(precedes(workout, prompt)).toBe(true);
    // Recommended, never a gate: the way into training is untouched beside it.
    expect(screen.getByTestId("today-plan-link").getAttribute("href")).toBe("/plan");
  });

  it("puts a finished cycle above the check-in, because there is no workout until it is reviewed", async () => {
    clearCheckinFlags(USER.id);
    renderScreen(true, null, USER, [
      {
        id: "01936b3c-0000-7000-8000-0000000000c4",
        status: "active",
        endsOn: "2020-01-01",
      },
    ]);

    const ended = await screen.findByTestId("cycle-ended");
    const prompt = await screen.findByTestId("checkin-prompt");
    expect(precedes(ended, prompt)).toBe(true);
  });

  it('takes "Not today" for an answer and leaves the rest of the screen alone', async () => {
    const user = userEvent.setup();
    clearCheckinFlags(USER.id);
    renderScreen(true);

    await screen.findByTestId("checkin-prompt");
    // Waited for, not assumed: the workout card fills in from its own query,
    // and "still there afterwards" only means something once it was there.
    await screen.findByTestId("today-workout-none");
    await user.click(screen.getByTestId("checkin-prompt-skip"));

    expect(screen.queryByTestId("checkin-prompt")).toBeNull();
    // Dismissed, not removed: the row is still there to answer later, and the
    // workout card never noticed any of it.
    expect(screen.getByTestId("checkin")).toBeDefined();
    expect(screen.getByTestId("today-workout-none")).toBeDefined();
    expect(screen.getByTestId("today-plan-link").getAttribute("href")).toBe("/plan");
  });
});

describe("today in four blocks", () => {
  /** A local date `days` before today, as the graph keys its squares. */
  function daysAgo(days: number): string {
    const date = new Date();
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - days);
    return isoDay(date);
  }

  function plannedExercise(position: number) {
    return {
      id: newOperationId(),
      exerciseId: newOperationId(),
      position,
      groupId: null,
      groupPosition: null,
      sets: 3,
      repMin: 8,
      repMax: 10,
      targetLoadKg: null,
      targetRir: null,
      targetRpe: null,
      targetDurationSeconds: null,
      targetDistanceM: null,
      targetAssistedLoadKg: null,
      restSeconds: 90,
      progressionStrategy: "linear",
      note: null,
      previousPerformance: null,
      prescription: null,
    };
  }

  function plan(overrides: Record<string, unknown> = {}) {
    return {
      cycleId: newOperationId(),
      cycleStartsOn: daysAgo(3),
      date: daysAgo(0),
      dayOffset: 3,
      workoutDayId: newOperationId(),
      name: "Push",
      isRest: false,
      estimatedMinutes: 52,
      notes: null,
      groups: [],
      plannedExercises: [0, 1, 2, 3, 4].map(plannedExercise),
      progress: { sessionsDone: 2, streakWeeks: 1 },
      ...overrides,
    };
  }

  /**
   * A user no earlier case has cached anything for: the offline copy is one
   * database per user, and a snapshot one case saves must not be the next
   * case's first paint.
   */
  function newUser(answered: boolean): typeof USER {
    const id = newOperationId();
    clearCheckinFlags(id);
    if (answered) seedCheckinDone(id, todayLocalDate());
    return { ...USER, id };
  }

  /**
   * What fills Today, top to bottom: each direct child of the screen that has
   * anything in it, named by its test id. The status line's live region is
   * always mounted, so an empty one is not a block.
   */
  function blocks(): string[] {
    const root = document.querySelector(".nx-today");
    return (
      [...(root?.children ?? [])]
        .filter((child) => (child.textContent ?? "").trim() !== "")
        // The workout block can hold a button for a workout of the user's own
        // under its card; the card inside is what names the block.
        .map(
          (child) =>
            child.getAttribute("data-testid") ??
            child.firstElementChild?.getAttribute("data-testid") ??
            child.tagName,
        )
    );
  }

  async function expectBlocks(expected: string[]): Promise<void> {
    await waitFor(() => expect(blocks()).toEqual(expected));
    expect(blocks().length).toBeLessThanOrEqual(4);
  }

  it("renders at most four blocks on a workout day, the workout first", async () => {
    renderScreen(true, null, newUser(false), [], { plan: plan() });

    await expectBlocks([
      "today-workout",
      "checkin-prompt",
      "today-graph",
      "today-status",
    ]);
  });

  it("titles the page with the day's workout, the greeting a line above it", async () => {
    renderScreen(true, null, newUser(true), [], { plan: plan() });

    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Push"),
    );
    const title = screen.getByTestId("today-title");
    const greeting = screen.getByTestId("today-greeting");
    expect(title.tagName).toBe("H1");
    expect(greeting.nextElementSibling).toBe(title);
    expect(greeting.textContent).toContain("Planner");

    // The card under it does not say "Push" again, but keeps its size line.
    const card = await screen.findByTestId("today-workout");
    expect(card.querySelector(".nx-day-name")).toBeNull();
    expect(card.querySelector(".nx-day-meta")?.textContent).toMatch(/exercise/);
    expectSensibleOutline();
  });

  it("titles a rest day as one", async () => {
    renderScreen(true, null, newUser(true), [], {
      plan: plan({ isRest: true, name: null, plannedExercises: [] }),
    });

    expect(await screen.findByTestId("today-workout-rest")).toBeDefined();
    await waitFor(() =>
      expect(screen.getByTestId("today-title").textContent).toBe("Rest day"),
    );
    // The card carries nothing the title has not said, so it has no heading.
    expect(screen.getByTestId("today-workout-rest").querySelector("h2")).toBeNull();
    expectSensibleOutline();
  });

  it("titles a day with nothing planned once, with no card heading under it", async () => {
    renderScreen(true);

    const card = await screen.findByTestId("today-workout-none");
    await waitFor(() =>
      expect(screen.getByTestId("today-title").textContent).toBe(
        "Nothing planned today",
      ),
    );
    expect(card.querySelector("h2")).toBeNull();
    expectSensibleOutline();
  });

  it("says a padded day name once, as the title, and not again under it", async () => {
    renderScreen(true, null, newUser(true), [], { plan: plan({ name: "  Push " }) });

    await waitFor(() =>
      expect(screen.getByTestId("today-title").textContent).toBe("Push"),
    );
    const card = await screen.findByTestId("today-workout");
    expect(card.querySelector("h2")).toBeNull();
    expect(card.querySelector(".nx-day-meta")?.textContent).toMatch(/exercise/);
    expectSensibleOutline();
  });

  it("titles a blank day name as today's workout, once", async () => {
    renderScreen(true, null, newUser(true), [], { plan: plan({ name: "   " }) });

    await waitFor(() =>
      expect(screen.getByTestId("today-title").textContent).toBe("Today’s workout"),
    );
    expect((await screen.findByTestId("today-workout")).querySelector("h2")).toBeNull();
    expectSensibleOutline();
  });

  it("keeps the workout's name on its box when the missed day's offer stands above it", async () => {
    renderScreen(true, null, newUser(true), [], {
      plan: plan({
        planRevision: 2,
        catchUp: { missed: [{ date: daysAgo(1), name: "Pull" }] },
      }),
    });

    const offer = await screen.findByTestId("today-catch-up");
    await waitFor(() =>
      expect(screen.getByTestId("today-title").textContent).toBe("Push"),
    );
    const card = screen.getByTestId("today-workout");
    // The offer's own heading sits between the title and the box, so the box
    // names itself rather than reading as the missed workout's exercises.
    expect(card.querySelector("h2 .nx-day-name")?.textContent).toBe("Push");
    expect(
      offer.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expectSensibleOutline();
  });

  it("keeps the rest day's heading when the missed day's offer stands above it", async () => {
    renderScreen(true, null, newUser(true), [], {
      plan: plan({
        isRest: true,
        name: null,
        plannedExercises: [],
        planRevision: 2,
        catchUp: { missed: [{ date: daysAgo(1), name: "Pull" }] },
      }),
    });

    await screen.findByTestId("today-catch-up");
    await waitFor(() =>
      expect(screen.getByTestId("today-title").textContent).toBe("Rest day"),
    );
    expect(
      screen.getByTestId("today-workout-rest").querySelector("h2 .nx-day-name")
        ?.textContent,
    ).toBe("Rest day");
    expectSensibleOutline();
  });

  it("still shows the workout when the onboarding status cannot be read, and holds back the check-in", async () => {
    renderScreen("error", null, newUser(false), [], { plan: plan() });

    // The plan is on the phone and the owner is known: a status call that
    // failed says nothing about whether there is a workout to do.
    expect(await screen.findByTestId("today-workout")).toBeDefined();
    expect(screen.getByTestId("start-workout")).toBeDefined();
    // The check-in is the one thing that does wait on the answer.
    expect(screen.queryByTestId("checkin-prompt")).toBeNull();
    expect(screen.queryByTestId("checkin")).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("renders at most four blocks on a rest day", async () => {
    renderScreen(true, null, newUser(false), [], {
      plan: plan({ isRest: true, plannedExercises: [], name: null }),
    });

    await expectBlocks([
      "today-workout-rest",
      "checkin-prompt",
      "today-graph",
      "today-status",
    ]);
  });

  it("gives the workout's place to the finished cycle, so there are still four blocks", async () => {
    renderScreen(
      true,
      null,
      newUser(false),
      [
        {
          id: "01936b3c-0000-7000-8000-0000000000c9",
          status: "active",
          endsOn: "2020-01-01",
        },
      ],
      {},
    );

    await expectBlocks([
      "cycle-ended",
      "checkin-prompt",
      "today-graph",
      "today-status",
    ]);
    expect(screen.queryByTestId("today-workout-none")).toBeNull();
  });

  it("keeps the way back into a workout under way, even once the cycle's days are behind it", async () => {
    // A session started on the last day and still open after midnight: the
    // review can wait, the workout cannot.
    const owner = newUser(false);
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.startsWith("/api/workouts/snapshot")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                activeSession: {
                  id: newOperationId(),
                  cycleId: null,
                  workoutDayId: null,
                  startedAt: new Date().toISOString(),
                  timezone: "America/Chicago",
                  energy: null,
                  soreness: null,
                  notes: null,
                  exerciseLogs: [],
                },
                todayPlan: null,
                exerciseNames: [],
                preferences: PREFERENCES,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          respond(
            url,
            true,
            null,
            [
              {
                id: "01936b3c-0000-7000-8000-0000000000ca",
                status: "active",
                endsOn: "2020-01-01",
              },
            ],
            {},
          ),
        );
      }),
    );
    answerSession({ kind: "session", user: { username: "planner", ...owner } });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SyncEngineProvider userId={owner.id}>
          <TodayScreen />
        </SyncEngineProvider>
      </QueryClientProvider>,
      { wrapper: accountWrapper(owner.id) },
    );

    expect(await screen.findByTestId("resume-workout")).toBeDefined();
    expect(screen.queryByTestId("cycle-ended")).toBeNull();
  });

  it("renders at most four blocks offline, with the one status line saying so", async () => {
    const owner = newUser(false);
    answerSession({ kind: "unreachable" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SyncEngineProvider userId={owner.id}>
          <TodayScreen />
        </SyncEngineProvider>
      </QueryClientProvider>,
      { wrapper: accountWrapper(owner.id) },
    );

    await expectBlocks(["today-workout-load-failed", "today-status"]);
    expect(screen.getByTestId("today-offline-notice").textContent).toContain(
      "Offline.",
    );
    // Said once: no second banner, no readiness box, no queue pill.
    expect(screen.queryByTestId("offline-readiness")).toBeNull();
    expect(screen.queryByTestId("today-sync-badge")).toBeNull();
    expect(document.querySelectorAll(".nx-today [aria-live]")).toHaveLength(1);
  });

  it("renders at most four blocks for a new account, and says what fills a square", async () => {
    renderScreen(true, null, newUser(false));

    await expectBlocks([
      "today-workout-none",
      "checkin-prompt",
      "today-graph",
      "today-status",
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("today-graph").textContent).toContain(
        "Each workout fills a square",
      ),
    );
    expect(screen.getByTestId("today-graph").textContent).not.toContain("0 workouts");
  });

  it("drops the install block, leaving three, once everything is quiet", async () => {
    localStorage.setItem("cyclefit:a2hs-dismissed", "1");
    renderScreen(true, null, newUser(true), [], { plan: plan() });
    await expectBlocks(["today-workout", "checkin-section", "today-graph"]);
  });

  it("shows the cycle position once, in the graph, and not in the date line", async () => {
    renderScreen(true, null, newUser(true), [], { plan: plan() });

    await waitFor(() =>
      expect(screen.getByTestId("cycle-progress").textContent).toContain("Day 4 of 14"),
    );
    const header = screen.getByTestId("today-greeting").parentElement;
    expect(header?.textContent).not.toMatch(/day \d+ of/i);
    expect(document.body.textContent?.match(/Day 4 of 14/g)).toHaveLength(1);
  });

  it("collapses the check-in to one row once it is answered", async () => {
    // The suite's setup answered it already.
    renderScreen(true);

    const section = await screen.findByTestId("checkin-section");
    expect(section.querySelectorAll("h2")).toHaveLength(0);
    expect(section.querySelectorAll("[data-testid=checkin]")).toHaveLength(1);
  });

  it("collapses the check-in to one row once it is skipped", async () => {
    const user = userEvent.setup();
    renderScreen(true, null, newUser(false));

    await user.click(await screen.findByTestId("checkin-prompt-skip"));

    const section = await screen.findByTestId("checkin-section");
    expect(section.querySelectorAll("h2")).toHaveLength(0);
    expect(section.querySelectorAll("[data-testid=checkin]")).toHaveLength(1);
  });
});
