import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { TodayScreen } from "@/features/today/today-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { todayLocalDate } from "@/lib/dates/local-date";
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

/** As much of a cycle as the ended-cycle card reads. */
type ListedCycle = { id: string; status: string; endsOn: string };

function respond(
  url: string,
  onboarded: boolean | "error",
  coach: CoachStatus | null,
  cycles: ListedCycle[],
): Response {
  if (url.startsWith("/api/workouts/snapshot")) {
    // Nothing planned: this suite is about what /today does before there is a
    // cycle. The workout card's own states are covered in workout-card.test.tsx.
    return new Response(
      JSON.stringify({ activeSession: null, todayPlan: null, exerciseNames: [] }),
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
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => Promise.resolve(respond(url, onboarded, coach, cycles))),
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
      <SyncEngineProvider userId={USER.id}>
        <TodayScreen />
      </SyncEngineProvider>
    </QueryClientProvider>,
    { wrapper: accountWrapper(USER.id) },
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
  resetTestAccount();
  resetSyncEngine();
  resetUi();
  vi.unstubAllGlobals();
});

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

  it("keeps a user who has onboarded, and offers the check-in", async () => {
    renderScreen(true);

    expect(await screen.findByTestId("checkin")).toBeDefined();
    // Settings is the general screen, not the security sub-page.
    expect(screen.getByTestId("settings-link").getAttribute("href")).toBe("/settings");
    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    expect(screen.getByTestId("today-sync-badge").textContent).toBe(
      "Saved · 0 pending",
    );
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

  it("reports offline readiness beside the queue badge, without gating the workout", async () => {
    renderScreen(true);

    expect(await screen.findByTestId("offline-readiness")).toBeDefined();
    // This device has no saved copy for the account yet, which is a different
    // statement from anything the queue pill makes.
    await waitFor(() =>
      expect(screen.getByTestId("offline-readiness-status").textContent).toBe(
        "Not saved",
      ),
    );
    expect(screen.getByTestId("today-sync-badge").textContent).toBe(
      "Saved · 0 pending",
    );
    // Missing readiness evidence never takes away the way into training.
    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    expect(screen.getByTestId("today-plan-link").getAttribute("href")).toBe("/plan");
  });

  it("greets the user by time of day and name, under a date the device wrote", async () => {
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
    expect(
      screen.getByTestId("today-greeting").querySelector(".hdr-name")?.textContent,
    ).toBe("Planner");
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
    // therefore says only "Today", and the greeting is the client's business.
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

    expect(html).toContain('data-testid="today-greeting">Today</h1>');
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
    expect(screen.getByTestId("today-greeting").querySelector(".hdr-name")).toBeNull();
  });

  it("offers the coach by the name the user gave it", async () => {
    renderScreen(true, { coachName: "Coach Mai", aiEnabled: true });

    const entry = await screen.findByTestId("today-coach-entry");
    expect(entry.textContent).toContain("Ask Coach Mai");
    // A button, not a link: the conversation opens over this screen, so the
    // workout the question is about is still behind it.
    expect(entry.tagName).toBe("BUTTON");
  });

  it("offers no coach when this deployment has no model behind it", async () => {
    renderScreen(true, { aiEnabled: false });

    // The entry point renders after the same status read as the check-in, so
    // once the check-in is up its absence is a decision, not a pending query.
    expect(await screen.findByTestId("checkin")).toBeDefined();
    expect(screen.queryByTestId("today-coach-entry")).toBeNull();
  });

  it("offers the review of a cycle whose fourteen days are behind the user", async () => {
    const cycleId = "01936b3c-0000-7000-8000-0000000000c1";
    renderScreen(true, null, USER, [
      { id: cycleId, status: "active", endsOn: "2020-01-01" },
    ]);

    const card = await screen.findByTestId("cycle-ended");
    expect(card.textContent).toContain("Your cycle finished");
    expect(screen.getByTestId("cycle-ended-link").getAttribute("href")).toBe(
      `/review/${cycleId}`,
    );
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

  it("asks for today's check-in above the workout, not below it", async () => {
    clearCheckinFlags(USER.id);
    renderScreen(true);

    const prompt = await screen.findByTestId("checkin-prompt");
    const workout = await screen.findByTestId("today-workout-none");
    // The order is the point: answered before training, not after — a row under
    // the workout card is what left it answered rarely.
    expect(precedes(prompt, workout)).toBe(true);
    // Recommended, never a gate: the way into training is untouched beside it.
    expect(screen.getByTestId("today-plan-link").getAttribute("href")).toBe("/plan");
  });

  it("puts a finished cycle above it, because there is no workout until it is reviewed", async () => {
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
