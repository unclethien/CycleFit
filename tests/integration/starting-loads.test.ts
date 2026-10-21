import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type { PlanDraftPayload } from "@/domain/planning/contract";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import {
  SEED_HISTORY_MAX_AGE_DAYS,
  historySinceOf,
} from "@/domain/progression/starting-load";
import { renderWhy } from "@/lib/progression/why-copy";
import { db, pool } from "@/server/db/client";
import {
  equipment,
  exerciseLogs,
  exercises,
  planDrafts,
  plannedExercises,
  setLogs,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import { findPlannedExercises } from "@/server/repositories/cycles";
import { findEditableCycle } from "@/server/repositories/cycle-editor";
import { readStartingLoads } from "@/server/repositories/plan-drafts";
import { findRowHistory } from "@/server/repositories/session-reads";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import { seedStartingLoads } from "@/server/services/seed-starting-loads";
import { getPrescriptions } from "@/server/services/workout-prescriptions";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
  type SeededPlannedExercise,
} from "../fixtures/workout-plan";

/**
 * Starting weights for a new plan, against real Postgres (docs/PROGRESSION_ENGINE.md).
 *
 * The claim worth proving is that one history function feeds both the seed
 * written into a new plan and the prescription Today shows on the day: the two
 * numbers must agree, and the rules that decide which sessions count (the day's
 * name, the 42-day cutoff, a legacy session's joined name) must hold in SQL, not
 * just in the pure functions the unit tests cover.
 */

let catalog: SeededCatalog;
let userId: string;

/** 18:00 UTC is 13:00 in Chicago, so "today" is unambiguous. */
const NOW = new Date("2026-08-25T18:00:00Z");
const DAY_MS = 86_400_000;
const daysBefore = (days: number, from: Date = NOW): Date =>
  new Date(from.getTime() - days * DAY_MS);

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "starting-loads-1", displayName: "Lifter" });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    unitSystem: "metric",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: [1, 3, 5],
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/**
 * One finished session in which `exerciseId` was done for `reps` on three sets.
 * The session records `dayName` as its captured name; without one it is a legacy
 * session that never captured a name, which is read through its joined day.
 */
async function logSession(input: {
  exerciseId: string;
  startedAt: Date;
  loadKg: number;
  reps?: number;
  /** How many working sets were done; the plan's own count by default. */
  sets?: number;
  /** The name the session recorded, or null for a session whose day carried none. */
  dayName?: string | null;
  /** Links the session to a plan day, so a legacy name is read through the join. */
  plannedDay?: { cycleId: string; workoutDayId: string };
  painFlag?: boolean;
}): Promise<void> {
  const [session] = await db
    .insert(workoutSessions)
    .values({
      userId,
      status: "completed",
      startedAt: input.startedAt,
      completedAt: input.startedAt,
      timezone: "UTC",
      ...(input.plannedDay
        ? {
            cycleId: input.plannedDay.cycleId,
            workoutDayId: input.plannedDay.workoutDayId,
          }
        : {}),
    })
    .returning({ id: workoutSessions.id });

  // The insert trigger records the joined day's name. A session whose day was
  // later deleted, or a legacy one, is stood in for by writing the columns after.
  if (input.dayName !== undefined) {
    await db
      .update(workoutSessions)
      .set({ dayNameSnapshot: input.dayName, dayNameSnapshotCaptured: true })
      .where(eq(workoutSessions.id, session!.id));
  } else if (input.plannedDay) {
    await db
      .update(workoutSessions)
      .set({ dayNameSnapshot: null, dayNameSnapshotCaptured: false })
      .where(eq(workoutSessions.id, session!.id));
  }

  const logId = uuidv7();
  await db.insert(exerciseLogs).values({
    id: logId,
    sessionId: session!.id,
    exerciseId: input.exerciseId,
    position: 0,
    painFlag: input.painFlag ?? false,
    exerciseNameSnapshot: "Fixture lift",
    exerciseSlugSnapshot: "fixture-lift",
    exerciseModalitySnapshot: "strength",
    exerciseLateralitySnapshot: "bilateral",
  });
  await db.insert(setLogs).values(
    Array.from({ length: input.sets ?? 3 }, (_, index) => index + 1).map(
      (setNumber) => ({
        id: uuidv7(),
        exerciseLogId: logId,
        setNumber,
        completed: true,
        isWarmup: false,
        loadKg: String(input.loadKg),
        reps: input.reps ?? 12,
        completedAt: input.startedAt,
      }),
    ),
  );
}

