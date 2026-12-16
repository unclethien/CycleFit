import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getSyncEngine,
  resetSyncEngine,
  SyncEngineProvider,
} from "@/features/offline/sync-engine-provider";
import { PlannedToday, WorkoutCard } from "@/features/today/workout-card";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { getOfflineDb, writeSnapshot } from "@/lib/offline/db";
import { enqueueOperation, listAllOps } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { profileToday } from "@/lib/dates/profile-today";
import { materializeSession } from "@/lib/workouts/materialize-session";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

import {
  accountWrapper,
  answerSession,
  resetTestAccount,
} from "../fixtures/account-provider";

/**
 * What Today's workout box says once a day has been trained, left open, cut for
 * another day or run out.
 *
 * The states are the ones the box used to get wrong by showing the same Start
 * button for all of them: a finished workout offered as if untouched, a
 * workout left open overnight shown as live, and yesterday's plan offered as
 * today's. Each case reads what the device holds, since that is all a phone
 * has in a gym with no signal.
 */

const router = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() };

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/today",
}));

const EXERCISE_ID = "01936b3c-0000-7000-8000-0000000000e3";

let userId: string;

type Snapshot = WorkoutSnapshotPayload;
type Plan = NonNullable<Snapshot["todayPlan"]>;

function plannedExercise(): Plan["plannedExercises"][number] {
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

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    cycleId: newOperationId(),
    cycleStartsOn: "2026-08-24",
    progress: { sessionsDone: 0, streakWeeks: 0 },
    date: "2026-08-29",
    dayOffset: 5,
    workoutDayId: newOperationId(),
    // What a current server always sends; absent means the copy cannot say.
    completedToday: null,
    name: "Lower A",
    isRest: false,
    estimatedMinutes: 55,
    notes: null,
    groups: [],
    plannedExercises: [plannedExercise()],
    ...overrides,
  };
}

function snapshot(
  todayPlan: Plan | null,
  extra: Partial<Snapshot> = {},
  preferences: Partial<Snapshot["preferences"]> = {},
): Snapshot {
  return {
    activeSession: null,
    todayPlan,
    exerciseNames: [{ id: EXERCISE_ID, name: "Back Squat", modality: "strength" }],
    preferences: {
      unitSystem: "imperial",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      ...preferences,
    },
    ...extra,
  } as Snapshot;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** The snapshot answers; the operations endpoint does not, as in a gym. */
function stubServer(body: Snapshot): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/workouts/ops")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
}

/**
 * A snapshot endpoint for the window between a saved copy being drawn and the
 * server's word arriving. It refuses (no signal) until `hold()`, then keeps
 * every request waiting until `answerWith` or `failWith`, which settle the
 * waiting ones and every later one the same way.
 */
function stubSlowServer() {
  type Waiting = {
    resolve: (response: Response) => void;
    reject: (error: Error) => void;
  };
  const waiting: Waiting[] = [];
  let holding = false;
  let answer: { body: Snapshot } | { failure: Error } | null = null;

  const settle = (target: Waiting) => {
    if (answer === null) return;
    if ("failure" in answer) target.reject(answer.failure);
    else
      target.resolve(
        new Response(JSON.stringify(answer.body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
  };

  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.startsWith("/api/workouts/ops") || !holding) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return new Promise<Response>((resolve, reject) => {
        const target = { resolve, reject };
        if (answer === null) waiting.push(target);
        else settle(target);
      });
    }),
  );

  return {
    hold() {
      holding = true;
    },
    answerWith(body: Snapshot) {
      answer = { body };
      for (const target of waiting.splice(0)) settle(target);
    },
    failWith(error: Error) {
      answer = { failure: error };
      for (const target of waiting.splice(0)) settle(target);
    },
  };
}

/** The phone gets its signal back: the browser says so and the engine hears it. */
function regainSignal(): void {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  act(() => {
    window.dispatchEvent(new Event("online"));
  });
}

/** The phone starts with no signal, as in a gym. */
function loseSignal(): void {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
}

function renderCard(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  render(
    <QueryClientProvider client={queryClient}>
      <SyncEngineProvider userId={userId}>
        <WorkoutCard />
        <Sheets />
      </SyncEngineProvider>
    </QueryClientProvider>,
    { wrapper: accountWrapper(userId) },
  );
}

