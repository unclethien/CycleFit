import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { planDrafts, trainingCycles, users } from "@/server/db/schema";
import {
  cycleBelongsTo,
  findCycleWindow,
  findOlderCyclesCursor,
  listCycles,
  listOlderCycles,
  RECENT_CYCLE_COUNT,
} from "@/server/repositories/cycle-editor";
import { readDraftDigest } from "@/server/repositories/plan-drafts";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * The plan list's bound, and the digest it carries instead of whole drafts.
 *
 * A list that returns every cycle ever, each with its stored plan, grows with
 * the account for a screen read from the top. These pin what the bound keeps (a
 * plan in flight however old, and the recent window) and that the digest read in
 * SQL is the one the full payload would have given.
 */

const signedInUser = { id: "", displayName: "Lifter", isAdmin: false };

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));

const { GET: olderRoute } = await import("@/app/api/cycles/older/route");

let userId: string;
let otherUserId: string;

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);
  userId = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: userId, username: "cycle-list-1", displayName: "Lifter" },
    { id: otherUserId, username: "cycle-list-2", displayName: "Other Lifter" },
  ]);
  signedInUser.id = userId;
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await pool.end();
});

/** A fortnight starting `index * 14` days after a fixed date. */
function fortnight(index: number): { startsOn: string; endsOn: string } {
  const start = new Date(Date.UTC(2020, 0, 1) + index * 14 * 86_400_000);
  const end = new Date(start.getTime() + 13 * 86_400_000);
  return {
    startsOn: start.toISOString().slice(0, 10),
    endsOn: end.toISOString().slice(0, 10),
  };
}

async function insertCycle(
  index: number,
  status: "draft" | "active" | "completed" | "archived",
  owner = userId,
  planDraftId?: string,
): Promise<string> {
  const id = uuidv7();
  await db.insert(trainingCycles).values({
    id,
    userId: owner,
    status,
    ...fortnight(index),
    ...(planDraftId === undefined ? {} : { planDraftId }),
  });
  return id;
}

describe("listCycles", () => {
  it("returns every cycle of an account that is under the bound", async () => {
    const first = await insertCycle(0, "completed");
    const second = await insertCycle(1, "active");

    const listed = await listCycles(userId);

    expect(listed.map((cycle) => cycle.id)).toEqual([first, second]);
  });

  it("keeps the recent window and every plan in flight, oldest first", async () => {
    // The oldest cycle of all is still being worked on, and an old draft is
    // still waiting: both are listed although the window has long passed them.
    const oldActive = await insertCycle(0, "active");
    const oldDraft = await insertCycle(1, "draft");
    const finished: string[] = [];
    for (let index = 2; index < 2 + RECENT_CYCLE_COUNT + 10; index += 1) {
      finished.push(await insertCycle(index, "completed"));
    }

    const listed = (await listCycles(userId)).map((cycle) => cycle.id);

    expect(listed).toHaveLength(RECENT_CYCLE_COUNT + 2);
    expect(listed.slice(0, 2)).toEqual([oldActive, oldDraft]);
    // The window is the newest of the finished ones; the ten oldest are out.
    expect(listed.slice(2)).toEqual(finished.slice(10));
  });

  it("never lists another user's cycles", async () => {
    await insertCycle(0, "completed", otherUserId);
    const mine = await insertCycle(1, "completed");

    expect((await listCycles(userId)).map((cycle) => cycle.id)).toEqual([mine]);
  });

  it("carries the draft digest and nothing of the plan behind it", async () => {
    const payload = {
      schemaVersion: 1,
      summary: "Two heavy days and a light one.",
      warnings: ["Squat held back for pain."],
      fallbackReason: "model_unavailable",
      startWithUnmet: true,
      startWithRequested: "Lower A",
      startWithActual: "Upper A",
      // The bulk of a stored draft, which the list must not ship.
      days: Array.from({ length: 200 }, (_, day) => ({ day, filler: "x".repeat(200) })),
    };
    const draftId = uuidv7();
    await db.insert(planDrafts).values({ id: draftId, userId, payload });
    await insertCycle(0, "active", userId, draftId);

    const [cycle] = await listCycles(userId);

    expect(cycle?.draft).toEqual(readDraftDigest(payload));
    expect(cycle?.draft).toEqual({
      summary: "Two heavy days and a light one.",
      warnings: ["Squat held back for pain."],
      fallbackReason: "model_unavailable",
      startWithUnmet: { requested: "Lower A", actual: "Upper A" },
    });
    expect(JSON.stringify(cycle)).not.toContain("filler");
  });

  it("reads a draft with only the required keys, and a payload with none as no digest", async () => {
    const minimal = uuidv7();
    const unreadable = uuidv7();
    await db.insert(planDrafts).values([
      { id: minimal, userId, payload: { summary: "Plain.", warnings: [] } },
      { id: unreadable, userId, payload: { days: [] } },
    ]);
    await insertCycle(0, "completed", userId, minimal);
    await insertCycle(1, "completed", userId, unreadable);

    const [first, second] = await listCycles(userId);

    expect(first?.draft).toEqual({ summary: "Plain.", warnings: [] });
    expect(second?.draft).toBeNull();
  });
});

