import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { bodyweightEntries, dailyCheckins, sessions, users } from "@/server/db/schema";

/**
 * Reading one day's check-in back, at the HTTP boundary, against real Postgres.
 *
 * The auth guard is NOT mocked: the claims worth proving are that the read is
 * scoped to the session's own rows and that a request built for somebody else
 * is refused, and mocking `requireApiUser` would replace exactly those checks.
 * A fake cookie and header store stands in for the request context instead, so
 * `createSession`, `getSessionUser` and the expected-owner check all run for
 * real — the same arrangement as the account route's suite.
 */

const cookieJar = new Map<string, string>();
const requestHeaders = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    }),
  headers: () => Promise.resolve(new Headers([...requestHeaders])),
}));

const { GET } = await import("@/app/api/checkins/[date]/route");
const { createSession } = await import("@/server/auth/session");
const { EXPECTED_OWNER_HEADER, ACCOUNT_MISMATCH_REASON } =
  await import("@/lib/auth/expected-owner");

const DAY = "2026-09-23";

let ownerId = "";
let strangerId = "";

function read(date: string): Promise<Response> {
  return GET(new Request(`http://localhost/api/checkins/${date}`), {
    params: Promise.resolve({ date }),
  });
}

async function createUser(username: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ username, displayName: username, isAdmin: false })
    .returning({ id: users.id });
  if (!row) throw new Error("failed to create a test user");
  return row.id;
}

async function checkin(
  userId: string,
  date: string,
  answers: {
    energy?: number | null;
    soreness?: number | null;
    sleepQuality?: number | null;
    notes?: string | null;
  },
): Promise<void> {
  await db.insert(dailyCheckins).values({ id: uuidv7(), userId, date, ...answers });
}

async function weighIn(userId: string, measuredOn: string, weightKg: string) {
  await db.insert(bodyweightEntries).values({ userId, measuredOn, weightKg });
}

beforeEach(async () => {
  await db.delete(dailyCheckins);
  await db.delete(bodyweightEntries);
  await db.delete(sessions);
  await db.delete(users);
  cookieJar.clear();
  requestHeaders.clear();

  ownerId = await createUser("checkin-read-owner");
  strangerId = await createUser("checkin-read-stranger");

  // The session belongs to the owner. The stranger only has rows.
  await createSession(ownerId);
});

afterAll(async () => {
  await db.delete(dailyCheckins);
  await db.delete(bodyweightEntries);
  await db.delete(sessions);
  await db.delete(users);
  await pool.end();
});

describe("GET /api/checkins/[date]", () => {
  it("answers with the owner's own check-in and weigh-in for that date", async () => {
    await checkin(ownerId, DAY, {
      energy: 4,
      soreness: null,
      sleepQuality: 2,
      notes: "Slept badly",
    });
    await weighIn(ownerId, DAY, "81.50");

    const response = await read(DAY);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      date: DAY,
      // An answered-as-empty question reads back as null, the same null a
      // question that was never asked has — the row is what says "answered".
      checkin: { energy: 4, soreness: null, sleepQuality: 2, notes: "Slept badly" },
      // A number, not the column's numeric string, so the client never parses.
      bodyweightKg: 81.5,
    });
  });

  it("reads only the requested date, never a neighbouring day", async () => {
    await checkin(ownerId, "2026-09-22", { energy: 1, notes: "Yesterday" });
    await weighIn(ownerId, "2026-09-22", "90.00");
    await checkin(ownerId, "2026-09-24", { energy: 5, notes: "Tomorrow" });
    await weighIn(ownerId, "2026-09-24", "70.00");

    const empty = await read(DAY);
    expect(await empty.json()).toEqual({
      date: DAY,
      checkin: null,
      bodyweightKg: null,
    });

    await checkin(ownerId, DAY, { soreness: 3 });
    const own = await read(DAY);
    expect(await own.json()).toEqual({
      date: DAY,
      checkin: { energy: null, soreness: 3, sleepQuality: null, notes: null },
      bodyweightKg: null,
    });
  });

  it("answers a weigh-in with no check-in beside it, and the reverse", async () => {
    await weighIn(ownerId, DAY, "80.00");
    await checkin(ownerId, "2026-09-24", { energy: 3 });

    expect(await (await read(DAY)).json()).toEqual({
      date: DAY,
      checkin: null,
      bodyweightKg: 80,
    });
    expect(await (await read("2026-09-24")).json()).toEqual({
      date: "2026-09-24",
      checkin: { energy: 3, soreness: null, sleepQuality: null, notes: null },
      bodyweightKg: null,
    });
  });

  it("answers another owner's day as the empty day, indistinguishable from none", async () => {
    await checkin(strangerId, DAY, { energy: 2, notes: "Private" });
    await weighIn(strangerId, DAY, "60.00");

    const foreign = await read(DAY);
    const foreignBody = await foreign.text();

    // Nothing to compare against but a day that genuinely has nothing: the
    // stranger's rows must not change a single byte of the answer.
    await db.delete(dailyCheckins);
    await db.delete(bodyweightEntries);
    const none = await read(DAY);

    expect(foreign.status).toBe(200);
    expect(JSON.parse(foreignBody)).toEqual({
      date: DAY,
      checkin: null,
      bodyweightKg: null,
    });
    expect(foreignBody).toBe(await none.text());
  });

  it("refuses anything but a real calendar date before reading", async () => {
    await checkin(ownerId, DAY, { energy: 4 });

    for (const date of [
      "2026-02-29",
      "2026-02-30",
      "2026-13-01",
      "2026-04-31",
      "2026-9-23",
      "20260923",
      "2026-09-23T00:00:00Z",
      " 2026-09-23",
      "+2026-09-23",
      // Well-formed but outside what Postgres's `date` accepts: a year zero
      // must be the caller's 400, not the database's 500.
      "0000-01-01",
      "today",
      "",
    ]) {
      const response = await read(date);
      expect(response.status, date).toBe(400);
      const body = (await response.json()) as { error: { code: string } };
      expect(body.error.code, date).toBe("bad_request");
      expect(response.headers.get("cache-control"), date).toBe("private, no-store");
    }

    // A real leap day is a date.
    expect((await read("2024-02-29")).status).toBe(200);
  });

  it("refuses an anonymous caller with the 401 the client reads as sign-in", async () => {
    await checkin(ownerId, DAY, { energy: 4 });
    cookieJar.clear();

    const response = await read(DAY);

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(JSON.stringify(await response.json())).not.toContain("energy");
  });

  it("refuses a read built for a different account than the session's", async () => {
    await checkin(ownerId, DAY, { energy: 4, notes: "Mine" });
    requestHeaders.set(EXPECTED_OWNER_HEADER, strangerId);

    const response = await read(DAY);
    const body = (await response.json()) as {
      error: { code: string; details?: { reason?: string } };
    };

    expect(response.status).toBe(403);
    expect(body.error.details?.reason).toBe(ACCOUNT_MISMATCH_REASON);
    expect(JSON.stringify(body)).not.toContain("Mine");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("answers when the expected owner is the session's own user", async () => {
    await checkin(ownerId, DAY, { energy: 4 });
    requestHeaders.set(EXPECTED_OWNER_HEADER, ownerId);

    const response = await read(DAY);

    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as { checkin: { energy: number } }).checkin.energy,
    ).toBe(4);
  });

  it("tells every cache between here and the phone not to keep the answer", async () => {
    const response = await read(DAY);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
