"use client";

import {
  StatusRow,
  type StatusRowProps,
  type StatusRowTone,
} from "@/components/ui/status-row";
import { useInstallGuidance } from "@/features/pwa/install-guidance";
import {
  applyServiceWorkerUpdate,
  useServiceWorkerUpdateReady,
} from "@/features/pwa/service-worker-registrar";
import { useOfflineReadiness } from "@/features/today/offline-readiness";
import { usePlanRefresh } from "@/features/today/use-plan-refresh";
import { useTodayPush } from "@/features/today/push-triggers";
import { useTodaySync } from "@/features/today/use-today-sync";
import type { SyncStatus } from "@/lib/offline/sync-status";
import type { WorkoutReadinessStatus } from "@/lib/offline/workout-readiness";

/**
 * What each of Today's four status sources has to say right now. A source with
 * nothing to say is null (or quiet), and the row speaks for the most urgent one.
 */
export type TodayStatusInputs = {
  /** The queue's word; null until the durable queue has been read. */
  sync: { status: SyncStatus; pendingCount: number } | null;
  /** The account is known only from this device: there is no connection. */
  offline: boolean;
  /** Whether today's workout is on this device; null until checked. */
  readiness: WorkoutReadinessStatus | null;
  /** The steps this device needs to install the app, or null when none. */
  install: "ios" | "other" | null;
  /** This phone has a reminder on but has not agreed to show it. */
  push: { failed: boolean } | null;
  /** The refresh after the last sync did not land: the saved plan may be behind. */
  planStale?: boolean;
  /**
   * A new build is installed and it is safe to switch to it: no workout is
   * open and nothing is waiting to sync. False while either holds it back.
   */
  update?: boolean;
};

export type TodayStatus = {
  kind: "sync" | "offline" | "install" | "push" | "plan" | "update";
  message: string;
  tone: StatusRowTone;
};

/** The ways the copy on this device can be short of ready, in plain words. */
const READINESS_PROBLEMS: Partial<
  Record<WorkoutReadinessStatus, { message: string; tone: StatusRowTone }>
> = {
  partial: { message: "Offline mode isn't fully ready yet.", tone: "warn" },
  missing: { message: "Today's workout isn't saved on this phone yet.", tone: "warn" },
  stale: {
    message: "The saved workout is for another day. Open the app online to update it.",
    tone: "warn",
  },
  error: { message: "Couldn't check what's saved for offline.", tone: "failed" },
};

/**
 * The problems that stay until someone acts. A copy that is missing or from
 * yesterday is what the next refresh fixes, so online it is not announced on
 * every cold start; offline it is the whole story.
 */
const LASTING_READINESS_PROBLEMS: ReadonlySet<WorkoutReadinessStatus> = new Set([
  "partial",
  "error",
]);

/**
 * The one thing Today's status row says, or null when everything is quiet.
 *
 * Most urgent first: a failed sync needs a person; then a phone that cannot
 * open today's workout offline, which also carries the count of changes still
 * waiting so neither is hidden; then the other sync words (saving, offline,
 * pending); then the plain offline line, the install hint and the notification
 * prompt. Anything less urgent waits until the more urgent one clears.
 */
export function pickTodayStatus(inputs: TodayStatusInputs): TodayStatus | null {
  if (inputs.sync?.status === "failed") return syncStatus(inputs.sync);

  return (
    readinessStatus(inputs.offline, inputs.readiness, inputs.sync) ??
    syncStatus(inputs.sync) ??
    planStaleStatus(inputs.planStale === true) ??
    offlineLine(inputs.offline, inputs.readiness) ??
    updateStatus(inputs.update === true) ??
    installStatus(inputs.install) ??
    pushStatus(inputs.push)
  );
}

const TONE_SEVERITY: Record<StatusRowTone, number> = { now: 0, warn: 1, failed: 2 };

function moreSevere(a: StatusRowTone, b: StatusRowTone): StatusRowTone {
  return TONE_SEVERITY[a] >= TONE_SEVERITY[b] ? a : b;
}