describe("cycleBelongsTo", () => {
  it("answers for a cycle the window has passed, and refuses another user's", async () => {
    const old = await insertCycle(0, "completed");
    for (let index = 1; index <= RECENT_CYCLE_COUNT + 1; index += 1) {
      await insertCycle(index, "completed");
    }
    const theirs = await insertCycle(0, "completed", otherUserId);

    expect((await listCycles(userId)).map((cycle) => cycle.id)).not.toContain(old);
    expect(await cycleBelongsTo(userId, old)).toBe(true);
    expect(await cycleBelongsTo(userId, theirs)).toBe(false);
    expect(await cycleBelongsTo(userId, uuidv7())).toBe(false);
  });
});

describe("findCycleWindow", () => {
  it("gives a cycle's dates to its owner, and nothing to anyone else", async () => {
    const mine = await insertCycle(3, "active");
    const theirs = await insertCycle(3, "active", otherUserId);

    expect(await findCycleWindow(userId, mine)).toEqual(fortnight(3));
    expect(await findCycleWindow(userId, theirs)).toBeNull();
    expect(await findCycleWindow(userId, uuidv7())).toBeNull();
  });
});

/** Cycles 0..count-1 finished, one per fortnight, oldest first. */
async function finishedRun(count: number, owner = userId): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(await insertCycle(index, "completed", owner));
  }
  return ids;
}

describe("older plans", () => {
  it("has nothing older while the list holds every cycle", async () => {
    await finishedRun(RECENT_CYCLE_COUNT);

    expect(await findOlderCyclesCursor(userId)).toBeNull();
  });

  it("has nothing older when the only older cycles are plans in flight", async () => {
    await insertCycle(0, "active");
    await insertCycle(1, "draft");
    for (let index = 2; index < 2 + RECENT_CYCLE_COUNT; index += 1) {
      await insertCycle(index, "completed");
    }

    // Both are in the list already, however old.
    expect(await findOlderCyclesCursor(userId)).toBeNull();
  });

  it("pages every finished cycle the list leaves out, newest first, exactly once", async () => {
    const all = await finishedRun(RECENT_CYCLE_COUNT + 30);
    const shown = (await listCycles(userId)).map((cycle) => cycle.id);
    expect(shown).toEqual(all.slice(30));

    let cursor = await findOlderCyclesCursor(userId);
    expect(cursor).not.toBeNull();

    const pages: string[][] = [];
    while (cursor !== null) {
      const outcome = await listOlderCycles(userId, cursor);
      if (!outcome.ok) throw new Error("a cursor the server issued was refused");
      pages.push(outcome.cycles.map((cycle) => cycle.id));
      cursor = outcome.nextCursor;
    }

    expect(pages.map((page) => page.length)).toEqual([RECENT_CYCLE_COUNT, 4]);
    // Newest first, and together with the list they are every cycle once.
    expect(pages.flat()).toEqual(all.slice(0, 30).reverse());
    expect([...pages.flat(), ...shown].sort()).toEqual([...all].sort());
  });

  it("leaves out plans in flight and other users' cycles", async () => {
    await insertCycle(0, "draft");
    await finishedRun(RECENT_CYCLE_COUNT + 2);
    await insertCycle(100, "completed", otherUserId);

    const cursor = await findOlderCyclesCursor(userId);
    if (cursor === null) throw new Error("expected older cycles");
    const outcome = await listOlderCycles(userId, cursor);

    expect(outcome.ok && outcome.cycles.map((cycle) => cycle.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(outcome.ok && outcome.nextCursor).toBeNull();
    // Another user cannot walk this user's list with this user's cursor.
    const theirs = await listOlderCycles(otherUserId, cursor);
    expect(theirs.ok && theirs.cycles).toEqual([]);
  });

  it("refuses a cursor the server did not issue", async () => {
    const issued = Buffer.from(
      JSON.stringify({ d: "2020-01-01", i: uuidv7() }),
    ).toString("base64url");
    const forged = (body: unknown) =>
      Buffer.from(JSON.stringify(body)).toString("base64url");

    for (const cursor of [
      "",
      "not a cursor!",
      "AAAA",
      forged({ d: "2020-02-30", i: uuidv7() }),
      forged({ d: "2020-01-01", i: "nope" }),
      forged({ d: "2020-01-01", i: uuidv7(), extra: 1 }),
      `${issued}=`,
    ]) {
      expect(await listOlderCycles(userId, cursor)).toEqual({
        ok: false,
        reason: "invalid_cursor",
      });
    }
    expect((await listOlderCycles(userId, issued)).ok).toBe(true);
  });

  it("is served by GET /api/cycles/older, and refuses what it does not serve", async () => {
    await finishedRun(RECENT_CYCLE_COUNT + 3);
    const cursor = await findOlderCyclesCursor(userId);
    if (cursor === null) throw new Error("expected older cycles");
    const url = (query: string) =>
      new Request(`http://localhost/api/cycles/older${query}`);

    const ok = await olderRoute(url(`?cursor=${encodeURIComponent(cursor)}`));
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { cycles: unknown[]; nextCursor: string | null };
    expect(body.cycles).toHaveLength(3);
    expect(body.nextCursor).toBeNull();

    for (const query of [
      "",
      `?cursor=${cursor}&cursor=${cursor}`,
      `?cursor=${cursor}&limit=500`,
      "?cursor=garbage",
    ]) {
      const refused = await olderRoute(url(query));
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
        "bad_request",
      );
    }
  });
});
