import "fake-indexeddb/auto";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSyncProvider } from "@/features/offline/app-sync-provider";
import { resetSyncEngine } from "@/features/offline/sync-engine-provider";
import {
  ONBOARDING_STATUS_DEADLINE_MS,
  TodayScreen,
} from "@/features/today/today-screen";
import { resetUi } from "@/features/ui/sheet-store";
import { todayLocalDate } from "@/lib/dates/local-date";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { newOperationId } from "@/lib/offline/uuid";
import type { SessionOutcome } from "@/lib/auth/account-state";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";
import {
  accountWrapper,
  allowDocumentReplacement,
  answerSession,
  documentReplacements,
  resetTestAccount,
  signedInAs,
} from "../fixtures/account-provider";

/**
 * What Today draws before the network has said anything: the workout saved on
 * this phone for its owner, in the order the app is opened in a gym basement.
 *
 * The session check, the onboarding read and the live snapshot read are all
 * stubbed to hang unless a case says otherwise, so a screen that waited for any
 * of them would show nothing and the case would fail.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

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

const OWNER_WORKOUT = "Cached Push Day";
const OTHER_WORKOUT = "Someone Else's Pull Day";
/**
 * The workout card's own name for the day. The page title names the same day,
 * so a bare text query would match both.
 */
const CARD_NAME = { selector: ".nx-day-name" };

const PREFERENCES = {
  unitSystem: "metric",
  effortScale: "rir",
  bodyweightKg: null,
  bodyweightRecordedOn: null,
  restTimerDefaultSeconds: 120,
  wakeLockEnabled: true,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
} as const;

function snapshotFor(workoutName: string): WorkoutSnapshotPayload {
  return {
    activeSession: null,
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: todayLocalDate(),
      date: todayLocalDate(),
      dayOffset: 0,
      workoutDayId: newOperationId(),
      completedToday: null,
      name: workoutName,
      isRest: false,
      estimatedMinutes: 50,
      notes: null,
      groups: [],
      plannedExercises: [],
      progress: { sessionsDone: 0, streakWeeks: 0 },
    },
    exerciseNames: [],
    preferences: PREFERENCES,
  } as unknown as WorkoutSnapshotPayload;
}

/** What the server answers when it has a workout open and nothing else planned. */
function liveBody(options: { activeSession: boolean }): unknown {
  return {
    activeSession: options.activeSession
      ? {
          id: newOperationId(),
          cycleId: null,
          workoutDayId: null,
          startedAt: new Date().toISOString(),
          timezone: "America/Chicago",
          energy: null,
          soreness: null,
          notes: null,
          exerciseLogs: [],
        }
      : null,
    todayPlan: null,
    exerciseNames: [],
    preferences: PREFERENCES,
  };
}

async function saveWorkoutFor(owner: string, workoutName: string): Promise<void> {
  await writeSnapshot(getOfflineDb(owner), snapshotFor(workoutName));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const never = <T,>() => new Promise<T>(() => {});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/**
 * The network as a weak signal leaves it: every request is accepted and none
 * answers, ignoring its abort signal as a stalled radio does — except what the
 * case hands over.
 */
function stubNetwork(
  answers: {
    onboarding?: () => Promise<Response>;
    snapshot?: () => Promise<Response>;
    cycles?: () => Promise<Response>;
  } = {},
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/onboarding/status")) {
        return answers.onboarding?.() ?? never<Response>();
      }
      if (url.startsWith("/api/workouts/snapshot")) {
        return answers.snapshot?.() ?? never<Response>();
      }
      if (url.startsWith("/api/cycles")) {
        return answers.cycles?.() ?? never<Response>();
      }
      if (url.startsWith("/api/workouts/ops")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return never<Response>();
    }),
  );
}

function fetchedUrls(): string[] {
  return vi.mocked(fetch).mock.calls.map(([url]) => String(url));
}

function renderToday(owner: string): void {
  render(
    <AppSyncProvider>
      <TodayScreen />
    </AppSyncProvider>,
    { wrapper: accountWrapper(owner) },
  );
}

beforeEach(() => {
  router.replace.mockClear();
  localStorage.removeItem("cyclefit:a2hs-dismissed");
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
  // Unmounted before the browser stubs go, as in the other Today suites. The
  // setup file's own cleanup has already run first (root `sequence.hooks:
  // "list"`), so this is a safety net rather than the teardown.
  cleanup();
  vi.useRealTimers();
  resetTestAccount();
  resetSyncEngine();
  resetUi();
  vi.unstubAllGlobals();
});

