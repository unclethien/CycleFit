import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";

import { MUSCLE_REGIONS, loadByRegion } from "@/domain/muscles/body-regions";
import { volumeOfSets } from "@/domain/stats/volume";
import { db, pool } from "@/server/db/client";
import {
  exerciseLogs,
  exercises,
  muscles,
  setLogs,
  users,
  workoutSessions,
} from "@/server/db/schema";
import { buildExerciseSeries } from "@/lib/stats/e1rm-series";
import { refreshSessionRecords } from "@/server/services/records";
import {
  countRecordsSince,
  readBestPerLift,
  readExerciseRecordHistory,
  readExerciseSets,
  readHeatmap,
  MAX_LOGGED_EXERCISES,
  readLoggedExercises,
  readMuscleLoad,
  readRecordTimeline,
  readWeeklyVolume,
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
  /** One side of a one-sided set; its other side shares the set number. */
  side?: "both" | "left" | "right";
  completed?: boolean;
  isWarmup?: boolean;
  loadKg?: string | null;
  addedLoadKg?: string | null;
  assistedLoadKg?: string | null;
  bodyweightKg?: string | null;
  reps?: number | null;
  durationSeconds?: number | null;
};

/** One session with one exercise's sets in it, written straight to the tables. */
async function logSession(input: {
  userId: string;
  exerciseId: string;
  startedAt: Date;
  timezone?: string;
  /** Finished unless a case is about a workout still under way. */
  status?: "active" | "completed" | "abandoned";
  /** The type the log recorded; records are read by it. Strength unless a case says otherwise. */
  modality?: "strength" | "isometric";
  sets: SetSpec[];
}): Promise<string> {
  const sessionId = uuidv7();
  const logId = uuidv7();
  const status = input.status ?? "completed";

  await db.insert(workoutSessions).values({
    id: sessionId,
    userId: input.userId,
    cycleId: plan.cycleId,
    status,
    startedAt: input.startedAt,
    completedAt: status === "active" ? null : input.startedAt,
    timezone: input.timezone ?? "UTC",
  });

  await db.insert(exerciseLogs).values({
    id: logId,
    sessionId,
    exerciseId: input.exerciseId,
    position: 1,
    exerciseNameSnapshot: "Fixture Exercise",
    exerciseSlugSnapshot: "fixture-exercise",
    exerciseModalitySnapshot: input.modality ?? "strength",
    exerciseLateralitySnapshot: "bilateral",
  });

  await db.insert(setLogs).values(
    input.sets.map((spec, index) => ({
      id: uuidv7(),
      exerciseLogId: logId,
      setNumber: spec.setNumber ?? index + 1,
      side: spec.side ?? "both",
      completed: spec.completed ?? true,
      isWarmup: spec.isWarmup ?? false,
      loadKg: spec.loadKg ?? null,
      addedLoadKg: spec.addedLoadKg ?? null,
      assistedLoadKg: spec.assistedLoadKg ?? null,
      bodyweightKg: spec.bodyweightKg ?? null,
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
    { id: userId, username: "stats-repository-1", displayName: "Lifter" },
    { id: otherUserId, username: "stats-repository-2", displayName: "Other Lifter" },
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
  it("counts completed sets, warm-ups included, and working-set volume per day", async () => {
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
    expect(days[0]?.sets).toBe(3);
    expect(days[0]?.sessions).toBe(1);
    expect(days[0]?.volumeKg).toBe(600);
  });

  it("marks a day trained by warm-ups in a workout left unfinished, with no volume", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(3),
      status: "abandoned",
      sets: [{ isWarmup: true, loadKg: "20.00", reps: 10 }],
    });

    const days = await readHeatmap(userId, dayAgo(30));

    expect(days).toHaveLength(1);
    expect(days[0]?.sets).toBe(1);
    expect(days[0]?.sessions).toBe(1);
    expect(days[0]?.volumeKg).toBe(0);
  });

  it("counts external load only: bodyweight and assisted reps add nothing", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(2),
      sets: [
        // A barbell set.
        { loadKg: "100.00", reps: 5 },
        // A plain pull-up, with a bodyweight snapshot that must not be weighed.
        { bodyweightKg: "80.00", reps: 10 },
        // A weighted pull-up adds only its plate.
        { bodyweightKg: "80.00", addedLoadKg: "10.00", reps: 5 },
        // A band chin-up: assistance is neither load nor subtracted.
        { bodyweightKg: "80.00", assistedLoadKg: "45.36", reps: 10 },
      ],
    });

    const days = await readHeatmap(userId, dayAgo(30));

    expect(days).toHaveLength(1);
    expect(days[0]?.sets).toBe(4);
    expect(days[0]?.volumeKg).toBe(500 + 0 + 50 + 0);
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
  it("reports each exercise's completed sets, warm-ups included, against what it trains", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ reps: 5 }, { reps: 5 }, { isWarmup: true, reps: 10 }],
    });

    const rows = await readMuscleLoad(userId, daysAgo(14));

    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.sets))).toEqual(new Set([3]));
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

    const { exercises: listed, truncated } = await readLoggedExercises(userId);

    expect(listed.map((row) => row.id)).toEqual([first, second]);
    expect(listed[0]?.sessions).toBe(2);
    expect(truncated).toBe(false);
  });

  it("dates a lift by its last whole set, not by a lone side ticked later", async () => {
    const first = catalog.idByIndex[0] as string;
    const second = catalog.idByIndex[1] as string;
    await logSession({
      userId,
      exerciseId: first,
      startedAt: daysAgo(5),
      sets: [{ reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId: first,
      startedAt: daysAgo(1),
      sets: [
        { setNumber: 1, side: "left", reps: 5 },
        { setNumber: 1, side: "right", completed: false, reps: 5 },
      ],
    });
    await logSession({
      userId,
      exerciseId: second,
      startedAt: daysAgo(3),
      sets: [{ reps: 5 }],
    });

    const { exercises: listed } = await readLoggedExercises(userId);

    expect(listed.map((row) => row.id)).toEqual([second, first]);
    expect(listed[1]?.lastPerformedAt).toBe(daysAgo(5).toISOString());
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

    expect(await readLoggedExercises(userId)).toEqual({
      exercises: [],
      truncated: false,
    });
  });

  it("does not list another user's training", async () => {
    await logSession({
      userId: otherUserId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [{ reps: 5 }],
    });

    expect(await readLoggedExercises(userId)).toEqual({
      exercises: [],
      truncated: false,
    });
  });

  it("lists a lift however long ago it was trained, counting every session", async () => {
    const recent = catalog.idByIndex[0] as string;
    const old = catalog.idByIndex[1] as string;
    await logSession({
      userId,
      exerciseId: old,
      startedAt: daysAgo(5 * 365),
      sets: [{ reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId: recent,
      startedAt: daysAgo(4 * 365),
      sets: [{ reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId: recent,
      startedAt: daysAgo(10),
      sets: [{ reps: 5 }],
    });

    const { exercises: listed, truncated } = await readLoggedExercises(userId);

    expect(listed.map((row) => row.id)).toEqual([recent, old]);
    expect(listed[0]?.sessions).toBe(2);
    expect(truncated).toBe(false);
  });

  it("says when it left lifts out, and keeps the most recently trained", async () => {
    const lifts = Array.from({ length: MAX_LOGGED_EXERCISES + 1 }, (_, index) => ({
      id: uuidv7(),
      index,
    }));
    await db.insert(exercises).values(
      lifts.map(({ id, index }) => ({
        id,
        slug: `many-lifts-${String(index)}`,
        name: `Many Lifts ${String(index)}`,
        modality: "strength" as const,
        difficulty: "beginner" as const,
        createdBy: userId,
      })),
    );
    // Lift `index` was last trained `index` days ago, so the last one is oldest.
    for (const { id, index } of lifts) {
      await logSession({
        userId,
        exerciseId: id,
        startedAt: daysAgo(index),
        sets: [{ reps: 5 }],
      });
    }

    const { exercises: listed, truncated } = await readLoggedExercises(userId);

    expect(truncated).toBe(true);
    expect(listed).toHaveLength(MAX_LOGGED_EXERCISES);
    expect(listed[0]?.id).toBe(lifts[0]?.id);
    expect(listed.map((row) => row.id)).not.toContain(lifts.at(-1)?.id);
  }, 60_000);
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

/**
 * Records are written by the same service the finish path calls, inside a
 * transaction, rather than inserted as literals. The point of these readers is
 * that a screen shows what the write path decided; a test that hand-wrote the
 * record rows would prove the joins and nothing about the agreement.
 */
async function writeRecords(owner: string, sessionId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await refreshSessionRecords(tx, owner, sessionId);
  });
}

describe("readRecordTimeline", () => {
  it("names the exercise, the value and the set that got there", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    const sessionId = await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(3),
      sets: [
        { loadKg: "60.00", reps: 5 },
        // A heavier warm-up would be a record if warm-ups counted; they do not.
        { isWarmup: true, loadKg: "80.00", reps: 1 },
      ],
    });
    await writeRecords(userId, sessionId);

    const timeline = await readRecordTimeline(userId);
    const heaviest = timeline.find((row) => row.category === "highest_load");

    // A strength session offers three of the six categories: the load, the
    // estimate from it and the reps at that load.
    expect(new Set(timeline.map((row) => row.category))).toEqual(
      new Set(["highest_load", "highest_e1rm", "most_reps_at_load"]),
    );
    expect(heaviest?.value).toBe(60);
    expect(heaviest?.unit).toBe("kg");
    expect(heaviest?.exerciseId).toBe(exerciseId);
    expect(heaviest?.exerciseName).toBe(catalog.specByIndex[0]?.name);
    expect(heaviest?.setSummary).toEqual({
      loadKg: 60,
      reps: 5,
      durationSeconds: null,
      distanceM: null,
    });
  });

  it("reads the newest first and stops at the limit", async () => {
    const older = await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(9),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    // A second strength lift, not the fixture's isometric one: records are
    // kept per category, and a hold has no load to be heaviest at.
    const newer = await logSession({
      userId,
      exerciseId: catalog.idByIndex[6] as string,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "40.00", reps: 8 }],
    });
    await writeRecords(userId, older);
    await writeRecords(userId, newer);

    const timeline = await readRecordTimeline(userId);

    // Written oldest-first and read newest-first: the order is the reader's,
    // not the order the rows happened to be inserted in.
    expect(timeline[0]?.exerciseName).toBe(catalog.specByIndex[6]?.name);
    expect(await readRecordTimeline(userId, { limit: 1 })).toHaveLength(1);
  });

  it("does not read another lifter's records", async () => {
    const sessionId = await logSession({
      userId: otherUserId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await writeRecords(otherUserId, sessionId);

    expect(await readRecordTimeline(userId)).toEqual([]);
  });
});

describe("the record of a hold", () => {
  it("is the longest hold, whatever weight a shorter one carried, and no weight or 1RM", async () => {
    const exerciseId = catalog.idByIndex[2] as string;
    const sessionId = await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      modality: "isometric",
      sets: [
        { durationSeconds: 40, addedLoadKg: "10.00", reps: null },
        { durationSeconds: 50, reps: null },
      ],
    });
    await writeRecords(userId, sessionId);

    const records = await readRecordTimeline(userId);
    expect(
      records.map(({ category, value, setSummary }) => ({
        category,
        value,
        setSummary,
      })),
    ).toEqual([
      {
        category: "longest_duration",
        value: 50,
        setSummary: { loadKg: null, reps: null, durationSeconds: 50, distanceM: null },
      },
    ]);
    expect(await readExerciseRecordHistory(userId, exerciseId)).toEqual([]);
  });
});

