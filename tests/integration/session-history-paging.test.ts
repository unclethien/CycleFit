import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { users, workoutSessions } from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import {
  HISTORY_PAGE_SIZE,
  listSessionPage,
  type SessionSummary,
} from "@/server/repositories/session-history";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { resetWorkouts, seedPlan, type SeededPlan } from "../fixtures/workout-plan";

/**
 * The history list reaching every workout, a page at a time.
 *
 * The list used to stop at fifty with no way past it. These pin the keyset
 * paging that replaced it: every row is reachable exactly once, in order, even
 * when rows share an instant or differ by less than a millisecond (a JavaScript
 * date cannot tell those apart, which is why the cursor is built in SQL), and a
 * cursor the server did not issue is refused instead of reaching the driver.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };
let authenticated = true;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      authenticated
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const { GET: getHistory } = await import("@/app/api/stats/history/route");

let catalog: SeededCatalog;
let plan: SeededPlan;
let otherUserId: string;

beforeEach(async () => {
  authenticated = true;
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  signedInUser.id = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: signedInUser.id, username: "history-paging-1", displayName: "Lifter" },
    { id: otherUserId, username: "history-paging-2", displayName: "Other Lifter" },
  ]);

  plan = await seedPlan({ userId: signedInUser.id, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/**
 * Inserts one finished workout at an exact instant, written as text so a
 * microsecond survives, and returns its id.
 */
async function insertSession(startedAt: string, userId = signedInUser.id) {
  const id = uuidv7();
  await db.insert(workoutSessions).values({
    id,
    userId,
    cycleId: plan.cycleId,
    status: "completed",
    startedAt: sql`${startedAt}::timestamptz`,
    completedAt: sql`${startedAt}::timestamptz`,
    timezone: "UTC",
  });
  return id;
}

/** Follows `nextCursor` to the end, returning every page. */
async function readAllPages(limit: number, userId = signedInUser.id) {
  const pages: SessionSummary[][] = [];
  let cursor: string | undefined;

  for (let guard = 0; guard < 500; guard += 1) {
    const outcome = await listSessionPage(userId, { cursor, limit });
    if (!outcome.ok) throw new Error("a cursor the server issued was refused");
    pages.push(outcome.page.sessions);
    if (outcome.page.nextCursor === null) return pages;
    cursor = outcome.page.nextCursor;
  }
  throw new Error("paging never reached the last page");
}