describe("today before the network has answered", () => {
  it("draws this phone's saved workout at once, waiting for no session, status or snapshot read", async () => {
    const owner = newOperationId();
    await saveWorkoutFor(owner, OWNER_WORKOUT);
    const sessionCheck = vi.fn(() => never<SessionOutcome>());
    answerSession(sessionCheck);
    stubNetwork();

    renderToday(owner);

    expect(await screen.findByText(OWNER_WORKOUT, CARD_NAME)).toBeDefined();
    expect(screen.getByTestId("start-workout")).toBeDefined();
    // The title is the day, read from the same saved copy, not held for the network.
    expect(screen.getByTestId("today-title").textContent).toBe(OWNER_WORKOUT);
    // Nothing on the screen says it is still loading something the workout
    // does not need, and the date is not held back with it.
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.queryByTestId("today-workout-loading")).toBeNull();
    expect(document.querySelector(".nx-todayhdr-date")).not.toBeNull();
    // The workout did not need the answers, but they are still being asked for:
    // the session check and the live snapshot read are both out and unanswered.
    await waitFor(() => {
      expect(sessionCheck).toHaveBeenCalled();
      expect(
        fetchedUrls().some((url) => url.startsWith("/api/workouts/snapshot")),
      ).toBe(true);
    });
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("keeps the saved workout up while the live snapshot read is still out", async () => {
    const owner = newOperationId();
    await saveWorkoutFor(owner, OWNER_WORKOUT);
    // The session answers; the status and the snapshot do not.
    stubNetwork();

    renderToday(owner);

    expect(await screen.findByText(OWNER_WORKOUT, CARD_NAME)).toBeDefined();
    await waitFor(() =>
      expect(
        fetchedUrls().some((url) => url.startsWith("/api/workouts/snapshot")),
      ).toBe(true),
    );
    expect(screen.queryByTestId("today-workout-loading")).toBeNull();
    expect(screen.getByText(OWNER_WORKOUT, CARD_NAME)).toBeDefined();
  });

  it("never shows another account's saved workout", async () => {
    const other = newOperationId();
    const owner = newOperationId();
    await saveWorkoutFor(other, OTHER_WORKOUT);
    stubNetwork({
      onboarding: () =>
        Promise.resolve(json({ onboarded: true, unitSystem: "metric" })),
      snapshot: () => Promise.reject(new TypeError("Failed to fetch")),
    });

    renderToday(owner);

    // This account has nothing saved, and says it could not load; the other
    // account's day is in a database this screen was never opened on.
    expect(await screen.findByTestId("today-workout-load-failed")).toBeDefined();
    expect(screen.queryByText(OTHER_WORKOUT)).toBeNull();
  });

  it("stops showing the saved workout once the server names someone else", async () => {
    const owner = newOperationId();
    const someoneElse = newOperationId();
    await saveWorkoutFor(owner, OWNER_WORKOUT);
    allowDocumentReplacement();
    const session = deferred<SessionOutcome>();
    answerSession(() => session.promise);
    stubNetwork();

    renderToday(owner);

    expect(await screen.findByText(OWNER_WORKOUT, CARD_NAME)).toBeDefined();

    await act(async () => {
      session.resolve(signedInAs(someoneElse));
      await session.promise;
    });

    // Every screen makes way for the notice while the document is replaced.
    expect(
      await screen.findByText("Checking which account is signed in…"),
    ).toBeDefined();
    expect(screen.queryByText(OWNER_WORKOUT)).toBeNull();
    expect(documentReplacements()).toHaveLength(1);
  });

  it("takes the saved workout away again when the server says nobody is signed in", async () => {
    const owner = newOperationId();
    await saveWorkoutFor(owner, OWNER_WORKOUT);
    const session = deferred<SessionOutcome>();
    answerSession(() => session.promise);
    stubNetwork();

    renderToday(owner);

    expect(await screen.findByText(OWNER_WORKOUT, CARD_NAME)).toBeDefined();

    await act(async () => {
      session.resolve({ kind: "session", user: null });
      await session.promise;
    });

    // As before the saved copy was drawn early: signed out is the sign-in
    // prompt, with no workout beside it.
    expect(await screen.findByText(/Sign in to see today’s workout/)).toBeDefined();
    expect(screen.queryByText(OWNER_WORKOUT)).toBeNull();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("still sends an owner who has not onboarded on to setup, replacing the saved workout", async () => {
    const owner = newOperationId();
    await saveWorkoutFor(owner, OWNER_WORKOUT);
    const status = deferred<Response>();
    stubNetwork({ onboarding: () => status.promise });

    renderToday(owner);

    expect(await screen.findByText(OWNER_WORKOUT, CARD_NAME)).toBeDefined();
    expect(router.replace).not.toHaveBeenCalled();

    await act(async () => {
      status.resolve(json({ onboarded: false, unitSystem: "metric" }));
      await status.promise;
    });

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/onboarding"));
    expect(screen.getByTestId("today-onboarding-redirect")).toBeDefined();
    expect(screen.queryByText(OWNER_WORKOUT)).toBeNull();
  });
});

describe("today with nothing saved and a status read that never answers", () => {
  it("gives up on the read at its own deadline and shows the workout card instead of waiting", async () => {
    // Only the timers the deadline and the screen's own waits use; the clock
    // still advances on its own so the Dexie read and the polling go through.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    const owner = newOperationId();
    stubNetwork({ snapshot: () => Promise.reject(new TypeError("Failed to fetch")) });

    renderToday(owner);

    await waitFor(() =>
      expect(
        fetchedUrls().some((url) => url.startsWith("/api/onboarding/status")),
      ).toBe(true),
    );

    // Still inside the deadline: the screen has not decided anything.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ONBOARDING_STATUS_DEADLINE_MS - 2_000);
    });
    expect(screen.queryByTestId("today-workout-load-failed")).toBeNull();
    expect(screen.queryByTestId("today-workout-none")).toBeNull();
    expect(screen.queryByTestId("today-onboarding-redirect")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });

    // The failure state the screen already had for a status read that errors:
    // the workout card, no check-in, and no redirect on a guess.
    expect(await screen.findByTestId("today-workout-load-failed")).toBeDefined();
    expect(screen.queryByTestId("checkin")).toBeNull();
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe("today with nothing saved and no live answer", () => {
  const statusAnswer = () =>
    Promise.resolve(json({ onboarded: true, unitSystem: "metric" }));

  it("says it could not load, not that nothing is planned, and retries", async () => {
    const owner = newOperationId();
    let snapshotReads = 0;
    stubNetwork({
      onboarding: statusAnswer,
      snapshot: () => {
        snapshotReads += 1;
        // The first read fails; the retry reaches a server that has no plan.
        return snapshotReads === 1
          ? Promise.reject(new TypeError("Failed to fetch"))
          : Promise.resolve(json(liveBody({ activeSession: false })));
      },
    });

    renderToday(owner);

    const failed = await screen.findByTestId("today-workout-load-failed");
    expect(failed.textContent).toContain(
      "Couldn’t load today’s workout. Check your connection.",
    );
    expect(screen.queryByTestId("today-workout-none")).toBeNull();

    fireEvent.click(screen.getByTestId("today-workout-retry"));

    // The server answered this time, and its answer really is "no plan".
    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    expect(screen.queryByTestId("today-workout-load-failed")).toBeNull();
    expect(snapshotReads).toBe(2);
  });
});

describe("an ended cycle and a workout the saved copy does not know about", () => {
  const ended = [{ id: newOperationId(), status: "active", endsOn: "2020-01-01" }];
  const statusAnswer = () =>
    Promise.resolve(json({ onboarded: true, unitSystem: "metric" }));
  const cyclesAnswer = () => Promise.resolve(json({ cycles: ended }));

  it("does not put the review over the workout before the live read has answered", async () => {
    const owner = newOperationId();
    await saveWorkoutFor(owner, OWNER_WORKOUT);
    const live = deferred<Response>();
    stubNetwork({
      onboarding: statusAnswer,
      cycles: cyclesAnswer,
      snapshot: () => live.promise,
    });

    renderToday(owner);

    // The cycle list has landed and the saved copy holds no session, yet the
    // live read could still say one is under way.
    expect(await screen.findByText(OWNER_WORKOUT, CARD_NAME)).toBeDefined();
    await waitFor(() =>
      expect(fetchedUrls().some((url) => url.startsWith("/api/cycles"))).toBe(true),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByTestId("cycle-ended")).toBeNull();
    // Nor does the saved workout give way to a loading line meanwhile.
    expect(screen.getByText(OWNER_WORKOUT, CARD_NAME)).toBeDefined();
    expect(screen.queryByTestId("today-workout-loading")).toBeNull();

    await act(async () => {
      live.resolve(json(liveBody({ activeSession: true })));
      await live.promise;
    });

    expect(await screen.findByTestId("resume-workout")).toBeDefined();
    expect(screen.queryByTestId("cycle-ended")).toBeNull();
  });

  it("offers the review once the live read says no workout is open", async () => {
    const owner = newOperationId();
    await saveWorkoutFor(owner, OWNER_WORKOUT);
    stubNetwork({
      onboarding: statusAnswer,
      cycles: cyclesAnswer,
      snapshot: () => Promise.resolve(json(liveBody({ activeSession: false }))),
    });

    renderToday(owner);

    expect(await screen.findByTestId("cycle-ended")).toBeDefined();
  });
});
