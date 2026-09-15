import { isValidTimeZone } from "@/lib/profile/timezone";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

import type { SnapshotRefreshMeta } from "./db";
import type { ShellReadiness } from "./shell-readiness";

/**
 * Whether this device can actually open today's workout with no connection.
 *
 * Pure, and deliberately separate from the screen that shows it: every
 * interesting case here is a combination of inputs — a copy for yesterday, a
 * copy belonging to the previous account, a worker missing one precached route,
 * a profile zone the device does not share — and none of them is reachable by
 * driving a component.
 *
 * Three things this does NOT claim, because none of them is knowable here:
 *
 * - that the device's copy matches the server's. Offline there is nothing to
 *   compare against, so `available` means only that what is on this device
 *   passed this check, at the time of the check.
 * - that the copy will still be there later. A browser may evict it minutes
 *   after a green check (docs/PWA.md).
 * - that the person holding the phone is who the copy belongs to. Offline the
 *   app cannot authenticate (OFFLINE_SYNC.md §2); the owner comparison below is
 *   about which database was read, not about a verified session.
 */

export type WorkoutReadinessStatus =
  /** The check has not answered yet. */
  | "checking"
  /** Copy, owner, date and required app files all agree. */
  | "available"
  /** Usable, but something named is missing or unverifiable. */
  | "partial"
  /** There is no readable copy for this account on this device. */
  | "missing"
  /** There is a copy, and it is for another day. */
  | "stale"
  /** The device's own storage or worker could not be read. */
  | "error"
  /** Nothing to prepare: a rest day, or no plan at all. */
  | "rest";

export type WorkoutReadinessReasonCode =
  | "storage-unreadable"
  | "owner-mismatch"
  | "no-local-copy"
  | "copy-for-another-day"
  | "session-resumable"
  | "last-refresh-failed"
  | "database-not-this-owner"
  | "unknown-zone"
  | "shell-incomplete"
  | "shell-unavailable"
  | "shell-checks-unavailable"
  | "rest-day"
  | "no-plan";

export type WorkoutReadinessReason = {
  code: WorkoutReadinessReasonCode;
  /** Shown to the user as written; no status is published without one. */
  message: string;
};

export type WorkoutReadiness = {
  status: WorkoutReadinessStatus;
  reasons: WorkoutReadinessReason[];
  /** When this check ran, on this device's clock. Never a freshness promise. */
  checkedAt: number;
  /** The day the cached plan is for, as the server computed it. */
  snapshotDate: string | null;
  /** Today in the profile's zone; null when the copy cannot say which zone. */
  today: string | null;
  profileTimeZone: string | null;
  /** Which account's database was read. */
  ownerId: string | null;
  committedGeneration: number;
  planRevision: number | null;
  shellBuildId: string | null;
  missingShellEntries: string[];
  /** A workout already under way, which stays resumable whatever this says. */
  resumableSessionId: string | null;
};

export type WorkoutReadinessInput = {
  /** The committed copy on disk, not a response in flight. */
  snapshot: WorkoutSnapshotPayload | null;
  meta: SnapshotRefreshMeta;
  /** The account whose database was read. */
  ownerId: string | null;
  /** The account signed in on this device now. */
  expectedOwnerId: string | null;
  shell: ShellReadiness | "pending";
  now: Date;
  /** Set when reading the local database itself failed. */
  storageError?: string | null;
  /**
   * Whether worker evidence is expected at all.
   *
   * Development unregisters service workers, so the absence of one there says
   * nothing about a real install and must read as an explanation rather than as
   * a fault the user is asked to fix.
   */
  production?: boolean;
};