function changeCount(count: number): string {
  return `${String(count)} ${count === 1 ? "change" : "changes"}`;
}

function syncStatus(sync: TodayStatusInputs["sync"]): TodayStatus | null {
  if (sync === null) return null;

  const changes = changeCount(sync.pendingCount);
  switch (sync.status) {
    case "saved":
      return null;
    case "failed":
      return {
        kind: "sync",
        message: "Sync failed. Some changes need your review.",
        tone: "failed",
      };
    case "saving":
      return { kind: "sync", message: "Saving your changes…", tone: "now" };
    case "offline":
      return {
        kind: "sync",
        message: `${changes} will sync when you're back online`,
        tone: "warn",
      };
    case "pending":
      return { kind: "sync", message: `${changes} waiting to sync`, tone: "warn" };
  }
}

/**
 * The copy on this phone is short of ready. Changes still waiting to sync are
 * said in the same line, so the readiness problem never hides them.
 */
function readinessStatus(
  offline: boolean,
  readiness: WorkoutReadinessStatus | null,
  sync: TodayStatusInputs["sync"],
): TodayStatus | null {
  const problem = readiness === null ? undefined : READINESS_PROBLEMS[readiness];
  if (
    problem === undefined ||
    readiness === null ||
    !(offline || LASTING_READINESS_PROBLEMS.has(readiness))
  ) {
    return null;
  }

  const message = offline ? `Offline. ${problem.message}` : problem.message;
  const waiting = sync !== null && sync.status !== "saved" && sync.pendingCount > 0;
  if (!waiting) return { kind: "offline", message, tone: problem.tone };

  return {
    kind: "offline",
    message: `${message} ${changeCount(sync.pendingCount)} waiting to sync.`,
    tone: moreSevere(problem.tone, syncStatus(sync)?.tone ?? "warn"),
  };
}

/**
 * The sync went through but the plan read afterwards did not, so what Today
 * shows was last fetched before the server changed. Said plainly with the one
 * thing that fixes it, rather than left to be noticed as a wrong workout.
 */
function planStaleStatus(stale: boolean): TodayStatus | null {
  if (!stale) return null;
  return {
    kind: "plan",
    message: "Couldn't refresh today's plan after syncing. It may be out of date.",
    tone: "warn",
  };
}

function offlineLine(
  offline: boolean,
  readiness: WorkoutReadinessStatus | null,
): TodayStatus | null {
  if (!offline) return null;
  return {
    kind: "offline",
    message:
      readiness === "available"
        ? "Offline. Today's workout is on this phone."
        : "Offline. Showing what this phone last saved.",
    tone: "warn",
  };
}

/** A new build is ready and nothing is in the way of switching to it. */
function updateStatus(ready: boolean): TodayStatus | null {
  if (!ready) return null;
  return {
    kind: "update",
    message: "Update ready. Reload to switch to the new version.",
    tone: "now",
  };
}

function installStatus(install: TodayStatusInputs["install"]): TodayStatus | null {
  if (install === null) return null;
  return {
    kind: "install",
    message:
      install === "ios"
        ? "Tap Share, then Add to Home Screen, to keep workouts safe offline."
        : "Install CycleFit from your browser menu so it works offline.",
    tone: "warn",
  };
}

function pushStatus(push: TodayStatusInputs["push"]): TodayStatus | null {
  if (push === null) return null;
  return {
    kind: "push",
    message: push.failed
      ? "Notifications could not be turned on."
      : "Notifications are off on this phone.",
    tone: "warn",
  };
}

/**
 * Today's one status line, at the foot of the screen.
 *
 * It replaces what used to be four separate blocks — the queue pill, the
 * offline banner, the "This device" box and the install card — and says the
 * single most urgent thing in one live region, or nothing at all. Each source
 * keeps the one action it needs: review a failed queue, refresh the offline
 * copy, put the install hint away, turn notifications on from a tap.
 *
 * `data-sync` is the queue's state for anyone who needs to know it is empty
 * without there being a word on screen to read: the line is silent when
 * everything is saved.
 */