describe("record counts and per-lift bests past the timeline's limit", () => {
  /**
   * One lift whose best estimate is old, and whose newer, lighter single set
   * lower-ranked records after it; then enough other lifts' records, newer
   * than the old estimate, to push it out of the timeline's newest fifty.
   */
  async function seedPastTheLimit(): Promise<{ liftId: string; total: number }> {
    const liftId = catalog.idByIndex[0] as string;
    const heavy = await logSession({
      userId,
      exerciseId: liftId,
      startedAt: daysAgo(100),
      sets: [{ loadKg: "100.00", reps: 5 }],
    });
    await writeRecords(userId, heavy);

    // Seventeen strength lifts, three records each: fifty-one rows newer than
    // the estimate and older than the single below.
    const others = Array.from({ length: 17 }, (_, index) => ({ id: uuidv7(), index }));
    await db.insert(exercises).values(
      others.map(({ id, index }) => ({
        id,
        slug: `record-cap-${String(index)}`,
        name: `Record Cap ${String(index)}`,
        modality: "strength" as const,
        difficulty: "beginner" as const,
        createdBy: userId,
      })),
    );
    for (const { id, index } of others) {
      const sessionId = await logSession({
        userId,
        exerciseId: id,
        startedAt: daysAgo(50 - index),
        sets: [{ loadKg: "60.00", reps: 5 }],
      });
      await writeRecords(userId, sessionId);
    }

    // A heavier single: a new heaviest set and most reps at a new load, but an
    // estimate below the old one, which therefore still stands.
    const single = await logSession({
      userId,
      exerciseId: liftId,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "110.00", reps: 1 }],
    });
    await writeRecords(userId, single);

    // The lift's three standing bests plus the others' fifty-one.
    return { liftId, total: 3 + others.length * 3 };
  }

  it("counts every record in the window, not only the newest fifty", async () => {
    const { total } = await seedPastTheLimit();

    expect(total).toBeGreaterThan(50);
    expect(await countRecordsSince(userId, dayAgo(365))).toBe(total);
    // The window still bounds it: the old estimate is the only record before
    // the last sixty days.
    expect(await countRecordsSince(userId, dayAgo(60))).toBe(total - 1);
    // The timeline itself stays capped.
    expect(await readRecordTimeline(userId)).toHaveLength(50);
  }, 60_000);

  it("names each lift's best in the preferred category however old it is", async () => {
    const { liftId } = await seedPastTheLimit();

    const timeline = await readRecordTimeline(userId);
    const bests = await readBestPerLift(userId);
    const best = bests.find((row) => row.exerciseId === liftId);

    // The premise: the estimate has fallen out of the capped timeline while
    // the lift's newer, lower-ranked records are still in it.
    expect(
      timeline.some(
        (row) => row.exerciseId === liftId && row.category === "highest_e1rm",
      ),
    ).toBe(false);
    expect(
      timeline.some(
        (row) => row.exerciseId === liftId && row.category === "highest_load",
      ),
    ).toBe(true);

    expect(best?.category).toBe("highest_e1rm");
    expect(best?.value).toBeCloseTo(116.67, 1);
    expect(best?.setSummary.loadKg).toBe(100);
    // One standing best per lift, for every lift that holds a record.
    expect(bests).toHaveLength(18);
    expect(new Set(bests.map((row) => row.exerciseId)).size).toBe(18);
  }, 60_000);

  it("draws the window on the record's UTC date, as the timeline does", async () => {
    // A few minutes either side of midnight UTC, recorded in Chicago where both
    // instants are the previous evening. The boundary is the UTC calendar date
    // of the record, the same reading the timeline's ISO strings give, so the
    // count and the list it sits beside cannot disagree about a record.
    const before = await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: new Date("2026-02-28T23:55:00.000Z"),
      timezone: "America/Chicago",
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    const after = await logSession({
      userId,
      exerciseId: catalog.idByIndex[6] as string,
      startedAt: new Date("2026-03-01T00:05:00.000Z"),
      timezone: "America/Chicago",
      sets: [{ loadKg: "40.00", reps: 8 }],
    });
    await writeRecords(userId, before);
    await writeRecords(userId, after);

    const timeline = await readRecordTimeline(userId);
    const inTimeline = timeline.filter(
      (row) => row.achievedAt.slice(0, 10) >= "2026-03-01",
    ).length;

    expect(timeline).toHaveLength(6);
    expect(await countRecordsSince(userId, "2026-03-01")).toBe(3);
    expect(inTimeline).toBe(3);
    expect(await countRecordsSince(userId, "2026-02-28")).toBe(6);
  });

  it("reads nothing of another lifter's", async () => {
    const sessionId = await logSession({
      userId: otherUserId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await writeRecords(otherUserId, sessionId);

    expect(await countRecordsSince(userId, dayAgo(365))).toBe(0);
    expect(await readBestPerLift(userId)).toEqual([]);
  });
});

