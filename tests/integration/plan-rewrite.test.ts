import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import type * as SeedModule from "@/server/services/seed-starting-loads";
import type { PlanDraftDay } from "@/domain/planning/contract";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import { poolLookup } from "@/domain/planning/fill-to-budget";
import { classifyDay } from "@/domain/planning/muscle-coverage";
import { bucketForSlug } from "@/domain/planning/pattern-slugs";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { weekdayForOffset } from "@/domain/planning/validate-first-cycle";
import { WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { rewriteProposalSchema } from "@/lib/cycles/rewrite-proposal";
import { renderWhy } from "@/lib/progression/why-copy";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { FakeGateway, type FakeGatewayFault } from "@/server/ai/gateway/fake-gateway";
import { resetAiGateway, setAiGatewayForTests } from "@/server/ai/gateway";
import { db, pool } from "@/server/db/client";
import {
  aiRuns,
  cycleRevisions,
  exerciseGroups,
  exerciseLogs,
  setLogs,
  exercises,
  movementRestrictions,
  planChangeRequests,
  planDrafts,
  plannedExercises,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
  equipment,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { recordPlanChangeRequest } from "@/server/repositories/coach";
import { findPlannedExercises } from "@/server/repositories/cycles";
import type { RecordedPlanChange } from "@/server/services/plan-change-approval";
import {
  applyPlanChange,
  applyRecordedPlanChange,
  previewPlanControl,
} from "@/server/services/plan-controls";
import { cancelPlanChange } from "@/server/services/plan-replacement";
import { loadPlanningContext } from "@/server/services/planning-context";
import { generateRewrite } from "@/server/services/plan-rewrite";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { getPrescriptions } from "@/server/services/workout-prescriptions";
import {
  previewWorkoutRecovery,
  recoverWorkout,
} from "@/server/services/workout-recovery";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";
import { asChestOnlyDay, seedShoulderAndTricepsLifts } from "../fixtures/group-lifts";
import { addDays, localDateIn } from "../fixtures/local-dates";
import { seedSessionWithSets } from "../fixtures/session-with-sets";
import { makeDeferrable, shorterStart } from "../fixtures/time-budget-start";
import {
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  type SeededPlan,
} from "../fixtures/workout-plan";

/**
 * Rewriting the days still ahead of a started plan, against real Postgres.
 *
 * What a rewrite must never do is reach back: a day before today, a day the
 * user trained, or today once any workout was opened for it keeps every row it
 * had. What it must always do is make the old rows unusable, because a start
 * queued on another device names them. Everything that can differ between the
 * preview and the approval — the date, a set, a started workout, another
 * approved change — closes the request instead of writing.
 */

const signedInUser = { id: "", displayName: "Rewrite fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () => Promise.resolve({ ok: true, user: signedInUser }),
}));
const seeding = vi.hoisted(() => ({ fail: false }));
vi.mock("@/server/services/seed-starting-loads", async (importOriginal) => {
  const actual = await importOriginal<typeof SeedModule>();
  return {
    ...actual,
    seedStartingLoads: (...args: Parameters<typeof actual.seedStartingLoads>) =>
      seeding.fail
        ? Promise.reject(new Error("history query failed"))
        : actual.seedStartingLoads(...args),
  };
});
const rewriteRoute = await import("@/app/api/cycles/[cycleId]/changes/rewrite/route");

const TIMEZONE = "America/Chicago";
const NOW = new Date();
const TODAY = localDateIn(TIMEZONE, NOW);
/** Today is the fourth training day, offset 7; days 7, 9 and 11 are still to come. */
const TODAY_OFFSET = 7;
const START = addDays(TODAY, -TODAY_OFFSET);
const REWRITABLE_WORKOUTS = [7, 9, 11];
const REWRITABLE_OFFSETS = [7, 8, 9, 10, 11, 12, 13];

let userId: string;
let plan: SeededPlan;
let catalog: Awaited<ReturnType<typeof seedCatalog>>;
/** The session length the user chose, one minute over the trimmed days. */
let budget: number;

/** The pattern a seeded exercise is ranked under, as the planner reads it. */
function slugOf(exerciseId: string, deferrable: ReadonlySet<string>): string {
  if (deferrable.has(exerciseId)) return "squat";
  return catalog.specByIndex[catalog.idByIndex.indexOf(exerciseId)]!.patternSlug;
}

/** What a stored day takes, worked out from the seed alone. */
function minutesOf(
  rows: {
    exerciseId: string;
    groupId?: string | null;
    sets: number;
    repMin: number | null;
    repMax: number | null;
  }[],
  deferrable: ReadonlySet<string>,
  groups: { id: string; kind: "superset"; restSecondsAfter: number }[] = [],
): number {
  return estimateDayMinutes({
    groups,
    exercises: rows.map((row) => ({
      groupId: row.groupId ?? null,
      sets: row.sets,
      repMin: row.repMin,
      repMax: row.repMax,
      targetDurationSeconds: row.repMin === null ? 60 : null,
      restSeconds: 120,
      laterality: "bilateral",
      patternBucket: bucketForSlug(slugOf(row.exerciseId, deferrable)),
    })),
  });
}

async function equip(...slugs: string[]): Promise<void> {
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const slug of slugs) {
    const row = rows.find((candidate) => candidate.slug === slug);
    if (!row) throw new Error(`fixture has no equipment ${slug}`);
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }
}

beforeEach(async () => {
  resetRateLimits();
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  catalog = await seedCatalog();
  userId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values({
    id: userId,
    username: "plan-rewrite-1",
    displayName: "Rewrite owner",
  });
  await db.insert(userProfiles).values({
    userId,
    timezone: TIMEZONE,
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: [0, 1, 2, 3, 4, 5, 6],
    maxWorkoutMinutes: 60,
    onboardedAt: new Date(),
  });
  await equip(
    EQUIPMENT_ITEMS[0].slug,
    EQUIPMENT_ITEMS[1].slug,
    EQUIPMENT_ITEMS[2].slug,
  );
  // Two-sided throughout, so a day's length is the same whichever way the
  // planner and the estimator each read an exercise.
  await db.update(exercises).set({ laterality: "bilateral" });

  plan = await seedPlan({ userId, catalog, startsOn: START });
  // A start mints one set row per side, so the fixture's rows follow the update above.
  for (const row of plan.planned) row.laterality = "bilateral";
  const deferred = new Set<string>();
  for (const offset of REWRITABLE_WORKOUTS) {
    const trailing = plannedForDay(plan, offset)[2]!;
    await makeDeferrable(trailing.exerciseId);
    deferred.add(trailing.exerciseId);
  }
  const trimmedMinutes = REWRITABLE_WORKOUTS.map((offset) =>
    minutesOf(plannedForDay(plan, offset).slice(0, 2), deferred),
  );
  budget = Math.max(...trimmedMinutes) + 1;
  for (const offset of REWRITABLE_WORKOUTS) {
    // The fixture only means anything while the third exercise does not fit.
    expect(minutesOf(plannedForDay(plan, offset), deferred)).toBeGreaterThan(budget);
  }
  await db
    .update(userProfiles)
    .set({ maxWorkoutMinutes: budget })
    .where(eq(userProfiles.userId, userId));
});