export function TodayStatusRow({
  offline,
  workoutOpen = false,
}: {
  offline: boolean;
  /** A workout is under way, which holds a waiting update back. */
  workoutOpen?: boolean;
}) {
  const { sync, planStale, review } = useTodaySync();
  const planRefresh = usePlanRefresh();
  const updateWaiting = useServiceWorkerUpdateReady();
  const device = useOfflineReadiness();
  const install = useInstallGuidance();
  const push = useTodayPush();

  const status = pickTodayStatus({
    sync,
    offline,
    readiness: device.status,
    install: install.platform,
    push: push.prompt,
    planStale,
    // Offered only between workouts: with one open or changes still on this
    // phone, swapping builds is the very thing the waiting worker is for.
    update:
      updateWaiting &&
      !workoutOpen &&
      sync !== null &&
      sync.status === "saved" &&
      sync.pendingCount === 0,
  });

  return (
    <div
      className="nx-today-status"
      data-testid="today-status"
      data-sync={sync?.status ?? "checking"}
    >
      <StatusRow
        {...(status === null
          ? { message: null }
          : rowFor(status, {
              sync,
              offline,
              review,
              device,
              dismissInstall: install.dismiss,
              enablePush: push.enable,
              refreshPlan: () => {
                void planRefresh.refresh();
              },
              refreshingPlan: planRefresh.refreshing,
            }))}
      />
    </div>
  );
}

function rowFor(
  status: TodayStatus,
  {
    sync,
    offline,
    review,
    device,
    dismissInstall,
    enablePush,
    refreshPlan,
    refreshingPlan,
  }: {
    sync: TodayStatusInputs["sync"];
    offline: boolean;
    review: () => void;
    device: ReturnType<typeof useOfflineReadiness>;
    dismissInstall: () => void;
    enablePush: () => void;
    refreshPlan: () => void;
    refreshingPlan: boolean;
  },
): StatusRowProps {
  const { message, tone } = status;

  switch (status.kind) {
    case "sync":
      return {
        message,
        tone,
        testId: "today-sync-badge",
        ...(sync?.status === "failed"
          ? {
              action: {
                label: "Review",
                onSelect: review,
                testId: "today-sync-review",
              },
            }
          : {}),
      };
    case "offline": {
      // A refresh needs a connection, so offline there is nothing to offer;
      // and online this line only exists while the copy is short of ready.
      // What the last refresh said stands in for the line until the verdict moves.
      const refreshable = !offline;
      return {
        message: device.notice ?? message,
        tone,
        testId: "today-offline-notice",
        ...(refreshable
          ? {
              action: {
                label: device.status === "error" ? "Retry" : "Refresh",
                onSelect: () => {
                  if (!device.busy) device.refresh();
                },
                testId: "offline-readiness-refresh",
              },
            }
          : {}),
      };
    }
    case "update":
      return {
        message,
        tone,
        testId: "today-update-ready",
        action: {
          label: "Update",
          onSelect: applyServiceWorkerUpdate,
          testId: "today-update-apply",
        },
      };
    case "plan":
      return {
        message,
        tone,
        testId: "today-plan-stale",
        action: {
          label: refreshingPlan ? "Refreshing…" : "Refresh",
          onSelect: () => {
            if (!refreshingPlan) refreshPlan();
          },
          testId: "today-plan-refresh",
        },
      };
    case "install":
      return {
        message,
        tone,
        testId: "install-guidance",
        action: {
          label: "Got it",
          onSelect: dismissInstall,
          testId: "dismiss-install-guidance",
        },
      };
    case "push":
      return {
        message,
        tone,
        testId: "today-push-prompt",
        action: { label: "Turn on", onSelect: enablePush, testId: "today-push-enable" },
      };
  }
}
