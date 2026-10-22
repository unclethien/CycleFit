import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { FEEL_TAPS_SINCE } from "@/domain/progression/effort";
import { FEEL_DROP_WHY, FEEL_HOLD_WHY } from "@/domain/progression/effort";
import { db, pool } from "@/server/db/client";
import { exercises, plannedExercises, userProfiles, users } from "@/server/db/schema";
import { materializeFreestyleSession } from "@/lib/workouts/materialize-session";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { findPlannedExercises } from "@/server/repositories/cycles";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { getPrescriptions } from "@/server/services/workout-prescriptions";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import {
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import {
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
  type SeededPlannedExercise,
} from "../fixtures/workout-plan";

/**
 * Prescriptions computed from real logged history (docs/PROGRESSION_ENGINE.md).
 *
 * The fixture plan puts every exercise on double progression, 3 × 8–12 at
 * 60 kg for strength work. The catalog walks its modalities in threes, so the
 * first exercise of each training day is the strength one — and the muscle
 * groups walk in fives, so the strength exercise on day 4 (catalog index 6)
 * targets the back, which takes the heavy 5 kg jump.
 */

let catalog: SeededCatalog;
let userId: string;

/** 18:00 UTC is 13:00 in Chicago, so "today" is unambiguous. */
const NOW = new Date("2026-08-25T18:00:00Z");

function localDateIn(timeZone: string, instant: Date = NOW): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

beforeEach(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();

  userId = uuidv7();
  await db
    .insert(users)
    .values({ id: userId, username: "workout-prescriptions-1", displayName: "Lifter" });
  await db.insert(userProfiles).values({
    userId,
    timezone: "America/Chicago",
    unitSystem: "metric",
  });
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/** What a day's prescriptions are read against: its name, and the pinned clock. */
function contextFor(target: SeededPlannedExercise) {
  return { dayName: `Training day ${target.dayOffset}`, now: NOW };
}

/** The strength exercise of one training day: the first planned one. */
function strengthOn(plan: SeededPlan, dayOffset: number): SeededPlannedExercise {
  const planned = plannedForDay(plan, dayOffset)[0];
  if (!planned || planned.modality !== "strength") {
    throw new Error(`fixture day ${dayOffset} does not open with a strength exercise`);
  }
  return planned;
}

/**
 * Makes the targets bilateral, in the catalog and in the fixture's own view of
 * it, so each set is one row and the rep lists below are per set. The fixture
 * walks lateralities in fives and only one strength slot lands on bilateral; the
 * back exercise the heavy step needs is unilateral as seeded.
 */
async function makeBilateral(targets: SeededPlannedExercise[]): Promise<void> {
  await db
    .update(exercises)
    .set({ laterality: "bilateral" })
    .where(
      inArray(
        exercises.id,
        targets.map((target) => target.exerciseId),
      ),
    );
  for (const target of targets) target.laterality = "bilateral";
}

/**
 * One finished session of a day in which `target` was done at `loadKg` for
 * `reps[i]` on its i-th set row; a null rep leaves that row unticked. The
 * day's other exercises are left untouched — their history is not under test.
 */
async function performSession(input: {
  plan: SeededPlan;
  target: SeededPlannedExercise;
  startedAt: string;
  loadKg: number;
  reps: (number | null)[];
  painFlag?: boolean;
  /** The effort saved on the last ticked set, as a tap would save it. */
  lastSetRir?: number;
  /** Ends the workout as abandoned, which keeps it out of progression history. */
  abandon?: boolean;
}): Promise<void> {
  const start = buildStartSession({
    plan: input.plan,
    dayOffset: input.target.dayOffset,
    startedAt: input.startedAt,
    repeat: true,
  });
  await applyWorkoutOperation({ userId, operation: start });

  const log = start.payload.exerciseLogs.find(
    (candidate) => candidate.plannedExerciseId === input.target.id,
  );
  if (!log) throw new Error("fixture produced no log for the target exercise");
  if (log.setLogs.length !== input.reps.length) {
    throw new Error(
      `expected ${log.setLogs.length} rep counts, got ${input.reps.length}`,
    );
  }

  const lastTicked = input.reps.findLastIndex((reps) => reps != null);
  for (const [index, set] of log.setLogs.entries()) {
    const reps = input.reps[index];
    if (reps === null || reps === undefined) continue;
    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "complete_set",
        entityId: set.id,
        payload: {
          completedAt: new Date(
            new Date(input.startedAt).getTime() + (index + 1) * 60_000,
          ).toISOString(),
          reps,
          loadKg: input.loadKg,
          ...(input.lastSetRir !== undefined && index === lastTicked
            ? { rir: input.lastSetRir, effortScale: "rir" as const }
            : {}),
        },
      },
    });
  }

  if (input.painFlag) {
    await applyWorkoutOperation({
      userId,
      operation: {
        operationId: uuidv7(),
        kind: "flag_pain",
        entityId: log.id,
        payload: { painFlag: true },
      },
    });
  }

  const ended = await applyWorkoutOperation({
    userId,
    operation: {
      operationId: uuidv7(),
      kind: input.abandon ? "abandon_session" : "finish_session",
      entityId: start.entityId,
      payload: {
        completedAt: new Date(
          new Date(input.startedAt).getTime() + 3_600_000,
        ).toISOString(),
      },
    },
  });
  if (ended.status === "rejected")
    throw new Error(`session end refused: ${ended.message}`);
}