afterAll(async () => {
  await resetWorkouts();
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

// --- helpers -----------------------------------------------------------------

async function liveRevision(): Promise<number> {
  const [cycle] = await db
    .select({ revision: trainingCycles.revision })
    .from(trainingCycles)
    .where(eq(trainingCycles.id, plan.cycleId));
  return cycle!.revision;
}

async function recordRewrite(wish?: string) {
  const preview = await previewPlanControl(
    userId,
    plan.cycleId,
    { kind: "rewrite", expectedRevision: await liveRevision(), requestedDate: TODAY },
    NOW,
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
    ...(wish === undefined ? {} : { wish }),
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

async function generated(requestId: string, regenerate = false) {
  const outcome = await generateRewrite(
    userId,
    plan.cycleId,
    { requestId, regenerate },
    NOW,
  );
  if (!outcome.ok) throw new Error(`Expected a rewrite draft, got ${outcome.reason}`);
  return outcome;
}

/** A recorded rewrite with its draft written, ready to approve. */
async function readyRewrite() {
  const recorded = await recordRewrite();
  const draft = await generated(recorded.requestId);
  return { ...recorded, draft };
}

async function approve(
  approval: Awaited<ReturnType<typeof recordRewrite>>["approval"],
  at = NOW,
) {
  return applyPlanChange(userId, plan.cycleId, approval, at);
}

async function requestRow(requestId: string) {
  const [row] = await db
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.requestId, requestId),
      ),
    );
  return row!;
}

async function draftStatus(draftId: string) {
  const [row] = await db
    .select({ status: planDrafts.status })
    .from(planDrafts)
    .where(eq(planDrafts.id, draftId));
  return row?.status;
}

/** Every stored column of the named days, their groups and their exercises. */
async function snapshotOf(offsets: readonly number[]) {
  const days = await db
    .select()
    .from(workoutDays)
    .where(
      and(
        eq(workoutDays.cycleId, plan.cycleId),
        inArray(workoutDays.dayOffset, [...offsets]),
      ),
    )
    .orderBy(asc(workoutDays.dayOffset));
  const ids = days.map((day) => day.id);
  return {
    days,
    groups: await db
      .select()
      .from(exerciseGroups)
      .where(inArray(exerciseGroups.workoutDayId, ids))
      .orderBy(asc(exerciseGroups.id)),
    exercises: await db
      .select()
      .from(plannedExercises)
      .where(inArray(plannedExercises.workoutDayId, ids))
      .orderBy(asc(plannedExercises.workoutDayId), asc(plannedExercises.position)),
  };
}

/**
 * Puts a superset on the first two lifts of workout days 7 and 9 and another on
 * the last two of day 11, so a rewrite has groups to carry across: the first
 * two survive the trim, the third leaves with its trailing unit.
 *
 * A pair shares its rest, so the days run shorter than the ungrouped fixture
 * and the session length is lowered to the point where days 7 and 9 lose only
 * their third lift and day 11 loses its whole pair.
 */
async function seedSupersets() {
  const kept = { id: uuidv7(), dayOffset: 7, positions: [0, 1] };
  const keptToo = { id: uuidv7(), dayOffset: 9, positions: [0, 1] };
  const dropped = { id: uuidv7(), dayOffset: 11, positions: [1, 2] };
  const deferred = new Set<string>();
  for (const offset of REWRITABLE_WORKOUTS) {
    deferred.add(plannedForDay(plan, offset)[2]!.exerciseId);
  }
  // The pair on day 11 only leaves together if neither member is protected.
  const pairedLift = plannedForDay(plan, dropped.dayOffset)[1]!;
  await makeDeferrable(pairedLift.exerciseId);
  deferred.add(pairedLift.exerciseId);

  let fullest = Infinity;
  let shortest = 0;
  for (const [index, group] of [kept, keptToo, dropped].entries()) {
    const rows = plannedForDay(plan, group.dayOffset);
    const members = rows.filter((row) => group.positions.includes(row.position));
    await db.insert(exerciseGroups).values({
      id: group.id,
      workoutDayId: plan.dayIdByOffset[group.dayOffset]!,
      kind: "superset",
      label: "A",
      rounds: 3,
      restSecondsAfter: 90,
      position: index,
    });
    await db
      .update(plannedExercises)
      .set({ groupId: group.id })
      .where(
        inArray(
          plannedExercises.id,
          members.map((row) => row.id),
        ),
      );
    const grouped = rows.map((row) => ({
      ...row,
      groupId: members.includes(row) ? group.id : null,
    }));
    const pair = [{ id: group.id, kind: "superset" as const, restSecondsAfter: 90 }];
    fullest = Math.min(fullest, minutesOf(grouped, deferred, pair));
    const remaining = group === dropped ? grouped.slice(0, 1) : grouped.slice(0, 2);
    shortest = Math.max(shortest, minutesOf(remaining, deferred, pair));
  }

  const sessionMinutes = fullest - 1;
  expect(sessionMinutes).toBeGreaterThanOrEqual(shortest);
  await db
    .update(userProfiles)
    .set({ maxWorkoutMinutes: sessionMinutes })
    .where(eq(userProfiles.userId, userId));
  return { kept, keptToo, dropped };
}

async function draftEnvelope(draftId: string) {
  const [draft] = await db
    .select({ payload: planDrafts.payload })
    .from(planDrafts)
    .where(eq(planDrafts.id, draftId));
  return rewriteProposalSchema.parse(draft!.payload);
}

const ALL_OFFSETS = Array.from({ length: 14 }, (_unused, offset) => offset);
const HISTORY_OFFSETS = [0, 1, 2, 3, 4, 5, 6];

function idsOfRows(rows: { id: string }[]): string[] {
  return rows.map((row) => row.id);
}

async function startOf(offset: number, revision?: number) {
  const operation = buildStartSession({ plan, dayOffset: offset });
  return workoutOperationSchema.options[0].parse({
    ...operation,
    payload: {
      ...operation.payload,
      startedAt: NOW.toISOString(),
      planRevision: revision ?? (await liveRevision()),
      plannedFor: addDays(START, offset),
    },
  });
}

/** Every stored column of a session's exercise logs and their sets. */
async function logsOfSession(sessionId: string) {
  const exerciseRows = await db
    .select()
    .from(exerciseLogs)
    .where(eq(exerciseLogs.sessionId, sessionId))
    .orderBy(asc(exerciseLogs.position));
  return {
    exerciseLogs: exerciseRows,
    setLogs: await db
      .select()
      .from(setLogs)
      .where(
        inArray(
          setLogs.exerciseLogId,
          exerciseRows.map((row) => row.id),
        ),
      )
      .orderBy(asc(setLogs.exerciseLogId), asc(setLogs.setNumber)),
  };
}

async function sessionsOnPlan() {
  return db
    .select()
    .from(workoutSessions)
    .where(eq(workoutSessions.cycleId, plan.cycleId));
}

// --- preview -----------------------------------------------------------------

describe("previewing a rewrite", () => {
  it("names the workouts from today on and says today is among them", async () => {
    const preview = await previewPlanControl(
      userId,
      plan.cycleId,
      { kind: "rewrite", expectedRevision: await liveRevision(), requestedDate: TODAY },
      NOW,
    );

    expect(preview).toMatchObject({
      ok: true,
      preview: {
        kind: "rewrite",
        today: TODAY,
        includesToday: true,
        budgetMinutes: budget,
      },
    });
    if (!preview.ok || preview.preview.kind !== "rewrite") return;
    expect(preview.preview.dates.map((date) => date.dayOffset)).toEqual(
      REWRITABLE_WORKOUTS,
    );
    expect(preview.preview.dates.map((date) => date.date)).toEqual(
      REWRITABLE_WORKOUTS.map((offset) => addDays(START, offset)),
    );
  });

  it("leaves today out once any workout, even a discarded one, was opened for it", async () => {
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[TODAY_OFFSET]!,
      exerciseId: plannedForDay(plan, TODAY_OFFSET)[0]!.exerciseId,
      status: "abandoned",
      completedSets: 0,
    });

    const preview = await previewPlanControl(
      userId,
      plan.cycleId,
      { kind: "rewrite", expectedRevision: await liveRevision(), requestedDate: TODAY },
      NOW,
    );

    if (!preview.ok || preview.preview.kind !== "rewrite")
      throw new Error("no preview");
    expect(preview.preview.includesToday).toBe(false);
    expect(preview.preview.dates.map((date) => date.dayOffset)).toEqual([9, 11]);
  });

  it("leaves out a later day the user already trained but keeps one that was only discarded", async () => {
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[9]!,
      exerciseId: plannedForDay(plan, 9)[0]!.exerciseId,
      status: "completed",
      completedSets: 2,
    });
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[11]!,
      exerciseId: plannedForDay(plan, 11)[0]!.exerciseId,
      status: "abandoned",
      completedSets: 0,
    });

    const preview = await previewPlanControl(
      userId,
      plan.cycleId,
      { kind: "rewrite", expectedRevision: await liveRevision(), requestedDate: TODAY },
      NOW,
    );

    if (!preview.ok || preview.preview.kind !== "rewrite")
      throw new Error("no preview");
    expect(preview.preview.dates.map((date) => date.dayOffset)).toEqual([7, 11]);
  });

  it("refuses a date that is not today and a plan with nothing left to replace", async () => {
    const wrongDate = await previewPlanControl(
      userId,
      plan.cycleId,
      {
        kind: "rewrite",
        expectedRevision: await liveRevision(),
        requestedDate: addDays(TODAY, 1),
      },
      NOW,
    );
    expect(wrongDate).toMatchObject({ ok: false, reason: "invalid_request" });

    // A day past the plan's end has nothing ahead of it.
    const later = new Date(NOW.getTime() + 8 * 24 * 60 * 60 * 1000);
    const pastTheEnd = await previewPlanControl(
      userId,
      plan.cycleId,
      {
        kind: "rewrite",
        expectedRevision: await liveRevision(),
        requestedDate: localDateIn(TIMEZONE, later),
      },
      later,
    );
    expect(pastTheEnd.ok).toBe(false);
  });
});

