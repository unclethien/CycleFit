import "fake-indexeddb/auto";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DISMISSED_KEY } from "@/features/pwa/install-guidance";
import type * as registrar from "@/features/pwa/service-worker-registrar";
import {
  pickTodayStatus,
  TodayStatusRow,
  type TodayStatusInputs,
} from "@/features/today/today-status-row";
import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import { createOfflineDb, writeSnapshot, type OfflineDb } from "@/lib/offline/db";
import { enqueueOperation, markFailed } from "@/lib/offline/queue";
import type { ShellReadiness } from "@/lib/offline/shell-readiness";
import type { SyncEngineState } from "@/lib/offline/sync-engine";
import { localDateInZone } from "@/lib/offline/workout-readiness";
import { topicMirrorStorageKey } from "@/lib/push/client";
import { workoutSnapshotSchema } from "@/lib/workouts/snapshot";

import { bindFakeAccount, type FakeAccount } from "../fixtures/fake-account";
import { completeSet } from "../fixtures/offline-operations";

/**
 * The one line at the foot of Today that says something is wrong.
 *
 * `pickTodayStatus` decides which of four sources speaks; the component tests
 * below prove every status the old separate blocks could show is still
 * reachable, and that the row says nothing when there is nothing to say.
 */

const OWNER = "01936b3c-0000-7000-8000-0000000000a1";

const COMPLETE_SHELL: ShellReadiness = {
  status: "checked",
  buildId: "build-1",
  entries: [
    { url: "/today", kind: "route", cached: true },
    { url: "/workout", kind: "route", cached: true },
    { url: "/~offline", kind: "route", cached: true },
  ],
  missing: [],
  complete: true,
};

const shell = vi.hoisted(() => ({
  probe: null as null | (() => Promise<unknown>),
}));

vi.mock("@/lib/offline/shell-readiness", () => ({
  probeShellReadiness: () => shell.probe!(),
  REQUIRED_SHELL_ROUTES: ["/today", "/workout", "/~offline"] as const,
}));

