import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type { PlanDraftDay } from "@/domain/planning/contract";
import { poolLookup } from "@/domain/planning/fill-to-budget";
import { classifyDay } from "@/domain/planning/muscle-coverage";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { rewriteProposalSchema } from "@/lib/cycles/rewrite-proposal";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { db, pool } from "@/server/db/client";
import {
  equipment,
  exercises,
  planDrafts,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import { applyPlanChange, previewPlanControl } from "@/server/services/plan-controls";
import { loadPlanningContext } from "@/server/services/planning-context";
import { generateRewrite } from "@/server/services/plan-rewrite";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";
import { asChestOnlyDay, seedShoulderAndTricepsLifts } from "../fixtures/group-lifts";
import { makeDeferrable } from "../fixtures/time-budget-start";
import { seedSessionWithSets } from "../fixtures/session-with-sets";
import {
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";

/**
 * A rewrite that is asked to open on a named session, against real Postgres.
 *
 * The owner's case: a plan that opens on a Friday, a rewrite asked on the
 * Thursday of the second week (offset 6) to "start with Pull", and a planner
 * whose week has Pull on its first day, a Friday. The week is laid across the
 * plan by weekday, so without the guarantee Pull lands on offset 7 and the
 * session left over lands on today. What has to hold is that the first
 * workout the rewrite replaces carries the named session, the other redrawn
 * sessions follow in the planner's order, and no rest day moves.
 */

const TIMEZONE = "America/Chicago";
/** A Friday. */
const START = "2026-10-16";
const DAY_COUNT = 17;
/** The following Thursday at noon in Chicago: offset 6. */
const NOW = new Date("2026-10-22T17:00:00Z");
const TODAY = "2026-10-22";
/** Friday, Sunday and Thursday train; every other day of the week rests. */
const TRAINING_OFFSETS = [0, 2, 6, 7, 9, 13, 14, 16];
/** The plan's own names, one per weekday of the week. */
const PLAN_NAMES = new Map([
  [0, "Pull"],
  [2, "Legs"],
  [6, "Push"],
]);
/** What the planner calls its sessions, Pull first as the owner's did. */
const PLANNER_NAMES = new Map([
  [0, "Pull A"],
  [2, "Legs A"],
  [6, "Push A"],
]);
const REWRITTEN = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const REST_OFFSETS = [8, 10, 11, 12, 15];

let userId: string;
let plan: SeededPlan;
let catalog: Awaited<ReturnType<typeof seedCatalog>>;
let now = NOW;
let today = TODAY;

/** The plan as the owner has it: a Friday start, named by weekday. */
async function seedScenario(
  scenario: {
    dayCount?: number;
    trainingOffsets?: readonly number[];
    names?: ReadonlyMap<number, string>;
  } = {},
) {
  const trainingOffsets = scenario.trainingOffsets ?? TRAINING_OFFSETS;
  const names = scenario.names ?? PLAN_NAMES;
  await resetWorkouts();
  const owned = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const item of EQUIPMENT_ITEMS.slice(0, 3)) {
    const row = owned.find((candidate) => candidate.slug === item.slug);
    if (!row) throw new Error(`fixture has no equipment ${item.slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
  plan = await seedPlan({
    userId,
    catalog,
    startsOn: START,
    dayCount: scenario.dayCount ?? DAY_COUNT,
    trainingOffsets,
  });
  for (const offset of trainingOffsets) {
    await db
      .update(workoutDays)
      .set({ name: names.get(offset % 7) ?? "Training day" })
      .where(eq(workoutDays.id, plan.dayIdByOffset[offset]!));
  }
}

beforeEach(async () => {
  resetRateLimits();
  resetAiGateway();
  now = NOW;
  today = TODAY;
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();
  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "plan-rewrite-start-with",
    displayName: "Rewrite start-with owner",
  });
  const weekdays = [0, 2, 6].map((offset) =>
    new Date(Date.parse(`${START}T00:00:00Z`) + offset * 86_400_000).getUTCDay(),
  );
  await db.insert(userProfiles).values({
    userId,
    timezone: TIMEZONE,
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: weekdays,
    workoutsPerWeek: 3,
    maxWorkoutMinutes: 90,
    onboardedAt: new Date(),
  });
  await db.update(exercises).set({ laterality: "bilateral" });
  await seedScenario();
});

afterEach(() => {
  resetAiGateway();
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

/** The planner, its week named as the owner's was: Pull A on the Friday. */
function bindPlanner(names: ReadonlyMap<number, string> = PLANNER_NAMES) {
  const gateway = new FakeGateway({ runs: aiRunWriter });
  const plannerOwn = gateway.generateWorkoutPlan.bind(gateway);
  const asked = vi
    .spyOn(gateway, "generateWorkoutPlan")
    .mockImplementation(async (input) => {
      const result = await plannerOwn(input);
      if (result.outcome !== "ok") return result;
      const days = result.data.days.map((day) => {
        const name = names.get(day.dayOffset % 7);
        return day.isRest || name === undefined ? day : { ...day, name };
      });
      return { ...result, data: { ...result.data, days } };
    });
  setAiGatewayForTests(gateway);
  return asked;
}

async function liveRevision(): Promise<number> {
  const [cycle] = await db
    .select({ revision: trainingCycles.revision })
    .from(trainingCycles)
    .where(eq(trainingCycles.id, plan.cycleId));
  return cycle!.revision;
}

async function recordRewrite(intent: { wish?: string; startWith?: string } = {}) {
  const preview = await previewPlanControl(
    userId,
    plan.cycleId,
    {
      kind: "rewrite",
      expectedRevision: await liveRevision(),
      requestedDate: today,
    },
    now,
  );
  if (!preview.ok) throw new Error(`Expected a rewrite preview, got ${preview.reason}`);
  const requestId = uuidv7();
  await recordPlanChangeRequest(userId, {
    schemaVersion: 1,
    requestId,
    cycleId: plan.cycleId,
    kind: "rewrite",
    expectedRevision: preview.preview.expectedRevision,
    contextHash: preview.preview.contextHash,
    requestedDate: preview.preview.today,
    ...(intent.wish === undefined ? {} : { wish: intent.wish }),
    ...(intent.startWith === undefined ? {} : { startWith: intent.startWith }),
  });
  return {
    requestId,
    approval: {
      requestId,
      expectedRevision: preview.preview.expectedRevision,
      contextHash: preview.preview.contextHash,
      acknowledgeAvailabilityException: false,
    },
  };
}

async function generated(requestId: string) {
  const outcome = await generateRewrite(
    userId,
    plan.cycleId,
    { requestId, regenerate: false },
    now,
  );
  if (!outcome.ok) throw new Error(`Expected a rewrite draft, got ${outcome.reason}`);
  return outcome;
}

async function envelopeOf(draftId: string) {
  const [draft] = await db
    .select({ payload: planDrafts.payload })
    .from(planDrafts)
    .where(eq(planDrafts.id, draftId));
  return rewriteProposalSchema.parse(draft!.payload);
}

/** What a rewrite drafted for each offset: the name, whether it rests, and its exercises. */
async function draftedDays(intent: { wish?: string; startWith?: string }) {
  const { requestId, approval } = await recordRewrite(intent);
  const outcome = await generated(requestId);
  const envelope = await envelopeOf(outcome.draftId);
  return {
    approval,
    outcome,
    envelope,
    byOffset: new Map(
      envelope.days.map((day) => [
        day.dayOffset,
        {
          name: day.name,
          isRest: day.isRest,
          exerciseIds: day.exercises.map((exercise) => exercise.exerciseId),
        },
      ]),
    ),
  };
}

const namesAt = (
  byOffset: Awaited<ReturnType<typeof draftedDays>>["byOffset"],
  offsets: readonly number[],
) => offsets.map((offset) => byOffset.get(offset)?.name);

describe("a rewrite that starts with a named session", () => {
  it("shows the planner's own order puts Pull on the Friday and the session left over on today", async () => {
    const asked = bindPlanner();

    const { byOffset, outcome, envelope } = await draftedDays({});

    expect(asked).toHaveBeenCalledTimes(1);
    expect(outcome.source).toBe("model");
    expect(envelope.rewritableOffsets).toEqual(REWRITTEN);
    expect(namesAt(byOffset, [6, 7, 9])).toEqual(["Push A", "Pull A", "Legs A"]);
  });

  it("opens today on the named session, the others following in the planner's order, and moves no rest day", async () => {
    bindPlanner();
    const own = await draftedDays({});
    const { byOffset, outcome, envelope } = await draftedDays({ startWith: "Pull" });

    expect(outcome.source).toBe("model");
    expect(outcome.startWithUnmet).toBeUndefined();
    expect(envelope.startWithUnmet).toBeUndefined();
    expect(envelope.rewritableOffsets).toEqual(REWRITTEN);
    // Today, a Thursday: Pull, then Legs and Push as the planner ordered them.
    // Every week repeats it.
    expect(namesAt(byOffset, [6, 7, 9])).toEqual(["Pull A", "Legs A", "Push A"]);
    expect(namesAt(byOffset, [13, 14, 16])).toEqual(["Pull A", "Legs A", "Push A"]);
    // Rest days are the plan's, still rest and still without work.
    for (const offset of REST_OFFSETS) {
      expect(byOffset.get(offset)).toMatchObject({ isRest: true, exerciseIds: [] });
    }
    expect(envelope.days.map((day) => day.isRest)).toEqual(
      REWRITTEN.map((offset) => !TRAINING_OFFSETS.includes(offset)),
    );
    // The sessions are the planner's own, whole: Pull on today is the Pull the
    // planner wrote for the Friday, not a copy of another day.
    expect(byOffset.get(6)?.exerciseIds).toEqual(own.byOffset.get(7)?.exerciseIds);
    expect(byOffset.get(7)?.exerciseIds).toEqual(own.byOffset.get(9)?.exerciseIds);
    expect(byOffset.get(9)?.exerciseIds).toEqual(own.byOffset.get(6)?.exerciseIds);
  });

  it("writes the opening session onto today when the rewrite is approved", async () => {
    bindPlanner();
    const { approval, envelope } = await draftedDays({ startWith: "Pull" });

    const applied = await applyPlanChange(userId, plan.cycleId, approval, now);

    expect(applied).toMatchObject({ ok: true, result: { kind: "rewrite" } });
    const [today] = await db
      .select({ id: workoutDays.id, name: workoutDays.name })
      .from(workoutDays)
      .where(and(eq(workoutDays.cycleId, plan.cycleId), eq(workoutDays.dayOffset, 6)));
    expect(today!.name).toBe("Pull A");
    const stored = await db
      .select({ exerciseId: plannedExercises.exerciseId })
      .from(plannedExercises)
      .where(eq(plannedExercises.workoutDayId, today!.id));
    expect(stored.map((row) => row.exerciseId).sort()).toEqual(
      envelope.days
        .find((day) => day.dayOffset === 6)!
        .exercises.map((exercise) => exercise.exerciseId)
        .sort(),
    );
  });

  it("opens on the first training day after today when today's workout was already opened", async () => {
    bindPlanner();
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[6]!,
      exerciseId: plannedForDay(plan, 6)[0]!.exerciseId,
      status: "abandoned",
      completedSets: 0,
    });

    const { byOffset, envelope } = await draftedDays({ startWith: "Legs" });

    expect(envelope.rewritableOffsets).toEqual(REWRITTEN.slice(1));
    // The Friday is the first day the rewrite replaces that trains.
    expect(namesAt(byOffset, [7, 9])).toEqual(["Legs A", "Push A"]);
    expect(namesAt(byOffset, [13, 14, 16])).toEqual(["Pull A", "Legs A", "Push A"]);
    expect(byOffset.has(6)).toBe(false);
  });

  it("tells the planner which offset the rewrite starts from", async () => {
    const asked = bindPlanner();

    await draftedDays({ startWith: "Pull" });

    expect(asked.mock.calls[0]![0]).toMatchObject({
      rewrite: true,
      rewriteFromOffset: 6,
      startsOn: START,
    });
  });

  it("tells the planner the first workout it replaces, not a rest day before it", async () => {
    // The Wednesday: a rest day, so the rewrite takes it and the Thursday after it.
    now = new Date("2026-10-21T17:00:00Z");
    today = "2026-10-21";
    const asked = bindPlanner();

    const { envelope } = await draftedDays({ startWith: "Pull" });

    expect(envelope.rewritableOffsets[0]).toBe(5);
    expect(asked.mock.calls[0]![0]).toMatchObject({ rewriteFromOffset: 6 });
  });

  it("keeps the planner's order and says so when no session carries the name", async () => {
    bindPlanner();

    const { byOffset, outcome, envelope } = await draftedDays({ startWith: "Arms" });

    expect(outcome.startWithUnmet).toEqual({ requested: "Arms", actual: "Push A" });
    expect(envelope.startWithUnmet).toEqual({ requested: "Arms", actual: "Push A" });
    expect(outcome.source).toBe("model");
    expect(namesAt(byOffset, [6, 7, 9])).toEqual(["Push A", "Pull A", "Legs A"]);
  });

  it("hands the same note back when the waiting draft is read again", async () => {
    bindPlanner();
    const { requestId } = await recordRewrite({ startWith: "Arms" });
    await generated(requestId);

    const again = await generateRewrite(
      userId,
      plan.cycleId,
      { requestId, regenerate: false },
      now,
    );

    expect(again).toMatchObject({
      ok: true,
      startWithUnmet: { requested: "Arms", actual: "Push A" },
    });
  });

  it("previews the session the rewrite opens with, and only one the plan trains", async () => {
    const preview = (startWith: string) =>
      previewPlanControl(
        userId,
        plan.cycleId,
        {
          kind: "rewrite",
          expectedRevision: 0,
          requestedDate: TODAY,
          startWith,
        },
        NOW,
      );

    const named = await preview("pull");
    expect(named).toMatchObject({
      ok: true,
      preview: { kind: "rewrite", startWith: "pull" },
    });
    expect(await preview("Arms")).toMatchObject({
      ok: false,
      reason: "invalid_request",
    });
  });
});

/**
 * A planner whose week is a push, pull and legs week, taken from the
 * template's own, on the plan's three weekdays: Push on the first, Pull on the
 * second, Legs on the third. Only such a week is held to its muscle groups.
 * `names` renames the sessions by weekday, and every push day can be made
 * chest work alone, a gap the muscle-group gate refuses where it may.
 */
async function bindSplitPlanner(
  options: { names?: ReadonlyMap<number, string>; chestOnlyPush?: boolean } = {},
) {
  await seedShoulderAndTricepsLifts();
  const planning = await loadPlanningContext(userId);
  const candidates = planning!.pool.candidates;
  const lookup = poolLookup(candidates);
  const gateway = new FakeGateway({ runs: aiRunWriter });
  const plannerOwn = gateway.generateWorkoutPlan.bind(gateway);
  let kinds: PlanDraftDay[] = [];
  vi.spyOn(gateway, "generateWorkoutPlan").mockImplementation(async (input) => {
    const result = await plannerOwn(input);
    if (result.outcome !== "ok") return result;
    const split = templateFirstCycle(
      { ...input.profile, availableDays: [0, 1, 2, 3, 4, 5, 6], workoutsPerWeek: 5 },
      candidates,
      input.startsOn,
      input.dayCount,
    );
    kinds = ["Push", "Pull", "Legs"].map((name) => {
      const written = split.days.find((day) => day.name === name);
      if (written === undefined) throw new Error(`the template wrote no ${name} day`);
      return written;
    });
    const trainedBefore = new Map<number, number>();
    const days = result.data.days.map((day) => {
      if (day.isRest) return day;
      const week = Math.floor(day.dayOffset / WEEK_DAY_COUNT);
      const position = trainedBefore.get(week) ?? 0;
      trainedBefore.set(week, position + 1);
      const kind = kinds[position % kinds.length] as PlanDraftDay;
      const groups = (kind.groups ?? []).map((group) => ({
        ...group,
        id: `${group.id}-at-${String(day.dayOffset)}`,
      }));
      const written: PlanDraftDay = {
        ...kind,
        name: options.names?.get(day.dayOffset % WEEK_DAY_COUNT) ?? kind.name,
        dayOffset: day.dayOffset,
        groups,
        exercises: kind.exercises.map((row) => ({
          ...row,
          ...(row.groupId == null
            ? {}
            : { groupId: `${row.groupId}-at-${String(day.dayOffset)}` }),
        })),
      };
      return options.chestOnlyPush === true &&
        classifyDay(written.exercises, lookup) === "push"
        ? asChestOnlyDay(written, candidates, input.profile.maxWorkoutMinutes)
        : written;
    });
    return { ...result, data: { ...result.data, days } };
  });
  setAiGatewayForTests(gateway);
  return { candidates, kindDay: (index: number) => kinds[index] as PlanDraftDay };
}

describe("a rewrite named for a session of the stored plan", () => {
  it("finds the planner's session when the plan's name has a variant letter and the planner's does not", async () => {
    await seedScenario({
      names: new Map([
        [0, "Pull A"],
        [2, "Legs A"],
        [6, "Push A"],
      ]),
    });
    bindPlanner(
      new Map([
        [0, "Pull"],
        [2, "Legs"],
        [6, "Push"],
      ]),
    );

    const { byOffset, outcome } = await draftedDays({ startWith: "Pull A" });

    expect(outcome.source).toBe("model");
    expect(outcome.startWithUnmet).toBeUndefined();
    expect(namesAt(byOffset, [6, 7, 9])).toEqual(["Pull", "Legs", "Push"]);
  });

  it("opens on the planner's Pull for the first of an A and B plan's Pull days", async () => {
    await seedScenario({
      names: new Map([
        [0, "Pull A"],
        [2, "Legs A"],
        [6, "Push A"],
      ]),
    });
    // The second week's Pull is the plan's own "Pull B".
    await db
      .update(workoutDays)
      .set({ name: "Pull B" })
      .where(and(eq(workoutDays.cycleId, plan.cycleId), eq(workoutDays.dayOffset, 7)));
    bindPlanner(
      new Map([
        [0, "Pull"],
        [2, "Legs"],
        [6, "Push"],
      ]),
    );

    const { byOffset, outcome } = await draftedDays({ startWith: "Pull A" });

    expect(outcome.startWithUnmet).toBeUndefined();
    expect(namesAt(byOffset, [6, 7, 9])).toEqual(["Pull", "Legs", "Push"]);
  });

  it("finds the session by its kind when the planner named it its own way", async () => {
    await seedScenario({
      names: new Map([
        [0, "Pull A"],
        [2, "Legs A"],
        [6, "Push A"],
      ]),
    });
    const split = await bindSplitPlanner({
      names: new Map([
        [0, "Chest & Triceps"],
        [2, "Back & Biceps"],
        [6, "Quads & Glutes"],
      ]),
    });
    // The stored "Pull A" is a pull day: the rows of the template's own.
    const pull = (await splitPullDay(split)).exercises;
    const [storedPull] = await db
      .select({ id: workoutDays.id })
      .from(workoutDays)
      .where(and(eq(workoutDays.cycleId, plan.cycleId), eq(workoutDays.dayOffset, 0)));
    await db
      .delete(plannedExercises)
      .where(eq(plannedExercises.workoutDayId, storedPull!.id));
    for (const [position, row] of pull.entries()) {
      const lift = split.candidates.find(
        (entry) => entry.exerciseId === row.exerciseId,
      )!;
      await db.insert(plannedExercises).values({
        id: uuidv7(),
        workoutDayId: storedPull!.id,
        exerciseId: row.exerciseId,
        position,
        sets: 3,
        repMin: lift.modality === "isometric" ? null : 8,
        repMax: lift.modality === "isometric" ? null : 12,
        targetDurationSeconds: lift.modality === "isometric" ? 30 : null,
        restSeconds: 90,
        progressionStrategy: "double_progression",
        sourceType: "established",
      });
    }

    const { byOffset, outcome } = await draftedDays({ startWith: "Pull A" });

    expect(outcome.source).toBe("model");
    expect(outcome.startWithUnmet).toBeUndefined();
    expect(namesAt(byOffset, [6, 7, 9])).toEqual([
      "Back & Biceps",
      "Quads & Glutes",
      "Chest & Triceps",
    ]);
  });

  it("still says so when neither the name nor the kind finds a session", async () => {
    await seedScenario({
      names: new Map([
        [0, "Pull A"],
        [2, "Legs A"],
        [6, "Push A"],
      ]),
    });
    bindPlanner(
      new Map([
        [0, "Chest"],
        [2, "Quads"],
        [6, "Back"],
      ]),
    );

    const { byOffset, outcome } = await draftedDays({ startWith: "Pull A" });

    expect(outcome.startWithUnmet).toEqual({ requested: "Pull A", actual: "Back" });
    expect(namesAt(byOffset, [6, 7, 9])).toEqual(["Back", "Chest", "Quads"]);
  });
});

/** The template's pull day, once the split planner has been asked at least once. */
async function splitPullDay(split: Awaited<ReturnType<typeof bindSplitPlanner>>) {
  // The planner writes the week when it is first asked; the plan's own
  // planning context is enough to ask the template for the same one.
  const planning = await loadPlanningContext(userId);
  const week = templateFirstCycle(
    {
      ...planning!.profile,
      availableDays: [0, 1, 2, 3, 4, 5, 6],
      workoutsPerWeek: 5,
    } as Parameters<typeof templateFirstCycle>[0],
    split.candidates,
    START,
    DAY_COUNT,
  );
  const pull = week.days.find((day) => day.name === "Pull");
  if (pull === undefined) throw new Error("the template wrote no Pull day");
  return pull;
}

describe("a rewrite that cannot use the model", () => {
  /** A session too long for the budget, with a third lift the trim may drop. */
  beforeEach(async () => {
    for (const offset of TRAINING_OFFSETS) {
      await makeDeferrable(plannedForDay(plan, offset)[2]!.exerciseId);
    }
    await db.update(userProfiles).set({ maxWorkoutMinutes: 30 });
  });

  it("says the plan does not open with the name, and which session it does open with", async () => {
    const { outcome, envelope } = await draftedDays({ startWith: "Pull" });

    expect(outcome.source).toBe("trim");
    expect(outcome.startWithUnmet).toEqual({ requested: "Pull", actual: "Push" });
    expect(envelope.startWithUnmet).toEqual({ requested: "Pull", actual: "Push" });
  });

  it("says nothing when the first workout it keeps is the one named", async () => {
    const { outcome } = await draftedDays({ startWith: "push" });

    expect(outcome.source).toBe("trim");
    expect(outcome.startWithUnmet).toBeUndefined();
  });

  it("says it too when the model's week was lost and the trim answered", async () => {
    setAiGatewayForTests(new FakeGateway({ runs: aiRunWriter, failWith: "timeout" }));

    const { outcome } = await draftedDays({ startWith: "Pull" });

    expect(outcome.source).toBe("trim");
    expect(outcome.startWithUnmet).toEqual({ requested: "Pull", actual: "Push" });
  });
});

describe("a rotation that would bring a muscle-group gap into the rewrite", () => {
  const TWO_WEEKS = {
    dayCount: 14,
    trainingOffsets: [0, 2, 6, 7, 9, 13],
  } as const;

  beforeEach(async () => {
    // The last day of the plan: the only day the rewrite replaces is a
    // Thursday, and the Friday's push day, a chest-only one, is out of reach.
    now = new Date("2026-10-29T17:00:00Z");
    today = "2026-10-29";
    await seedScenario(TWO_WEEKS);
  });

  it("takes the planner's week as it is when the gap is on days the rewrite leaves alone", async () => {
    await bindSplitPlanner({ chestOnlyPush: true });

    const { byOffset, outcome } = await draftedDays({});

    expect(outcome.source).toBe("model");
    expect(namesAt(byOffset, [13])).toEqual(["Legs"]);
  });

  it("keeps the model's own week, and says so, when the rotated one would put the push day on the day it replaces", async () => {
    await bindSplitPlanner({ chestOnlyPush: true });

    const { byOffset, outcome, envelope } = await draftedDays({ startWith: "Push" });

    // Not the trim, and not a loss of the week that passed the gates.
    expect(outcome.source).toBe("model");
    expect(outcome.startWithUnmet).toEqual({ requested: "Push", actual: "Legs" });
    expect(envelope.startWithUnmet).toEqual({ requested: "Push", actual: "Legs" });
    expect(namesAt(byOffset, [13])).toEqual(["Legs"]);
  });
});