// --- generating --------------------------------------------------------------

describe("generating the trim", () => {
  it("writes a draft and leaves the live plan, revision and request as they were", async () => {
    const before = await snapshotOf(ALL_OFFSETS);
    const revision = await liveRevision();
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    expect(await snapshotOf(ALL_OFFSETS)).toEqual(before);
    expect(await liveRevision()).toBe(revision);
    const stored = await requestRow(requestId);
    expect(stored.status).toBe("pending");
    expect(stored.draftId).toBe(outcome.draftId);
    expect(await draftStatus(outcome.draftId)).toBe("draft");
    expect(outcome.source).toBe("trim");
    expect(outcome.fallbackReason).toBeNull();
    expect(outcome.dates.map((date) => date.dayOffset)).toEqual(REWRITABLE_WORKOUTS);

    const [draft] = await db
      .select({ payload: planDrafts.payload })
      .from(planDrafts)
      .where(eq(planDrafts.id, outcome.draftId));
    const envelope = rewriteProposalSchema.parse(draft!.payload);
    expect(envelope.requestedDate).toBe(TODAY);
    expect(envelope.baseRevision).toBe(revision);
    expect(envelope.rewritableOffsets).toEqual(REWRITABLE_OFFSETS);
  });

  it("drops the trailing deferrable exercise of each day and keeps the lifts in front of it", async () => {
    const { requestId } = await recordRewrite();
    const outcome = await generated(requestId);
    const [draft] = await db
      .select({ payload: planDrafts.payload })
      .from(planDrafts)
      .where(eq(planDrafts.id, outcome.draftId));
    const envelope = rewriteProposalSchema.parse(draft!.payload);

    for (const offset of REWRITABLE_WORKOUTS) {
      const day = envelope.days.find((candidate) => candidate.dayOffset === offset)!;
      const original = plannedForDay(plan, offset);
      expect(day.exercises.map((exercise) => exercise.exerciseId)).toEqual(
        original.slice(0, 2).map((exercise) => exercise.exerciseId),
      );
    }
    expect(
      outcome.changedExercises.map((change) => [change.dayOffset, change.change]),
    ).toEqual(REWRITABLE_WORKOUTS.map((offset) => [offset, "removed"]));
    expect(outcome.changedExercises.map((change) => change.exerciseId)).toEqual(
      REWRITABLE_WORKOUTS.map((offset) => plannedForDay(plan, offset)[2]!.exerciseId),
    );
    expect(outcome.summary).toContain(String(budget));
  });

  it("writes an old RPE target as the RIR it is and leaves no RPE on the rewritten days", async () => {
    // A plan made before the taps: effort stated as RPE 8, no RIR.
    await db
      .update(plannedExercises)
      .set({ targetRir: null, targetRpe: "8.0" })
      .where(
        inArray(
          plannedExercises.id,
          plan.planned.map((row) => row.id),
        ),
      );
    const { requestId } = await recordRewrite();
    const outcome = await generated(requestId);
    const envelope = await draftEnvelope(outcome.draftId);

    const rows = envelope.days.flatMap((day) => day.exercises);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.targetRir).toBe(2);
      expect(row.targetRpe).toBeNull();
    }
  });

  it("gives every group and exercise of a replaced day an id it never had", async () => {
    const { requestId } = await recordRewrite();
    const outcome = await generated(requestId);
    const [draft] = await db
      .select({ payload: planDrafts.payload })
      .from(planDrafts)
      .where(eq(planDrafts.id, outcome.draftId));
    const envelope = rewriteProposalSchema.parse(draft!.payload);
    const live = new Set(
      idsOfRows((await snapshotOf(ALL_OFFSETS)).exercises).concat(
        idsOfRows((await snapshotOf(ALL_OFFSETS)).groups),
      ),
    );

    const written = envelope.days.flatMap((day) => [
      ...day.exercises.map((exercise) => exercise.id),
      ...day.groups.map((group) => group.id),
    ]);
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((id) => live.has(id))).toEqual([]);
    expect(new Set(written).size).toBe(written.length);
  });

  it("carries a superset that survives the trim onto new group rows and drops one that leaves with its unit", async () => {
    const { kept, keptToo, dropped } = await seedSupersets();
    const live = await snapshotOf(ALL_OFFSETS);
    const liveIds = new Set([...idsOfRows(live.exercises), ...idsOfRows(live.groups)]);
    expect(live.groups.map((group) => group.id).sort()).toEqual(
      [kept.id, keptToo.id, dropped.id].sort(),
    );
    const { requestId } = await recordRewrite();
    const outcome = await generated(requestId);
    const envelope = await draftEnvelope(outcome.draftId);

    for (const survivor of [kept, keptToo]) {
      const day = envelope.days.find(
        (candidate) => candidate.dayOffset === survivor.dayOffset,
      )!;
      const [group] = day.groups;
      expect(day.groups).toHaveLength(1);
      expect(group).toMatchObject({
        kind: "superset",
        label: "A",
        restSecondsAfter: 90,
      });
      expect(liveIds.has(group!.id)).toBe(false);
      expect(day.exercises.map((exercise) => exercise.exerciseId)).toEqual(
        plannedForDay(plan, survivor.dayOffset)
          .slice(0, 2)
          .map((row) => row.exerciseId),
      );
      expect(day.exercises.map((exercise) => exercise.groupId)).toEqual([
        group!.id,
        group!.id,
      ]);
    }

    const droppedDay = envelope.days.find(
      (day) => day.dayOffset === dropped.dayOffset,
    )!;
    expect(droppedDay.groups).toEqual([]);
    expect(droppedDay.exercises.map((exercise) => exercise.exerciseId)).toEqual([
      plannedForDay(plan, dropped.dayOffset)[0]!.exerciseId,
    ]);
    expect(droppedDay.exercises.map((exercise) => exercise.groupId)).toEqual([null]);

    const written = envelope.days.flatMap((day) => [
      ...day.exercises.map((exercise) => exercise.id),
      ...day.groups.map((candidate) => candidate.id),
    ]);
    expect(written.filter((id) => liveIds.has(id))).toEqual([]);
    expect(new Set(written).size).toBe(written.length);
  });

  it("tells the user about a day outside the rewrite that still runs long, and does not refuse", async () => {
    const { requestId } = await recordRewrite();
    const outcome = await generated(requestId);

    // Days already behind today are over the session length too, and nothing
    // here can change them.
    expect(outcome.warnings.length).toBeGreaterThan(0);
    expect(
      outcome.warnings.every((warning) => warning.includes("outside this rewrite")),
    ).toBe(true);
  });

  it("says so when every day ahead already fits", async () => {
    await db
      .update(userProfiles)
      .set({ maxWorkoutMinutes: 120 })
      .where(eq(userProfiles.userId, userId));
    const { requestId } = await recordRewrite();

    expect(
      await generateRewrite(
        userId,
        plan.cycleId,
        { requestId, regenerate: false },
        NOW,
      ),
    ).toMatchObject({ ok: false, reason: "nothing_to_trim" });
    expect((await requestRow(requestId)).draftId).toBeNull();
  });

  it("hands back the waiting draft unless asked to plan again, which retires it", async () => {
    const { requestId } = await recordRewrite();
    const first = await generated(requestId);

    expect(await generated(requestId)).toMatchObject({ draftId: first.draftId });

    const second = await generated(requestId, true);
    expect(second.draftId).not.toBe(first.draftId);
    expect(await draftStatus(first.draftId)).toBe("superseded");
    expect(await draftStatus(second.draftId)).toBe("draft");
    expect((await requestRow(requestId)).draftId).toBe(second.draftId);
  });

  it("refuses an unknown request, another plan's request and one that is no longer open", async () => {
    const { requestId } = await recordRewrite();

    expect(
      await generateRewrite(
        userId,
        plan.cycleId,
        { requestId: uuidv7(), regenerate: false },
        NOW,
      ),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(
      await generateRewrite(userId, uuidv7(), { requestId, regenerate: false }, NOW),
    ).toEqual({ ok: false, reason: "not_found" });

    await cancelPlanChange(userId, plan.cycleId, requestId);
    expect(
      await generateRewrite(
        userId,
        plan.cycleId,
        { requestId, regenerate: false },
        NOW,
      ),
    ).toEqual({ ok: false, reason: "not_pending" });
  });

  it("refuses once the day it was recorded for has passed", async () => {
    const { requestId } = await recordRewrite();
    const tomorrow = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);

    expect(
      await generateRewrite(
        userId,
        plan.cycleId,
        { requestId, regenerate: false },
        tomorrow,
      ),
    ).toMatchObject({ ok: false, reason: "context_changed" });
  });

  it("answers over the route with the draft, and with a conflict that names the reason", async () => {
    const { requestId } = await recordRewrite();
    const post = (body: unknown) =>
      rewriteRoute.POST(
        new Request(`http://localhost/api/cycles/${plan.cycleId}/changes/rewrite`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ cycleId: plan.cycleId }) },
      );

    const ok = await post({ requestId });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { rewrite: { ok: boolean; draftId: string } };
    expect(body.rewrite.ok).toBe(true);
    expect((await requestRow(requestId)).draftId).toBe(body.rewrite.draftId);

    const missing = await post({ requestId: uuidv7() });
    expect(missing.status).toBe(404);

    await cancelPlanChange(userId, plan.cycleId, requestId);
    const closed = await post({ requestId });
    expect(closed.status).toBe(409);
    expect(JSON.stringify(await closed.json())).toContain("not_pending");
  });
});