/** Three Pull sessions, the newest at 65 kg, every set at the top of the range. */
async function logThreePulls(exerciseId: string, dayName = "Pull"): Promise<void> {
  await logSession({ exerciseId, startedAt: daysBefore(17), loadKg: 60, dayName });
  await logSession({ exerciseId, startedAt: daysBefore(10), loadKg: 62.5, dayName });
  await logSession({ exerciseId, startedAt: daysBefore(3), loadKg: 65, dayName });
}

const WINDOW = {
  since: historySinceOf(NOW),
  sessionsPerExercise: 8,
} as const;

/** The planned strength row of `dayOffset`, renamed `dayName` and left without a load. */
async function strengthRow(
  plan: SeededPlan,
  dayOffset: number,
  dayName: string,
): Promise<SeededPlannedExercise> {
  const row = plannedForDay(plan, dayOffset)[0];
  if (!row || row.modality !== "strength") {
    throw new Error(`fixture day ${dayOffset} does not open with a strength exercise`);
  }
  await db
    .update(workoutDays)
    .set({ name: dayName })
    .where(eq(workoutDays.id, row.workoutDayId));
  await db
    .update(plannedExercises)
    .set({ targetLoadKg: null })
    .where(eq(plannedExercises.id, row.id));
  return row;
}

const doubleProgression = (exerciseId: string, targetLoadKg: number | null = null) => ({
  exerciseId,
  sets: 3,
  repMin: 8,
  repMax: 12,
  targetDurationSeconds: null,
  progressionStrategy: "double_progression",
  targetLoadKg,
});

function seedableDay(
  row: SeededPlannedExercise,
  name: string | null,
  targetLoadKg: number | null = null,
) {
  return {
    dayOffset: row.dayOffset,
    name,
    isRest: false,
    exercises: [doubleProgression(row.exerciseId, targetLoadKg)],
  };
}

async function seedFor(
  row: SeededPlannedExercise,
  name: string | null,
  now: Date = NOW,
  targetLoadKg: number | null = null,
) {
  return seedStartingLoads(
    userId,
    [seedableDay(row, name, targetLoadKg)],
    { unitSystem: "metric", now },
    db,
  );
}

async function prescriptionFor(
  row: SeededPlannedExercise,
  dayName: string,
  now: Date = NOW,
) {
  const planned = await findPlannedExercises(row.workoutDayId);
  const prescriptions = await getPrescriptions(
    userId,
    planned,
    "metric",
    { dayName, now },
    db,
  );
  return prescriptions.get(row.id);
}

describe("the seed and Today's prescription agree", () => {
  it("writes the weight Today prescribes from the last three same-named days", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logThreePulls(row.exerciseId);

    const [record, ...rest] = await seedFor(row, "Pull");
    expect(rest).toEqual([]);
    expect(record).toMatchObject({
      dayOffset: 2,
      exerciseId: row.exerciseId,
      source: "same_day",
      sessions: 3,
    });

    // The plan stores the seed; Today reads the same row on the day.
    await db
      .update(plannedExercises)
      .set({
        targetLoadKg: String(record!.loadKg),
        targetLoadSource: "seeded_same_day",
      })
      .where(eq(plannedExercises.id, row.id));

    const prescription = await prescriptionFor(row, "Pull");
    expect(prescription).toMatchObject({ kind: "up", unit: "kg" });
    expect(prescription?.weight).toBeCloseTo(record!.loadKg, 2);
    expect(prescription?.weight).toBeGreaterThan(65);
    expect(renderWhy(prescription?.why)).toContain("From your last 3 Pull days");
  });

  it("reads the newest same-named session even when another day's is newer", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(12),
      loadKg: 100,
      dayName: "Pull",
    });
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(2),
      loadKg: 40,
      dayName: "Legs",
    });

    const prescription = await prescriptionFor(row, "Pull");

    expect(prescription?.weight).toBeGreaterThan(100);
    expect(renderWhy(prescription?.why)).not.toContain("recent");
  });
});