describe("prescriptions from logged history", () => {
  it("moves three exercises up, on hold and down from what was logged", async () => {
    const plan = await seedPlan({
      userId,
      catalog,
      startsOn: localDateIn("America/Chicago"),
    });
    const up = strengthOn(plan, 4);
    const hold = strengthOn(plan, 2);
    const deload = strengthOn(plan, 0);
    await makeBilateral([up, hold, deload]);

    // Top of the range in every set: the weight goes up, reps back to the floor.
    await performSession({
      plan,
      target: up,
      startedAt: "2026-08-11T17:00:00Z",
      loadKg: 60,
      reps: [12, 12, 12],
    });
    // One set short of the target: same weight, aim one rep higher than the low.
    await performSession({
      plan,
      target: hold,
      startedAt: "2026-08-13T17:00:00Z",
      loadKg: 60,
      reps: [10, 10, 9],
    });
    // Three misses running, the last with an unticked set: deload.
    for (const startedAt of [
      "2026-08-15T17:00:00Z",
      "2026-08-18T17:00:00Z",
      "2026-08-21T17:00:00Z",
    ]) {
      await performSession({
        plan,
        target: deload,
        startedAt,
        loadKg: 60,
        reps: startedAt.startsWith("2026-08-21") ? [12, 11, null] : [12, 11, 11],
      });
    }

    const planned = (
      await Promise.all(
        [up, hold, deload].map((target) => findPlannedExercises(target.workoutDayId)),
      )
    ).flat();
    const prescriptions = await getPrescriptions(
      userId,
      planned,
      "metric",
      contextFor(up),
    );

    // A back exercise: the heavy 5 kg step, not 2.5.
    expect(prescriptions.get(up.id)).toMatchObject({
      policy: "double",
      kind: "up",
      unit: "kg",
      weight: 65,
      reps: 8,
    });
    expect(prescriptions.get(hold.id)).toMatchObject({
      kind: "hold",
      weight: 60,
      reps: 10,
    });
    // 60 × 0.9 = 54, snapped to the 2.5 kg step.
    expect(prescriptions.get(deload.id)).toMatchObject({
      kind: "deload",
      weight: 55,
      reps: 8,
    });
    // Every planned exercise gets one, even those with no history.
    expect(prescriptions.size).toBe(planned.length);
    const untouched = planned.find((row) => row.id === plannedForDay(plan, 0)[1]?.id);
    expect(prescriptions.get(untouched!.id)?.kind).toBe("first");
  });

  it("ships inside the snapshot, in the profile's unit", async () => {
    const plan = await seedPlan({
      userId,
      catalog,
      startsOn: localDateIn("America/Chicago"),
    });
    const target = strengthOn(plan, 0);
    await makeBilateral([target]);
    await performSession({
      plan,
      target,
      startedAt: "2026-08-11T17:00:00Z",
      loadKg: 60,
      reps: [12, 12, 12],
    });

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const planned = snapshot.todayPlan?.plannedExercises.find(
      (row) => row.id === target.id,
    );

    expect(planned?.prescription).toMatchObject({
      kind: "up",
      unit: "kg",
      weight: 62.5,
      reps: 8,
    });
    expect(planned?.prescription?.why?.[0]).toContain("Top of the rep range");
  });

  it("reads a manual exercise as switched off rather than as missing", async () => {
    const plan = await seedPlan({
      userId,
      catalog,
      startsOn: localDateIn("America/Chicago"),
    });
    const target = strengthOn(plan, 0);
    // The fixture plans every exercise on double progression.
    await db
      .update(plannedExercises)
      .set({ progressionStrategy: "manual" })
      .where(eq(plannedExercises.id, target.id));

    const snapshot = await getWorkoutSnapshot(userId, NOW);
    const planned = snapshot.todayPlan?.plannedExercises.find(
      (row) => row.id === target.id,
    );

    expect(planned?.prescription).toEqual({
      policy: "off",
      kind: "off",
      unit: "kg",
      weight: null,
      reps: null,
      sets: null,
      seconds: null,
      why: null,
    });
  });

  it("has nothing to compute for a day with no planned exercises", async () => {
    // Nothing planned, nothing queried: the map comes back empty rather than
    // the history query being asked about an empty list.
    expect(
      (await getPrescriptions(userId, [], "metric", { dayName: null, now: NOW })).size,
    ).toBe(0);
  });

  it("speaks pounds to an imperial lifter, on the pound plate step", async () => {
    const plan = await seedPlan({
      userId,
      catalog,
      startsOn: localDateIn("America/Chicago"),
    });
    const target = strengthOn(plan, 0);
    await makeBilateral([target]);
    await performSession({
      plan,
      target,
      startedAt: "2026-08-11T17:00:00Z",
      loadKg: 60,
      reps: [12, 12, 12],
    });

    const planned = await findPlannedExercises(target.workoutDayId);
    const prescription = (
      await getPrescriptions(userId, planned, "imperial", contextFor(target))
    ).get(target.id);

    // 60 kg is 132.3 lb; a chest lift steps 5 lb, so 137.3 snaps to 135 — the
    // engine works in the lifter's unit, it does not convert a kilogram answer.
    expect(prescription).toMatchObject({ kind: "up", unit: "lb", weight: 135 });
  });

  it("holds rather than progresses after a session with pain flagged", async () => {
    const plan = await seedPlan({
      userId,
      catalog,
      startsOn: localDateIn("America/Chicago"),
    });
    const target = strengthOn(plan, 0);
    await makeBilateral([target]);
    // A clean session at 60 earned 62.5; the session at 62.5 hurt.
    await performSession({
      plan,
      target,
      startedAt: "2026-08-11T17:00:00Z",
      loadKg: 60,
      reps: [12, 12, 12],
    });
    await performSession({
      plan,
      target,
      startedAt: "2026-08-13T17:00:00Z",
      loadKg: 62.5,
      reps: [12, 12, 12],
      painFlag: true,
    });

    const planned = await findPlannedExercises(target.workoutDayId);
    const prescription = (
      await getPrescriptions(userId, planned, "metric", contextFor(target))
    ).get(target.id);

    // Every set was clean, so the engine alone would say up again; pain says hold.
    expect(prescription).toMatchObject({ kind: "hold", weight: 62.5, reps: 8 });
    expect(prescription?.why?.[0]).toContain("Pain was flagged");
  });
});