// --- the planner ---------------------------------------------------------------

describe("generating with the planner", () => {
  /**
   * The weekdays of the fixture's training days, so the planner's week has the
   * same shape as the stored plan: workouts on offsets 7, 9 and 11, rest between.
   */
  async function trainOnTheFixtureDays(minutes?: number): Promise<void> {
    const weekdays = [0, 2, 4].map((offset) =>
      new Date(`${addDays(START, offset)}T00:00:00Z`).getUTCDay(),
    );
    await db
      .update(userProfiles)
      .set({
        availableDays: weekdays,
        workoutsPerWeek: 3,
        ...(minutes === undefined ? {} : { maxWorkoutMinutes: minutes }),
      })
      .where(eq(userProfiles.userId, userId));
  }

  function bindPlanner(failWith?: FakeGatewayFault) {
    const gateway = new FakeGateway({
      runs: aiRunWriter,
      ...(failWith === undefined ? {} : { failWith }),
    });
    const asked = vi.spyOn(gateway, "generateWorkoutPlan");
    setAiGatewayForTests(gateway);
    return asked;
  }

  async function draftRow(draftId: string) {
    const [row] = await db
      .select({ aiRunId: planDrafts.aiRunId, status: planDrafts.status })
      .from(planDrafts)
      .where(eq(planDrafts.id, draftId));
    return row!;
  }

  beforeEach(() => {
    resetAiGateway();
  });
  afterEach(() => {
    resetAiGateway();
    seeding.fail = false;
  });

  /**
   * One finished session of `exerciseId` under the day name `dayName`, `age` days
   * before the pinned clock. It belongs to no plan, so it changes nothing a
   * rewrite reads about the plan itself.
   */
  async function logTrainedDay(input: {
    exerciseId: string;
    dayName: string;
    age: number;
    loadKg: number;
    reps: number;
    sets: number;
  }): Promise<void> {
    const startedAt = new Date(NOW.getTime() - input.age * 86_400_000);
    const [session] = await db
      .insert(workoutSessions)
      .values({
        userId,
        status: "completed",
        startedAt,
        completedAt: startedAt,
        timezone: TIMEZONE,
      })
      .returning({ id: workoutSessions.id });
    // The insert trigger captures the name of the joined day, of which there is
    // none, so the name the session ran under is written after it.
    await db
      .update(workoutSessions)
      .set({ dayNameSnapshot: input.dayName, dayNameSnapshotCaptured: true })
      .where(eq(workoutSessions.id, session!.id));
    const exerciseLogId = uuidv7();
    await db.insert(exerciseLogs).values({
      id: exerciseLogId,
      sessionId: session!.id,
      exerciseId: input.exerciseId,
      position: 0,
      exerciseNameSnapshot: "History fixture lift",
      exerciseSlugSnapshot: "history-fixture-lift",
      exerciseModalitySnapshot: "strength",
      exerciseLateralitySnapshot: "bilateral",
    });
    await db.insert(setLogs).values(
      Array.from({ length: input.sets }, (_unused, index) => ({
        id: uuidv7(),
        exerciseLogId,
        setNumber: index + 1,
        completed: true,
        isWarmup: false,
        loadKg: String(input.loadKg),
        reps: input.reps,
        completedAt: startedAt,
      })),
    );
  }

  it("still rewrites when seeding the new rows fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await trainOnTheFixtureDays(90);
    bindPlanner();
    seeding.fail = true;
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    expect(outcome.source).toBe("model");
    expect(outcome.fallbackReason).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("seeds a redrawn row from the same-named days the user trained, and Today prescribes that weight", async () => {
    await trainOnTheFixtureDays(90);
    await db
      .update(userProfiles)
      .set({ unitSystem: "metric" })
      .where(eq(userProfiles.userId, userId));
    bindPlanner();
    const { requestId, approval } = await recordRewrite();

    // The planner is deterministic, so a first pass with no history to read says
    // which workout it draws and which lift on it a seed can reach.
    const probe = await draftEnvelope((await generated(requestId)).draftId);
    const strength = new Set(
      catalog.idByIndex.filter(
        (_id, index) => catalog.specByIndex[index]!.modality === "strength",
      ),
    );
    const found = probe.days
      .filter((day) => !day.isRest && day.name !== null)
      .flatMap((day) =>
        day.exercises
          .filter(
            (exercise) =>
              exercise.progressionStrategy === "double_progression" &&
              exercise.targetLoadKg == null &&
              strength.has(exercise.exerciseId) &&
              day.exercises.filter((other) => other.exerciseId === exercise.exerciseId)
                .length === 1,
          )
          .map((exercise) => ({ day, exercise })),
      )[0];
    if (!found?.day.name) throw new Error("the planner drew no plain strength row");
    const { day: drawn, exercise: lift } = found;

    for (const [age, loadKg] of [
      [17, 60],
      [10, 62.5],
      [3, 65],
    ] as const) {
      await logTrainedDay({
        exerciseId: lift.exerciseId,
        dayName: drawn.name!,
        age,
        loadKg,
        // Every set at the top of the range, as a lifter who progressed.
        reps: lift.repMax ?? 12,
        sets: lift.sets ?? 3,
      });
    }

    await generated(requestId, true);
    expect(await approve(approval)).toMatchObject({
      ok: true,
      result: { kind: "rewrite", source: "model" },
    });

    const dayId = plan.dayIdByOffset[drawn.dayOffset]!;
    const [stored] = await db
      .select({ name: workoutDays.name })
      .from(workoutDays)
      .where(eq(workoutDays.id, dayId));
    const [row, ...rest] = await db
      .select()
      .from(plannedExercises)
      .where(
        and(
          eq(plannedExercises.workoutDayId, dayId),
          eq(plannedExercises.exerciseId, lift.exerciseId),
        ),
      );
    expect(rest).toEqual([]);
    expect(stored!.name).toBe(drawn.name);
    expect(row!.targetLoadSource).toBe("seeded_same_day");
    expect(row!.targetLoadKg).not.toBeNull();
    expect(Number(row!.targetLoadKg)).toBeGreaterThan(65);

    // Today reads the same history through the same function, so it agrees.
    const prescription = (
      await getPrescriptions(
        userId,
        await findPlannedExercises(dayId),
        "metric",
        { dayName: stored!.name, now: NOW },
        db,
      )
    ).get(row!.id);
    expect(prescription?.weight).toBeCloseTo(Number(row!.targetLoadKg), 2);
    expect(renderWhy(prescription?.why)).toContain(
      `From your last 3 ${drawn.name} days`,
    );
  });

  it("asks for the live plan's dates and length, and takes only the days it may replace", async () => {
    await trainOnTheFixtureDays(90);
    const asked = bindPlanner();
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0]![0]).toMatchObject({ startsOn: START, dayCount: 14 });
    expect(outcome.source).toBe("model");
    expect(outcome.fallbackReason).toBeNull();
    const envelope = await draftEnvelope(outcome.draftId);
    expect(envelope.source).toBe("model");
    expect(envelope.days.map((day) => day.dayOffset)).toEqual(REWRITABLE_OFFSETS);
    expect(outcome.dates.map((date) => date.dayOffset)).toEqual(REWRITABLE_WORKOUTS);
    // Written against the run that produced it, so approving it is the human
    // decision the run history records.
    const row = await draftRow(outcome.draftId);
    expect(row.aiRunId).not.toBeNull();
    const [run] = await db.select().from(aiRuns).where(eq(aiRuns.id, row.aiRunId!));
    expect(run).toMatchObject({ task: "plan_generation", status: "succeeded" });
  });

  it("asks in the rewrite wording, with the recorded wish, every time it plans", async () => {
    await trainOnTheFixtureDays(90);
    const asked = bindPlanner();
    const { requestId } = await recordRewrite("more legs");

    await generated(requestId);
    await generated(requestId, true);

    expect(asked).toHaveBeenCalledTimes(2);
    for (const call of asked.mock.calls)
      expect(call[0]).toMatchObject({ rewrite: true, scheduleWish: "more legs" });
  });

  it("sends no wish when none was recorded, and still says it is a rewrite", async () => {
    await trainOnTheFixtureDays(90);
    const asked = bindPlanner();
    const { requestId } = await recordRewrite();

    await generated(requestId);

    expect(asked.mock.calls[0]![0]).toMatchObject({ rewrite: true });
    expect(asked.mock.calls[0]![0]).not.toHaveProperty("scheduleWish");
  });

  it("never gives the trim a wish to act on", async () => {
    await trainOnTheFixtureDays();
    const { requestId } = await recordRewrite("more legs");

    const outcome = await generated(requestId);

    expect(outcome.source).toBe("trim");
  });

  it("writes the planner's days over the replaceable ones and leaves every other row alone", async () => {
    await trainOnTheFixtureDays(90);
    bindPlanner();
    const trainedDay = 9;
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[trainedDay]!,
      exerciseId: plannedForDay(plan, trainedDay)[0]!.exerciseId,
      status: "completed",
      completedSets: 2,
    });
    const { requestId, approval } = await recordRewrite();
    const outcome = await generated(requestId);
    const envelope = await draftEnvelope(outcome.draftId);
    const untouched = [...HISTORY_OFFSETS, trainedDay];
    const history = await snapshotOf(untouched);
    const before = await snapshotOf([7, 8, 10, 11, 12, 13]);

    expect(envelope.rewritableOffsets).toEqual([7, 8, 10, 11, 12, 13]);
    const applied = await approve(approval);

    expect(applied).toMatchObject({
      ok: true,
      result: { kind: "rewrite", source: "model" },
    });
    expect(await snapshotOf(untouched)).toEqual(history);
    const after = await snapshotOf([7, 8, 10, 11, 12, 13]);
    expect(after.days.map((day) => day.id)).toEqual(before.days.map((day) => day.id));
    expect(after.days.map((day) => day.isRest)).toEqual(
      before.days.map((day) => day.isRest),
    );
    const oldIds = new Set(idsOfRows(before.exercises));
    expect(after.exercises.filter((row) => oldIds.has(row.id))).toEqual([]);
    for (const offset of [7, 11]) {
      const written = envelope.days.find((day) => day.dayOffset === offset)!;
      const stored = after.exercises
        .filter((row) => row.workoutDayId === plan.dayIdByOffset[offset])
        .map((row) => row.exerciseId);
      expect(stored).toEqual(written.exercises.map((exercise) => exercise.exerciseId));
    }
    const row = await draftRow(outcome.draftId);
    expect(row.status).toBe("approved");
    const [run] = await db.select().from(aiRuns).where(eq(aiRuns.id, row.aiRunId!));
    expect(run!.userApproved).toBe(true);
  });

  it("lists the exercises the planner took out and put in, by name", async () => {
    await trainOnTheFixtureDays(90);
    bindPlanner();
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    const removed = outcome.changedExercises.filter(
      (change) => change.change === "removed",
    );
    const added = outcome.changedExercises.filter(
      (change) => change.change === "added",
    );
    expect(removed.length).toBeGreaterThan(0);
    expect(added.length).toBeGreaterThan(0);
    for (const change of outcome.changedExercises) {
      expect(REWRITABLE_WORKOUTS).toContain(change.dayOffset);
      expect(change.name).not.toBe("");
    }
    // Read against the day it is on: what leaves was on that day, what comes in was not.
    const liveOn = (offset: number) =>
      new Set(plannedForDay(plan, offset).map((row) => row.exerciseId));
    expect(
      removed.every((change) => liveOn(change.dayOffset).has(change.exerciseId)),
    ).toBe(true);
    expect(
      added.every((change) => !liveOn(change.dayOffset).has(change.exerciseId)),
    ).toBe(true);
  });

  it("falls back to the trim, and says why, when the planner's draft breaks the gates", async () => {
    await trainOnTheFixtureDays();
    bindPlanner("outside_pool");
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    expect(outcome.source).toBe("trim");
    expect(outcome.fallbackReason).toBe("failed_gates");
    const envelope = await draftEnvelope(outcome.draftId);
    for (const offset of REWRITABLE_WORKOUTS) {
      const day = envelope.days.find((candidate) => candidate.dayOffset === offset)!;
      expect(day.exercises.map((exercise) => exercise.exerciseId)).toEqual(
        plannedForDay(plan, offset)
          .slice(0, 2)
          .map((row) => row.exerciseId),
      );
    }
    expect((await draftRow(outcome.draftId)).aiRunId).toBeNull();
  });

  it("falls back to the trim, and says why, when the planner cannot be reached", async () => {
    await trainOnTheFixtureDays();
    bindPlanner("timeout");
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    expect(outcome.source).toBe("trim");
    expect(outcome.fallbackReason).toBe("model_unavailable");
  });

  it("falls back to the trim when the planner trains fewer days than the plan", async () => {
    // A planner that ignores the days it was offered and writes two workouts a
    // week against a plan that trains three.
    await trainOnTheFixtureDays();
    const gateway = new FakeGateway({ runs: aiRunWriter });
    const plannerOwn = gateway.generateWorkoutPlan.bind(gateway);
    vi.spyOn(gateway, "generateWorkoutPlan").mockImplementation((input) =>
      plannerOwn({
        ...input,
        profile: {
          ...input.profile,
          availableDays: [0, 2].map((offset) =>
            weekdayForOffset(input.startsOn, offset),
          ),
          workoutsPerWeek: 2,
        },
      }),
    );
    setAiGatewayForTests(gateway);
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    expect(outcome.source).toBe("trim");
    expect(outcome.fallbackReason).toBe("failed_gates");
  });

  it("holds the planner to the days the plan trains when the profile offers more", async () => {
    // Every weekday offered, three workouts a week: left to itself the planner
    // may train any three, and the plan trains offsets 0, 2 and 4 of each week.
    await db
      .update(userProfiles)
      .set({ availableDays: [0, 1, 2, 3, 4, 5, 6], workoutsPerWeek: 3 })
      .where(eq(userProfiles.userId, userId));
    const gateway = new FakeGateway({ runs: aiRunWriter });
    const plannerOwn = gateway.generateWorkoutPlan.bind(gateway);
    const asked = vi
      .spyOn(gateway, "generateWorkoutPlan")
      .mockImplementation((input) => {
        // A planner that picks its own days from the ones it is offered, and not
        // the plan's: the offered offsets rotated by one.
        const offered = [0, 1, 2, 3, 4, 5, 6].filter((offset) =>
          input.profile.availableDays.includes(
            weekdayForOffset(input.startsOn, offset),
          ),
        );
        const rotated = [...offered.slice(1), ...offered.slice(0, 1)];
        const count = input.profile.workoutsPerWeek ?? offered.length;
        const own = rotated.slice(0, count);
        return plannerOwn({
          ...input,
          profile: {
            ...input.profile,
            availableDays: own.map((offset) =>
              weekdayForOffset(input.startsOn, offset),
            ),
            workoutsPerWeek: count,
          },
        });
      });
    setAiGatewayForTests(gateway);
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    const offeredDays = [0, 2, 4].map((offset) => weekdayForOffset(START, offset));
    expect(asked.mock.calls[0]![0].profile).toMatchObject({
      availableDays: [...offeredDays].sort((a, b) => a - b),
      workoutsPerWeek: 3,
    });
    expect(outcome.source).toBe("model");
    expect(outcome.fallbackReason).toBeNull();
    expect(outcome.dates.map((date) => date.dayOffset)).toEqual(REWRITABLE_WORKOUTS);
  });

  /**
   * A planner whose push days, on the offsets named, work the chest and nothing
   * else, and fill the session with it so nothing is left to add the rest.
   *
   * The plan trains three days a week, which the template writes as full-body
   * days, and only a push, pull and legs week is held to its muscle groups. So
   * the planner writes those three days as a push, a pull and a legs day, taken
   * from the template's own push, pull and legs week.
   */
  async function bindChestOnlyPlanner(offsets: readonly number[]) {
    await seedShoulderAndTricepsLifts();
    const planning = await loadPlanningContext(userId);
    const candidates = planning!.pool.candidates;
    const lookup = poolLookup(candidates);
    const gateway = new FakeGateway({ runs: aiRunWriter });
    const plannerOwn = gateway.generateWorkoutPlan.bind(gateway);
    vi.spyOn(gateway, "generateWorkoutPlan").mockImplementation(async (input) => {
      const result = await plannerOwn(input);
      if (result.outcome !== "ok") return result;

      const split = templateFirstCycle(
        {
          ...input.profile,
          availableDays: [0, 1, 2, 3, 4, 5, 6],
          workoutsPerWeek: 5,
        },
        candidates,
        input.startsOn,
        input.dayCount,
      );
      const kinds = ["Push", "Pull", "Legs"].map((name) => {
        const written = split.days.find((day) => day.name === name);
        if (written === undefined) throw new Error(`the template wrote no ${name} day`);
        return written;
      });

      let emptied = 0;
      const trainedBefore = new Map<number, number>();
      const days = result.data.days.map((day) => {
        if (day.isRest) return day;
        const week = Math.floor(day.dayOffset / WEEK_DAY_COUNT);
        const position = trainedBefore.get(week) ?? 0;
        trainedBefore.set(week, position + 1);

        const kind = kinds[position % kinds.length] as PlanDraftDay;
        // Group ids are unique across the cycle, so each copy gets its own.
        const groups = (kind.groups ?? []).map((group) => ({
          ...group,
          id: `${group.id}-at-${String(day.dayOffset)}`,
        }));
        const written: PlanDraftDay = {
          ...kind,
          dayOffset: day.dayOffset,
          groups,
          exercises: kind.exercises.map((row) => ({
            ...row,
            ...(row.groupId == null
              ? {}
              : { groupId: `${row.groupId}-at-${String(day.dayOffset)}` }),
          })),
        };

        if (
          !offsets.includes(day.dayOffset) ||
          classifyDay(written.exercises, lookup) !== "push"
        ) {
          return written;
        }
        emptied += 1;
        return asChestOnlyDay(written, candidates, input.profile.maxWorkoutMinutes);
      });
      if (emptied === 0) throw new Error("the planner's week had no push day to empty");
      return { ...result, data: { ...result.data, days } };
    });
    setAiGatewayForTests(gateway);
  }

  it("only warns about a push day without shoulders or triceps on a day it may not replace", async () => {
    await trainOnTheFixtureDays(90);
    // The history offsets are the plan's own, which the rewrite leaves alone.
    await bindChestOnlyPlanner(HISTORY_OFFSETS);
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    expect(outcome.source).toBe("model");
    expect(outcome.fallbackReason).toBeNull();
  });

  it("refuses the planner's draft when a day it replaces would miss them", async () => {
    await trainOnTheFixtureDays(90);
    await bindChestOnlyPlanner(REWRITABLE_OFFSETS);
    const { requestId } = await recordRewrite();

    // The days already fit the session, so with the planner's draft refused
    // the trim has nothing left to offer; accepted, it would have been a draft.
    const outcome = await generateRewrite(
      userId,
      plan.cycleId,
      { requestId, regenerate: false },
      NOW,
    );

    expect(outcome).toMatchObject({ ok: false, reason: "nothing_to_trim" });
    const [refused] = await db
      .select({
        status: planDrafts.status,
        validationErrors: planDrafts.validationErrors,
      })
      .from(planDrafts)
      .where(and(eq(planDrafts.userId, userId), eq(planDrafts.status, "invalid")));
    expect(JSON.stringify(refused?.validationErrors)).toContain(
      "is a push day with no shoulders or triceps",
    );
  });

  it("uses the trim without a note when no planner is bound", async () => {
    await trainOnTheFixtureDays();
    const { requestId } = await recordRewrite();

    const outcome = await generated(requestId);

    expect(outcome.source).toBe("trim");
    expect(outcome.fallbackReason).toBeNull();
    expect(await db.select().from(aiRuns).where(eq(aiRuns.userId, userId))).toEqual([]);
  });

  it("answers a read of the request's draft with nothing until one is bound", async () => {
    await trainOnTheFixtureDays();
    const { requestId } = await recordRewrite();
    const read = () =>
      rewriteRoute.GET(
        new Request(
          `http://localhost/api/cycles/${plan.cycleId}/changes/rewrite?requestId=${requestId}`,
        ),
        { params: Promise.resolve({ cycleId: plan.cycleId }) },
      );

    const waiting = await read();
    expect(waiting.status).toBe(200);
    expect(await waiting.json()).toEqual({ rewrite: null });

    const outcome = await generated(requestId);
    const ready = await read();
    expect(ready.status).toBe(200);
    const body = (await ready.json()) as {
      rewrite: { draftId: string; dates: unknown[] };
    };
    expect(body.rewrite.draftId).toBe(outcome.draftId);
    expect(body.rewrite.dates).toHaveLength(REWRITABLE_WORKOUTS.length);

    await cancelPlanChange(userId, plan.cycleId, requestId);
    expect((await read()).status).toBe(409);
    const unknown = await rewriteRoute.GET(
      new Request(
        `http://localhost/api/cycles/${plan.cycleId}/changes/rewrite?requestId=${uuidv7()}`,
      ),
      { params: Promise.resolve({ cycleId: plan.cycleId }) },
    );
    expect(unknown.status).toBe(404);
  });

  describe("with an exercise pain was flagged on in the new days", () => {
    /** One finished session, `age` days before the pinned clock, logging the exercise with or without pain. */
    async function loggedPain(exerciseId: string, age: number, painFlag: boolean) {
      const startedAt = new Date(NOW.getTime() - age * 86_400_000);
      const [session] = await db
        .insert(workoutSessions)
        .values({
          userId,
          status: "completed",
          startedAt,
          completedAt: startedAt,
          timezone: TIMEZONE,
        })
        .returning({ id: workoutSessions.id });
      await db.insert(exerciseLogs).values({
        id: uuidv7(),
        sessionId: session!.id,
        exerciseId,
        position: 0,
        painFlag,
        exerciseNameSnapshot: "Pain fixture lift",
        exerciseSlugSnapshot: "pain-fixture-lift",
        exerciseModalitySnapshot: "strength",
        exerciseLateralitySnapshot: "bilateral",
      });
    }

    async function nameOf(exerciseId: string) {
      const [row] = await db
        .select({ name: exercises.name })
        .from(exercises)
        .where(eq(exercises.id, exerciseId));
      return row!.name;
    }

    const painSentence = (name: string) =>
      `Pain was flagged on ${name} last time you trained it, and this plan still includes it. Check it before you approve.`;
    const isPainWarning = (warning: string) => warning.startsWith("Pain was flagged");

    it("says so first when the trim keeps it, and says nothing when nothing was flagged", async () => {
      const { requestId } = await recordRewrite();
      const clean = await generated(requestId);
      expect(clean.source).toBe("trim");
      expect(clean.warnings.some(isPainWarning)).toBe(false);

      const kept = plannedForDay(plan, REWRITABLE_WORKOUTS[0]!)[0]!.exerciseId;
      await loggedPain(kept, 3, true);
      const warned = await generated(requestId, true);

      const expected = painSentence(await nameOf(kept));
      expect(warned.warnings[0]).toBe(expected);
      expect(warned.warnings.filter(isPainWarning)).toHaveLength(1);
      expect(warned.warnings.length).toBeLessThanOrEqual(5);
      // The general warnings follow it, as they were.
      expect(warned.warnings.slice(1)).toEqual(clean.warnings.slice(0, 4));
      const envelope = await draftEnvelope(warned.draftId);
      expect(envelope.warnings[0]).toBe(expected);
      expect(
        envelope.days.flatMap((day) => day.exercises).map((row) => row.exerciseId),
      ).toContain(kept);
    });

    it("says nothing once a later session of the exercise went without the flag", async () => {
      const kept = plannedForDay(plan, REWRITABLE_WORKOUTS[0]!)[0]!.exerciseId;
      await loggedPain(kept, 9, true);
      await loggedPain(kept, 2, false);
      const { requestId } = await recordRewrite();

      const outcome = await generated(requestId);

      expect(outcome.warnings.some(isPainWarning)).toBe(false);
    });

    it("keeps it first in a full list of warnings from the planner's days, within the cap", async () => {
      await trainOnTheFixtureDays(90);
      // Exercises on days already behind today that the user has since
      // restricted: the rewrite cannot change those days, so each one is a
      // general warning, more of them than a rewrite may list.
      for (const offset of [0, 2]) {
        for (const row of plannedForDay(plan, offset)) {
          await db.insert(movementRestrictions).values({
            userId,
            description: "Fixture restriction",
            exerciseId: row.exerciseId,
          });
        }
      }
      bindPlanner();
      const { requestId } = await recordRewrite();
      const clean = await generated(requestId);
      expect(clean.source).toBe("model");
      expect(clean.warnings).toHaveLength(5);
      expect(clean.warnings.some(isPainWarning)).toBe(false);

      const drawn = (await draftEnvelope(clean.draftId)).days.flatMap(
        (day) => day.exercises,
      )[0]!.exerciseId;
      await loggedPain(drawn, 3, true);
      const warned = await generated(requestId, true);

      expect(warned.source).toBe("model");
      expect(warned.warnings).toHaveLength(5);
      expect(warned.warnings[0]).toBe(painSentence(await nameOf(drawn)));
      expect(warned.warnings.slice(1)).toEqual(clean.warnings.slice(0, 4));
      expect((await draftEnvelope(warned.draftId)).warnings).toEqual(warned.warnings);
    });
  });
});

