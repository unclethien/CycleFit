import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as NextServer from "next/server";
import { uuidv7 } from "uuidv7";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type PushSubscriptionInput,
} from "@/lib/push/contract";
import { db, pool } from "@/server/db/client";
import {
  pushDeliveries,
  trainingCycles,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { resetRateLimits } from "@/server/http/rate-limit";
import type * as PushSend from "@/server/push/send";
import {
  saveNotificationPreferences,
  upsertPushSubscription,
} from "@/server/push/subscriptions";
import { notifyTodayTriggers } from "@/server/push/today-triggers";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * The reminder scheduler's route against real Postgres.
 *
 * The host's cron job calls this every five minutes from inside the container,
 * so what it must prove is who is reminded and when: only people who turned
 * the reminder on and have a browser to send to, only on their own clock, at
 * most once a day whichever of this route and opening Today gets there first,
 * and never more than an hour late.
 *
 * The send itself is doubled at two seams only. `after()` has no request scope
 * under Vitest, so the tasks it is handed are collected and run by the test;
 * and the sender is the real one over the real tables with its request builder
 * and transport replaced, so no socket is opened. The dedupe claim it writes in
 * `push_deliveries` is what each case reads.
 */

// Hoisted above the static imports: the server modules they pull in evaluate
// `@/server/env` as they load.
const CRON_SECRET = vi.hoisted(() => {
  const secret = "scheduler-secret-for-the-reminder-tests-0123456789";
  process.env.CRON_SECRET = secret;
  process.env.ENABLE_PUSH = "true";
  process.env.VAPID_PUBLIC_KEY = "a-public-key";
  process.env.VAPID_PRIVATE_KEY = "a-private-key";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
  return secret;
});

const deferred = vi.hoisted(() => [] as (() => unknown)[]);

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof NextServer>()),
  after: (task: () => unknown) => {
    deferred.push(task);
  },
}));

vi.mock("@/server/push/send", async (importOriginal) => {
  const actual = await importOriginal<typeof PushSend>();
  const sender = actual.createPushSender({
    webpush: {
      setVapidDetails: () => undefined,
      generateRequestDetails: () => ({ headers: {}, body: new Uint8Array([1]) }),
    },
    http: () =>
      Promise.resolve({
        ok: true as const,
        status: 201,
        headers: new Headers(),
        remoteAddress: "203.0.113.10",
        readBody: () => Promise.resolve({ ok: true as const, bytes: new Uint8Array() }),
        discard: () => undefined,
      }),
    env: {
      vapidSubject: "mailto:test@example.com",
      vapidPublicKey: "a-public-key",
      vapidPrivateKey: "a-private-key",
    },
  });
  return { ...actual, getPushSender: () => sender };
});

const { POST: runReminders } = await import("@/app/api/internal/push/reminders/route");

/** 16:10 UTC: 10:10 in Chicago, 08:10 in Los Angeles, 01:10 the next day in Tokyo. */
const NOW = new Date("2026-12-14T16:10:00Z");
const TODAY = "2026-12-14";

type Lifter = {
  timezone?: string;
  reminder?: string | null;
  wantsReminder?: boolean;
  wantsEnding?: boolean;
  subscribed?: boolean;
  endsOn?: string;
};

let endpointCount = 0;

/**
 * A user with an active cycle whose first day, today in their own zone, is a
 * planned workout nobody has started.
 */
async function seedLifter(name: string, lifter: Lifter = {}): Promise<string> {
  const timezone = lifter.timezone ?? "America/Chicago";
  const userId = uuidv7();
  await db.insert(users).values({ id: userId, username: name, displayName: name });
  await db.insert(userProfiles).values({ userId, timezone });

  await saveNotificationPreferences(userId, {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    topics: {
      ...DEFAULT_NOTIFICATION_PREFERENCES.topics,
      workout_reminder: lifter.wantsReminder ?? true,
      cycle_ending: lifter.wantsEnding ?? false,
    },
    reminderLocalTime: lifter.reminder === undefined ? "10:00" : lifter.reminder,
  });

  if (lifter.subscribed ?? true) {
    endpointCount += 1;
    const input: PushSubscriptionInput = {
      endpoint: `https://fcm.googleapis.com/fcm/send/reminder-${String(endpointCount)}`,
      keys: { p256dh: "a-public-key", auth: "an-auth-secret" },
    };
    await upsertPushSubscription(userId, input);
  }

  const cycleId = uuidv7();
  const localToday = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(
    NOW,
  );
  await db.insert(trainingCycles).values({
    id: cycleId,
    userId,
    status: "active",
    startsOn: localToday,
    endsOn: lifter.endsOn ?? "2026-12-27",
    goal: "Fixture cycle",
    source: "manual",
  });
  await db.insert(workoutDays).values({
    id: uuidv7(),
    cycleId,
    dayOffset: 0,
    name: "Upper body",
    isRest: false,
    estimatedMinutes: 60,
  });

  return userId;
}

function reminderRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1:3000/api/internal/push/reminders", {
    method: "POST",
    headers,
  });
}

function authorized(extra: Record<string, string> = {}): Request {
  return reminderRequest({ authorization: `Bearer ${CRON_SECRET}`, ...extra });
}

/** Runs everything the route or the trigger handed to `after()`. */
async function drainDeferred(): Promise<void> {
  while (deferred.length > 0) {
    const task = deferred.shift();
    await task?.();
  }
}

async function claims(): Promise<{ userId: string; dedupeKey: string }[]> {
  return db
    .select({ userId: pushDeliveries.userId, dedupeKey: pushDeliveries.dedupeKey })
    .from(pushDeliveries);
}

async function claimsFor(userId: string): Promise<string[]> {
  return (await claims())
    .filter((claim) => claim.userId === userId)
    .map((claim) => claim.dedupeKey);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  deferred.length = 0;
  resetRateLimits();
  await resetWorkouts();
  await db.delete(users);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  delete process.env.CRON_SECRET;
  delete process.env.ENABLE_PUSH;
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_SUBJECT;
  await pool.end();
});

describe("who may call the scheduler route", () => {
  it("does not exist while no secret is configured", async () => {
    await seedLifter("due-no-secret");
    const configured = env.CRON_SECRET;
    env.CRON_SECRET = undefined;
    try {
      const response = await runReminders(authorized());
      expect(response.status).toBe(404);
    } finally {
      env.CRON_SECRET = configured;
    }

    await drainDeferred();
    expect(await claims()).toEqual([]);
  });

  it.each([
    ["an address", "198.51.100.7"],
    ["nothing", ""],
  ])(
    "does not exist for a request whose Cloudflare header holds %s, even with the right token",
    async (_label, value) => {
      await seedLifter("due-through-cloudflare");

      const response = await runReminders(authorized({ "cf-connecting-ip": value }));

      expect(response.status).toBe(404);
      await drainDeferred();
      expect(await claims()).toEqual([]);
    },
  );

  it("does not exist while push is switched off", async () => {
    await seedLifter("due-push-off");
    env.ENABLE_PUSH = false;
    try {
      const response = await runReminders(authorized());
      expect(response.status).toBe(404);
    } finally {
      env.ENABLE_PUSH = true;
    }

    await drainDeferred();
    expect(await claims()).toEqual([]);
  });

  it.each([
    ["a wrong token", { authorization: `Bearer ${CRON_SECRET}-but-not-quite` }],
    ["no token", {}],
    ["the token without the bearer scheme", { authorization: CRON_SECRET }],
  ])("refuses %s", async (_label, headers) => {
    await seedLifter("due-wrong-token");

    const response = await runReminders(reminderRequest(headers));

    expect(response.status).toBe(401);
    await drainDeferred();
    expect(await claims()).toEqual([]);
  });

  it("accepts the bodiless POST the host job sends, with no browser headers", async () => {
    const response = await runReminders(authorized({ "content-length": "0" }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ evaluated: 0, failed: 0 });
  });
});