describe("which sessions count as the same day", () => {
  it("matches a trimmed, differently-cased name and never a longer one", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");

    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(5),
      loadKg: 80,
      dayName: "Pull A",
    });
    const longer = await findRowHistory(userId, "Pull", [row.exerciseId], WINDOW, db);
    expect(longer.get(row.exerciseId)?.source).toBe("any_day");

    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(4),
      loadKg: 70,
      dayName: "  PULL ",
    });
    const same = await findRowHistory(userId, " pull", [row.exerciseId], WINDOW, db);
    expect(same.get(row.exerciseId)?.source).toBe("same_day");
    expect(same.get(row.exerciseId)?.sessions).toHaveLength(1);
  });

  it("falls back to every day, named so, when no session shares the name", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(6),
      loadKg: 60,
      dayName: "Pull A",
    });

    const [record] = await seedFor(row, "Pull");

    expect(record).toMatchObject({ source: "any_day", sessions: 1 });
  });

  it("reads a legacy session's name through its plan day", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    // The session never captured a name, so only the joined day can say it was a Pull.
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(6),
      loadKg: 60,
      plannedDay: { cycleId: plan.cycleId, workoutDayId: row.workoutDayId },
    });

    const history = await findRowHistory(userId, "Pull", [row.exerciseId], WINDOW, db);

    expect(history.get(row.exerciseId)?.source).toBe("same_day");
  });

  it("never reads the joined day's name for a session that captured none", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    // Captured, and the day it ran on carried no name: not a Pull, whatever its day says now.
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(6),
      loadKg: 60,
      dayName: null,
      plannedDay: { cycleId: plan.cycleId, workoutDayId: row.workoutDayId },
    });

    const history = await findRowHistory(userId, "Pull", [row.exerciseId], WINDOW, db);

    expect(history.get(row.exerciseId)?.source).toBe("any_day");
  });
});

describe("the recency cutoff", () => {
  it("prescribes a first session when the only history is past the cutoff", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(SEED_HISTORY_MAX_AGE_DAYS + 8),
      loadKg: 60,
      dayName: "Pull",
    });

    expect((await prescriptionFor(row, "Pull"))?.kind).toBe("first");
    expect(await seedFor(row, "Pull")).toEqual([]);
  });

  it("prescribes from a session just inside the cutoff", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(SEED_HISTORY_MAX_AGE_DAYS - 2),
      loadKg: 60,
      dayName: "Pull",
    });

    expect((await prescriptionFor(row, "Pull"))?.kind).toBe("up");
    expect(await seedFor(row, "Pull")).toHaveLength(1);
  });

  it("lets stale same-named history fall through to fresh history of any day", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(SEED_HISTORY_MAX_AGE_DAYS + 10),
      loadKg: 100,
      dayName: "Pull",
    });
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(5),
      loadKg: 60,
      dayName: "Legs",
    });

    const [record] = await seedFor(row, "Pull");

    expect(record).toMatchObject({ source: "any_day", sessions: 1 });
    expect(record!.loadKg).toBeLessThan(70);
  });
});