describe("prescriptions that listen to how the last set felt", () => {
  const DAY_MS = 86_400_000;
  /** A workout start `days` away from the instant the taps shipped. */
  const around = (days: number): string =>
    new Date(
      Date.parse(FEEL_TAPS_SINCE) + days * DAY_MS + 17 * 3_600_000,
    ).toISOString();
  /**
   * A workout start `days` before now: after the taps shipped (true for any
   * clock from the second day after them) and never in the future, which the
   * server refuses for a start.
   */
  const daysAgo = (days: number): string =>
    new Date(Date.now() - days * DAY_MS).toISOString();

  async function setup() {
    const plan = await seedPlan({
      userId,
      catalog,
      startsOn: localDateIn("America/Chicago"),
    });
    const target = strengthOn(plan, 0);
    await makeBilateral([target]);
    return { plan, target };
  }

  async function prescriptionFor(target: SeededPlannedExercise) {
    const planned = await findPlannedExercises(target.workoutDayId);
    return (await getPrescriptions(userId, planned, "metric", contextFor(target))).get(
      target.id,
    );
  }

  it("drops one step after two clean workouts that ended Hard, once the taps exist", async () => {
    const { plan, target } = await setup();
    for (const startedAt of [daysAgo(2), daysAgo(1)]) {
      await performSession({
        plan,
        target,
        startedAt,
        loadKg: 60,
        reps: [12, 12, 12],
        lastSetRir: 0,
      });
    }

    const prescription = await prescriptionFor(target);
    expect(prescription).toMatchObject({ kind: "deload", weight: 57.5, reps: 12 });
    expect(prescription?.why).toEqual([FEEL_DROP_WHY, 2.5, "kg"]);
  });

  it("holds after one clean workout that ended Hard", async () => {
    const { plan, target } = await setup();
    await performSession({
      plan,
      target,
      startedAt: daysAgo(2),
      loadKg: 60,
      reps: [12, 12, 12],
      lastSetRir: 0,
    });

    const prescription = await prescriptionFor(target);
    expect(prescription).toMatchObject({ kind: "hold", weight: 60, reps: 12 });
    expect(prescription?.why).toEqual([FEEL_HOLD_WHY]);
  });

  it("goes up on Right, Easy and no tap, as before", async () => {
    for (const lastSetRir of [2, 4, undefined]) {
      await resetWorkouts();
      const { plan, target } = await setup();
      await performSession({
        plan,
        target,
        startedAt: daysAgo(2),
        loadKg: 60,
        reps: [12, 12, 12],
        ...(lastSetRir === undefined ? {} : { lastSetRir }),
      });
      expect(await prescriptionFor(target), String(lastSetRir)).toMatchObject({
        kind: "up",
        weight: 62.5,
      });
    }
  });

  it("ignores the same ratings logged before the taps shipped", async () => {
    const { plan, target } = await setup();
    // What the old logger left behind: RIR 0 copied onto every workout.
    for (const startedAt of [around(-6), around(-4)]) {
      await performSession({
        plan,
        target,
        startedAt,
        loadKg: 60,
        reps: [12, 12, 12],
        lastSetRir: 0,
      });
    }

    expect(await prescriptionFor(target)).toMatchObject({ kind: "up", weight: 62.5 });
  });

  it("does not count a Hard tap from an abandoned workout", async () => {
    const { plan, target } = await setup();
    await performSession({
      plan,
      target,
      startedAt: daysAgo(2),
      loadKg: 60,
      reps: [12, 12, 12],
      lastSetRir: 0,
    });
    await performSession({
      plan,
      target,
      startedAt: daysAgo(1),
      loadKg: 60,
      reps: [12, 12, 12],
      lastSetRir: 0,
      abandon: true,
    });

    // Only the finished workout is history: one Hard, so a hold, not a drop.
    const prescription = await prescriptionFor(target);
    expect(prescription).toMatchObject({ kind: "hold", weight: 60 });
    expect(prescription?.why).toEqual([FEEL_HOLD_WHY]);
  });
});