describe("listSessionPage", () => {
  it("returns an empty last page for a user with no workouts", async () => {
    const outcome = await listSessionPage(signedInUser.id);

    expect(outcome).toEqual({ ok: true, page: { sessions: [], nextCursor: null } });
  });

  it("reaches every workout exactly once, newest first", async () => {
    const ids: string[] = [];
    for (let day = 1; day <= 7; day += 1) {
      ids.push(
        await insertSession(`2026-08-${String(day).padStart(2, "0")}T17:00:00Z`),
      );
    }

    const pages = await readAllPages(3);

    expect(pages.map((page) => page.length)).toEqual([3, 3, 1]);
    expect(pages.flat().map((session) => session.id)).toEqual([...ids].reverse());
  });

  it("ends with no cursor when the last page is exactly full", async () => {
    await insertSession("2026-08-01T17:00:00Z");
    await insertSession("2026-08-02T17:00:00Z");

    const outcome = await listSessionPage(signedInUser.id, { limit: 2 });

    expect(outcome.ok && outcome.page.sessions).toHaveLength(2);
    expect(outcome.ok && outcome.page.nextCursor).toBeNull();
  });

  it("reaches all of a history longer than one default page", async () => {
    const total = HISTORY_PAGE_SIZE * 2 + 17;
    await db.insert(workoutSessions).values(
      Array.from({ length: total }, (_, index) => ({
        id: uuidv7(),
        userId: signedInUser.id,
        cycleId: plan.cycleId,
        status: "completed" as const,
        startedAt: new Date(Date.UTC(2025, 0, 1) + index * 3_600_000),
        completedAt: new Date(Date.UTC(2025, 0, 1) + index * 3_600_000),
        timezone: "UTC",
      })),
    );

    const pages = await readAllPages(HISTORY_PAGE_SIZE);
    const ids = pages.flat().map((session) => session.id);

    expect(pages.map((page) => page.length)).toEqual([
      HISTORY_PAGE_SIZE,
      HISTORY_PAGE_SIZE,
      17,
    ]);
    expect(new Set(ids).size).toBe(total);
  });

  it("does not skip or repeat rows that share an instant across a page boundary", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      ids.push(await insertSession("2026-08-10T17:00:00Z"));
    }

    const pages = await readAllPages(2);
    const seen = pages.flat().map((session) => session.id);

    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    // uuidv7 ids are time-ordered and the tiebreak is descending.
    expect(seen).toEqual([...ids].sort().reverse());
  });

  it("tells apart rows that differ by less than a millisecond", async () => {
    const earlier = await insertSession("2026-08-10T17:00:00.000100Z");
    const middle = await insertSession("2026-08-10T17:00:00.000200Z");
    const later = await insertSession("2026-08-10T17:00:00.000300Z");

    const pages = await readAllPages(1);

    expect(pages.flat().map((session) => session.id)).toEqual([later, middle, earlier]);
  });

  it("continues from a cursor without the rows before it", async () => {
    const oldest = await insertSession("2026-08-01T17:00:00Z");
    const middle = await insertSession("2026-08-02T17:00:00Z");
    await insertSession("2026-08-03T17:00:00Z");

    const first = await listSessionPage(signedInUser.id, { limit: 1 });
    if (!first.ok || first.page.nextCursor === null) throw new Error("no second page");
    const second = await listSessionPage(signedInUser.id, {
      cursor: first.page.nextCursor,
      limit: 5,
    });

    expect(second.ok && second.page.sessions.map((session) => session.id)).toEqual([
      middle,
      oldest,
    ]);
  });

  it("never returns another user's workouts, even from their cursor", async () => {
    await insertSession("2026-08-01T17:00:00Z");
    const theirs = await insertSession("2026-08-05T17:00:00Z", otherUserId);
    await insertSession("2026-08-09T17:00:00Z", otherUserId);

    const theirFirst = await listSessionPage(otherUserId, { limit: 1 });
    if (!theirFirst.ok || theirFirst.page.nextCursor === null) {
      throw new Error("no second page");
    }
    const mine = await listSessionPage(signedInUser.id, {
      cursor: theirFirst.page.nextCursor,
    });

    expect(mine.ok && mine.page.sessions.map((session) => session.id)).not.toContain(
      theirs,
    );
    expect(mine.ok && mine.page.sessions).toHaveLength(1);
  });

  const valid = (body: unknown) =>
    Buffer.from(JSON.stringify(body)).toString("base64url");
  const refused: Array<[string, string]> = [
    ["not base64url", "not a cursor!"],
    ["not JSON", Buffer.from("hello").toString("base64url")],
    ["an empty body", valid({})],
    ["a non-uuid id", valid({ t: "2026-08-10T17:00:00.000000Z", i: "nope" })],
    [
      "a calendar impossibility",
      valid({
        t: "2026-02-30T17:00:00.000000Z",
        i: "019a0000-0000-7000-8000-000000000000",
      }),
    ],
    [
      "hour twenty-four",
      valid({
        t: "2026-08-10T24:00:00.000000Z",
        i: "019a0000-0000-7000-8000-000000000000",
      }),
    ],
    [
      "an extra key",
      valid({
        t: "2026-08-10T17:00:00.000000Z",
        i: "019a0000-0000-7000-8000-000000000000",
        x: 1,
      }),
    ],
    ["far too long", "a".repeat(400)],
  ];

  it.each(refused)("refuses a cursor that is %s", async (_label, cursor) => {
    expect(await listSessionPage(signedInUser.id, { cursor })).toEqual({
      ok: false,
      reason: "invalid_cursor",
    });
  });
});

describe("GET /api/stats/history", () => {
  const request = (query = ""): Request =>
    new Request(`http://localhost/api/stats/history${query}`);

  it("refuses an unauthenticated read", async () => {
    authenticated = false;

    expect((await getHistory(request())).status).toBe(401);
  });

  it("sends the first page and its cursor, then the rest by that cursor", async () => {
    const total = HISTORY_PAGE_SIZE + 3;
    await db.insert(workoutSessions).values(
      Array.from({ length: total }, (_, index) => ({
        id: uuidv7(),
        userId: signedInUser.id,
        cycleId: plan.cycleId,
        status: "completed" as const,
        startedAt: new Date(Date.UTC(2025, 0, 1) + index * 3_600_000),
        completedAt: new Date(Date.UTC(2025, 0, 1) + index * 3_600_000),
        timezone: "UTC",
      })),
    );

    const first = await getHistory(request());
    const firstBody = (await first.json()) as {
      sessions: unknown[];
      nextCursor: string | null;
    };
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(firstBody.sessions).toHaveLength(HISTORY_PAGE_SIZE);
    expect(firstBody.nextCursor).not.toBeNull();

    const second = await getHistory(
      request(`?cursor=${encodeURIComponent(firstBody.nextCursor ?? "")}`),
    );
    const secondBody = (await second.json()) as {
      sessions: Array<{ startedAt: string }>;
      nextCursor: string | null;
    };
    expect(secondBody.sessions).toHaveLength(3);
    expect(secondBody.nextCursor).toBeNull();
    // Instants cross the wire as text the client turns back into dates.
    expect(new Date(secondBody.sessions[0]?.startedAt ?? "").getTime()).not.toBeNaN();
  });

  it("answers 400 for a cursor it did not issue", async () => {
    const response = await getHistory(request("?cursor=garbage"));

    expect(response.status).toBe(400);
  });

  it("answers 400 for a repeated cursor and for a parameter it does not take", async () => {
    expect((await getHistory(request("?cursor=a&cursor=b"))).status).toBe(400);
    // A client-chosen limit would be a way to ask for the whole history at once.
    expect((await getHistory(request("?limit=100000"))).status).toBe(400);
  });
});
