import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";

import { MUSCLE_REGIONS, loadByRegion } from "@/domain/muscles/body-regions";
import { db, pool } from "@/server/db/client";
import {
  exerciseLogs,
  muscles,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import { buildExerciseSeries } from "@/lib/stats/e1rm-series";
import {
  readExerciseSets,
  readHeatmap,
  readLoggedExercises,
  readMuscleLoad,
} from "@/server/stats/repository";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { resetWorkouts, seedPlan, type SeededPlan } from "../fixtures/workout-plan";

/**
 * The aggregates behind `/stats`, against real SQL.
 *
 * Rows are inserted directly rather than driven through the operation appliers.
 * The appliers have their own suite; what needs proving here is the arithmetic
 * on top of the rows, and that needs sets the appliers would not let a test
 * arrange — a warm-up beside a working set, an untouched set beside a completed
 * one, two sessions on the same local day, and a session recorded in a zone
 * that puts its instant on the previous date.
 *
 * Two things are load-bearing throughout. Every aggregate counts what was
 * PERFORMED: `start_session` materializes a row for every set the plan asked
 * for, so a count of all rows would shade the map by intentions. And every one
 * of them scopes by `workout_sessions.user_id` — the log tables carry no user
 * of their own, so a missing predicate reads as a perfectly plausible chart of
 * somebody else's training.
 */

let catalog: SeededCatalog;
let plan: SeededPlan;
let userId: string;
let otherUserId: string;

/** Far enough back that no window in these cases can exclude it by accident. */
const BASE = new Date("2026-03-10T15:00:00.000Z");

const daysAgo = (days: number): Date =>
  new Date(BASE.getTime() - days * 24 * 60 * 60 * 1000);

/**
 * The same day as `daysAgo`, as the `YYYY-MM-DD` the heatmap window takes.
 *
 * The reader's window is a local calendar date, not an instant, so a test that
 * hands it a `Date` would be testing a boundary the caller never asks for.
 * Fixtures are recorded in UTC unless a case says otherwise, so the UTC date of
 * the instant is the local date of the session.
 */
const dayAgo = (days: number): string => daysAgo(days).toISOString().slice(0, 10);

type SetSpec = {
  setNumber?: number;
  completed?: boolean;
  isWarmup?: boolean;
  loadKg?: string | null;
  reps?: number | null;
  durationSeconds?: number | null;
};

/** One session with one exercise's sets in it, written straight to the tables. */
async function logSession(input: {
  userId: string;
  exerciseId: string;
  startedAt: Date;
  timezone?: string;
  sets: SetSpec[];
}): Promise<string> {
  const sessionId = uuidv7();
  const logId = uuidv7();

  await db.insert(workoutSessions).values({
    id: sessionId,
    userId: input.userId,
    cycleId: plan.cycleId,
    status: "completed",
    startedAt: input.startedAt,
    completedAt: input.startedAt,
    timezone: input.timezone ?? "UTC",
  });

  await db.insert(exerciseLogs).values({
    id: logId,
    sessionId,
    exerciseId: input.exerciseId,
    position: 1,
    exerciseNameSnapshot: "Fixture Exercise",
    exerciseSlugSnapshot: "fixture-exercise",
    exerciseModalitySnapshot: "strength",
    exerciseLateralitySnapshot: "bilateral",
  });

  await db.insert(setLogs).values(
    input.sets.map((spec, index) => ({
      id: uuidv7(),
      exerciseLogId: logId,
      setNumber: spec.setNumber ?? index + 1,
      completed: spec.completed ?? true,
      isWarmup: spec.isWarmup ?? false,
      loadKg: spec.loadKg ?? null,
      reps: spec.reps ?? null,
      durationSeconds: spec.durationSeconds ?? null,
      completedAt: input.startedAt,
    })),
  );

  return sessionId;
}

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: userId, displayName: "Lifter" },
    { id: otherUserId, displayName: "Other Lifter" },
  ]);

  plan = await seedPlan({ userId, catalog });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