const sync = vi.hoisted(() => ({
  db: null as OfflineDb | null,
  queueOwnerId: "01936b3c-0000-7000-8000-0000000000a1" as string | null,
  state: {
    status: "saved",
    pendingCount: 0,
    failedCount: 0,
    reauthRequired: false,
    reachable: true,
    initialized: true,
    snapshotStale: false,
  } as SyncEngineState,
  engine: {
    subscribe: vi.fn(() => () => {}),
    refreshState: vi.fn(() => Promise.resolve()),
    triggerDrain: vi.fn(() => Promise.resolve()),
    isDraining: vi.fn(() => false),
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync,
}));

const update = vi.hoisted(() => ({ ready: false, apply: vi.fn() }));

vi.mock("@/features/pwa/service-worker-registrar", async (importOriginal) => ({
  ...(await importOriginal<typeof registrar>()),
  useServiceWorkerUpdateReady: () => update.ready,
  applyServiceWorkerUpdate: update.apply,
}));

let opened: OfflineDb[] = [];
let account: FakeAccount | null = null;

const QUIET: TodayStatusInputs = {
  sync: { status: "saved", pendingCount: 0 },
  offline: false,
  readiness: "available",
  install: null,
  push: null,
};

describe("pickTodayStatus", () => {
  it("says nothing when every source is quiet", () => {
    expect(pickTodayStatus(QUIET)).toBeNull();
  });

  it("says nothing while a source has not been read yet", () => {
    expect(pickTodayStatus({ ...QUIET, sync: null, readiness: null })).toBeNull();
    expect(pickTodayStatus({ ...QUIET, readiness: "checking" })).toBeNull();
    expect(pickTodayStatus({ ...QUIET, readiness: "rest" })).toBeNull();
  });

  it("says the plan may be out of date after a sync whose refresh failed", () => {
    expect(pickTodayStatus({ ...QUIET, planStale: true })).toMatchObject({
      kind: "plan",
      tone: "warn",
    });
  });

  it("keeps a failed sync ahead of a stale plan, and a stale plan ahead of the offline line", () => {
    expect(
      pickTodayStatus({
        ...QUIET,
        sync: { status: "failed", pendingCount: 1 },
        planStale: true,
      })?.kind,
    ).toBe("sync");
    expect(pickTodayStatus({ ...QUIET, offline: true, planStale: true })?.kind).toBe(
      "plan",
    );
  });

  it("offers a waiting update when nothing more pressing is there, ahead of install and push", () => {
    expect(pickTodayStatus({ ...QUIET, update: true })?.kind).toBe("update");
    expect(
      pickTodayStatus({
        ...QUIET,
        update: true,
        install: "other",
        push: { failed: false },
      })?.kind,
    ).toBe("update");
    expect(pickTodayStatus({ ...QUIET, update: true, offline: true })?.kind).toBe(
      "offline",
    );
  });

  it("puts a sync problem over everything else", () => {
    const everything: TodayStatusInputs = {
      sync: { status: "failed", pendingCount: 2 },
      offline: true,
      readiness: "missing",
      install: "other",
      push: { failed: false },
    };

    expect(pickTodayStatus(everything)?.kind).toBe("sync");
    expect(pickTodayStatus(everything)?.tone).toBe("failed");
  });

  it("puts an offline copy that is not ready over install and push", () => {
    const status = pickTodayStatus({
      ...QUIET,
      offline: true,
      readiness: "missing",
      install: "ios",
      push: { failed: false },
    });

    expect(status?.kind).toBe("offline");
    expect(status?.message).toBe(
      "Offline. Today's workout isn't saved on this phone yet.",
    );
  });

  it("puts install over push", () => {
    const status = pickTodayStatus({
      ...QUIET,
      install: "ios",
      push: { failed: false },
    });

    expect(status?.kind).toBe("install");
  });

  it("shows push when nothing more urgent is there", () => {
    expect(pickTodayStatus({ ...QUIET, push: { failed: false } })).toEqual({
      kind: "push",
      message: "Notifications are off on this phone.",
      tone: "warn",
    });
    expect(pickTodayStatus({ ...QUIET, push: { failed: true } })?.message).toBe(
      "Notifications could not be turned on.",
    );
  });

  it.each([
    ["failed", 2, "Sync failed. Some changes need your review.", "failed"],
    ["saving", 2, "Saving your changes…", "now"],
    ["offline", 3, "3 changes will sync when you're back online", "warn"],
    ["pending", 1, "1 change waiting to sync", "warn"],
  ] as const)(
    "words a %s queue in plain words",
    (status, pendingCount, message, tone) => {
      expect(pickTodayStatus({ ...QUIET, sync: { status, pendingCount } })).toEqual({
        kind: "sync",
        message,
        tone,
      });
    },
  );

  it("puts a missing offline copy before the count of changes waiting", () => {
    expect(
      pickTodayStatus({
        ...QUIET,
        offline: true,
        readiness: "missing",
        sync: { status: "offline", pendingCount: 3 },
      }),
    ).toEqual({
      kind: "offline",
      message:
        "Offline. Today's workout isn't saved on this phone yet. 3 changes waiting to sync.",
      tone: "warn",
    });
  });

  it("takes the more severe tone when a readiness problem and waiting changes meet", () => {
    expect(
      pickTodayStatus({
        ...QUIET,
        offline: true,
        readiness: "error",
        sync: { status: "pending", pendingCount: 1 },
      }),
    ).toEqual({
      kind: "offline",
      message:
        "Offline. Couldn't check what's saved for offline. 1 change waiting to sync.",
      tone: "failed",
    });
    expect(
      pickTodayStatus({
        ...QUIET,
        readiness: "partial",
        sync: { status: "saving", pendingCount: 2 },
      })?.tone,
    ).toBe("warn");
  });

  it("keeps a failed sync ahead of a readiness problem", () => {
    expect(
      pickTodayStatus({
        ...QUIET,
        offline: true,
        readiness: "missing",
        sync: { status: "failed", pendingCount: 3 },
      }),
    ).toEqual({
      kind: "sync",
      message: "Sync failed. Some changes need your review.",
      tone: "failed",
    });
  });

  it("keeps the sync count line when the offline copy is ready", () => {
    expect(
      pickTodayStatus({
        ...QUIET,
        offline: true,
        readiness: "available",
        sync: { status: "offline", pendingCount: 3 },
      }),
    ).toEqual({
      kind: "sync",
      message: "3 changes will sync when you're back online",
      tone: "warn",
    });
  });

  it("says nothing extra online when the copy is only missing and changes wait", () => {
    expect(
      pickTodayStatus({
        ...QUIET,
        readiness: "missing",
        sync: { status: "pending", pendingCount: 2 },
      })?.message,
    ).toBe("2 changes waiting to sync");
  });

  it("says a queue that is empty is not a status", () => {
    expect(
      pickTodayStatus({ ...QUIET, sync: { status: "saved", pendingCount: 0 } }),
    ).toBeNull();
  });

  it("keeps an offline copy that is ready to one calm line, and says so", () => {
    expect(pickTodayStatus({ ...QUIET, offline: true })?.message).toBe(
      "Offline. Today's workout is on this phone.",
    );
    expect(pickTodayStatus({ ...QUIET, offline: true, readiness: null })?.message).toBe(
      "Offline. Showing what this phone last saved.",
    );
  });

  it.each([
    [
      "stale",
      "Offline. The saved workout is for another day. Open the app online to update it.",
    ],
    ["partial", "Offline. Offline mode isn't fully ready yet."],
    ["error", "Offline. Couldn't check what's saved for offline."],
  ] as const)("names a %s copy while offline", (readiness, message) => {
    expect(pickTodayStatus({ ...QUIET, offline: true, readiness })?.message).toBe(
      message,
    );
  });

  it("raises only the lasting readiness problems while online", () => {
    // A copy that is missing or from yesterday is the next refresh's business;
    // announcing it on every cold start would be noise.
    expect(pickTodayStatus({ ...QUIET, readiness: "missing" })).toBeNull();
    expect(pickTodayStatus({ ...QUIET, readiness: "stale" })).toBeNull();
    expect(pickTodayStatus({ ...QUIET, readiness: "partial" })?.message).toBe(
      "Offline mode isn't fully ready yet.",
    );
    expect(pickTodayStatus({ ...QUIET, readiness: "error" })?.tone).toBe("failed");
  });

  it("words install for the platform it is for", () => {
    expect(pickTodayStatus({ ...QUIET, install: "ios" })?.message).toBe(
      "Tap Share, then Add to Home Screen, to keep workouts safe offline.",
    );
    expect(pickTodayStatus({ ...QUIET, install: "other" })?.message).toBe(
      "Install CycleFit from your browser menu so it works offline.",
    );
  });
});

function today(): string {
  return localDateInZone("UTC", new Date())!;
}

function snapshotFor(date: string) {
  return workoutSnapshotSchema.parse({
    activeSession: null,
    todayPlan: {
      cycleId: "018f9c3a-0000-7000-8000-000000000002",
      planRevision: 2,
      cycleStartsOn: "2026-09-07",
      date,
      dayOffset: 3,
      workoutDayId: "018f9c3a-0000-7000-8000-000000000003",
      name: "Upper A",
      isRest: false,
      estimatedMinutes: 45,
      notes: null,
      groups: [],
      plannedExercises: [],
      progress: { sessionsDone: 1, streakWeeks: 1 },
    },
    exerciseNames: [],
    preferences: {
      unitSystem: "metric",
      effortScale: "rir",
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: 120,
      wakeLockEnabled: true,
      timezone: "UTC",
    },
  });
}

function dbFor(userId: string): OfflineDb {
  const db = createOfflineDb(`cyclefit-offline-${userId}`);
  opened.push(db);
  return db;
}

function renderRow(offline = false, workoutOpen = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TodayStatusRow offline={offline} workoutOpen={workoutOpen} />
      <Sheets />
    </QueryClientProvider>,
  );
}