/** A queued start of `today`, and optionally its finish, as a phone with no signal holds them. */
async function queueWorkout(
  today: Plan,
  end: "finish_session" | "abandon_session" | null,
): Promise<string> {
  const db = getOfflineDb(userId);
  const session = materializeSession(today, {
    now: new Date("2026-08-29T15:00:00.000Z"),
    timezone: "America/Chicago",
  });
  const queueGroup = `session:${session.sessionId}`;
  await enqueueOperation(db, {
    queueGroup,
    operation: {
      operationId: newOperationId(),
      kind: "start_session",
      entityId: session.sessionId,
      payload: session.payload,
    },
  });
  if (end !== null) {
    await enqueueOperation(db, {
      queueGroup,
      operation: {
        operationId: newOperationId(),
        kind: end,
        entityId: session.sessionId,
        payload: { completedAt: "2026-08-29T16:00:00.000Z" },
      },
    });
  }
  return session.sessionId;
}

function openSession(startedAt: string): NonNullable<Snapshot["activeSession"]> {
  return {
    id: newOperationId(),
    cycleId: null,
    workoutDayId: null,
    startedAt,
    timezone: "America/Chicago",
    energy: null,
    soreness: null,
    notes: null,
    exerciseLogs: [],
  };
}

beforeEach(() => {
  router.push.mockClear();
  userId = newOperationId();
});