// --- approving ---------------------------------------------------------------

describe("approving the rewrite", () => {
  it("replaces the days ahead, keeps their day rows, and leaves history byte for byte", async () => {
    const trainedDay = 9;
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[trainedDay]!,
      exerciseId: plannedForDay(plan, trainedDay)[0]!.exerciseId,
      status: "completed",
      completedSets: 2,
    });
    const { requestId, approval } = await readyRewrite();
    const revision = await liveRevision();
    const history = await snapshotOf([...HISTORY_OFFSETS, trainedDay]);
    const before = await snapshotOf([7, 8, 10, 11, 12, 13]);

    const outcome = await approve(approval);

    expect(outcome).toMatchObject({
      ok: true,
      replayed: false,
      result: { kind: "rewrite", source: "trim", today: TODAY, revision: revision + 1 },
    });
    if (!outcome.ok || outcome.result.kind !== "rewrite") return;
    // The trained day is not on the list; today and the days after it are.
    expect(outcome.result.rewrittenOffsets).toEqual([7, 8, 10, 11, 12, 13]);

    expect(await snapshotOf([...HISTORY_OFFSETS, trainedDay])).toEqual(history);
    const after = await snapshotOf([7, 8, 10, 11, 12, 13]);
    expect(after.days.map((day) => day.id)).toEqual(before.days.map((day) => day.id));
    expect(after.days.map((day) => day.estimatedMinutes)).not.toEqual(
      before.days.map((day) => day.estimatedMinutes),
    );
    // Two exercises a workout day instead of three, none of them the old rows.
    expect(after.exercises).toHaveLength(4);
    const oldIds = new Set(idsOfRows(before.exercises));
    expect(after.exercises.filter((row) => oldIds.has(row.id))).toEqual([]);
    expect(
      after.exercises.map((row) => [row.workoutDayId, row.exerciseId, row.position]),
    ).toEqual(
      [7, 11].flatMap((offset) =>
        plannedForDay(plan, offset)
          .slice(0, 2)
          .map((row) => [plan.dayIdByOffset[offset], row.exerciseId, row.position]),
      ),
    );

    expect(await liveRevision()).toBe(revision + 1);
    expect((await requestRow(requestId)).status).toBe("applied");
    expect(await draftStatus((await requestRow(requestId)).draftId!)).toBe("approved");
    const kept = await db
      .select({ revision: cycleRevisions.revision })
      .from(cycleRevisions)
      .where(eq(cycleRevisions.cycleId, plan.cycleId));
    expect(kept.map((row) => row.revision)).toContain(revision);
  });

  it("writes a surviving superset as new group rows that its exercises point at, and removes one that left with its unit", async () => {
    const { kept, keptToo, dropped } = await seedSupersets();
    const { approval } = await readyRewrite();
    const oldGroupIds = new Set([kept.id, keptToo.id, dropped.id]);

    const outcome = await approve(approval);
    expect(outcome).toMatchObject({ ok: true, replayed: false });

    const after = await snapshotOf(REWRITABLE_OFFSETS);
    expect(after.groups).toHaveLength(2);
    expect(after.groups.filter((group) => oldGroupIds.has(group.id))).toEqual([]);

    for (const survivor of [kept, keptToo]) {
      const dayId = plan.dayIdByOffset[survivor.dayOffset]!;
      const groupsOfDay = after.groups.filter((group) => group.workoutDayId === dayId);
      expect(groupsOfDay).toHaveLength(1);
      expect(groupsOfDay[0]).toMatchObject({
        kind: "superset",
        label: "A",
        restSecondsAfter: 90,
      });
      const onDay = after.exercises.filter((row) => row.workoutDayId === dayId);
      expect(onDay.map((row) => row.exerciseId)).toEqual(
        plannedForDay(plan, survivor.dayOffset)
          .slice(0, 2)
          .map((row) => row.exerciseId),
      );
      expect(onDay.map((row) => row.groupId)).toEqual([
        groupsOfDay[0]!.id,
        groupsOfDay[0]!.id,
      ]);
    }

    const droppedDayId = plan.dayIdByOffset[dropped.dayOffset]!;
    expect(after.groups.some((group) => group.workoutDayId === droppedDayId)).toBe(
      false,
    );
    const onDroppedDay = after.exercises.filter(
      (row) => row.workoutDayId === droppedDayId,
    );
    expect(onDroppedDay.map((row) => [row.exerciseId, row.groupId])).toEqual([
      [plannedForDay(plan, dropped.dayOffset)[0]!.exerciseId, null],
    ]);
  });

  it("answers an approval it already applied with the same result", async () => {
    const { approval } = await readyRewrite();
    const first = await approve(approval);
    const appliedRevision = await liveRevision();
    const replay = await approve(approval);

    expect(first).toMatchObject({ ok: true, replayed: false });
    expect(replay).toMatchObject({ ok: true, replayed: true });
    // The replay answers; it does not rewrite a second time.
    expect(await liveRevision()).toBe(appliedRevision);
  });

  it("will not approve before a draft was prepared", async () => {
    const { approval } = await recordRewrite();
    const before = await snapshotOf(ALL_OFFSETS);

    expect(await approve(approval)).toMatchObject({ ok: false, reason: "no_rewrite" });
    expect(await snapshotOf(ALL_OFFSETS)).toEqual(before);
  });

  it("closes the request when the day has passed since it was reviewed", async () => {
    const { requestId, approval, draft } = await readyRewrite();
    const before = await snapshotOf(ALL_OFFSETS);
    const tomorrow = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);

    expect(await approve(approval, tomorrow)).toMatchObject({
      ok: false,
      reason: "context_changed",
    });

    expect(await snapshotOf(ALL_OFFSETS)).toEqual(before);
    expect((await requestRow(requestId)).status).toBe("stale");
    expect(await draftStatus(draft.draftId)).toBe("rejected");
  });

  it("closes the request when a set was logged after the preview", async () => {
    const { requestId, approval } = await readyRewrite();
    const before = await snapshotOf(ALL_OFFSETS);
    await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[11]!,
      exerciseId: plannedForDay(plan, 11)[0]!.exerciseId,
      status: "completed",
      completedSets: 1,
    });

    expect(await approve(approval)).toMatchObject({
      ok: false,
      reason: "context_changed",
    });

    expect(await snapshotOf(ALL_OFFSETS)).toEqual(before);
    expect((await requestRow(requestId)).status).toBe("stale");
  });

  it("closes the request when today's workout was started and synced after the preview", async () => {
    const { requestId, approval } = await readyRewrite();
    const before = await snapshotOf(ALL_OFFSETS);
    const started = await applyWorkoutOperation({
      userId,
      operation: await startOf(TODAY_OFFSET),
    });
    expect(started).toMatchObject({ status: "applied" });

    expect(await approve(approval)).toMatchObject({
      ok: false,
      reason: "context_changed",
    });

    expect(await snapshotOf(ALL_OFFSETS)).toEqual(before);
    expect((await requestRow(requestId)).status).toBe("stale");
  });

  it("closes the request when the session length changed after the preview", async () => {
    const { requestId, approval } = await readyRewrite();
    const before = await snapshotOf(ALL_OFFSETS);
    await db
      .update(userProfiles)
      .set({ maxWorkoutMinutes: budget + 10 })
      .where(eq(userProfiles.userId, userId));

    expect(await approve(approval)).toMatchObject({
      ok: false,
      reason: "context_changed",
    });

    expect(await snapshotOf(ALL_OFFSETS)).toEqual(before);
    expect((await requestRow(requestId)).status).toBe("stale");
  });

  it("closes every other open request when one applies, drafts included", async () => {
    const first = await readyRewrite();
    const second = await readyRewrite();

    expect(await approve(first.approval)).toMatchObject({ ok: true });

    expect((await requestRow(second.requestId)).status).toBe("stale");
    expect(await draftStatus(second.draft.draftId)).toBe("rejected");
    expect(await approve(second.approval)).toMatchObject({ ok: false });
  });

  it("replaces a later day that was only started and discarded, and keeps that session's logs apart from their link to the old planned row", async () => {
    const sessionId = await seedSessionWithSets({
      userId,
      cycleId: plan.cycleId,
      workoutDayId: plan.dayIdByOffset[9]!,
      exerciseId: plannedForDay(plan, 9)[0]!.exerciseId,
      status: "abandoned",
      completedSets: 0,
    });
    // A real start writes the planned row each exercise log came from.
    await db
      .update(exerciseLogs)
      .set({ plannedExerciseId: plannedForDay(plan, 9)[0]!.id })
      .where(eq(exerciseLogs.sessionId, sessionId));
    const logsBefore = await logsOfSession(sessionId);
    expect(logsBefore.exerciseLogs[0]!.plannedExerciseId).not.toBeNull();
    const { approval } = await readyRewrite();
    const before = await snapshotOf([9]);

    expect(await approve(approval)).toMatchObject({ ok: true });

    const after = await snapshotOf([9]);
    expect(after.days.map((day) => day.id)).toEqual(before.days.map((day) => day.id));
    expect(after.exercises).toHaveLength(2);
    expect(
      idsOfRows(after.exercises).some((id) => idsOfRows(before.exercises).includes(id)),
    ).toBe(false);
    expect((await sessionsOnPlan()).map((session) => session.id)).toEqual([sessionId]);

    // The old planned row is gone, so the history row loses only its pointer to
    // it; the exercise, its snapshots and every set stay exactly as they were.
    const logsAfter = await logsOfSession(sessionId);
    expect(logsAfter.setLogs).toEqual(logsBefore.setLogs);
    expect(logsAfter.exerciseLogs).toEqual(
      logsBefore.exerciseLogs.map((row) => ({ ...row, plannedExerciseId: null })),
    );
  });
});