describe("who is reminded", () => {
  it("claims one reminder for a user past their time with a planned, unstarted workout", async () => {
    const due = await seedLifter("due");

    const response = await runReminders(authorized());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ evaluated: 1, failed: 0 });

    await drainDeferred();
    expect(await claimsFor(due)).toEqual([`reminder:${due}:${TODAY}`]);
  });

  it("makes no second claim when the scheduler runs again the same day", async () => {
    const due = await seedLifter("due-twice");

    await runReminders(authorized());
    await drainDeferred();

    vi.setSystemTime(new Date("2026-12-14T16:15:00Z"));
    const second = await runReminders(authorized());
    expect(second.status).toBe(200);
    await drainDeferred();

    expect(await claimsFor(due)).toEqual([`reminder:${due}:${TODAY}`]);
  });

  it("makes no second claim when Today is opened after the scheduler reminded", async () => {
    const due = await seedLifter("due-then-opened");

    await runReminders(authorized());
    await drainDeferred();

    await notifyTodayTriggers(due, new Date("2026-12-14T18:00:00Z"));
    await drainDeferred();

    expect(await claimsFor(due)).toEqual([`reminder:${due}:${TODAY}`]);
  });

  it("evaluates only users who turned the reminder on and have a subscription", async () => {
    const optedOut = await seedLifter("opted-out", { wantsReminder: false });
    const unsubscribed = await seedLifter("unsubscribed", { subscribed: false });
    const noTime = await seedLifter("no-time", { reminder: null });
    const due = await seedLifter("due-among-others");

    const response = await runReminders(authorized());
    expect(await response.json()).toEqual({ evaluated: 1, failed: 0 });

    await drainDeferred();
    expect(await claimsFor(optedOut)).toEqual([]);
    expect(await claimsFor(unsubscribed)).toEqual([]);
    expect(await claimsFor(noTime)).toEqual([]);
    expect(await claimsFor(due)).toEqual([`reminder:${due}:${TODAY}`]);
  });

  it("leaves the cycle-ending warning to Today, even for a user who is due one", async () => {
    const ending = await seedLifter("cycle-ending-today", {
      wantsEnding: true,
      endsOn: TODAY,
    });

    await runReminders(authorized());
    await drainDeferred();
    expect(await claimsFor(ending)).toEqual([`reminder:${ending}:${TODAY}`]);

    // The same user on opening Today: the warning was due all along.
    await notifyTodayTriggers(ending, NOW);
    await drainDeferred();
    const afterToday = await claimsFor(ending);
    expect(afterToday).toHaveLength(2);
    expect(afterToday.some((key) => key.startsWith("cycle-ending:"))).toBe(true);
  });

  it("does not remind a user whose time has not come yet", async () => {
    const early = await seedLifter("before-time", { reminder: "10:30" });

    const response = await runReminders(authorized());
    expect(await response.json()).toEqual({ evaluated: 1, failed: 0 });

    await drainDeferred();
    expect(await claimsFor(early)).toEqual([]);
  });

  it("skips a reminder more than an hour late, and sends one exactly an hour late", async () => {
    const tooLate = await seedLifter("too-late", { reminder: "09:05" });
    const anHourLate = await seedLifter("an-hour-late", { reminder: "09:10" });

    await runReminders(authorized());
    await drainDeferred();

    expect(await claimsFor(tooLate)).toEqual([]);
    expect(await claimsFor(anHourLate)).toEqual([`reminder:${anHourLate}:${TODAY}`]);
  });

  it("still reminds on opening Today when the scheduler was too late to", async () => {
    const tooLate = await seedLifter("too-late-then-opened", { reminder: "09:05" });

    await runReminders(authorized());
    await drainDeferred();
    expect(await claimsFor(tooLate)).toEqual([]);

    await notifyTodayTriggers(tooLate, NOW);
    await drainDeferred();
    expect(await claimsFor(tooLate)).toEqual([`reminder:${tooLate}:${TODAY}`]);
  });

  it("judges each user by their own clock and dates the claim by their own day", async () => {
    // 01:10 on the 15th in Tokyo: ten minutes past a 01:00 reminder, on a day
    // that has not begun in Chicago.
    const tokyo = await seedLifter("tokyo", {
      timezone: "Asia/Tokyo",
      reminder: "01:00",
    });
    // 08:10 in Los Angeles: a 09:00 reminder is not due there, although it is
    // in Chicago, the deployment's default zone.
    const losAngeles = await seedLifter("los-angeles", {
      timezone: "America/Los_Angeles",
      reminder: "09:00",
    });

    await runReminders(authorized());
    await drainDeferred();

    expect(await claimsFor(tokyo)).toEqual([`reminder:${tokyo}:2026-12-15`]);
    expect(await claimsFor(losAngeles)).toEqual([]);
  });
});
