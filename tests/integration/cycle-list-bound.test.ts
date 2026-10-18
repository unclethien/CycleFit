import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { planDrafts, trainingCycles, users } from "@/server/db/schema";
import {
  cycleBelongsTo,
  listCycles,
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