// --- starts that were queued on another device -------------------------------

describe("a workout queued before the rewrite", () => {
  it("is refused as a conflict when it names today's old rows, and writes nothing", async () => {
    const queued = await startOf(TODAY_OFFSET);
    const { approval } = await readyRewrite();
    expect(await approve(approval)).toMatchObject({ ok: true });

    const outcome = await applyWorkoutOperation({ userId, operation: queued });

    expect(outcome).toMatchObject({
      status: "rejected",
      reason: "conflict",
      message: expect.stringContaining("workout plan has changed"),
    });
    expect(await sessionsOnPlan()).toEqual([]);
  });

  it("is refused too when it was a shorter version of today", async () => {
    const shorter = await shorterStart({ userId, now: NOW, timezone: TIMEZONE });
    const { approval } = await readyRewrite();
    expect(await approve(approval)).toMatchObject({ ok: true });

    const outcome = await applyWorkoutOperation({
      userId,
      operation: shorter.operation,
    });

    expect(outcome).toMatchObject({
      status: "rejected",
      reason: "conflict",
      message: expect.stringContaining("workout plan has changed"),
    });
    expect(await sessionsOnPlan()).toEqual([]);
  });

  it.each([
    ["a full start", async () => startOf(TODAY_OFFSET)],
    [
      "a shorter version",
      async () =>
        (await shorterStart({ userId, now: NOW, timezone: TIMEZONE })).operation,
    ],
  ])(
    "cannot be recovered against the preserved plan, because its rows are gone: %s",
    async (_name, build) => {
      const queued = await build();
      const { approval } = await readyRewrite();
      expect(await approve(approval)).toMatchObject({ ok: true });

      const preview = await previewWorkoutRecovery(userId, queued);
      expect(preview.ok && preview.candidates.length > 0).toBe(false);
      expect(await recoverWorkout(userId, queued, "not.a-token")).toMatchObject({
        status: "rejected",
      });
      expect(await sessionsOnPlan()).toEqual([]);
    },
  );
});