describe("readExerciseRecordHistory", () => {
  it("returns every stored estimate for one lift, oldest first", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    const first = await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(9),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    const second = await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "70.00", reps: 3 }],
    });
    await writeRecords(userId, first);
    await writeRecords(userId, second);

    const history = await readExerciseRecordHistory(userId, exerciseId);

    expect(history).toHaveLength(2);
    expect(history.map((row) => row.weightKg)).toEqual([60, 70]);
    expect(history.map((row) => row.reps)).toEqual([5, 3]);
    // Ascending in time, which is what the marker walk over it depends on.
    expect(history[0]!.achievedAt < history[1]!.achievedAt).toBe(true);
    expect(history[0]!.e1rm).toBeCloseTo(70, 0);
    expect(new Set(history.map((row) => row.formula))).toEqual(new Set(["epley"]));
  });

  it("reads only this lift and only this lifter", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    // Another lift of this user's, estimated too, so the empty result below is
    // the exercise filter and not an absence of stored estimates.
    const other = await logSession({
      userId,
      exerciseId: catalog.idByIndex[6] as string,
      startedAt: daysAgo(2),
      sets: [{ loadKg: "40.00", reps: 8 }],
    });
    const stranger = await logSession({
      userId: otherUserId,
      exerciseId,
      startedAt: daysAgo(2),
      sets: [{ loadKg: "90.00", reps: 5 }],
    });
    await writeRecords(userId, other);
    await writeRecords(otherUserId, stranger);

    expect(await readExerciseRecordHistory(userId, exerciseId)).toEqual([]);
  });
});