afterEach(() => {
  resetTestAccount();
  resetUi();
  resetSyncEngine();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a day already trained", () => {
  const finished = {
    sessionId: "01936b3c-0000-7000-8000-0000000000aa",
    endedAt: "2026-08-29T16:00:00.000Z",
  };

  it("says done and links the workout, offering to repeat it by name instead of Start", async () => {
    stubServer(snapshot(plan({ completedToday: finished })));
    renderCard();

    const done = await screen.findByTestId("today-workout-done");

    expect(within(done).getByText("Done today")).toBeDefined();
    expect(screen.getByTestId("today-done-view").getAttribute("href")).toBe(
      `/history/${finished.sessionId}`,
    );
    // One tap starts a whole second workout, so the button says exactly that.
    expect(screen.getByTestId("start-another").textContent).toBe("Repeat Lower A");
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("names the repeat plainly when the day has no name", async () => {
    stubServer(snapshot(plan({ name: null, completedToday: finished })));
    renderCard();

    expect((await screen.findByTestId("start-another")).textContent).toBe(
      "Repeat workout",
    );
  });

  it("starts the day again only through the repeat button, which says it is a repeat", async () => {
    const today = plan({ completedToday: finished });
    stubServer(snapshot(today));
    renderCard();

    await userEvent.click(await screen.findByTestId("start-another"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));
    const [queued] = await listAllOps(getOfflineDb(userId));
    expect(queued?.kind).toBe("start_session");
    expect(queued?.payload).toMatchObject({
      workoutDayId: today.workoutDayId,
      repeat: true,
    });
  });

  it("leaves the repeat off an ordinary start", async () => {
    stubServer(snapshot(plan()));
    renderCard();

    await userEvent.click(await screen.findByTestId("start-workout"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));
    const [queued] = await listAllOps(getOfflineDb(userId));
    expect(queued?.payload).not.toHaveProperty("repeat");
  });

  it("shows the day done from a finish still queued on this phone", async () => {
    const today = plan();
    // The server has not seen the workout, so its copy says the day is open.
    stubServer(snapshot(today));
    await queueWorkout(today, "finish_session");
    renderCard();

    const done = await screen.findByTestId("today-workout-done");

    expect(done.textContent).toMatch(/Saved on this phone/);
    // A link into History would land on a page the server cannot render yet.
    expect(screen.queryByTestId("today-done-view")).toBeNull();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("holds the repeat online until the finished workout has reached the server", async () => {
    const today = plan();
    // The server answers, but the finish is still on its way: the copy it
    // would start from predates the workout just finished.
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.startsWith("/api/workouts/ops")
          ? new Promise<Response>(() => {})
          : Promise.resolve(
              new Response(JSON.stringify(snapshot(today)), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            ),
      ),
    );
    await queueWorkout(today, "finish_session");
    renderCard();

    const repeat = await screen.findByTestId("start-another");
    await waitFor(() => expect((repeat as HTMLButtonElement).disabled).toBe(true));
    const reason = document.getElementById(
      repeat.getAttribute("aria-describedby") ?? "",
    );
    expect(reason?.textContent).toBe(
      "Saving this workout first, so the repeat starts from it.",
    );
    await userEvent.click(repeat);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("lifts the hold once the finish has synced and the server's copy says so", async () => {
    const today = plan();
    let finished: { sessionId: string; endedAt: string } | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith("/api/workouts/ops")) {
          type Sent = { operationId: string; kind: string; entityId: string };
          const body = JSON.parse(String(init?.body ?? "{}")) as Partial<Sent> & {
            operations?: Sent[];
          };
          // One operation at a time, or a batch of them.
          const finish = [body, ...(body.operations ?? [])].find(
            (op) => op.kind === "finish_session",
          );
          if (finish?.entityId !== undefined) {
            finished = {
              sessionId: finish.entityId,
              endedAt: "2026-08-29T16:00:00.000Z",
            };
          }
          return json(
            body.operations === undefined
              ? { ok: true }
              : {
                  applied: body.operations.map(({ operationId }) => ({ operationId })),
                  stopped: null,
                },
          );
        }
        return json(snapshot(plan({ ...today, completedToday: finished })));
      }),
    );
    await queueWorkout(today, "finish_session");
    renderCard();

    const repeat = await screen.findByTestId("start-another");
    await waitFor(() => expect((repeat as HTMLButtonElement).disabled).toBe(false));
    expect(repeat.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByTestId("start-another-held")).toBeNull();
    expect(await listAllOps(getOfflineDb(userId))).toEqual([]);
  });

  it("does not hold the repeat when a later refresh fails with nothing queued", async () => {
    const today = plan({ completedToday: finished });
    await writeSnapshot(getOfflineDb(userId), snapshot(today));
    // Something unrelated is sent and applied, and the refresh after it
    // fails: the server already had the finish, so nothing is being saved.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith("/api/workouts/ops")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            operations?: { operationId: string }[];
          };
          return json(
            body.operations === undefined
              ? { ok: true }
              : {
                  applied: body.operations.map(({ operationId }) => ({ operationId })),
                  stopped: null,
                },
          );
        }
        return new Response("unavailable", { status: 503 });
      }),
    );
    await queueWorkout(plan({ workoutDayId: newOperationId() }), "abandon_session");
    renderCard();

    const repeat = await screen.findByTestId("start-another");
    await waitFor(async () =>
      expect(await listAllOps(getOfflineDb(userId))).toEqual([]),
    );
    await waitFor(() =>
      expect(getSyncEngine(userId)?.getState().snapshotStale).toBe(true),
    );
    expect((repeat as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("start-another-held")).toBeNull();
  });

  it("keeps the repeat open offline, where the finish cannot be sent anyway", async () => {
    const today = plan();
    loseSignal();
    stubServer(snapshot(today));
    await queueWorkout(today, "finish_session");
    renderCard();

    const repeat = await screen.findByTestId("start-another");
    expect((repeat as HTMLButtonElement).disabled).toBe(false);
    expect(repeat.hasAttribute("aria-describedby")).toBe(false);

    await userEvent.click(repeat);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));
    const starts = (await listAllOps(getOfflineDb(userId))).filter(
      (op) => op.kind === "start_session",
    );
    expect(starts.at(-1)?.payload).toMatchObject({ repeat: true });
  });

  it("keeps the day open after a workout that was abandoned", async () => {
    const today = plan();
    stubServer(snapshot(today));
    await queueWorkout(today, "abandon_session");
    renderCard();

    expect(await screen.findByTestId("start-workout")).toBeDefined();
    expect(screen.queryByTestId("today-workout-done")).toBeNull();
  });
});