/** What the status row's pill says, without the action beside it. */
function message(): string {
  return document.querySelector(".nx-statusrow .nx-label")?.textContent ?? "";
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  localStorage.clear();
  // Quiet by default: the install hint is put away, the device is online and
  // push is not in play. Each case wakes the one source it is about.
  localStorage.setItem(DISMISSED_KEY, "1");
  shell.probe = () => Promise.resolve(COMPLETE_SHELL);
  sync.db = dbFor(OWNER);
  sync.queueOwnerId = OWNER;
  sync.state = {
    status: "saved",
    pendingCount: 0,
    failedCount: 0,
    reauthRequired: false,
    reachable: true,
    initialized: true,
    snapshotStale: false,
    drainRefreshes: 0,
  };
  sync.engine.isDraining.mockReturnValue(false);
  update.ready = false;
  update.apply.mockClear();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(json({ checked: true }))),
  );
});

afterEach(async () => {
  // Unmounted before the browser stubs go, or a late render reads a
  // `matchMedia` that is no longer there.
  cleanup();
  resetUi();
  account?.unbind();
  account = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const db of opened) {
    db.close();
    await db.delete();
  }
  opened = [];
});

describe("the row on Today", () => {
  it("renders nothing, in one empty live region, when everything is quiet", async () => {
    await writeSnapshot(sync.db!, snapshotFor(today()));
    const { container } = renderRow();

    // Let the readiness check publish "ready" before calling it quiet.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const regions = container.querySelectorAll("[role=status]");
    expect(regions).toHaveLength(1);
    expect(regions[0]?.textContent).toBe("");
    expect(container.querySelector(".nx-statusrow")).toBeNull();
    expect(container.querySelectorAll("[aria-live]")).toHaveLength(1);
  });

  it("tells the sync state apart without printing a word while it is quiet", async () => {
    const { container } = renderRow();

    const marker = container.querySelector("[data-testid=today-status]");
    expect(marker?.getAttribute("data-sync")).toBe("saved");
  });

  it("reports the queue as not read yet, and says nothing meanwhile", () => {
    sync.state = { ...sync.state, initialized: false };
    const { container } = renderRow();

    expect(
      container.querySelector("[data-testid=today-status]")?.getAttribute("data-sync"),
    ).toBe("checking");
    expect(container.querySelector(".nx-statusrow")).toBeNull();
  });

  describe("sync", () => {
    it("shows a failed queue and opens the recovery list from its action", async () => {
      const db = sync.db!;
      const queued = await enqueueOperation(db, {
        operation: completeSet(),
        queueGroup: "session-a",
      });
      await markFailed(db, queued.seq, { error: "Conflict.", now: Date.now() });
      sync.state = { ...sync.state, status: "failed", pendingCount: 1 };

      renderRow();

      expect((await screen.findByTestId("today-sync-badge")).textContent).toContain(
        "Sync failed. Some changes need your review.",
      );
      fireEvent.click(screen.getByTestId("today-sync-review"));

      expect(await screen.findByTestId("failed-operations-sheet")).toBeDefined();
      expect(await screen.findByTestId(`discard-${queued.opId}`)).toBeDefined();
    });

    it("shows changes that are waiting, in plain words", () => {
      sync.state = { ...sync.state, status: "pending", pendingCount: 2 };

      renderRow();

      expect(screen.getByTestId("today-sync-badge").textContent).toBe(
        "2 changes waiting to sync",
      );
      expect(screen.queryByTestId("today-sync-review")).toBeNull();
    });

    it("says what an unreachable server means for changes on the phone", () => {
      sync.state = { ...sync.state, status: "offline", pendingCount: 1 };

      renderRow();

      expect(message()).toBe("1 change will sync when you're back online");
    });

    it("says when changes are on the wire", () => {
      sync.state = { ...sync.state, status: "saving", pendingCount: 1 };

      renderRow();

      expect(message()).toBe("Saving your changes…");
    });
  });

  describe("offline", () => {
    it("says the saved workout is on the phone when it is", async () => {
      await writeSnapshot(sync.db!, snapshotFor(today()));

      renderRow(true);

      await waitFor(() =>
        expect(screen.getByTestId("today-offline-notice").textContent).toBe(
          "Offline. Today's workout is on this phone.",
        ),
      );
      // Nothing to refresh without a connection.
      expect(screen.queryByTestId("offline-readiness-refresh")).toBeNull();
    });

    it("says when the phone holds no workout to open", async () => {
      renderRow(true);

      await waitFor(() =>
        expect(screen.getByTestId("today-offline-notice").textContent).toBe(
          "Offline. Today's workout isn't saved on this phone yet.",
        ),
      );
    });

    it("says when the saved workout is for another day", async () => {
      const yesterday = localDateInZone("UTC", new Date(Date.now() - 86_400_000))!;
      await writeSnapshot(sync.db!, snapshotFor(yesterday));

      renderRow(true);

      await waitFor(() =>
        expect(screen.getByTestId("today-offline-notice").textContent).toContain(
          "The saved workout is for another day.",
        ),
      );
    });

    it("raises app files missing from the worker while online, with a retry that fetches", async () => {
      await writeSnapshot(sync.db!, snapshotFor(today()));
      shell.probe = () =>
        Promise.resolve({
          status: "checked",
          buildId: "build-1",
          entries: [{ url: "/today", kind: "route", cached: true }],
          missing: ["/~offline"],
          complete: false,
        } satisfies ShellReadiness);

      renderRow();

      await waitFor(() =>
        expect(message()).toBe("Offline mode isn't fully ready yet."),
      );
      expect(screen.getByTestId("offline-readiness-refresh").textContent).toBe(
        "Refresh",
      );
    });

    it("says so, instead of pretending, when a refresh has no connection", async () => {
      await writeSnapshot(sync.db!, snapshotFor(today()));
      shell.probe = () =>
        Promise.resolve({
          status: "checked",
          buildId: "build-1",
          entries: [],
          missing: ["/~offline"],
          complete: false,
        } satisfies ShellReadiness);
      const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

      renderRow();
      await waitFor(() =>
        expect(screen.getByTestId("offline-readiness-refresh")).toBeDefined(),
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId("offline-readiness-refresh"));
      });

      await waitFor(() => expect(message()).toContain("offline"));
      online.mockRestore();
    });

    it("defers a refresh while the queue is draining", async () => {
      await writeSnapshot(sync.db!, snapshotFor(today()));
      shell.probe = () =>
        Promise.resolve({
          status: "checked",
          buildId: "build-1",
          entries: [],
          missing: ["/~offline"],
          complete: false,
        } satisfies ShellReadiness);
      sync.engine.isDraining.mockReturnValue(true);
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      renderRow();
      await waitFor(() =>
        expect(screen.getByTestId("offline-readiness-refresh")).toBeDefined(),
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId("offline-readiness-refresh"));
      });

      await waitFor(() => expect(message()).toContain("still saving"));
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("offers a retry when the saved data cannot be read", async () => {
      vi.spyOn(sync.db!.snapshot, "bulkGet").mockRejectedValue(
        new Error("UnknownError"),
      );

      renderRow();

      await waitFor(() =>
        expect(message()).toBe("Couldn't check what's saved for offline."),
      );
      expect(screen.getByTestId("offline-readiness-refresh").textContent).toBe("Retry");
    });
  });

  describe("install", () => {
    it("shows the install hint in a browser tab, and puts it away on Got it", () => {
      localStorage.removeItem(DISMISSED_KEY);

      renderRow();

      expect(screen.getByTestId("install-guidance").textContent).toContain(
        "Install CycleFit",
      );
      fireEvent.click(screen.getByTestId("dismiss-install-guidance"));

      expect(screen.queryByTestId("install-guidance")).toBeNull();
      expect(localStorage.getItem(DISMISSED_KEY)).toBe("1");
    });

    it("stays quiet on the installed app", () => {
      localStorage.removeItem(DISMISSED_KEY);
      vi.stubGlobal(
        "matchMedia",
        vi.fn(() => ({
          matches: true,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );

      renderRow();

      expect(screen.queryByTestId("install-guidance")).toBeNull();
    });

    it("gives way to a sync problem", () => {
      localStorage.removeItem(DISMISSED_KEY);
      sync.state = { ...sync.state, status: "failed", pendingCount: 1 };

      renderRow();

      expect(screen.getByTestId("today-sync-badge")).toBeDefined();
      expect(screen.queryByTestId("install-guidance")).toBeNull();
    });
  });

  describe("push", () => {
    function stubPush(permission: NotificationPermission, requestPermission = vi.fn()) {
      const notification = { permission, requestPermission };
      vi.stubGlobal("Notification", notification);
      vi.stubGlobal("PushManager", class {});
      Object.defineProperty(navigator, "serviceWorker", {
        value: {
          getRegistration: () => Promise.resolve(undefined),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        },
        configurable: true,
      });
      return notification;
    }

    afterEach(() => {
      Reflect.deleteProperty(navigator, "serviceWorker");
    });

    it("asks to turn notifications on when reminders are on but this phone has not agreed", () => {
      account = bindFakeAccount(OWNER);
      localStorage.setItem(topicMirrorStorageKey(OWNER), "workout_reminder");
      stubPush("default");

      renderRow();

      expect(screen.getByTestId("today-push-prompt").textContent).toContain(
        "Notifications are off on this phone.",
      );
    });

    it("asks for the permission from the tap, and stops asking once it is answered", async () => {
      account = bindFakeAccount(OWNER);
      localStorage.setItem(topicMirrorStorageKey(OWNER), "workout_reminder");
      const requestPermission = vi.fn();
      const notification = stubPush("default", requestPermission);
      requestPermission.mockImplementation(() => {
        notification.permission = "denied";
        return Promise.resolve("denied");
      });

      renderRow();
      // Never on mount: a prompt with no gesture behind it is refused.
      expect(requestPermission).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(screen.getByTestId("today-push-enable"));
      });

      expect(requestPermission).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByTestId("today-push-prompt")).toBeNull());
    });

    it("stays quiet when no reminder is on, or the phone already answered", () => {
      account = bindFakeAccount(OWNER);
      stubPush("default");
      const first = renderRow();
      expect(screen.queryByTestId("today-push-prompt")).toBeNull();
      first.unmount();

      localStorage.setItem(topicMirrorStorageKey(OWNER), "workout_reminder");
      stubPush("granted");
      renderRow();
      expect(screen.queryByTestId("today-push-prompt")).toBeNull();
    });

    it("still checks Today's notification triggers on its own", async () => {
      account = bindFakeAccount(OWNER);
      localStorage.setItem(topicMirrorStorageKey(OWNER), "cycle_ending");
      const fetchMock = vi.fn(() => Promise.resolve(json({ checked: true })));
      vi.stubGlobal("fetch", fetchMock);

      renderRow();

      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith("/api/push/today", expect.anything()),
      );
    });
  });

  describe("the plan after a sync", () => {
    it("says it may be out of date and refreshes it from the action", async () => {
      await writeSnapshot(sync.db!, snapshotFor(today()));
      sync.state = { ...sync.state, snapshotStale: true };
      const fetchMock = vi.fn(() => Promise.resolve(json(snapshotFor(today()))));
      vi.stubGlobal("fetch", fetchMock);

      renderRow();

      expect((await screen.findByTestId("today-plan-stale")).textContent).toContain(
        "Couldn't refresh today's plan after syncing",
      );
      fireEvent.click(screen.getByTestId("today-plan-refresh"));

      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith(
          expect.stringContaining("/api/workouts/snapshot"),
          expect.anything(),
        ),
      );
    });

    it("says nothing while the plan is current", async () => {
      renderRow();

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByTestId("today-plan-stale")).toBeNull();
    });
  });

  describe("a waiting update", () => {
    it("is offered between workouts and applied from the action", async () => {
      update.ready = true;

      renderRow();

      expect((await screen.findByTestId("today-update-ready")).textContent).toContain(
        "Update ready",
      );
      fireEvent.click(screen.getByTestId("today-update-apply"));
      expect(update.apply).toHaveBeenCalledTimes(1);
    });

    it("is held back while a workout is open", async () => {
      update.ready = true;

      renderRow(false, true);

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByTestId("today-update-ready")).toBeNull();
    });

    it("is held back while changes are still on this phone", async () => {
      update.ready = true;
      sync.state = { ...sync.state, status: "pending", pendingCount: 2 };

      renderRow();

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByTestId("today-update-ready")).toBeNull();
    });
  });

  it("keeps one live region however many sources have something to say", () => {
    localStorage.removeItem(DISMISSED_KEY);
    sync.state = { ...sync.state, status: "failed", pendingCount: 1 };

    const { container } = renderRow(true);

    expect(
      container.querySelectorAll("[aria-live], [role=status], [role=alert]"),
    ).toHaveLength(1);
    expect(container.querySelectorAll(".nx-statusrow")).toHaveLength(1);
  });
});