describe("readWeeklyVolume", () => {
  /** The ISO weeks the fixture's instants fall in; `BASE` is a Tuesday. */
  const THIS_WEEK = "2026-03-09";
  const LAST_WEEK = "2026-03-02";

  it("sums working load × reps and counts every completed set into the ISO week and region", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(8),
      sets: [
        { loadKg: "60.00", reps: 5 },
        { loadKg: "60.00", reps: 5 },
        // A warm-up is a set but not volume; an untouched set is neither.
        { isWarmup: true, loadKg: "20.00", reps: 10 },
        { completed: false, loadKg: "60.00", reps: 5 },
      ],
    });
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[5] as string,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "40.00", reps: 10 }],
    });

    const rows = await readWeeklyVolume(userId, dayAgo(21));

    // The fixture files the first exercise under chest and the sixth under
    // back, so the two weeks land in two different stacks.
    expect(rows).toEqual([
      { weekStart: LAST_WEEK, region: "chest", volumeKg: 600, sets: 3 },
      { weekStart: THIS_WEEK, region: "upper-back", volumeKg: 400, sets: 1 },
    ]);
  });

  it("counts a bodyweight set as a set with no volume", async () => {
    // A month of pull-ups is training. Zero volume is the honest number; zero
    // sets would report it as a month off.
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [{ reps: 10 }, { reps: 8 }],
    });

    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([
      { weekStart: THIS_WEEK, region: "chest", volumeKg: 0, sets: 2 },
    ]);
  });

  it("counts a workout of only holds as sets with no volume, weighted or not", async () => {
    // A hold logs seconds and no reps, so a plate on the back adds no volume.
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[2] as string,
      startedAt: daysAgo(1),
      modality: "isometric",
      sets: [
        { durationSeconds: 45, addedLoadKg: "10.00" },
        { durationSeconds: 50 },
        { durationSeconds: 40, addedLoadKg: "10.00" },
      ],
    });

    const weeks = await readWeeklyVolume(userId, dayAgo(21));
    expect(
      weeks.map(({ weekStart, volumeKg, sets }) => ({ weekStart, volumeKg, sets })),
    ).toEqual([{ weekStart: THIS_WEEK, volumeKg: 0, sets: 3 }]);
    expect(await readHeatmap(userId, dayAgo(21))).toEqual([
      { date: dayAgo(1), sessions: 1, sets: 3, volumeKg: 0 },
    ]);
  });

  it("agrees with the heatmap on a mixed fixture of loaded, bodyweight, weighted and assisted work", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [
        { loadKg: "100.00", reps: 5 },
        { bodyweightKg: "80.00", reps: 10 },
        { bodyweightKg: "80.00", addedLoadKg: "10.00", reps: 5 },
        { bodyweightKg: "80.00", assistedLoadKg: "45.36", reps: 10 },
      ],
    });

    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([
      { weekStart: THIS_WEEK, region: "chest", volumeKg: 550, sets: 4 },
    ]);
    const days = await readHeatmap(userId, dayAgo(21));
    expect(days.reduce((sum, day) => sum + day.volumeKg, 0)).toBe(550);
  });

  it("counts an unfinished workout's sets in no volume figure and a finished one's in all of them", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    const finished: SetSpec[] = [
      { loadKg: "100.00", reps: 5 },
      { bodyweightKg: "80.00", addedLoadKg: "10.00", reps: 5 },
    ];
    await logSession({ userId, exerciseId, startedAt: daysAgo(1), sets: finished });
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      status: "active",
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      status: "abandoned",
      sets: [{ loadKg: "40.00", reps: 10 }],
    });

    // The post-workout summary applies the rule to the finished workout's sets.
    const summary = volumeOfSets(
      finished.map((spec) => ({
        completed: spec.completed ?? true,
        isWarmup: spec.isWarmup ?? false,
        reps: spec.reps ?? null,
        loadKg: spec.loadKg ?? null,
        addedLoadKg: spec.addedLoadKg ?? null,
      })),
    );
    expect(summary).toBe(550);

    const weekly = await readWeeklyVolume(userId, dayAgo(21));
    expect(weekly.reduce((sum, row) => sum + row.volumeKg, 0)).toBe(summary);

    // The grid still marks the day with all three workouts, because it shows
    // activity; only the volume it reports follows the rule.
    const days = await readHeatmap(userId, dayAgo(21));
    expect(days).toEqual([
      { date: dayAgo(1), sessions: 3, sets: 4, volumeKg: summary },
    ]);
  });

  it("adds up the exercises of a week without counting one twice", async () => {
    // Both exercises are filed under chest, and each names its broad group and
    // a specific muscle. One region, one total.
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[1] as string,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "20.00", reps: 10 }],
    });

    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([
      { weekStart: THIS_WEEK, region: "chest", volumeKg: 500, sets: 2 },
    ]);
  });

  it("leaves out an unfinished workout, another user's, and weeks before the window", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      status: "active",
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await logSession({
      userId: otherUserId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(60),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });

    // A bar that grows while it is being read is not a trend, and a window is
    // measured in whole local days for the reason `readHeatmap` gives.
    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([]);
  });
});