describe("pain on another day name", () => {
  /** Upper A trained cleanly at 60 kg; Upper B, newer, flagged pain at 62.5 kg. */
  async function upperAThenPainfulUpperB() {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Upper A");
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(9),
      loadKg: 60,
      dayName: "Upper A",
    });
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(4),
      loadKg: 62.5,
      dayName: "Upper B",
      painFlag: true,
    });
    return row;
  }

  it("still holds the lift on a same-named day older than the painful one", async () => {
    const row = await upperAThenPainfulUpperB();

    const prescription = await prescriptionFor(row, "Upper A");

    expect(prescription?.kind).toBe("hold");
    expect(prescription?.why?.[0]).toBe(PAIN_HOLD_WHY);
    // Held at what Upper A alone would have asked for next, not at the painful load.
    expect(prescription?.weight).toBe(62.5);
  });

  it("seeds the held weight and names only the same-named day", async () => {
    const row = await upperAThenPainfulUpperB();

    expect(await seedFor(row, "Upper A")).toMatchObject([
      { source: "same_day", sessions: 1, loadKg: 62.5 },
    ]);
  });

  it("leaves a clean other-named day out of it", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Upper A");
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(9),
      loadKg: 60,
      dayName: "Upper A",
    });
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(4),
      loadKg: 62.5,
      dayName: "Upper B",
    });

    expect((await prescriptionFor(row, "Upper A"))?.kind).toBe("up");
  });

  it.each(["user", "coach"] as const)(
    "keeps an explicit %s target below the held weight, under the pain wording",
    async (source) => {
      const row = await upperAThenPainfulUpperB();
      await db
        .update(plannedExercises)
        .set({ targetLoadKg: "52.50", targetLoadSource: source })
        .where(eq(plannedExercises.id, row.id));

      const prescription = await prescriptionFor(row, "Upper A");

      expect(prescription?.kind).toBe("hold");
      expect(prescription?.why?.[0]).toBe(PAIN_HOLD_WHY);
      // The engine would hold 62.5; the lower target the lifter chose wins.
      expect(prescription?.weight).toBe(52.5);
    },
  );

  it.each(["user", "coach"] as const)(
    "holds at the engine weight when an explicit %s target is above it",
    async (source) => {
      const row = await upperAThenPainfulUpperB();
      await db
        .update(plannedExercises)
        .set({ targetLoadKg: "70.00", targetLoadSource: source })
        .where(eq(plannedExercises.id, row.id));

      const prescription = await prescriptionFor(row, "Upper A");

      expect(prescription?.why?.[0]).toBe(PAIN_HOLD_WHY);
      expect(prescription?.weight).toBe(62.5);
    },
  );
});

describe("a rule that reads a maximum", () => {
  async function waveRow() {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await db
      .update(plannedExercises)
      .set({ progressionStrategy: "wave_531", trainingMaxKg: "100.00" })
      .where(eq(plannedExercises.id, row.id));
    return row;
  }

  async function clearHistory() {
    await db.delete(setLogs);
    await db.delete(exerciseLogs);
    await db.delete(workoutSessions);
  }

  it("keeps reading every day's sessions however old, so its week does not move", async () => {
    const row = await waveRow();
    const log = (age: number, dayName: string) =>
      logSession({
        exerciseId: row.exerciseId,
        startedAt: daysBefore(age),
        loadKg: 80,
        reps: 5,
        dayName,
      });

    // Four recent sessions of the day itself.
    for (const age of [20, 14, 8, 2]) await log(age, "Pull");
    const together = await prescriptionFor(row, "Pull");

    // The same count of sessions, but two of them another day's and one past the
    // cutoff: narrowed to the day or the window, the wave would count fewer.
    await clearHistory();
    await log(50, "Legs");
    await log(14, "Legs");
    await log(8, "Pull");
    await log(2, "Pull");
    const spread = await prescriptionFor(row, "Pull");

    expect(together?.policy).toBe("wave");
    expect(spread).toEqual(together);
  });
});

describe("what seeding leaves alone", () => {
  it("never overwrites a load the row already carries", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logThreePulls(row.exerciseId);

    expect(await seedFor(row, "Pull", NOW, 50)).toEqual([]);
  });

  it("gives no weight to an exercise that logs none", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await db
      .update(exercises)
      .set({ modality: "isometric" })
      .where(eq(exercises.id, row.exerciseId));
    await logThreePulls(row.exerciseId);

    expect(await seedFor(row, "Pull")).toEqual([]);
  });

  it("leaves an exercise that sits twice on one day, which a seed could not tell apart", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logThreePulls(row.exerciseId);

    const records = await seedStartingLoads(
      userId,
      [
        {
          dayOffset: row.dayOffset,
          name: "Pull",
          isRest: false,
          exercises: [
            doubleProgression(row.exerciseId),
            doubleProgression(row.exerciseId),
          ],
        },
      ],
      { unitSystem: "metric", now: NOW },
      db,
    );

    expect(records).toEqual([]);
  });

  it("gives no weight to a day nobody has trained", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");

    expect(await seedFor(row, "Pull")).toEqual([]);
  });
});