describe("prescriptions after a workout logged outside the plan", () => {
  async function setup() {
    const plan = await seedPlan({
      userId,
      catalog,
      startsOn: localDateIn("America/Chicago"),
    });
    const target = strengthOn(plan, 0);
    await makeBilateral([target]);
    return { plan, target };
  }

  async function prescriptionFor(target: SeededPlannedExercise) {
    const planned = await findPlannedExercises(target.workoutDayId);
    return (await getPrescriptions(userId, planned, "metric", contextFor(target))).get(
      target.id,
    );
  }

  /** One finished workout of just this exercise, started the way the phone starts one. */
  async function performFreestyle(input: {
    target: SeededPlannedExercise;
    startedAt: string;
    loadKg: number;
    reps: number;
    painFlag?: boolean;
  }): Promise<void> {
    const session = materializeFreestyleSession(
      [
        {
          id: input.target.exerciseId,
          modality: input.target.modality,
          laterality: input.target.laterality,
        },
      ],
      { now: new Date(input.startedAt), timezone: "America/Chicago" },
    );
    const start = workoutOperationSchema.options[0].parse({
      operationId: uuidv7(),
      kind: "start_session",
      entityId: session.sessionId,
      payload: session.payload,
    });
    const started = await applyWorkoutOperation({ userId, operation: start });
    if (started.status === "rejected") {
      throw new Error(`freestyle start refused: ${started.message}`);
    }

    const log = start.payload.exerciseLogs[0]!;
    const setId = log.setLogs[0]!.id;
    const operations = [
      {
        operationId: uuidv7(),
        kind: "complete_set" as const,
        entityId: setId,
        payload: {
          completedAt: new Date(Date.parse(input.startedAt) + 60_000).toISOString(),
          reps: input.reps,
          loadKg: input.loadKg,
        },
      },
      ...(input.painFlag
        ? [
            {
              operationId: uuidv7(),
              kind: "flag_pain" as const,
              entityId: log.id,
              payload: { painFlag: true },
            },
          ]
        : []),
      {
        operationId: uuidv7(),
        kind: "finish_session" as const,
        entityId: start.entityId,
        payload: {
          completedAt: new Date(Date.parse(input.startedAt) + 3_600_000).toISOString(),
        },
      },
    ];
    for (const operation of operations) {
      const outcome = await applyWorkoutOperation({ userId, operation });
      if (outcome.status === "rejected") {
        throw new Error(`${operation.kind} refused: ${outcome.message}`);
      }
    }
  }

  it("keeps the prescription a planned row had, whatever the freestyle workout lifted", async () => {
    const { plan, target } = await setup();
    await performSession({
      plan,
      target,
      startedAt: "2026-08-11T17:00:00Z",
      loadKg: 60,
      reps: [12, 12, 12],
    });
    const before = await prescriptionFor(target);
    // The planned history alone earns a step up.
    expect(before?.kind).toBe("up");

    // A far lighter, shorter workout of the same lift, later. Were it graded
    // against the plan it would read as a miss and pull the target down.
    await performFreestyle({
      target,
      startedAt: "2026-08-13T17:00:00Z",
      loadKg: 20,
      reps: 3,
    });

    expect(await prescriptionFor(target)).toEqual(before);
  });

  it("holds, and never goes up, when a freestyle workout is a row's only history", async () => {
    const { target } = await setup();
    // A perfect workout by any plan's measure.
    await performFreestyle({
      target,
      startedAt: "2026-08-13T17:00:00Z",
      loadKg: 60,
      reps: 12,
    });

    const prescription = await prescriptionFor(target);

    expect(prescription).toMatchObject({ kind: "hold", weight: null });
    expect(prescription?.kind).not.toBe("up");
  });

  it("holds a planned lift when pain was flagged on a freestyle workout of it", async () => {
    const { plan, target } = await setup();
    await performSession({
      plan,
      target,
      startedAt: "2026-08-11T17:00:00Z",
      loadKg: 60,
      reps: [12, 12, 12],
    });
    expect((await prescriptionFor(target))?.kind).toBe("up");

    await performFreestyle({
      target,
      startedAt: "2026-08-13T17:00:00Z",
      loadKg: 60,
      reps: 12,
      painFlag: true,
    });

    const prescription = await prescriptionFor(target);
    expect(prescription?.kind).toBe("hold");
    expect(prescription?.why?.[0]).toContain("Pain was flagged");
  });
});