export function evaluateWorkoutReadiness(
  input: WorkoutReadinessInput,
): WorkoutReadiness {
  const { snapshot, shell } = input;
  const production = input.production ?? process.env.NODE_ENV === "production";

  const profileTimeZone = readProfileTimeZone(snapshot);
  const today = profileTimeZone ? localDateInZone(profileTimeZone, input.now) : null;
  const checked = shell !== "pending" && shell.status === "checked" ? shell : null;

  const base = {
    checkedAt: input.now.getTime(),
    snapshotDate: snapshot?.todayPlan?.date ?? null,
    today,
    profileTimeZone,
    ownerId: input.ownerId,
    committedGeneration: input.meta.committedGeneration,
    planRevision: snapshot?.todayPlan?.planRevision ?? null,
    shellBuildId: checked?.buildId ?? null,
    missingShellEntries: checked?.missing ?? [],
    resumableSessionId: snapshot?.activeSession?.id ?? null,
  };

  if (input.storageError) {
    return {
      ...base,
      status: "error",
      reasons: [
        {
          code: "storage-unreadable",
          message: `This device could not read its saved workout (${input.storageError}).`,
        },
      ],
    };
  }

  if (shell === "pending") return { ...base, status: "checking", reasons: [] };

  const shellReason = describeShell(shell, production);

  if (input.expectedOwnerId !== null && input.ownerId !== input.expectedOwnerId) {
    /*
     * Two different faults, and telling someone the wrong one is worse than
     * saying less: a copy that is demonstrably another account's, and a store
     * this check could not attribute to any account at all. Only the first is
     * "somebody else's workout"; the second is evidence that went missing.
     */
    return {
      ...base,
      status: "missing",
      reasons: [
        input.ownerId === null
          ? {
              code: "database-not-this-owner",
              message:
                "The saved workout on this device could not be matched to this account, so it is not being read. Open the app online to save this account's copy.",
            }
          : {
              code: "owner-mismatch",
              message:
                "The workout saved on this device belongs to a different account. Open the app online to save this account's copy.",
            },
      ],
    };
  }

  if (!snapshot) {
    return {
      ...base,
      status: "missing",
      reasons: [
        {
          code: "no-local-copy",
          message:
            "No workout is saved on this device yet. Open the app online once to save today's.",
        },
      ],
    };
  }

  const reasons: WorkoutReadinessReason[] = [];

  // A copy for another day is the one case where the date claim and the
  // resume claim disagree, and both are true: the plan is out of date, and the
  // workout already in progress is still on the device and still loggable.
  const stale =
    today !== null && base.snapshotDate !== null && base.snapshotDate !== today;

  if (stale) {
    reasons.push({
      code: "copy-for-another-day",
      message: `The saved workout is for ${base.snapshotDate}, not today. Logging still works with it; open the app online for today's plan.`,
    });
    if (base.resumableSessionId) {
      reasons.push({
        code: "session-resumable",
        message: "A workout already under way can still be resumed and logged.",
      });
    }
  }

  if (profileTimeZone === null) {
    reasons.push({
      code: "unknown-zone",
      message:
        "This saved copy does not say which time zone it was made for, so this device cannot tell whether it is today's. Logging still works with it.",
    });
  }

  /*
   * The last round trip to the server failed, and the copy below is what the
   * device kept. Said as a detail rather than as a downgrade: the status is
   * about what is on this device and whether it passed this check, and a
   * failed background refresh changes neither. Silently dropping it would let
   * a device that has not reached the server since yesterday read exactly like
   * one that refreshed a second ago.
   */
  if (input.meta.outcome?.kind === "failed") {
    reasons.push({
      code: "last-refresh-failed",
      message: "The last attempt to fetch a newer copy failed; this copy was kept.",
    });
  }

  if (shellReason) reasons.push(shellReason);

  if (snapshot.todayPlan === null) {
    reasons.push({
      code: "no-plan",
      message: "There is no planned workout to prepare.",
    });
  } else if (snapshot.todayPlan.isRest) {
    reasons.push({ code: "rest-day", message: "Today is a rest day." });
  }

  if (stale) return { ...base, status: "stale", reasons };
  if (shellReason || profileTimeZone === null) {
    return { ...base, status: "partial", reasons };
  }
  if (snapshot.todayPlan === null || snapshot.todayPlan.isRest) {
    return { ...base, status: "rest", reasons };
  }

  return { ...base, status: "available", reasons };
}

/**
 * What is wrong with the worker's answer, or null when nothing is.
 *
 * `complete` is required rather than "enough entries were found": a shell that
 * boots and then cannot reach its own chunk is a blank screen in a gym, which
 * is the failure this whole check exists to catch.
 */
function describeShell(
  shell: ShellReadiness,
  production: boolean,
): WorkoutReadinessReason | null {
  if (shell.status === "checked") {
    if (shell.complete) return null;
    return {
      code: "shell-incomplete",
      message: `Some app files this device needs offline are missing (${shell.missing.join(", ")}). Open the app online to restore them.`,
    };
  }

  if (!production) {
    return {
      code: "shell-checks-unavailable",
      message:
        "Offline app-file checks are not available in a development build, so this cannot confirm an offline start.",
    };
  }

  return {
    code: "shell-unavailable",
    message: shellUnavailableMessage(shell.status),
  };
}

function shellUnavailableMessage(
  status: Exclude<ShellReadiness["status"], "checked">,
): string {
  switch (status) {
    case "unsupported":
      return "This browser cannot store the app files needed to open without a connection.";
    case "no-controller":
      return "The offline app files are not active on this device yet. Reopen the app while online to finish preparing it.";
    case "timeout":
      return "The offline app files did not answer in time, so an offline start cannot be confirmed.";
    case "invalid":
      return "The offline app files answered with something this version does not recognise. Reopen the app while online.";
  }
}

/**
 * The zone the cached copy was built for, or null when it cannot be used.
 *
 * A stored id this runtime cannot construct reads as null rather than throwing:
 * the value came off a disk written by another build, and an unusable one means
 * only that date freshness cannot be claimed.
 */
export function readProfileTimeZone(
  snapshot: WorkoutSnapshotPayload | null,
): string | null {
  const stored = snapshot?.preferences.timezone ?? null;
  if (stored === null || !isValidTimeZone(stored)) return null;
  return stored;
}

/** `YYYY-MM-DD` in a named zone, or null when the zone will not format. */
export function localDateInZone(zone: string, now: Date): string | null {
  const parts = zoneParts(zone, now);
  if (!parts) return null;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * How long until the next midnight in that zone.
 *
 * The caller re-checks when it fires rather than trusting this to the second: a
 * DST transition moves the boundary by an hour, and the next check recomputes
 * the delay from the clock as it is then.
 */
export function msUntilNextLocalMidnight(zone: string, now: Date): number {
  const parts = zoneParts(zone, now);
  if (!parts) return DAY_MS;

  const wallClock = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const sinceLocalMidnight =
    (((wallClock % DAY_MS) + DAY_MS) % DAY_MS) + (now.getTime() % 1000);

  return Math.min(DAY_MS, Math.max(1_000, DAY_MS - sinceLocalMidnight));
}

const DAY_MS = 86_400_000;

type ZoneParts = {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
};

function zoneParts(zone: string, now: Date): ZoneParts | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(now);

    const read = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((part) => part.type === type)?.value ?? "";

    const assembled = {
      year: read("year"),
      month: read("month"),
      day: read("day"),
      hour: read("hour"),
      minute: read("minute"),
      second: read("second"),
    };

    return Object.values(assembled).some((value) => value === "") ? null : assembled;
  } catch {
    return null;
  }
}