describe("an explicit target outranks the engine", () => {
  async function withHistoryAndTarget(source: "user" | "coach", painFlag = false) {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(9),
      loadKg: 60,
      dayName: "Pull",
    });
    await logSession({
      exerciseId: row.exerciseId,
      startedAt: daysBefore(4),
      loadKg: 62.5,
      dayName: "Pull",
      painFlag,
    });
    await db
      .update(plannedExercises)
      .set({ targetLoadKg: "52.50", targetLoadSource: source })
      .where(eq(plannedExercises.id, row.id));
    return row;
  }

  it("shows the user's own target in the logger instead of the engine's step", async () => {
    const row = await withHistoryAndTarget("user");

    const prescription = await prescriptionFor(row, "Pull");

    expect(prescription).toMatchObject({
      kind: "hold",
      weight: 52.5,
      why: ["Your own target"],
    });
  });

  it("names Kai when the coach set the target", async () => {
    const row = await withHistoryAndTarget("coach");

    expect((await prescriptionFor(row, "Pull"))?.why).toEqual([
      "Kai set this at your request",
    ]);
  });

  it.each(["user", "coach"] as const)(
    "names no weight for an assisted exercise holding a %s load target",
    async (source) => {
      const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
      const row = await strengthRow(plan, 2, "Pull");
      await db
        .update(exercises)
        .set({ assisted: true })
        .where(eq(exercises.id, row.exerciseId));
      await db
        .update(plannedExercises)
        .set({ targetLoadKg: "52.50", targetLoadSource: source })
        .where(eq(plannedExercises.id, row.id));

      const prescription = await prescriptionFor(row, "Pull");

      expect(prescription?.weight ?? null).toBeNull();
      expect(prescription?.why ?? []).not.toContain("Your own target");
      expect(prescription?.why ?? []).not.toContain("Kai set this at your request");
    },
  );

  it("hands the editor the assisted flag and no load for an assisted exercise", async () => {
    const plan = await seedPlan({ userId, catalog, startsOn: "2026-08-24" });
    const row = await strengthRow(plan, 2, "Pull");
    await db
      .update(exercises)
      .set({ assisted: true })
      .where(eq(exercises.id, row.exerciseId));
    await db
      .update(plannedExercises)
      .set({ targetLoadKg: "52.50", targetLoadSource: "user" })
      .where(eq(plannedExercises.id, row.id));

    const rows = (await findEditableCycle(userId, plan.cycleId))?.days.flatMap(
      (day) => day.exercises,
    );

    expect(rows?.find((exercise) => exercise.id === row.id)).toMatchObject({
      assisted: true,
      targetLoadKg: null,
      loadSourceNote: null,
    });
    expect(
      rows?.filter((exercise) => exercise.id !== row.id && exercise.assisted),
    ).toEqual([]);
  });

  it("keeps a lower own target under a pain hold, with the pain wording", async () => {
    const row = await withHistoryAndTarget("user", true);

    const prescription = await prescriptionFor(row, "Pull");

    expect(prescription?.kind).toBe("hold");
    expect(prescription?.why?.[0]).toBe(PAIN_HOLD_WHY);
    // The engine would hold 62.5; the 52.5 the user typed is lower and wins.
    expect(prescription?.weight).toBe(52.5);
  });
});