describe("a copy cached before the server said whether the day was done", () => {
  const finished = {
    sessionId: "01936b3c-0000-7000-8000-0000000000bb",
    endedAt: "2026-08-29T16:00:00.000Z",
  };

  /** The plan as a build that never sent `completedToday` cached it. */
  function oldCopy(): Snapshot {
    const today = plan();
    delete today.completedToday;
    return snapshot(today);
  }

  /** Opened with no signal on an old copy; the signal then comes back. */
  async function reconnectOnOldCopy() {
    loseSignal();
    const server = stubSlowServer();
    await writeSnapshot(getOfflineDb(userId), oldCopy());
    renderCard();
    // Nothing can be asked, so the saved plan is all there is and it is usable.
    await waitFor(() =>
      expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    server.hold();
    regainSignal();
    return server;
  }

  it("does not offer a plain Start while it asks, because the day may be finished", async () => {
    const server = await reconnectOnOldCopy();

    await waitFor(() => {
      const start = screen.getByTestId("start-workout") as HTMLButtonElement;
      expect(start.disabled).toBe(true);
      expect(start.textContent).toMatch(/Checking today.s plan/);
    });
    server.answerWith(snapshot(plan({ completedToday: finished })));
    expect(await screen.findByTestId("today-workout-done")).toBeDefined();
    expect(screen.queryByTestId("start-workout")).toBeNull();
  });

  it("opens Start once the server says the day is not done", async () => {
    const server = await reconnectOnOldCopy();
    await waitFor(() =>
      expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
        true,
      ),
    );

    server.answerWith(snapshot(plan()));

    await waitFor(() => {
      const start = screen.getByTestId("start-workout") as HTMLButtonElement;
      expect(start.disabled).toBe(false);
      expect(start.textContent).toBe("Start workout");
    });
  });

  it("lets Start through when the server cannot be asked after all", async () => {
    const server = await reconnectOnOldCopy();
    await waitFor(() =>
      expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
        true,
      ),
    );

    server.failWith(new TypeError("Failed to fetch"));

    await waitFor(() =>
      expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("does not wait at all with no connection", async () => {
    loseSignal();
    stubSlowServer();
    await writeSnapshot(getOfflineDb(userId), oldCopy());
    renderCard();

    const start = (await screen.findByTestId("start-workout")) as HTMLButtonElement;

    expect(start.disabled).toBe(false);
    expect(start.textContent).toBe("Start workout");
  });

  it("does not hold back the repeat button, which already knows the day is done", async () => {
    stubServer(snapshot(plan({ completedToday: finished })));
    renderCard();

    const another = (await screen.findByTestId("start-another")) as HTMLButtonElement;

    expect(another.disabled).toBe(false);
  });
});

describe("a workout left open", () => {
  it("is shown as in progress, with the day it began, when it is recent", async () => {
    const startedAt = new Date(Date.now() - 3_600_000).toISOString();
    stubServer(snapshot(plan(), { activeSession: openSession(startedAt) }));
    renderCard();

    const active = await screen.findByTestId("today-workout-active");

    expect(active.getAttribute("data-forgotten")).toBe("false");
    expect(within(active).getByText("Workout in progress")).toBeDefined();
    expect(screen.queryByTestId("today-forgotten-note")).toBeNull();
    expect(screen.queryByTestId("end-forgotten-workout")).toBeNull();
  });

  it("is called unfinished past twelve hours, with a way to end or discard it", async () => {
    stubServer(
      snapshot(plan(), { activeSession: openSession("2026-08-27T23:10:00.000Z") }),
    );
    renderCard();

    const active = await screen.findByTestId("today-workout-active");

    expect(active.getAttribute("data-forgotten")).toBe("true");
    expect(within(active).getByText("Unfinished workout")).toBeDefined();
    expect(screen.getByTestId("today-forgotten-note").textContent).toMatch(/\d+ h/);
    expect(screen.getByTestId("resume-workout")).toBeDefined();
    expect(screen.getByTestId("end-forgotten-workout")).toBeDefined();
    expect(screen.getByTestId("discard-forgotten-workout")).toBeDefined();
  });

  it("opens the finish sheet from End, so ending is one tap from Today", async () => {
    stubServer(
      snapshot(plan(), { activeSession: openSession("2026-08-27T23:10:00.000Z") }),
    );
    renderCard();

    await userEvent.click(await screen.findByTestId("end-forgotten-workout"));

    expect(await screen.findByTestId("finish-session")).toBeDefined();
    // The card keeps its own Discard beside End, so the sheet adds no second one.
    expect(screen.queryByTestId("abandon-workout")).toBeNull();
  });

  it("names the lift a forgotten workout would miss when it is ended from Today", async () => {
    const planned = {
      ...plannedExercise(),
      previousPerformance: {
        exerciseId: EXERCISE_ID,
        sessionId: newOperationId(),
        performedAt: "2026-08-25T15:00:00.000Z",
        sets: [
          {
            setNumber: 1,
            side: "both" as const,
            isWarmup: false,
            loadKg: "60",
            addedLoadKg: null,
            assistedLoadKg: null,
            bodyweightKg: null,
            reps: 8,
            durationSeconds: null,
            distanceM: null,
            speedKmh: null,
            inclinePct: null,
            rir: null,
            rpe: null,
            effortScale: null,
            entryUnit: null,
          },
        ],
      },
    };
    stubServer(
      snapshot(plan({ plannedExercises: [planned] }), {
        activeSession: {
          ...openSession("2026-08-27T23:10:00.000Z"),
          exerciseLogs: [forgottenLog(planned.id, [true, true, false])],
        },
      }),
    );
    renderCard();

    await userEvent.click(await screen.findByTestId("end-forgotten-workout"));

    const misses = await screen.findByTestId("finish-misses");
    expect(misses.textContent).toContain(
      "Back Squat: counts as a miss, so the weight does not go up next time.",
    );
  });
});

/** A squat logged with its target captured, one set per flag, true where ticked. */
function forgottenLog(
  plannedExerciseId: string,
  ticked: boolean[],
): NonNullable<Snapshot["activeSession"]>["exerciseLogs"][number] {
  const id = newOperationId();
  const values = {
    loadKg: null,
    addedLoadKg: null,
    assistedLoadKg: null,
    reps: 8,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
  };
  const sources = Object.fromEntries(
    Object.keys(values).map((key) => [key, key === "reps" ? "plan" : "unknown"]),
  );
  return {
    id,
    plannedExerciseId,
    exerciseId: EXERCISE_ID,
    position: 0,
    substituted: false,
    substitutionReason: null,
    painFlag: false,
    notes: null,
    targetSnapshot: {
      version: 1,
      exerciseId: EXERCISE_ID,
      plannedExerciseId: null,
      modality: "strength",
      manual: false,
      reason: null,
      previousSessionId: null,
      sets: ticked.map((_, index) => ({
        setNumber: index + 1,
        side: "both",
        isWarmup: false,
        values,
        sources,
      })),
    },
    setLogs: ticked.map((completed, index) => ({
      id: newOperationId(),
      exerciseLogId: id,
      setNumber: index + 1,
      isWarmup: false,
      completed,
      side: "both" as const,
      loadKg: "60",
      addedLoadKg: null,
      assistedLoadKg: null,
      bodyweightKg: null,
      reps: 8,
      durationSeconds: null,
      distanceM: null,
      speedKmh: null,
      inclinePct: null,
      rir: null,
      rpe: null,
      effortScale: null,
      entryUnit: null,
      completedAt: completed ? "2026-08-27T23:30:00.000Z" : null,
    })),
  } as NonNullable<Snapshot["activeSession"]>["exerciseLogs"][number];
}

describe("a plan cut for another day", () => {
  it("waits for a refresh while the server can be reached, instead of starting yesterday's day", async () => {
    loseSignal();
    const server = stubSlowServer();
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(plan({ date: "2020-01-01" }), {}, { timezone: "America/Chicago" }),
    );
    renderCard();
    await screen.findByTestId("today-stale-day");

    server.hold();
    regainSignal();

    await waitFor(() => {
      const notice = screen.getByTestId("today-stale-day");
      expect(notice.textContent).toMatch(/Refresh to get today/);
    });
    expect(screen.getByTestId("refresh-plan")).toBeDefined();
    expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("trusts the server's date once it has just sent the plan, when the phone's clock says otherwise", async () => {
    loseSignal();
    const server = stubSlowServer();
    const sent = snapshot(
      plan({ date: "2020-01-01" }),
      {},
      { timezone: "America/Chicago" },
    );
    await writeSnapshot(getOfflineDb(userId), sent);
    renderCard();
    await screen.findByTestId("today-stale-day");

    server.hold();
    regainSignal();
    // The server's plan for today is still dated 2020: this phone's clock is the one off.
    server.answerWith(sent);

    await waitFor(() => {
      expect(screen.getByTestId("today-stale-day").textContent).toMatch(
        /server says this is today.s plan/,
      );
      expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
  });

  it("does not trust the server's date when it could not be asked", async () => {
    loseSignal();
    const server = stubSlowServer();
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(plan({ date: "2020-01-01" }), {}, { timezone: "America/Chicago" }),
    );
    renderCard();
    await screen.findByTestId("today-stale-day");

    server.hold();
    regainSignal();
    server.failWith(new TypeError("Failed to fetch"));

    await waitFor(() =>
      expect(screen.getByTestId("today-stale-day").textContent).toMatch(
        /Can.t reach the server/,
      ),
    );
    expect(screen.getByTestId("today-stale-day").textContent).not.toMatch(
      /phone.s date looks off/,
    );
  });

  it("fetches today's plan on its own once the signal is back, and Start opens without a tap", async () => {
    loseSignal();
    const server = stubSlowServer();
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(plan({ date: "2020-01-01" }), {}, { timezone: "America/Chicago" }),
    );
    renderCard();
    expect((await screen.findByTestId("today-stale-day")).textContent).toMatch(
      /Can.t reach the server/,
    );

    server.hold();
    regainSignal();
    // Said while it asks: the plan is not today's and Start waits for the answer.
    await waitFor(() =>
      expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
        true,
      ),
    );
    server.answerWith(
      snapshot(
        plan({ date: profileToday("America/Chicago") }),
        {},
        { timezone: "America/Chicago" },
      ),
    );

    await waitFor(() => {
      expect(screen.queryByTestId("today-stale-day")).toBeNull();
      expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
  });

  it("does the same for an old rest day, with nothing to start", async () => {
    loseSignal();
    const server = stubSlowServer();
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(
        plan({ date: "2020-01-01", isRest: true, plannedExercises: [] }),
        {},
        { timezone: "America/Chicago" },
      ),
    );
    renderCard();
    expect(await screen.findByTestId("today-workout-stale")).toBeDefined();

    server.hold();
    regainSignal();
    server.answerWith(
      snapshot(
        plan({ date: profileToday("America/Chicago") }),
        {},
        { timezone: "America/Chicago" },
      ),
    );

    expect(await screen.findByTestId("start-workout")).toBeDefined();
    expect(screen.queryByTestId("today-workout-stale")).toBeNull();
  });

  it("lets Start through offline and names the date it will log against", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(plan({ date: "2020-01-01" }), {}, { timezone: "America/Chicago" }),
    );
    renderCard();

    const notice = await screen.findByTestId("today-stale-day");

    expect(notice.textContent).toMatch(/Can.t reach the server, so Start will log/);
    expect((screen.getByTestId("start-workout") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("does not call a plan stale when the snapshot names no zone to judge it by", async () => {
    stubServer(snapshot(plan({ date: "2020-01-01" })));
    renderCard();

    expect(await screen.findByTestId("start-workout")).toBeDefined();
    expect(screen.queryByTestId("today-stale-day")).toBeNull();
  });
});

describe("links to pages that only load online", () => {
  const finished = {
    sessionId: "01936b3c-0000-7000-8000-0000000000ab",
    endedAt: "2026-08-29T16:00:00.000Z",
  };

  it("say they need a connection while the server is out of reach, and still go", async () => {
    loseSignal();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(plan({ completedToday: finished })),
    );
    renderCard();

    const view = await screen.findByTestId("today-done-view");
    await waitFor(() => expect(view.textContent).toContain("Needs connection"));
    // The name a screen reader hears says it too, and the link is still a link.
    expect(view.textContent).toBe("View workout Needs connection");
    expect(view.getAttribute("href")).toBe(`/history/${finished.sessionId}`);
  });

  it("say nothing extra while the server answers", async () => {
    stubServer(snapshot(plan({ completedToday: finished })));
    renderCard();

    const view = await screen.findByTestId("today-done-view");
    expect(view.textContent).toBe("View workout");
    expect(screen.queryByTestId("needs-connection")).toBeNull();
  });

  it("mark the way to plan a cycle when nothing is planned and the phone is offline", async () => {
    loseSignal();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await writeSnapshot(getOfflineDb(userId), snapshot(null));
    renderCard();

    const link = await screen.findByTestId("today-plan-link");
    await waitFor(() => expect(link.textContent).toContain("Needs connection"));
  });
});

describe("a plan that was built and never started", () => {
  const draft = {
    id: "01936b3c-0000-7000-8000-0000000000d1",
    startsOn: "2026-09-01",
    endsOn: "2026-09-14",
    goal: "Build strength",
    dayCount: 14,
  };

  it("summarises the draft from the saved copy and links to its editor, offline", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(null, {}, { draftCycle: draft, timezone: "America/Chicago" }),
    );
    renderCard();

    const box = await screen.findByTestId("today-workout-draft");

    expect(within(box).getByText("Your plan is not started yet")).toBeDefined();
    expect(within(box).getByTestId("today-draft-summary").textContent).toMatch(
      /^Build strength · .+ · 14 days$/,
    );
    expect(within(box).getByTestId("today-draft-link").getAttribute("href")).toBe(
      `/plan/${draft.id}`,
    );
    expect(screen.queryByText(/Nothing planned/i)).toBeNull();
  });

  it("still says nothing is planned for a copy that carries no draft", async () => {
    stubServer(snapshot(null));
    renderCard();

    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    expect(screen.queryByTestId("today-workout-draft")).toBeNull();
  });
});

describe("a cycle that has run out", () => {
  it("says it ended and that the review needs a connection when offline", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(null, {}, { endedCycleEndsOn: "2026-08-23" }),
    );
    renderCard();

    const note = await screen.findByTestId("today-workout-ended-cycle");

    expect(within(note).getByText("Your cycle has ended")).toBeDefined();
    expect(note.textContent).toMatch(/needs a connection/);
    expect(screen.queryByTestId("today-ended-cycle-link")).toBeNull();
    expect(screen.queryByText(/Nothing planned/i)).toBeNull();
  });

  it("still says the review needs a connection when the radio is on but the server does not answer", async () => {
    // The radio is on and nothing is queued, so only the account's session
    // check can tell that the server is out of reach.
    answerSession({ kind: "unreachable" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(null, {}, { endedCycleEndsOn: "2026-08-23" }),
    );
    renderCard();

    const note = await screen.findByTestId("today-workout-ended-cycle");

    await waitFor(() => expect(note.textContent).toMatch(/needs a connection/));
    expect(screen.queryByTestId("today-ended-cycle-link")).toBeNull();
  });

  it("sends the reader to the plan list, where the finished cycle is reviewed, when online", async () => {
    stubServer(snapshot(null, {}, { endedCycleEndsOn: "2026-08-23" }));
    renderCard();

    const link = await screen.findByTestId("today-ended-cycle-link");

    // Never back to Today, which is the screen this note is already on.
    expect(link.getAttribute("href")).toBe("/plan");
    expect(link.textContent).toBe("Open Plan");
  });
});

describe("a skipped workout on offer", () => {
  const missed = [{ date: "2026-08-28", name: "Pull" }];

  it("sits above today's own day, which stays startable", async () => {
    stubServer(snapshot(plan({ planRevision: 2, catchUp: { missed } })));
    renderCard();

    const card = await screen.findByTestId("today-catch-up");

    expect(card.textContent).toContain("Pull");
    expect(screen.getByTestId("catch-up-open")).toBeDefined();
    // An offer, not a gate: today's workout is still one tap away.
    expect(
      ((await screen.findByTestId("start-workout")) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("says the slide when today is a workout, and the trade when today is a rest day", async () => {
    stubServer(snapshot(plan({ planRevision: 2, catchUp: { missed } })));
    renderCard();
    const slide = (await screen.findByTestId("today-catch-up")).textContent ?? "";
    expect(slide).toContain("move one day later");
    expect(slide).not.toContain("rest day takes its place");
  });

  it("says the trade, not a slide, when today is a rest day", async () => {
    stubServer(
      snapshot(
        plan({
          planRevision: 2,
          isRest: true,
          plannedExercises: [],
          catchUp: { missed },
        }),
      ),
    );
    renderCard();

    const trade = (await screen.findByTestId("today-catch-up")).textContent ?? "";

    expect(trade).toContain("rest day takes its place");
    expect(trade).not.toContain("move one day later");
  });

  it("says it needs a connection before the sheet is opened", async () => {
    loseSignal();
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(plan({ planRevision: 2, catchUp: { missed } })),
    );
    renderCard();

    expect((await screen.findByTestId("catch-up-gate-hint")).textContent).toContain(
      "need a connection",
    );
  });

  it("opens the catch-up flow from the card", async () => {
    stubServer(snapshot(plan({ planRevision: 2, catchUp: { missed } })));
    renderCard();

    await userEvent.click(await screen.findByTestId("catch-up-open"));

    expect(await screen.findByTestId("catch-up")).toBeDefined();
  });

  it("is not offered once the day is done", async () => {
    stubServer(
      snapshot(
        plan({
          planRevision: 2,
          catchUp: { missed },
          completedToday: {
            sessionId: "01936b3c-0000-7000-8000-0000000000aa",
            endedAt: "2026-08-29T16:00:00.000Z",
          },
        }),
      ),
    );
    renderCard();

    await screen.findByTestId("today-workout-done");

    expect(screen.queryByTestId("today-catch-up")).toBeNull();
  });
});

describe("a workout of your own beside a day with nothing to start", () => {
  const finished = {
    sessionId: "01936b3c-0000-7000-8000-0000000000aa",
    endedAt: "2026-08-29T16:00:00.000Z",
  };
  const missed = [{ date: "2026-08-28", name: "Pull" }];

  it.each([
    [
      "a rest day",
      () => snapshot(plan({ isRest: true, plannedExercises: [] })),
      "today-workout-rest",
    ],
    ["nothing planned", () => snapshot(null), "today-workout-none"],
    [
      "a plan never started",
      () =>
        snapshot(
          null,
          {},
          {
            draftCycle: {
              id: "01936b3c-0000-7000-8000-0000000000d1",
              startsOn: "2026-09-01",
              endsOn: "2026-09-14",
              goal: null,
              dayCount: 14,
            },
          },
        ),
      "today-workout-draft",
    ],
    [
      "a cycle that has not begun",
      () => snapshot(null, {}, { upcomingCycleStartsOn: "2026-09-01" }),
      "today-workout-upcoming",
    ],
    [
      "a cycle that has run out",
      () => snapshot(null, {}, { endedCycleEndsOn: "2026-08-23" }),
      "today-workout-ended-cycle",
    ],
    [
      "a catch-up on a rest day",
      () =>
        snapshot(
          plan({
            planRevision: 2,
            isRest: true,
            plannedExercises: [],
            catchUp: { missed },
          }),
        ),
      "today-catch-up",
    ],
    [
      "a day to start with no exercises",
      () => snapshot(plan({ plannedExercises: [] })),
      "start-workout",
    ],
  ])("is offered on %s", async (_label, build, marker) => {
    stubServer(build());
    renderCard();

    await screen.findByTestId(marker);

    expect(await screen.findByTestId("freestyle-start")).toBeDefined();
    expect(screen.getByTestId("freestyle-start").textContent).toContain(
      "Log a workout",
    );
  });

  it.each([
    ["a workout to start", () => snapshot(plan()), "start-workout"],
    [
      "a day already done",
      () => snapshot(plan({ completedToday: finished })),
      "today-workout-done",
    ],
    [
      "a catch-up with a workout to start",
      () => snapshot(plan({ planRevision: 2, catchUp: { missed } })),
      "today-catch-up",
    ],
  ])("is not offered on %s", async (_label, build, marker) => {
    stubServer(build());
    renderCard();

    await screen.findByTestId(marker);

    expect(screen.queryByTestId("freestyle-start")).toBeNull();
  });

  it("is offered on the logger's Start tab chooser, which draws the same card", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    stubServer(snapshot(null));

    render(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider userId={userId}>
          <PlannedToday snapshot={snapshot(null)} />
          <Sheets />
        </SyncEngineProvider>
      </QueryClientProvider>,
      { wrapper: accountWrapper(userId) },
    );

    expect(await screen.findByTestId("today-workout-none")).toBeDefined();
    expect(screen.getByTestId("freestyle-start")).toBeDefined();
  });

  it("works offline: the picker opens from the saved copy and queues a start", async () => {
    loseSignal();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await writeSnapshot(
      getOfflineDb(userId),
      snapshot(
        null,
        {},
        { freestyleExerciseIds: [EXERCISE_ID], timezone: "America/Chicago" },
      ),
    );
    renderCard();

    await userEvent.click(await screen.findByTestId("freestyle-start"));
    await userEvent.click(await screen.findByTestId(`freestyle-pick-${EXERCISE_ID}`));
    await userEvent.click(screen.getByTestId("freestyle-begin"));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/workout"));
    const ops = await listAllOps(getOfflineDb(userId));
    expect(ops.filter((op) => op.kind === "start_session")).toHaveLength(1);
  });
});