/**
 * A one-sided set is one set, counted once both of its sides are in: the rule
 * the logger, the finish sheet and History count by. Its volume is the rows'
 * own, so a side that was lifted still adds its load.
 */
describe("one-sided sets", () => {
  /** Set 1 with both sides in, set 2 with only the left side. */
  const oneSided: SetSpec[] = [
    { setNumber: 1, side: "left", loadKg: "50.00", reps: 5 },
    { setNumber: 1, side: "right", loadKg: "50.00", reps: 5 },
    { setNumber: 2, side: "left", loadKg: "50.00", reps: 5 },
    { setNumber: 2, side: "right", completed: false, loadKg: "50.00", reps: 5 },
  ];

  it("counts each set once on the activity grid, and its volume by the rows", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(3),
      sets: oneSided,
    });

    const days = await readHeatmap(userId, dayAgo(30));

    expect(days).toHaveLength(1);
    expect(days[0]?.sets).toBe(1);
    expect(days[0]?.volumeKg).toBe(750);
  });

  it("leaves a day off the activity grid when no set on it is whole", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(3),
      sets: [
        { setNumber: 1, side: "left", loadKg: "50.00", reps: 5 },
        { setNumber: 1, side: "right", completed: false, loadKg: "50.00", reps: 5 },
      ],
    });

    expect(await readHeatmap(userId, dayAgo(30))).toEqual([]);
  });

  it("counts only the workouts with a whole set on a day that has one", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(3),
      sets: [{ setNumber: 1, loadKg: "60.00", reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: new Date(daysAgo(3).getTime() + 60 * 60 * 1000),
      status: "abandoned",
      sets: [
        { setNumber: 1, side: "left", loadKg: "50.00", reps: 5 },
        { setNumber: 1, side: "right", completed: false, loadKg: "50.00", reps: 5 },
      ],
    });

    const days = await readHeatmap(userId, dayAgo(30));

    expect(days).toHaveLength(1);
    expect(days[0]?.sessions).toBe(1);
    expect(days[0]?.sets).toBe(1);
  });

  it("counts each set once against the muscles it trained", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: oneSided,
    });

    const rows = await readMuscleLoad(userId, daysAgo(14));

    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.sets))).toEqual(new Set([1]));
  });

  it("counts each set once in the weekly bars, and its volume by the rows", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: oneSided,
    });

    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([
      { weekStart: "2026-03-09", region: "chest", volumeKg: 750, sets: 1 },
    ]);
  });
});