describe("a new plan from the template", () => {
  const AVAILABLE_DAYS = [1, 3, 5];

  async function equip(): Promise<void> {
    const rows = await db
      .select({ id: equipment.id, slug: equipment.slug })
      .from(equipment);
    for (const item of EQUIPMENT_ITEMS.slice(0, 3)) {
      const found = rows.find((row) => row.slug === item.slug);
      if (!found) throw new Error(`fixture has no equipment ${item.slug}`);
      await db.insert(userEquipment).values({ userId, equipmentId: found.id });
    }
  }

  async function rowsOf(cycleId: string) {
    return (
      db
        .select({
          id: plannedExercises.id,
          workoutDayId: workoutDays.id,
          dayOffset: workoutDays.dayOffset,
          dayName: workoutDays.name,
          exerciseId: plannedExercises.exerciseId,
          modality: exercises.modality,
          strategy: plannedExercises.progressionStrategy,
          plannedSets: plannedExercises.plannedSets,
          sets: plannedExercises.sets,
          repMax: plannedExercises.repMax,
          targetLoadKg: plannedExercises.targetLoadKg,
          targetLoadSource: plannedExercises.targetLoadSource,
        })
        .from(plannedExercises)
        .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
        .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
        .where(eq(workoutDays.cycleId, cycleId))
        // Heap order shifts after a regeneration; the lift chosen and the row read
        // back must not depend on it.
        .orderBy(asc(workoutDays.dayOffset), asc(plannedExercises.position))
    );
  }

  async function generate(options: { regenerate?: boolean } = {}): Promise<string> {
    const outcome = await generateFirstCycle(userId, options);
    if (!outcome.ok) throw new Error(`generation refused: ${outcome.reason}`);
    return outcome.cycleId;
  }

  beforeEach(async () => {
    await db
      .update(userProfiles)
      .set({ availableDays: AVAILABLE_DAYS })
      .where(eq(userProfiles.userId, userId));
    await equip();
  });

  it("seeds the rows of a regenerated plan, shows where from, and activates", async () => {
    const first = await generate();
    const lifts = await rowsOf(first);
    // Nothing was logged yet, so nothing was seeded.
    expect(lifts.every((row) => row.targetLoadSource === null)).toBe(true);

    const lift = lifts.find(
      (row) =>
        row.modality === "strength" &&
        row.strategy === "double_progression" &&
        row.plannedSets === null &&
        row.targetLoadKg === null &&
        row.dayName !== null,
    );
    if (!lift?.dayName) throw new Error("the template plan has no plain strength row");
    const now = new Date();
    for (const [age, loadKg] of [
      [17, 60],
      [10, 62.5],
      [3, 65],
    ] as const) {
      await logSession({
        exerciseId: lift.exerciseId,
        startedAt: daysBefore(age, now),
        loadKg,
        // Every set at the top of the planned range, as the seed assumes a lifter who progressed.
        reps: lift.repMax ?? 12,
        sets: lift.sets ?? 3,
        dayName: lift.dayName,
      });
    }

    const second = await generate({ regenerate: true });
    expect(second).not.toBe(first);
    const seeded = (await rowsOf(second)).filter(
      (row) => row.exerciseId === lift.exerciseId && row.dayName === lift.dayName,
    );
    expect(seeded.length).toBeGreaterThan(0);
    for (const row of seeded) {
      expect(row.targetLoadSource).toBe("seeded_same_day");
      expect(Number(row.targetLoadKg)).toBeGreaterThan(65);
    }

    // Today reads the same number from the stored row.
    const [row] = seeded;
    const planned = await findPlannedExercises(row!.workoutDayId);
    const prescription = (
      await getPrescriptions(
        userId,
        planned,
        "metric",
        { dayName: row!.dayName, now: new Date() },
        db,
      )
    ).get(row!.id);
    expect(prescription?.weight).toBeCloseTo(Number(row!.targetLoadKg), 2);

    // The draft remembers it, and the review can say so.
    const [draft] = await db
      .select({ payload: planDrafts.payload })
      .from(planDrafts)
      .where(and(eq(planDrafts.userId, userId), eq(planDrafts.status, "draft")));
    const records = readStartingLoads(draft?.payload as PlanDraftPayload);
    expect(records).toContainEqual(
      expect.objectContaining({
        exerciseId: lift.exerciseId,
        source: "same_day",
        sessions: 3,
      }),
    );

    // Looked up on the day the seed was read for: the same lift can sit on a
    // second day, whose row is seeded by its own history or not at all.
    const noteOn = async (dayOffset: number) =>
      (await findEditableCycle(userId, second))?.days
        .filter((day) => day.dayOffset === dayOffset)
        .flatMap((day) => day.exercises)
        .find((exercise) => exercise.exerciseId === lift.exerciseId)?.loadSourceNote;
    const note = await noteOn(row!.dayOffset);
    expect(note?.text).toBe(`From your last 3 ${lift.dayName} days`);

    // Once the row no longer says it was seeded, the review stops saying so.
    await db
      .update(plannedExercises)
      .set({ targetLoadSource: null })
      .where(eq(plannedExercises.exerciseId, lift.exerciseId));
    expect(await noteOn(row!.dayOffset)).toBeNull();

    // Approval re-asks the gates of the seeded rows and still passes.
    expect(await activateCycle(userId, second)).toMatchObject({ ok: true });
  });

  it("leaves every row without a load when there is no history", async () => {
    const cycleId = await generate();

    const rows = await rowsOf(cycleId);

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.targetLoadSource === null)).toBe(true);
  });
});
