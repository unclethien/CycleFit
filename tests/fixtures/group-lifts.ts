import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
} from "@/domain/planning/contract";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import {
  budgetCeilingMinutes,
  budgetFloorMinutes,
  timedDay,
} from "@/domain/planning/fill-to-budget";
import { db } from "@/server/db/client";
import {
  equipment,
  exerciseEquipment,
  exerciseMovementPatterns,
  exerciseMuscles,
  exerciseSources,
  exercises,
  movementPatterns,
  muscles,
} from "@/server/db/schema";

/**
 * Five training days a week starting on `weekday`: a push, pull and legs week,
 * the only kind of week the muscle-group gate looks at. A three-day plan is
 * full-body and a four-day one upper/lower, whose days have no push day to miss.
 */
export const splitWeekDays = (weekday: number): number[] =>
  [0, 1, 2, 3, 4].map((step) => (weekday + step) % 7);

/**
 * A press for the shoulders, an extension for the triceps and ten knee lifts
 * for the legs, enough that a legs day is never filled out with presses, added to the fixture catalog.
 *
 * The catalog itself holds chest, back and quadriceps lifts under a push, a
 * vertical-pull and a pattern the template does not plan from, so a push day
 * written from it can never be asked for shoulders or triceps and a legs day
 * has nothing to be written from. With these in the pool the template writes a
 * whole push, pull and legs week, and a draft that leaves the shoulders or
 * triceps out is a gap the gate can name and the template can fill. All ride
 * the barbell the suites already own. Removed with the rest of the catalog by
 * `resetCatalog`.
 */
export async function seedShoulderAndTricepsLifts(): Promise<{
  pressId: string;
  extensionId: string;
}> {
  const [source] = await db.select({ id: exerciseSources.id }).from(exerciseSources);
  const [barbell] = await db
    .select({ id: equipment.id })
    .from(equipment)
    .where(eq(equipment.slug, "barbell"));
  if (!source || !barbell) throw new Error("seed the fixture catalog first");

  const pressId = uuidv7();
  const extensionId = uuidv7();

  const muscleIds = new Map<string, string>();
  const patternIds = new Map<string, string>();
  const lift = async (
    id: string,
    name: string,
    slug: string,
    muscle: { slug: string; name: string },
    pattern: { slug: string; name: string },
  ) => {
    let muscleId = muscleIds.get(muscle.slug);
    if (muscleId === undefined) {
      muscleId = uuidv7();
      muscleIds.set(muscle.slug, muscleId);
      await db.insert(muscles).values({
        id: muscleId,
        name: muscle.name,
        slug: muscle.slug,
        region: muscle.name,
      });
    }
    let patternId = patternIds.get(pattern.slug);
    if (patternId === undefined) {
      patternId = uuidv7();
      patternIds.set(pattern.slug, patternId);
      await db
        .insert(movementPatterns)
        .values({ id: patternId, name: pattern.name, slug: pattern.slug });
    }
    await db.insert(exercises).values({
      id,
      name,
      slug,
      modality: "strength",
      difficulty: "beginner",
      mechanics: "compound",
      laterality: "bilateral",
      category: "Bodybuilding",
      bodyRegion: "Upper Body",
      active: true,
      sourceId: source.id,
      externalSourceId: slug,
      sourceVersion: "1.0",
    });
    await db
      .insert(exerciseMuscles)
      .values({ exerciseId: id, muscleId, role: "target" });
    await db.insert(exerciseEquipment).values({
      exerciseId: id,
      equipmentId: barbell.id,
      role: "primary",
      quantity: 1,
    });
    await db.insert(exerciseMovementPatterns).values({
      exerciseId: id,
      movementPatternId: patternId,
      rank: 1,
    });
  };

  await lift(
    pressId,
    "Barbell Overhead Press",
    "barbell-overhead-press",
    { slug: "shoulders", name: "Shoulders" },
    { slug: "vertical-push", name: "Vertical Push" },
  );
  await lift(
    extensionId,
    "Barbell Floor Skull Crusher",
    "barbell-floor-skull-crusher",
    { slug: "triceps", name: "Triceps" },
    { slug: "elbow-extension", name: "Elbow Extension" },
  );

  for (const [name, slug] of [
    ["Barbell Back Squat", "barbell-back-squat"],
    ["Barbell Front Squat", "barbell-front-squat"],
    ["Barbell Split Squat", "barbell-split-squat"],
    ["Barbell Walking Lunge", "barbell-walking-lunge"],
    ["Barbell Box Squat", "barbell-box-squat"],
    ["Barbell Reverse Lunge", "barbell-reverse-lunge"],
    ["Barbell Step Up", "barbell-step-up"],
    ["Barbell Goblet Squat", "barbell-goblet-squat"],
    ["Barbell Lateral Lunge", "barbell-lateral-lunge"],
    ["Barbell Pause Squat", "barbell-pause-squat"],
  ] as const) {
    await lift(
      uuidv7(),
      name,
      slug,
      { slug: "glutes", name: "Glutes" },
      { slug: "knee-dominant", name: "Knee Dominant" },
    );
  }

  return { pressId, extensionId };
}

/** One working row of `lift`, with the targets its modality takes. */
function chestRow(lift: PlanCandidate): PlanDraftExercise {
  const held = lift.modality === "isometric";
  return {
    exerciseId: lift.exerciseId,
    allowedActionId: null,
    sets: 4,
    repMin: held ? null : 8,
    repMax: held ? null : 10,
    targetDurationSeconds: held ? 30 : null,
    targetRir: held ? null : 2,
    targetRpe: null,
    restSeconds: 90,
    groupId: null,
    plannedSets: null,
    progressionStrategy: held ? "time_progression" : "double_progression",
    sourceType: "established",
    explanation: "Chest work for the day.",
  };
}

/**
 * A day rewritten as chest work alone, as many lifts as the session's share
 * holds, so the fill has no room left to quietly add a press or an extension.
 * A superset the day had is dropped with its rows.
 */
export function asChestOnlyDay(
  day: PlanDraftDay,
  pool: readonly PlanCandidate[],
  sessionMinutes: number,
): PlanDraftDay {
  const floor = budgetFloorMinutes(sessionMinutes);
  const ceiling = budgetCeilingMinutes(sessionMinutes);
  const minutesOf = (candidate: PlanDraftDay) =>
    estimateDayMinutes(timedDay(candidate, pool));

  let chest: PlanDraftDay = { ...day, groups: [], exercises: [] };
  for (const lift of pool.filter((entry) => entry.patternSlug === "horizontal-push")) {
    const next: PlanDraftDay = {
      ...chest,
      exercises: [...chest.exercises, chestRow(lift)],
    };
    if (minutesOf(next) > ceiling) break;
    chest = next;
    if (minutesOf(chest) >= floor) break;
  }
  if (chest.exercises.length === 0) throw new Error("no chest lift fits the session");
  return chest;
}