/**
 * Warm-ups are sets: the counting rule the logger, the finish sheet and History
 * count by, so every set and workout count on Stats includes them. Everything
 * measured by load does not: volume, records and the estimated-1RM curve read
 * working sets only, as the volume rule says.
 */
describe("warm-up sets", () => {
  it("makes a day with only warm-ups a training day, its sets counted and no volume", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(3),
      sets: [
        { isWarmup: true, loadKg: "20.00", reps: 10 },
        { isWarmup: true, loadKg: "40.00", reps: 5 },
      ],
    });

    expect(await readHeatmap(userId, dayAgo(30))).toEqual([
      { date: dayAgo(3), sessions: 1, sets: 2, volumeKg: 0 },
    ]);
  });

  it("counts a workout of only warm-ups among the day's workouts", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(2),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId,
      startedAt: new Date(daysAgo(2).getTime() + 60 * 60 * 1000),
      sets: [{ isWarmup: true, loadKg: "20.00", reps: 10 }],
    });

    expect(await readHeatmap(userId, dayAgo(30))).toEqual([
      { date: dayAgo(2), sessions: 2, sets: 2, volumeKg: 300 },
    ]);
  });

  it("adds a workout's warm-ups to the muscle and weekly set counts, not to its volume", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [
        { isWarmup: true, loadKg: "20.00", reps: 10 },
        { isWarmup: true, loadKg: "40.00", reps: 5 },
        { loadKg: "60.00", reps: 5 },
      ],
    });

    const muscle = await readMuscleLoad(userId, daysAgo(14));
    expect(muscle.length).toBeGreaterThan(0);
    expect(new Set(muscle.map((row) => row.sets))).toEqual(new Set([3]));

    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([
      { weekStart: "2026-03-09", region: "chest", volumeKg: 300, sets: 3 },
    ]);
  });

  it("keeps a region trained by warm-ups alone in the weekly bars, with no volume", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [{ isWarmup: true, loadKg: "20.00", reps: 10 }],
    });

    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([
      { weekStart: "2026-03-09", region: "chest", volumeKg: 0, sets: 1 },
    ]);
  });

  it("does not count a one-sided warm-up with a side left undone", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [
        { setNumber: 1, side: "left", isWarmup: true, loadKg: "20.00", reps: 10 },
        {
          setNumber: 1,
          side: "right",
          isWarmup: true,
          completed: false,
          loadKg: "20.00",
          reps: 10,
        },
      ],
    });

    expect(await readHeatmap(userId, dayAgo(30))).toEqual([]);
    expect(await readMuscleLoad(userId, daysAgo(14))).toEqual([]);
    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([]);
  });

  it("counts a one-sided warm-up once, when both sides are in", async () => {
    await logSession({
      userId,
      exerciseId: catalog.idByIndex[0] as string,
      startedAt: daysAgo(1),
      sets: [
        { setNumber: 1, side: "left", isWarmup: true, loadKg: "20.00", reps: 10 },
        { setNumber: 1, side: "right", isWarmup: true, loadKg: "20.00", reps: 10 },
      ],
    });

    expect(await readHeatmap(userId, dayAgo(30))).toEqual([
      { date: dayAgo(1), sessions: 1, sets: 1, volumeKg: 0 },
    ]);
  });

  it("counts a workout where a lift was only warmed up in that lift's workouts", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(5),
      sets: [{ loadKg: "60.00", reps: 5 }],
    });
    await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [{ isWarmup: true, loadKg: "20.00", reps: 10 }],
    });

    const { exercises: listed } = await readLoggedExercises(userId);

    expect(listed).toEqual([
      expect.objectContaining({
        id: exerciseId,
        sessions: 2,
        lastPerformedAt: daysAgo(1).toISOString(),
      }),
    ]);
  });

  it("leaves volume, records and the estimated-1RM curve to working sets", async () => {
    const exerciseId = catalog.idByIndex[0] as string;
    const sessionId = await logSession({
      userId,
      exerciseId,
      startedAt: daysAgo(1),
      sets: [
        // Heavier than the working set: a record, a bigger estimate and more
        // volume, if warm-ups were measured by their load.
        { isWarmup: true, loadKg: "100.00", reps: 3 },
        { loadKg: "60.00", reps: 5 },
      ],
    });
    await writeRecords(userId, sessionId);

    const days = await readHeatmap(userId, dayAgo(30));
    expect(days).toEqual([{ date: dayAgo(1), sessions: 1, sets: 2, volumeKg: 300 }]);
    expect(await readWeeklyVolume(userId, dayAgo(21))).toEqual([
      { weekStart: "2026-03-09", region: "chest", volumeKg: 300, sets: 2 },
    ]);

    const records = await readRecordTimeline(userId);
    expect(records.length).toBeGreaterThan(0);
    expect(new Set(records.map((record) => record.setSummary.loadKg))).toEqual(
      new Set([60]),
    );

    const history = await readExerciseRecordHistory(userId, exerciseId);
    expect(history.map((row) => row.weightKg)).toEqual([60]);

    const series = buildExerciseSeries(
      await readExerciseSets(userId, exerciseId),
      exerciseId,
    );
    expect(series.points).toHaveLength(1);
    expect(series.points[0]?.value).toBeCloseTo(70, 1);
    expect(series.best?.weightKg).toBe(60);
  });
});