describe("readHeatmap", () => {
  it("counts completed working sets and their volume per day", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(3),
      sets: [
        { loadKg: "60.00", reps: 5 },
        { loadKg: "60.00", reps: 5 },
        { isWarmup: true, loadKg: "20.00", reps: 10 },
        { completed: false, loadKg: "60.00", reps: 5 },
      ],
    });

    const days = await readHeatmap(userId, dayAgo(30));

    expect(days).toHaveLength(1);
    expect(days[0]?.sets).toBe(2);
    expect(days[0]?.sessions).toBe(1);
    expect(days[0]?.volumeKg).toBe(600);
  });

  it("adds up two sessions that fall on the same day", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(2),
      sets: [{ reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId,
      startedAt: new Date(daysAgo(2).getTime() + 60 * 60 * 1000),
      sets: [{ reps: 5 }],
    });

    const days = await readHeatmap(userId, dayAgo(30));

    expect(days).toHaveLength(1);
    expect(days[0]?.sessions).toBe(2);
    expect(days[0]?.sets).toBe(2);
  });

  it("files a session under the local day it was recorded in", async () => {
    // 02:00 UTC is the previous evening in Chicago. The zone is a snapshot on
    // the session for exactly this reason: a Monday-night workout does not
    // become a Tuesday one because the reader later moved.
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: new Date("2026-03-10T02:00:00.000Z"),
      timezone: "America/Chicago",
      sets: [{ reps: 5 }],
    });

    const days = await readHeatmap(userId, "2026-02-01");

    expect(days[0]?.date).toBe("2026-03-09");
  });

  it("leaves out days before the window and sessions of other users", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(90),
      sets: [{ reps: 5 }],
    });
    await logSession({
      userId: otherUserId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ reps: 5 }],
    });

    expect(await readHeatmap(userId, dayAgo(30))).toEqual([]);
  });

  it("takes whole local days at the edge, not the instant the window opens", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    // Early on the first day of the window: before the time of day the window
    // was derived from, and squarely inside the date the grid opens on. The
    // grid draws a square for this date, so the tiles above it have to count
    // these sets — a window measured as an instant would drop them.
    await logSession({
      userId,
      exerciseId,
      startedAt: new Date(`${dayAgo(30)}T01:00:00.000Z`),
      sets: [{ reps: 5 }],
    });
    // Late on the day before, which has no square: inside the instant
    // prefilter, outside the window, and so absent.
    await logSession({
      userId,
      exerciseId,
      startedAt: new Date(`${dayAgo(31)}T23:00:00.000Z`),
      sets: [{ reps: 5 }],
    });

    const days = await readHeatmap(userId, dayAgo(30));

    expect(days.map((day) => day.date)).toEqual([dayAgo(30)]);
  });
});

describe("readMuscleLoad", () => {
  it("reports each exercise's completed working sets against what it trains", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ reps: 5 }, { reps: 5 }, { isWarmup: true, reps: 10 }],
    });

    const rows = await readMuscleLoad(userId, daysAgo(14));

    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.sets))).toEqual(new Set([2]));
    // The fixture files every exercise under a broad group and one specific
    // muscle beneath it, which is the shape the folding has to survive.
    expect(new Set(rows.map((row) => row.role))).toEqual(
      new Set(["target", "primary"]),
    );
  });

  it("folds an exercise's own claims onto one region rather than double counting", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [{ reps: 5 }, { reps: 5 }, { reps: 5 }],
    });

    const load = loadByRegion(await readMuscleLoad(userId, daysAgo(14)));
    const total = Object.values(load).reduce((sum, value) => sum + value, 0);

    // Three sets of one exercise, whose broad group and specific muscle land on
    // the same region: three effective sets, not six.
    expect(total).toBe(3);
  });

  it("sees nothing outside the window or belonging to another user", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(40),
      sets: [{ reps: 5 }],
    });
    await logSession({
      userId: otherUserId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ reps: 5 }],
    });

    expect(await readMuscleLoad(userId, daysAgo(14))).toEqual([]);
  });
});

describe("the region table against the muscle vocabulary", () => {
  it("places every muscle in the database", async () => {
    // The quiet failure this guards: an unmapped muscle does not throw, it just
    // never takes a colour, and the map reads as untrained rather than unknown.
    const rows = await db.select({ slug: muscles.slug }).from(muscles);

    expect(rows.length).toBeGreaterThan(0);
    const unplaced = rows
      .map((row) => row.slug)
      .filter((slug) => !(slug in MUSCLE_REGIONS));

    expect(unplaced).toEqual([]);
  });
});

describe("readLoggedExercises", () => {
  it("lists what was actually trained, most recent first", async () => {
    const first = catalog.idByIndex[0] as string;
    const second = catalog.idByIndex[1] as string;
    await logSession({
      userId,
      exerciseId: first,
      startedAt: daysAgo(9),
      sets: [{ reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId: first,
      startedAt: daysAgo(2),
      sets: [{ reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId: second,
      startedAt: daysAgo(5),
      sets: [{ reps: 5 }],
    });

    const listed = await readLoggedExercises(userId);

    expect(listed.map((row) => row.id)).toEqual([first, second]);
    expect(listed[0]?.sessions).toBe(2);
  });

  it("leaves out an exercise that was only warmed up or never finished", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [
        { isWarmup: true, reps: 10 },
        { completed: false, reps: 5 },
      ],
    });

    expect(await readLoggedExercises(userId)).toEqual([]);
  });

  it("does not list another user's training", async () => {
    await logSession({
      userId: otherUserId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [{ reps: 5 }],
    });

    expect(await readLoggedExercises(userId)).toEqual([]);
  });
});

describe("readExerciseSets", () => {
  it("returns this user's completed sets oldest first, ready for the estimator", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(7),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "70.00", reps: 3 }],
    });

    const series = buildExerciseSeries(
      await readExerciseSets(userId, exerciseId),
      exerciseId,
    );

    expect(series.metric).toBe("e1rm");
    expect(series.points).toHaveLength(2);
    expect(series.points[0]?.value).toBeCloseTo(70, 1);
    expect(series.points[1]?.value).toBeCloseTo(77, 1);
    expect(series.best?.weightKg).toBe(70);
  });

  it("reads nothing for an exercise trained by somebody else", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId: otherUserId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });

    expect(await readExerciseSets(userId, exerciseId)).toEqual([]);
  });
});