describe("a workout queued for a day the rewrite left whole", () => {
  it("cannot be recovered against the preserved plan either, because the rows it names were replaced", async () => {
    // Today already fits the session, so the rewrite writes it again with every
    // exercise it had; only the identity of the rows says it is a different plan.
    const today = plannedForDay(plan, TODAY_OFFSET);
    await db
      .update(plannedExercises)
      .set({ sets: 1 })
      .where(
        inArray(
          plannedExercises.id,
          today.map((row) => row.id),
        ),
      );
    for (const row of today) row.sets = 1;
    const queued = await startOf(TODAY_OFFSET);
    const { approval } = await readyRewrite();
    expect(await approve(approval)).toMatchObject({ ok: true });
    const rewritten = await snapshotOf([TODAY_OFFSET]);
    expect(rewritten.exercises.map((row) => row.exerciseId)).toEqual(
      today.map((row) => row.exerciseId),
    );

    const preview = await previewWorkoutRecovery(userId, queued);

    expect(preview.ok && preview.candidates.length > 0).toBe(false);
    expect(await sessionsOnPlan()).toEqual([]);
  });
});

// --- dispatch ----------------------------------------------------------------

describe("running a recorded change", () => {
  it("refuses a kind it has no branch for instead of applying it as something else", async () => {
    const { requestId, approval } = await readyRewrite();
    const [row] = await db
      .select()
      .from(planChangeRequests)
      .where(eq(planChangeRequests.requestId, requestId));
    const unknown = { ...row!, kind: "unrecognised" } as unknown as RecordedPlanChange;
    const before = await snapshotOf(ALL_OFFSETS);

    expect(
      await db.transaction((tx) =>
        applyRecordedPlanChange(tx, userId, unknown, approval, NOW),
      ),
    ).toMatchObject({ ok: false, reason: "unsupported_kind" });
    expect(await snapshotOf(ALL_OFFSETS)).toEqual(before);
  });
});
