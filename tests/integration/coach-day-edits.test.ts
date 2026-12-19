import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  equipment,
  exerciseLogs,
  exerciseMuscles,
  exercises,
  muscles,
  planChangeRequests,
  planDrafts,
  plannedExercises,
  setLogs,
  trainingCycles,
  userEquipment,
  userProfiles,
  users,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import {
  resetAiGateway,
  setAiGatewayForTests,
  type AiGateway,
  type CoachReplyInput,
} from "@/server/ai/gateway";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import type { CoachProposal } from "@/server/ai/gateway/types";
import { buildCoachMessages } from "@/server/ai/prompts/coach-v1";
import { apiError } from "@/server/http/request";
import { resetRateLimits } from "@/server/http/rate-limit";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import { findPlannedExercises } from "@/server/repositories/cycles";
import { activateCycle } from "@/server/services/cycle-activation";
import { generateFirstCycle } from "@/server/services/first-cycle-generation";
import {
  computeEditOffers,
  draftEditProposal,
  type PlanEditResult,
} from "@/server/services/coach-plan-proposal";
import { applyPlanChange } from "@/server/services/plan-controls";
import { getPrescriptions } from "@/server/services/workout-prescriptions";
import type { EnvelopeItem } from "@/lib/cycles/edit-proposal";
import {
  COACH_EDIT_LIMITS,
  COACH_EDIT_MESSAGES,
  workingSetsOf,
} from "@/domain/planning/coach-edit-bounds";
import { planWeekOf } from "@/lib/cycles/cycle-length";
import {
  EQUIPMENT_ITEMS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";
import { exerciseGroups, movementRestrictions } from "@/server/db/schema";
import { seedSessionWithSets } from "../fixtures/session-with-sets";

/**
 * Kai changing the days still ahead directly, against the fake model and a plan
 * the generator wrote.
 *
 * The plan is a seventeen-day one started on a Friday, with training on offsets
 * 1, 4, 6, 8, 11, 13 and 15 and the first of them tomorrow. The process clock is
 * held at that Friday, so which days are in the next seven (targets) and in the
 * next fourteen (add and remove) does not depend on the day the suite runs.
 *
 * What matters here is what neither the model nor the client can be trusted
 * with: every limit refused at its edge and again under the plan's lock, a
 * weight held to the engine's own number, a day that was started left alone, an
 * exercise the planner never offered refused, and none of it reaching a client
 * that cannot show it.
 */

const signedInUser = { id: "", displayName: "Day edit fixture", isAdmin: false };
vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      signedInUser.id
        ? { ok: true, user: signedInUser }
        : { ok: false, response: apiError("unauthorized", "Sign in required.") },
    ),
}));

const editRoute = await import("@/app/api/cycles/[cycleId]/changes/edit/route");
const threads = await import("@/app/api/coach/threads/route");
const messages = await import("@/app/api/coach/threads/[threadId]/messages/route");

const FRIDAY = new Date("2026-10-16T09:00:00Z");
/** The first training day: edits to it are edits to today. */
const SATURDAY = new Date("2026-10-17T09:00:00Z");
const DAY_MS = 86_400_000;
const CAPABLE = ["swap_days", "reschedule_days", "extend_plan", "coach_day_edits"];
const LACKING = ["swap_days", "reschedule_days", "extend_plan"];

/** Training days: the first week's three, the second's three, and the last. */
const FIRST = 1;
const SECOND = 4;
const THIRD = 6;
const NEXT_WEEK = 8;
const LATE = 15;

let userId: string;
let cycleId: string;

const post = (url: string, body: unknown) =>
  new Request(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function openThread(): Promise<string> {
  const response = await threads.POST(post("/api/coach/threads", {}));
  expect(response.status).toBe(201);
  return ((await response.json()) as { thread: { id: string } }).thread.id;
}

async function send(
  threadId: string,
  text: string,
  requestId = uuidv7(),
  capabilities: string[] = CAPABLE,
) {
  const response = await messages.POST(
    post(`/api/coach/threads/${threadId}/messages`, { requestId, text, capabilities }),
    { params: Promise.resolve({ threadId }) },
  );
  return {
    response,
    requestId,
    json: (await response.json()) as Record<string, unknown>,
  };
}

type DayEditsOffer = Extract<CoachReplyInput["offers"][number], { kind: "day_edits" }>;

/** The fake model, answering with what the test builds from the offers it was shown. */
function answerWith(
  build: (offer: DayEditsOffer | undefined) => CoachProposal | null,
): {
  seen: () => CoachReplyInput;
} {
  let captured: CoachReplyInput | null = null;
  const fake = new FakeGateway({ runs: aiRunWriter });
  setAiGatewayForTests({
    ...fake,
    coachReply: async (input, options) => {
      captured = input;
      const result = await fake.coachReply(input, options);
      return result.outcome === "ok"
        ? {
            ...result,
            data: {
              ...result.data,
              proposal: build(
                input.offers.find(
                  (entry): entry is DayEditsOffer => entry.kind === "day_edits",
                ),
              ),
              proposalReason: "You asked for a change to a day coming up.",
            },
          }
        : result;
    },
  } as AiGateway);
  return {
    seen: () => {
      if (captured === null) throw new Error("the gateway was never called");
      return captured;
    },
  };
}

const requests = () =>
  db.select().from(planChangeRequests).where(eq(planChangeRequests.userId, userId));
/** The drafts an edit proposal left, not the generated plan's own. */
const editDrafts = async () =>
  (await db.select().from(planDrafts).where(eq(planDrafts.userId, userId))).filter(
    (row) => (row.payload as { kind?: string }).kind === "edit_proposal",
  );

async function revisionOf(): Promise<number> {
  const [row] = await db
    .select({ revision: trainingCycles.revision })
    .from(trainingCycles)
    .where(eq(trainingCycles.id, cycleId));
  return row!.revision;
}

async function dayId(dayOffset: number): Promise<string> {
  const [row] = await db
    .select({ id: workoutDays.id })
    .from(workoutDays)
    .where(and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.dayOffset, dayOffset)));
  return row!.id;
}

/** A day's rows in position order. */
async function rowsOn(dayOffset: number) {
  return db
    .select()
    .from(plannedExercises)
    .where(eq(plannedExercises.workoutDayId, await dayId(dayOffset)))
    .orderBy(asc(plannedExercises.position));
}

async function rowById(id: string) {
  const [row] = await db
    .select()
    .from(plannedExercises)
    .where(eq(plannedExercises.id, id));
  return row;
}

async function totalRows(): Promise<number> {
  const days = await db
    .select({ id: workoutDays.id })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId));
  const rows = await db
    .select({ id: plannedExercises.id })
    .from(plannedExercises)
    .where(
      inArray(
        plannedExercises.workoutDayId,
        days.map((day) => day.id),
      ),
    );
  return rows.length;
}

async function offersAt(now = FRIDAY) {
  const computed = await computeEditOffers(userId, cycleId, await revisionOf(), now);
  expect(computed).not.toBeNull();
  return computed!;
}

/** Each exercise's target muscles, by slug. */
async function targetMusclesOf(ids: string[]): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ exerciseId: exerciseMuscles.exerciseId, slug: muscles.slug })
    .from(exerciseMuscles)
    .innerJoin(muscles, eq(muscles.id, exerciseMuscles.muscleId))
    .where(
      and(inArray(exerciseMuscles.exerciseId, ids), eq(exerciseMuscles.role, "target")),
    );
  const byExercise = new Map<string, string[]>();
  for (const row of rows)
    byExercise.set(row.exerciseId, [
      ...(byExercise.get(row.exerciseId) ?? []),
      row.slug,
    ]);
  return byExercise;
}

/** Working sets per target muscle in the plan week a day falls in. */
async function weekTotals(dayOffset: number): Promise<Map<string, number>> {
  const days = await db
    .select()
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId));
  const week = planWeekOf(dayOffset, days.length)!;
  const inWeek = days.filter(
    (day) => day.dayOffset >= week.first && day.dayOffset <= week.last,
  );
  const rows = await db
    .select()
    .from(plannedExercises)
    .where(
      inArray(
        plannedExercises.workoutDayId,
        inWeek.map((day) => day.id),
      ),
    );
  const muscleOf = await targetMusclesOf([
    ...new Set(rows.map((row) => row.exerciseId)),
  ]);
  const totals = new Map<string, number>();
  for (const row of rows)
    for (const slug of new Set(muscleOf.get(row.exerciseId) ?? []))
      totals.set(slug, (totals.get(slug) ?? 0) + workingSetsOf(row));
  return totals;
}

/**
 * One of the planner's own candidates that a day does not yet hold, taken from
 * the muscle with the most room in that day's plan week, so an addition fails
 * only the limit a test is about; `muscle` takes one that trains only that muscle.
 */
async function addableTo(
  dayOffset: number,
  modality: "strength" | "isometric" = "strength",
  muscle?: string,
) {
  const computed = await offersAt();
  const onDay = new Set((await rowsOn(dayOffset)).map((row) => row.exerciseId));
  const ids = [
    ...new Set(
      [...computed.substitutesByPlanned.values()].flatMap((list) =>
        list.map((candidate) => candidate.exerciseId),
      ),
    ),
  ].filter((id) => !onDay.has(id));
  const rows = await db
    .select({ id: exercises.id, modality: exercises.modality })
    .from(exercises)
    .where(inArray(exercises.id, ids));
  const totals = await weekTotals(dayOffset);
  const muscleOf = await targetMusclesOf(ids);
  const load = (id: string) =>
    Math.max(0, ...(muscleOf.get(id) ?? []).map((slug) => totals.get(slug) ?? 0));
  const found = rows
    .filter((row) => row.modality === modality)
    .filter(
      (row) => !muscle || (muscleOf.get(row.id) ?? []).every((slug) => slug === muscle),
    )
    .sort((a, b) => load(a.id) - load(b.id))[0];
  if (!found) throw new Error(`no ${modality} candidate for day ${String(dayOffset)}`);
  return found.id;
}

/** A rep-based row with no group and no written sets, the kind every target edit may take. */
async function plainRowOn(dayOffset: number, skip = 0) {
  const row = (await rowsOn(dayOffset)).filter(
    (candidate) =>
      candidate.plannedSets === null &&
      candidate.groupId === null &&
      candidate.repMin !== null,
  )[skip];
  if (!row) throw new Error(`no plain row ${String(skip)} on day ${String(dayOffset)}`);
  return row;
}

async function draft(items: EnvelopeItem[], now = FRIDAY) {
  return draftEditProposal(
    userId,
    cycleId,
    {
      expectedRevision: await revisionOf(),
      source: "coach",
      reason: "You asked for it.",
      items,
    },
    now,
  );
}

async function approve(requestId: string, now = FRIDAY) {
  const [recorded] = await db
    .select()
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.requestId, requestId),
      ),
    );
  expect(recorded).toBeDefined();
  return applyPlanChange(
    userId,
    cycleId,
    {
      requestId,
      expectedRevision: recorded!.baseRevision,
      contextHash: recorded!.contextHash,
      acknowledgeAvailabilityException: false,
    },
    now,
  );
}

function ok<T extends { ok: boolean }>(outcome: T): Extract<T, { ok: true }> {
  if (!outcome.ok) throw new Error(`expected success, got ${JSON.stringify(outcome)}`);
  return outcome as Extract<T, { ok: true }>;
}

/** What a refusal says, so a test can tell which limit stopped it. */
async function refusalOf(items: EnvelopeItem[], now = FRIDAY) {
  const outcome = await draft(items, now);
  if (outcome.ok) throw new Error("expected a refusal");
  return outcome;
}

/** A finished session of one exercise, as the history reads it. */
async function seedHistory(input: {
  exerciseId: string;
  loadKg: number;
  daysAgo: number;
  reps?: number;
  sessions?: number;
  pain?: boolean;
  /** False leaves every set unticked, as when the user flags pain and stops. */
  performed?: boolean;
}) {
  for (let index = 0; index < (input.sessions ?? 3); index += 1) {
    const startedAt = new Date(FRIDAY.getTime() - (input.daysAgo + index) * DAY_MS);
    const [session] = await db
      .insert(workoutSessions)
      .values({
        userId,
        status: "completed",
        startedAt,
        completedAt: startedAt,
        timezone: "UTC",
      })
      .returning({ id: workoutSessions.id });
    const logId = uuidv7();
    await db.insert(exerciseLogs).values({
      id: logId,
      sessionId: session!.id,
      exerciseId: input.exerciseId,
      position: 1,
      painFlag: input.pain === true && index === 0,
      exerciseNameSnapshot: "History fixture lift",
      exerciseSlugSnapshot: "history-fixture-lift",
      exerciseModalitySnapshot: "strength",
      exerciseLateralitySnapshot: "bilateral",
    });
    await db.insert(setLogs).values(
      [1, 2, 3, 4].map((setNumber) => ({
        id: uuidv7(),
        exerciseLogId: logId,
        setNumber,
        completed: input.performed !== false,
        isWarmup: false,
        loadKg: input.loadKg.toFixed(2),
        reps: input.reps ?? 12,
        completedAt: input.performed === false ? null : startedAt,
      })),
    );
  }
}

/** A rep-based row on a day, with the double progression the anchor reads. */
async function loadRowOn(dayOffset: number) {
  const row = (await rowsOn(dayOffset)).find(
    (candidate) =>
      candidate.progressionStrategy === "double_progression" &&
      candidate.repMin !== null &&
      candidate.groupId === null,
  );
  if (!row) throw new Error(`no double-progression row on day ${String(dayOffset)}`);
  return row;
}

async function loadRangeOf(plannedExerciseId: string) {
  const computed = await offersAt();
  return computed.dayEdits?.rows.find(
    (row) => row.plannedExerciseId === plannedExerciseId,
  )?.load;
}

beforeEach(async () => {
  resetAiGateway();
  resetRateLimits();
  await resetCatalog();
  await seedCatalog();
  userId = uuidv7();
  signedInUser.id = userId;
  await db.insert(users).values({
    id: userId,
    username: "coach-day-edits-1",
    displayName: "Day edit owner",
  });
  await db.insert(userProfiles).values({
    userId,
    timezone: "UTC",
    primaryGoal: "Get stronger",
    trainingExperience: "advanced",
    availableDays: [2, 4, 6],
    maxWorkoutMinutes: 60,
    unitSystem: "metric",
    onboardedAt: new Date(),
  });
  const rows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  for (const item of EQUIPMENT_ITEMS.slice(0, 3)) {
    const row = rows.find((candidate) => candidate.slug === item.slug)!;
    await db.insert(userEquipment).values({ userId, equipmentId: row.id });
  }

  const generated = await generateFirstCycle(userId, { now: FRIDAY });
  if (!generated.ok) throw new Error(`fixture generation refused: ${generated.reason}`);
  cycleId = generated.cycleId;
  const activated = await activateCycle(userId, cycleId, FRIDAY);
  if (!activated.ok) throw new Error(`fixture activation refused: ${activated.reason}`);
  // Room for an extra exercise on any day and any muscle: the fixture catalog has
  // three muscle groups, so the generated week already sits near the weekly limit
  // for one of them. Each limit has its own test, which raises what it needs.
  await db
    .update(userProfiles)
    .set({ maxWorkoutMinutes: 180 })
    .where(eq(userProfiles.userId, userId));
  const generatedDays = await db
    .select({ id: workoutDays.id })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId));
  await db
    .update(plannedExercises)
    .set({ sets: 2 })
    .where(
      and(
        inArray(
          plannedExercises.workoutDayId,
          generatedDays.map((day) => day.id),
        ),
        isNull(plannedExercises.plannedSets),
      ),
    );

  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FRIDAY);
});

afterEach(async () => {
  vi.useRealTimers();
  resetAiGateway();
  await db.delete(users).where(eq(users.id, userId));
});

afterAll(async () => {
  await resetCatalog();
  await pool.end();
});

describe("the day edits Kai is offered", () => {
  it("lists rows with what each takes, the days an exercise may go on and the pool it comes from", async () => {
    const capture = answerWith(() => null);
    const threadId = await openThread();
    await send(threadId, "Can you change my week?");

    const offer = capture
      .seen()
      .offers.find((entry): entry is DayEditsOffer => entry.kind === "day_edits");
    expect(offer).toBeDefined();
    // Offsets 1, 4 and 6 are in the next seven days: reps, sets, weight and removal.
    const day = async (offset: number) =>
      new Set((await rowsOn(offset)).map((row) => row.id));
    const second = await day(SECOND);
    const secondRows = offer!.rows.filter((row) => second.has(row.plannedExerciseId));
    expect(secondRows.length).toBeGreaterThan(0);
    for (const row of secondRows) {
      expect(row).toMatchObject({ dayOffset: SECOND, targets: true, remove: true });
    }
    // Offset 8 is in the second week: it can lose an exercise, not have it retargeted.
    const later = await day(NEXT_WEEK);
    const laterRows = offer!.rows.filter((row) => later.has(row.plannedExerciseId));
    expect(laterRows.length).toBeGreaterThan(0);
    for (const row of laterRows)
      expect(row).toMatchObject({ targets: false, remove: true });
    // Offset 15 is past the fourteen days the coach reads in full: no row at all.
    const last = await day(LATE);
    expect(offer!.rows.some((row) => last.has(row.plannedExerciseId))).toBe(false);

    // Every training day inside the fourteen, and none of the rest days.
    expect(offer!.addDays).toEqual([FIRST, SECOND, THIRD, NEXT_WEEK, 11, 13]);
    // The pool is exactly what the substitute offers already list.
    const substitutes = new Set(
      capture
        .seen()
        .offers.flatMap((entry) =>
          entry.kind === "substitute"
            ? entry.candidates.map((candidate) => candidate.exerciseId)
            : [],
        ),
    );
    expect(new Set(offer!.addExerciseIds)).toEqual(substitutes);
  });

  it("states the limits once, in words, and names the offer's days in the prompt", async () => {
    const capture = answerWith(() => null);
    await send(await openThread(), "Can you change my week?");

    const prompt = buildCoachMessages(capture.seen())
      .map((message) => message.content)
      .join("\n");
    expect(prompt).toContain("edit_days changes days still ahead");
    expect(prompt).toContain(
      `${String(COACH_EDIT_LIMITS.sets.min)}-${String(COACH_EDIT_LIMITS.sets.max)} sets`,
    );
    expect(prompt).toContain('"add":[1,4,6,8,11,13]');
  });

  it("offers a client that never claimed the capability nothing of the kind", async () => {
    const capture = answerWith(() => null);
    await send(await openThread(), "Can you change my week?", uuidv7(), LACKING);

    expect(capture.seen().offers.some((entry) => entry.kind === "day_edits")).toBe(
      false,
    );
    const prompt = buildCoachMessages(capture.seen())
      .map((message) => message.content)
      .join("\n");
    expect(prompt).not.toContain("edit_days changes days");
  });

  it("gives a row with no history no weight range, and one with history its band", async () => {
    const row = await loadRowOn(SECOND);
    expect(await loadRangeOf(row.id)).toBeUndefined();

    await seedHistory({ exerciseId: row.exerciseId, loadKg: 70, daysAgo: 3 });
    const range = await loadRangeOf(row.id);
    expect(range).toBeDefined();
    expect(range!.min).toBeLessThan(range!.max);
    // Twenty percent either side of one number: the band is symmetric about it.
    expect(range!.max / range!.min).toBeCloseTo(1.2 / 0.8, 1);
  });
});

describe("a coach proposal to add, remove and set targets", () => {
  it("adds an exercise on approval, and records only intent until then", async () => {
    const exerciseId = await addableTo(SECOND);
    answerWith(() => ({
      kind: "edit_days",
      items: [
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 3,
          repMin: 12,
          repMax: 12,
          targetLoad: null,
        },
      ],
    }));
    const before = await totalRows();
    const revision = await revisionOf();

    const { response, json } = await send(
      await openThread(),
      "Add one more to Tuesday",
    );

    expect(response.status).toBe(200);
    expect(json["proposal"]).toMatchObject({
      kind: "edit",
      preview: {
        kind: "edit",
        changes: [
          {
            mode: "add_exercise",
            dayOffset: SECOND,
            date: "2026-10-20",
            after: { exerciseId, sets: 3, repMin: 12, repMax: 12, targetLoad: null },
          },
        ],
      },
    });
    const [recorded] = await requests();
    expect(recorded).toMatchObject({ kind: "edit", status: "pending" });
    // The request carries the edit as a draft envelope, never as the model's words.
    const [draftRow] = await editDrafts();
    expect(draftRow!.payload).toMatchObject({
      source: "coach",
      items: [{ mode: "add_exercise", exerciseId }],
    });
    expect(await totalRows()).toBe(before);
    expect(await revisionOf()).toBe(revision);

    const applied = ok(await approve(recorded!.requestId));
    expect((applied.result as PlanEditResult).kind).toBe("edit");

    expect(await totalRows()).toBe(before + 1);
    expect(await revisionOf()).toBe(revision + 1);
    const day = await rowsOn(SECOND);
    expect(day.map((row) => row.position)).toEqual(day.map((_row, index) => index));
    const added = day.at(-1)!;
    expect(added).toMatchObject({
      exerciseId,
      sets: 3,
      repMin: 12,
      repMax: 12,
      targetLoadKg: null,
      targetLoadSource: null,
      groupId: null,
    });
    const [settled] = await requests();
    expect(settled).toMatchObject({ status: "applied" });
  });

  it("writes an added exercise's rest from the lifter's preference", async () => {
    const addOne = async () => {
      const exerciseId = await addableTo(SECOND);
      const outcome = ok(
        await draft([
          {
            mode: "add_exercise",
            dayOffset: SECOND,
            exerciseId,
            sets: 3,
            repMin: 10,
            repMax: 12,
          },
        ]),
      );
      ok(await approve(outcome.requestId));
      return (await rowsOn(SECOND)).find((row) => row.exerciseId === exerciseId)!;
    };

    // The fixture lifter is advanced: an accessory rests 60 s on the standard
    // preference, and the chosen preference sets it on a row Kai adds.
    expect((await addOne()).restSeconds).toBe(60);

    await db
      .update(userProfiles)
      .set({ restPreference: "long" })
      .where(eq(userProfiles.userId, userId));
    expect((await addOne()).restSeconds).toBe(90);
  });

  it("removes an exercise on approval and renumbers the day", async () => {
    const day = await rowsOn(THIRD);
    const doomed = day[1]!;
    answerWith(() => ({
      kind: "edit_days",
      items: [{ mode: "remove_exercise", plannedExerciseId: doomed.id }],
    }));

    const { json } = await send(
      await openThread(),
      "Drop the second exercise on Thursday",
    );
    expect(json["proposal"]).toMatchObject({
      kind: "edit",
      preview: { changes: [{ mode: "remove_exercise", plannedExerciseId: doomed.id }] },
    });
    expect(await rowById(doomed.id)).toBeDefined();

    const [recorded] = await requests();
    ok(await approve(recorded!.requestId));

    expect(await rowById(doomed.id)).toBeUndefined();
    const after = await rowsOn(THIRD);
    expect(after).toHaveLength(day.length - 1);
    expect(after.map((row) => row.position)).toEqual(after.map((_row, index) => index));
    expect(after.map((row) => row.id)).toEqual(
      day.filter((row) => row.id !== doomed.id).map((row) => row.id),
    );
  });

  it("sets sets, reps and weight on approval, and the logger then shows Kai's weight", async () => {
    const row = await loadRowOn(SECOND);
    await seedHistory({ exerciseId: row.exerciseId, loadKg: 70, daysAgo: 3 });
    const range = (await loadRangeOf(row.id))!;
    const load = range.max;

    answerWith(() => ({
      kind: "edit_days",
      items: [
        {
          mode: "coach_targets",
          plannedExerciseId: row.id,
          sets: 3,
          repMin: 6,
          repMax: 8,
          targetLoad: load,
        },
      ],
    }));
    const { json } = await send(await openThread(), `Make that ${String(load)}`);
    expect(json["proposal"]).toMatchObject({
      preview: {
        changes: [
          {
            mode: "coach_targets",
            before: { sets: row.sets, targetLoad: null },
            after: { sets: 3, repMin: 6, repMax: 8, targetLoad: load },
          },
        ],
      },
    });
    expect((await rowById(row.id))!.sets).toBe(row.sets);

    const [recorded] = await requests();
    ok(await approve(recorded!.requestId));

    expect(await rowById(row.id)).toMatchObject({
      sets: 3,
      repMin: 6,
      repMax: 8,
      targetLoadKg: load.toFixed(2),
      targetLoadSource: "coach",
    });
    const planned = await findPlannedExercises(row.workoutDayId);
    const prescriptions = await getPrescriptions(userId, planned, "metric", {
      dayName: null,
      now: FRIDAY,
    });
    expect(prescriptions.get(row.id)).toMatchObject({
      kind: "hold",
      weight: load,
      why: ["Kai set this at your request"],
    });
  });

  it("moves the weight band with the training the lifter does afterwards", async () => {
    const row = await loadRowOn(SECOND);
    await seedHistory({ exerciseId: row.exerciseId, loadKg: 70, daysAgo: 3 });
    const before = (await loadRangeOf(row.id))!;

    // Kai sets the top of the band, and the lifter trains it for every rep asked.
    const outcome = ok(
      await draft([
        {
          mode: "coach_targets",
          plannedExerciseId: row.id,
          targetLoad: before.max,
        },
      ]),
    );
    ok(await approve(outcome.requestId));
    expect((await rowById(row.id))!.targetLoadSource).toBe("coach");
    // Approving added no history, so approving again cannot walk the band.
    expect(await loadRangeOf(row.id)).toEqual(before);

    await seedHistory({
      exerciseId: row.exerciseId,
      loadKg: before.max,
      daysAgo: 0,
      reps: row.repMax ?? 15,
      sessions: 3,
    });

    const after = (await loadRangeOf(row.id))!;
    expect(after.max).toBeGreaterThan(before.max);
    expect(after.min).toBeGreaterThan(before.min);
    // The engine's own next target now starts from what was lifted.
    const computed = await offersAt();
    const prescribed = [...computed.optionsById.values()].find(
      (option) => option.plannedExerciseId === row.id && option.mode === "prescribed",
    );
    expect(prescribed?.bundle.targetLoad).toBeGreaterThanOrEqual(before.max);
  });

  it("applies a batch of several edits together or not at all", async () => {
    const first = await plainRowOn(THIRD, 0);
    const second = await plainRowOn(THIRD, 1);
    const exerciseId = await addableTo(SECOND);
    const before = await totalRows();
    const items: EnvelopeItem[] = [
      { mode: "remove_exercise", plannedExerciseId: second.id },
      { mode: "coach_targets", plannedExerciseId: first.id, sets: 5 },
      {
        mode: "add_exercise",
        dayOffset: SECOND,
        exerciseId,
        sets: 2,
        repMin: 10,
        repMax: 15,
      },
    ];

    const outcome = ok(await draft(items));
    expect(outcome.preview.changes.map((change) => change.mode)).toEqual([
      "remove_exercise",
      "coach_targets",
      "add_exercise",
    ]);
    ok(await approve(outcome.requestId));

    expect(await totalRows()).toBe(before);
    expect(await rowById(second.id)).toBeUndefined();
    expect((await rowById(first.id))!.sets).toBe(5);
    expect((await rowsOn(SECOND)).some((row) => row.exerciseId === exerciseId)).toBe(
      true,
    );
  });

  it("places an added exercise where it is asked to go, and renumbers around it", async () => {
    const exerciseId = await addableTo(SECOND);
    const day = await rowsOn(SECOND);
    const outcome = ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
          position: 1,
        },
      ]),
    );
    ok(await approve(outcome.requestId));

    const after = await rowsOn(SECOND);
    expect(after.map((row) => row.position)).toEqual(after.map((_row, index) => index));
    expect(after[1]!.exerciseId).toBe(exerciseId);
    expect(after[0]!.id).toBe(day[0]!.id);
    expect(after[2]!.id).toBe(day[1]!.id);
  });

  it("starts a timed exercise without reps, and refuses reps on it", async () => {
    const exerciseId = await addableTo(SECOND, "isometric");
    const refused = await refusalOf([
      {
        mode: "add_exercise",
        dayOffset: SECOND,
        exerciseId,
        sets: 3,
        repMin: 8,
        repMax: 10,
      },
    ]);
    expect(refused.reason).toBe("out_of_bounds");
    expect(refused.message).toMatch(/timed/);

    const outcome = ok(
      await draft([{ mode: "add_exercise", dayOffset: SECOND, exerciseId, sets: 3 }]),
    );
    ok(await approve(outcome.requestId));
    const added = (await rowsOn(SECOND)).find((row) => row.exerciseId === exerciseId);
    // The planner's default hold for an advanced lifter: Kai has no seconds to
    // set, so the hold is added at that time.
    expect(added).toMatchObject({
      sets: 3,
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
      progressionStrategy: "time_progression",
    });

    const edit = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: added!.id, repMin: 8, repMax: 10 },
    ]);
    expect(edit).toMatchObject({
      reason: "out_of_bounds",
      message: COACH_EDIT_MESSAGES.reps_not_applicable,
    });
    expect(await rowById(added!.id)).toMatchObject({
      repMin: null,
      repMax: null,
      targetDurationSeconds: 45,
    });
  });

  it("warns, rather than inventing a weight, when an added exercise has no history", async () => {
    const exerciseId = await addableTo(SECOND);
    const outcome = ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
        },
      ]),
    );
    expect(outcome.preview.warnings.join(" ")).toMatch(/first working weight/);
  });

  it("holds an added exercise's weight to the band around its own history", async () => {
    const exerciseId = await addableTo(SECOND);
    const noHistory = await refusalOf([
      {
        mode: "add_exercise",
        dayOffset: SECOND,
        exerciseId,
        sets: 3,
        repMin: 10,
        repMax: 12,
        targetLoad: 50,
      },
    ]);
    expect(noHistory.message).toMatch(/no logged history/);

    await seedHistory({ exerciseId, loadKg: 40, daysAgo: 3 });
    const tooHeavy = await refusalOf([
      {
        mode: "add_exercise",
        dayOffset: SECOND,
        exerciseId,
        sets: 3,
        repMin: 10,
        repMax: 12,
        targetLoad: 80,
      },
    ]);
    expect(tooHeavy.message).toMatch(/within 20%/);

    const outcome = ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
          targetLoad: 42,
        },
      ]),
    );
    ok(await approve(outcome.requestId));
    expect(
      (await rowsOn(SECOND)).find((row) => row.exerciseId === exerciseId),
    ).toMatchObject({
      targetLoadKg: "42.00",
      targetLoadSource: "coach",
    });
  });
});

describe("which days a coach edit may touch", () => {
  it("refuses a row on today's day, and an exercise added to it", async () => {
    const [row] = await rowsOn(FIRST);
    const exerciseId = await addableTo(SECOND);

    const retarget = await refusalOf(
      [{ mode: "coach_targets", plannedExerciseId: row!.id, sets: 5 }],
      SATURDAY,
    );
    expect(retarget.reason).toBe("not_editable");
    const add = await refusalOf(
      [
        {
          mode: "add_exercise",
          dayOffset: FIRST,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
        },
      ],
      SATURDAY,
    );
    expect(add.reason).toBe("not_editable");
    const remove = await refusalOf(
      [{ mode: "remove_exercise", plannedExerciseId: row!.id }],
      SATURDAY,
    );
    expect(remove.reason).toBe("not_editable");
  });

  it("refuses a day with a workout started on it, finished or not", async () => {
    const [row] = await rowsOn(SECOND);
    const exerciseId = await addableTo(THIRD);
    await seedSessionWithSets({
      userId,
      cycleId,
      workoutDayId: row!.workoutDayId,
      exerciseId: row!.exerciseId,
      status: "active",
      completedSets: 0,
    });

    expect(
      (
        await refusalOf([
          { mode: "coach_targets", plannedExerciseId: row!.id, sets: 5 },
        ])
      ).reason,
    ).toBe("not_editable");
    expect(
      (await refusalOf([{ mode: "remove_exercise", plannedExerciseId: row!.id }]))
        .reason,
    ).toBe("not_editable");
    expect(
      (
        await refusalOf([
          {
            mode: "add_exercise",
            dayOffset: SECOND,
            exerciseId,
            sets: 3,
            repMin: 10,
            repMax: 12,
          },
        ])
      ).reason,
    ).toBe("not_editable");
    // Another day is untouched by it.
    ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: THIRD,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
        },
      ]),
    );
  });

  it("does not offer a trained day to the coach at all", async () => {
    const [row] = await rowsOn(SECOND);
    await seedSessionWithSets({
      userId,
      cycleId,
      workoutDayId: row!.workoutDayId,
      exerciseId: row!.exerciseId,
      status: "completed",
      completedSets: 3,
    });
    const computed = await offersAt();

    expect(computed.dayEdits?.addDays).not.toContain(SECOND);
    const onDay = new Set((await rowsOn(SECOND)).map((entry) => entry.id));
    expect(
      computed.dayEdits?.rows.some((entry) => onDay.has(entry.plannedExerciseId)),
    ).toBe(false);
  });

  it("refuses targets past the next seven days, and structure past the next fourteen", async () => {
    const [week2] = await rowsOn(NEXT_WEEK);
    const [late] = await rowsOn(LATE);
    const exerciseId = await addableTo(THIRD);

    expect(
      (
        await refusalOf([
          { mode: "coach_targets", plannedExerciseId: week2!.id, sets: 5 },
        ])
      ).reason,
    ).toBe("not_editable");
    // The second week can still lose an exercise.
    ok(await draft([{ mode: "remove_exercise", plannedExerciseId: week2!.id }]));
    expect(
      (await refusalOf([{ mode: "remove_exercise", plannedExerciseId: late!.id }]))
        .reason,
    ).toBe("not_editable");
    expect(
      (
        await refusalOf([
          {
            mode: "add_exercise",
            dayOffset: LATE,
            exerciseId,
            sets: 3,
            repMin: 10,
            repMax: 12,
          },
        ])
      ).reason,
    ).toBe("not_editable");
  });

  it("refuses a rest day as the place to add an exercise", async () => {
    const exerciseId = await addableTo(SECOND);
    expect(
      (
        await refusalOf([
          {
            mode: "add_exercise",
            dayOffset: 2,
            exerciseId,
            sets: 3,
            repMin: 10,
            repMax: 12,
          },
        ])
      ).reason,
    ).toBe("invalid_edit");
  });
});

describe("what a coach edit may name", () => {
  const add = (dayOffset: number, exerciseId: string): EnvelopeItem => ({
    mode: "add_exercise",
    dayOffset,
    exerciseId,
    sets: 3,
    repMin: 10,
    repMax: 12,
  });

  it("refuses an exercise the planner never offered, and one another account made", async () => {
    const otherId = uuidv7();
    await db.insert(users).values({
      id: otherId,
      username: "coach-day-edits-2",
      displayName: "Other owner",
    });
    const foreign = uuidv7();
    await db.insert(exercises).values({
      id: foreign,
      slug: `other-owned-${foreign}`,
      name: "Another account's movement",
      modality: "strength",
      difficulty: "beginner",
      createdBy: otherId,
    });
    try {
      for (const exerciseId of [uuidv7(), foreign])
        expect((await refusalOf([add(SECOND, exerciseId)])).reason).toBe(
          "invalid_edit",
        );
      expect(await editDrafts()).toHaveLength(0);
      expect(await requests()).toHaveLength(0);
    } finally {
      await db.delete(exercises).where(eq(exercises.id, foreign));
      await db.delete(users).where(eq(users.id, otherId));
    }
  });

  it("refuses a row that is not in the plan, and an exercise already on the day", async () => {
    expect(
      (await refusalOf([{ mode: "remove_exercise", plannedExerciseId: uuidv7() }]))
        .reason,
    ).toBe("invalid_edit");
    expect(
      (
        await refusalOf([
          { mode: "coach_targets", plannedExerciseId: uuidv7(), sets: 3 },
        ])
      ).reason,
    ).toBe("invalid_edit");

    const [held] = await rowsOn(SECOND);
    const twice = await refusalOf([add(SECOND, held!.exerciseId)]);
    expect(twice.reason).toBe("invalid_edit");
  });

  it("refuses a placement past the end of the day", async () => {
    const exerciseId = await addableTo(SECOND);
    const day = await rowsOn(SECOND);
    const refused = await refusalOf([
      { ...add(SECOND, exerciseId), position: day.length + 1 } as EnvelopeItem,
    ]);
    expect(refused.reason).toBe("invalid_edit");
  });

  it("refuses a coach edit in a person's own request, at the route and in the service", async () => {
    const [row] = await rowsOn(SECOND);
    for (const item of [
      { mode: "remove_exercise", plannedExerciseId: row!.id },
      { mode: "coach_targets", plannedExerciseId: row!.id, sets: 3 },
    ]) {
      const response = await editRoute.POST(
        post(`/api/cycles/${cycleId}/changes/edit`, {
          requestId: uuidv7(),
          expectedRevision: await revisionOf(),
          items: [item],
        }),
        { params: Promise.resolve({ cycleId }) },
      );
      expect(response.status).toBe(400);
    }
    const viaService = await draftEditProposal(
      userId,
      cycleId,
      {
        expectedRevision: await revisionOf(),
        source: "user",
        reason: null,
        items: [{ mode: "remove_exercise", plannedExerciseId: row!.id }],
      },
      FRIDAY,
    );
    expect(viaService).toMatchObject({ ok: false, reason: "invalid_edit" });
    expect(await editDrafts()).toHaveLength(0);
    expect(await requests()).toHaveLength(0);
    expect(await rowById(row!.id)).toBeDefined();
  });
});

describe("approval re-checks what was proposed", () => {
  it("refuses an approval whose plan moved since the proposal, and writes nothing", async () => {
    const exerciseId = await addableTo(SECOND);
    const [removable] = await rowsOn(THIRD);
    const adding = ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
        },
      ]),
    );
    const removing = ok(
      await draft([{ mode: "remove_exercise", plannedExerciseId: removable!.id }]),
    );
    const before = await totalRows();

    ok(await approve(removing.requestId));
    const stale = await approve(adding.requestId);

    expect(stale.ok).toBe(false);
    expect(await totalRows()).toBe(before - 1);
    expect((await rowsOn(SECOND)).some((row) => row.exerciseId === exerciseId)).toBe(
      false,
    );
    const stored = (await requests()).find(
      (entry) => entry.requestId === adding.requestId,
    );
    expect(stored?.status).toBe("stale");
  });

  it("runs the limits again under the lock, whatever the stored proposal says", async () => {
    const exerciseId = await addableTo(SECOND);
    const outcome = ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
        },
      ]),
    );
    // A proposal edited after it was recorded: seven sets passes every schema bound.
    const [stored] = await editDrafts();
    const payload = stored!.payload as { items: Record<string, unknown>[] };
    await db
      .update(planDrafts)
      .set({ payload: { ...payload, items: [{ ...payload.items[0], sets: 7 }] } })
      .where(eq(planDrafts.id, stored!.id));
    const before = await totalRows();
    const revision = await revisionOf();

    const applied = await approve(outcome.requestId);

    expect(applied.ok).toBe(false);
    expect(await totalRows()).toBe(before);
    expect(await revisionOf()).toBe(revision);
  });

  it("leaves the logs of an untouched day alone: a removal never reaches a trained one", async () => {
    const [row] = await rowsOn(THIRD);
    const outcome = ok(
      await draft([{ mode: "remove_exercise", plannedExerciseId: row!.id }]),
    );
    // The workout is started before the user approves.
    await seedSessionWithSets({
      userId,
      cycleId,
      workoutDayId: row!.workoutDayId,
      exerciseId: row!.exerciseId,
      status: "active",
      completedSets: 0,
    });

    const applied = await approve(outcome.requestId);

    expect(applied.ok).toBe(false);
    expect(await rowById(row!.id)).toBeDefined();
  });
});

describe("the coach limits, each at its edge", () => {
  const sessionMinutesOf = (message: string) =>
    message.match(/about (\d+) minutes/)?.[1];

  it("sets: one to six per exercise", async () => {
    const row = await plainRowOn(SECOND);
    const exerciseId = await addableTo(SECOND);

    for (const sets of [0, 7]) {
      const refused = await refusalOf([
        { mode: "coach_targets", plannedExerciseId: row.id, sets },
      ]);
      expect(refused).toMatchObject({ reason: "out_of_bounds" });
      expect(refused.message).toMatch(/1 to 6 sets/);
    }
    expect(
      (
        await refusalOf([
          {
            mode: "add_exercise",
            dayOffset: SECOND,
            exerciseId,
            sets: 7,
            repMin: 10,
            repMax: 12,
          },
        ])
      ).message,
    ).toMatch(/1 to 6 sets/);

    ok(await draft([{ mode: "coach_targets", plannedExerciseId: row.id, sets: 6 }]));
    ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 6,
          repMin: 10,
          repMax: 12,
        },
      ]),
    );
    expect(await editDrafts()).toHaveLength(2);
  });

  it("sets: a row that already holds more than six is judged only when the edit names its sets", async () => {
    const row = await plainRowOn(SECOND);
    await db
      .update(plannedExercises)
      .set({ sets: 8 })
      .where(eq(plannedExercises.id, row.id));

    ok(await draft([{ mode: "coach_targets", plannedExerciseId: row.id, repMax: 14 }]));
    ok(await draft([{ mode: "coach_targets", plannedExerciseId: row.id, sets: 6 }]));
    const refused = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: row.id, sets: 7 },
    ]);
    expect(refused.message).toMatch(/1 to 6 sets/);
  });

  it("reps: one to thirty, lower number first", async () => {
    const row = await plainRowOn(SECOND);
    const exerciseId = await addableTo(SECOND);

    for (const change of [
      { repMax: 31 },
      { repMin: 0 },
      { repMin: 16 },
      { repMin: 20, repMax: 12 },
    ]) {
      const refused = await refusalOf([
        { mode: "coach_targets", plannedExerciseId: row.id, ...change },
      ]);
      expect(refused.message, JSON.stringify(change)).toMatch(/Reps run from 1 to 30/);
    }
    expect(
      (
        await refusalOf([
          {
            mode: "add_exercise",
            dayOffset: SECOND,
            exerciseId,
            sets: 3,
            repMin: 10,
            repMax: 31,
          },
        ])
      ).message,
    ).toMatch(/Reps run from 1 to 30/);
    expect(
      (
        await refusalOf([
          { mode: "add_exercise", dayOffset: SECOND, exerciseId, sets: 3 },
        ])
      ).message,
    ).toMatch(/Reps run from 1 to 30/);

    ok(
      await draft([
        { mode: "coach_targets", plannedExerciseId: row.id, repMin: 30, repMax: 30 },
      ]),
    );
  });

  it("working sets in a day: at most thirty, and an edit that adds nothing is never blamed", async () => {
    // The week's other days stay light, so only the day limit can bind.
    for (const offset of [FIRST, SECOND])
      for (const row of (await rowsOn(offset)).filter(
        (entry) => entry.plannedSets === null,
      ))
        await db
          .update(plannedExercises)
          .set({ sets: 1 })
          .where(eq(plannedExercises.id, row.id));
    const rows = await rowsOn(THIRD);
    const plain = rows.filter((row) => row.plannedSets === null);
    for (const row of plain)
      await db
        .update(plannedExercises)
        .set({ sets: 6 })
        .where(eq(plannedExercises.id, row.id));
    // Bring the day to at most thirty working sets.
    let total = workingSetsOfRows(await rowsOn(THIRD));
    for (const row of [...plain].reverse()) {
      if (total <= 30) break;
      const cut = Math.min(total - 30, 5);
      await db
        .update(plannedExercises)
        .set({ sets: 6 - cut })
        .where(eq(plannedExercises.id, row.id));
      total -= cut;
    }
    expect(total).toBeGreaterThanOrEqual(25);
    expect(workingSetsOfRows(await rowsOn(THIRD))).toBe(total);
    const exerciseId = await addableTo(THIRD);
    const addOf = (sets: number): EnvelopeItem => ({
      mode: "add_exercise",
      dayOffset: THIRD,
      exerciseId,
      sets,
      repMin: 10,
      repMax: 12,
    });

    const refused = await refusalOf([addOf(31 - total)]);
    expect(refused.reason).toBe("out_of_bounds");
    expect(refused.message).toMatch(/at most 30 working sets/);
    // Landing exactly on thirty is allowed.
    if (total < 30) ok(await draft([addOf(30 - total)]));

    // Trimming the same day is fine.
    const trimmed = plain.find((row) => row.sets !== null)!;
    ok(
      await draft([{ mode: "coach_targets", plannedExerciseId: trimmed.id, sets: 2 }]),
    );
  });

  it("working sets of a muscle in a plan week: at most twenty-five", async () => {
    // One plan week is days 3 to 9: two days at moderate volume, the third light.
    const days = [SECOND, THIRD, NEXT_WEEK];
    for (const offset of days)
      for (const row of (await rowsOn(offset)).filter(
        (entry) => entry.plannedSets === null,
      ))
        await db
          .update(plannedExercises)
          .set({ sets: offset === NEXT_WEEK ? 1 : 3 })
          .where(eq(plannedExercises.id, row.id));
    const totals = await weekTotals(SECOND);
    const [crowded, held] = [...totals.entries()].sort((a, b) => b[1] - a[1])[0]!;

    // Additions on the busiest muscle, each within its day's room, until the week passes 25.
    const items: EnvelopeItem[] = [];
    let after = held;
    for (const offset of days) {
      const room = Math.min(
        6,
        30 - workingSetsOfRows(await rowsOn(offset)),
        26 - after,
      );
      if (room < 1) continue;
      items.push({
        mode: "add_exercise",
        dayOffset: offset,
        exerciseId: await addableTo(offset, "strength", crowded),
        sets: room,
        repMin: 10,
        repMax: 12,
      });
      after += room;
    }
    expect(held).toBeGreaterThanOrEqual(14);
    expect(held).toBeLessThanOrEqual(25);
    expect(after).toBe(26);

    const refused = await refusalOf(items);
    expect(refused.reason).toBe("out_of_bounds");
    expect(refused.message).toMatch(
      /would go from \d+ to 26 working sets this week, and Kai keeps a week at 25 or fewer/,
    );
    expect(await editDrafts()).toHaveLength(0);

    // One set fewer lands exactly on the limit.
    const last = items[items.length - 1] as { sets: number };
    if (last.sets > 1) {
      last.sets -= 1;
      ok(await draft(items));
    }
  });

  it("minutes: a day the user has no time for is refused when the edit makes it longer", async () => {
    const exerciseId = await addableTo(SECOND);
    const [row] = await rowsOn(SECOND);
    await db
      .update(userProfiles)
      .set({ maxWorkoutMinutes: 10 })
      .where(eq(userProfiles.userId, userId));

    const refused = await refusalOf([
      {
        mode: "add_exercise",
        dayOffset: SECOND,
        exerciseId,
        sets: 3,
        repMin: 10,
        repMax: 12,
      },
    ]);
    expect(refused.message).toMatch(/minutes, and 10 is the most/);
    expect(sessionMinutesOf(refused.message)).toBeDefined();
    // Removing from the same long day only shortens it.
    ok(await draft([{ mode: "remove_exercise", plannedExerciseId: row!.id }]));
  });

  it("refuses a batch as a whole when one item breaks a limit", async () => {
    const row = await plainRowOn(SECOND);
    const other = await plainRowOn(THIRD);
    const before = await rowById(row.id);

    const refused = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: row.id, sets: 4 },
      { mode: "coach_targets", plannedExerciseId: other.id, sets: 7 },
    ]);

    expect(refused.reason).toBe("out_of_bounds");
    expect(await editDrafts()).toHaveLength(0);
    expect((await rowById(row.id))!.sets).toBe(before!.sets);
  });

  it("asks for a change, not a repeat of what the row already holds", async () => {
    const row = await plainRowOn(SECOND);
    const refused = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: row.id, sets: row.sets! },
    ]);
    expect(refused.message).toMatch(/exactly as it is/);
  });
});

describe("rows that are not plain", () => {
  async function groupRowsOn(dayOffset: number): Promise<string[]> {
    const rows = await rowsOn(dayOffset);
    const [group] = await db
      .insert(exerciseGroups)
      .values({
        workoutDayId: rows[0]!.workoutDayId,
        kind: "superset",
        label: "A",
        rounds: 3,
        position: 0,
      })
      .returning({ id: exerciseGroups.id });
    const members = rows.slice(2, 4);
    for (const member of members)
      await db
        .update(plannedExercises)
        .set({ groupId: group!.id })
        .where(eq(plannedExercises.id, member.id));
    return members.map((member) => member.id);
  }

  it("keeps a superset's sets and place, and lets its reps move", async () => {
    const [grouped] = await groupRowsOn(THIRD);

    const sets = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: grouped!, sets: 3 },
    ]);
    expect(sets.message).toMatch(/superset or circuit/);
    const removal = await refusalOf([
      { mode: "remove_exercise", plannedExerciseId: grouped! },
    ]);
    expect(removal.message).toMatch(/superset or circuit/);

    ok(
      await draft([
        { mode: "coach_targets", plannedExerciseId: grouped!, repMin: 8, repMax: 12 },
      ]),
    );
  });

  it("does not offer a grouped row's sets or removal", async () => {
    const [grouped] = await groupRowsOn(THIRD);
    const row = (await offersAt()).dayEdits?.rows.find(
      (entry) => entry.plannedExerciseId === grouped,
    );

    expect(row).toMatchObject({ targets: true, sets: false, remove: false });
  });

  it("never lets an added exercise split a superset", async () => {
    await groupRowsOn(THIRD);
    const exerciseId = await addableTo(THIRD);
    // Index 3 sits between the two members at 2 and 3.
    const refused = await refusalOf([
      {
        mode: "add_exercise",
        dayOffset: THIRD,
        exerciseId,
        sets: 3,
        repMin: 10,
        repMax: 12,
        position: 3,
      },
    ]);
    expect(refused.reason).toBe("out_of_bounds");
    ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: THIRD,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
        },
      ]),
    );
  });

  it("leaves sets and reps of a row with written sets to the person", async () => {
    const written = (await rowsOn(FIRST)).find((row) => row.plannedSets !== null)!;

    for (const change of [{ sets: 3 }, { repMin: 8 }]) {
      const refused = await refusalOf([
        { mode: "coach_targets", plannedExerciseId: written.id, ...change },
      ]);
      expect(refused.message).toMatch(/individually written sets/);
    }
    // Its weight has no single number to anchor to either.
    await seedHistory({ exerciseId: written.exerciseId, loadKg: 60, daysAgo: 3 });
    const weight = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: written.id, targetLoad: 60 },
    ]);
    expect(weight.message).toMatch(/no weight the app can anchor/);
  });

  it("keeps at least one exercise on a day", async () => {
    const rows = await rowsOn(THIRD);
    const all: EnvelopeItem[] = rows.map((row) => ({
      mode: "remove_exercise",
      plannedExerciseId: row.id,
    }));

    const refused = await refusalOf(all);
    expect(refused.message).toMatch(/keeps at least one exercise/);
    ok(await draft(all.slice(0, -1)));
    expect((await rowsOn(THIRD)).length).toBe(rows.length);
  });
});

describe("the weight a coach edit may set", () => {
  it("refuses a weight for an exercise with no history, with the reason Kai can relay", async () => {
    const row = await loadRowOn(SECOND);
    const refused = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: row.id, targetLoad: 50 },
    ]);
    expect(refused.message).toMatch(/no logged history/);
    expect(await loadRangeOf(row.id)).toBeUndefined();
  });

  it("holds the weight to twenty percent either side of the engine's own number", async () => {
    const row = await loadRowOn(SECOND);
    await seedHistory({ exerciseId: row.exerciseId, loadKg: 70, daysAgo: 3 });
    const range = (await loadRangeOf(row.id))!;
    const ask = (targetLoad: number): EnvelopeItem => ({
      mode: "coach_targets",
      plannedExerciseId: row.id,
      targetLoad,
    });

    ok(await draft([ask(range.min)]));
    ok(await draft([ask(range.max)]));
    for (const outside of [range.min - 0.5, range.max + 0.5]) {
      const refused = await refusalOf([ask(outside)]);
      expect(refused.message).toMatch(/within 20%/);
    }
  });

  it("anchors to the engine's number, not the weight the row currently holds", async () => {
    const row = await loadRowOn(SECOND);
    await seedHistory({ exerciseId: row.exerciseId, loadKg: 70, daysAgo: 3 });
    const range = (await loadRangeOf(row.id))!;
    // Writing a very different weight on the row by hand moves nothing.
    await db
      .update(plannedExercises)
      .set({ targetLoadKg: "150.00", targetLoadSource: "user" })
      .where(eq(plannedExercises.id, row.id));

    expect(await loadRangeOf(row.id)).toEqual(range);
    const refused = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: row.id, targetLoad: 150 },
    ]);
    expect(refused.message).toMatch(/within 20%/);
  });

  it("holds a weight that pain was flagged on: it may not go up", async () => {
    const row = await loadRowOn(SECOND);
    await seedHistory({
      exerciseId: row.exerciseId,
      loadKg: 70,
      daysAgo: 3,
      pain: true,
    });
    const range = (await loadRangeOf(row.id))!;

    ok(
      await draft([
        { mode: "coach_targets", plannedExerciseId: row.id, targetLoad: range.max },
      ]),
    );
    const refused = await refusalOf([
      { mode: "coach_targets", plannedExerciseId: row.id, targetLoad: range.max + 2.5 },
    ]);
    expect(refused.message).toMatch(/Pain was flagged/);
  });
});

describe("an exercise pain was flagged on", () => {
  const ask = (
    plannedExerciseId: string,
    change: Record<string, number>,
  ): EnvelopeItem => ({
    mode: "coach_targets",
    plannedExerciseId,
    ...change,
  });

  /** A plain row on a day whose exercise is none of `excluded`, for a control nothing blocks. */
  async function otherRowOn(dayOffset: number, ...excluded: string[]) {
    const row = (await rowsOn(dayOffset)).find(
      (candidate) =>
        !excluded.includes(candidate.exerciseId) &&
        candidate.plannedSets === null &&
        candidate.groupId === null &&
        candidate.repMin !== null &&
        candidate.repMax !== null,
    );
    if (!row) throw new Error(`no other plain row on day ${String(dayOffset)}`);
    return row;
  }

  it("refuses more sets or reps on its row, in words the coach can relay, and allows the same or less", async () => {
    const row = await loadRowOn(SECOND);
    await seedHistory({
      exerciseId: row.exerciseId,
      loadKg: 70,
      daysAgo: 3,
      pain: true,
    });
    const sets = row.sets!;
    const repMax = row.repMax!;

    for (const change of [{ sets: sets + 1 }, { repMax: repMax + 1 }]) {
      const refused = await refusalOf([ask(row.id, change)]);
      expect(refused.reason).toBe("out_of_bounds");
      expect(refused.message).toMatch(/Pain was flagged/);
      expect(refused.message).toMatch(/stay where they are or go down/);
    }
    // Holding and lowering stay allowed, and the card says why the numbers are capped.
    const lowered = ok(
      await draft([
        ask(row.id, { sets: sets - 1, repMax: Math.max(row.repMin!, repMax - 1) }),
      ]),
    );
    expect(lowered.preview.warnings.join(" ")).toMatch(
      /pain was flagged last time, so its sets, reps and weight can stay or go down/,
    );
    ok(await draft([ask(row.id, { sets, repMax: repMax - 1 })]));
  });

  it("holds a row whose newest session flagged pain and ticked no set off", async () => {
    const stopped = await loadRowOn(SECOND);
    const earlier = await otherRowOn(THIRD, stopped.exerciseId);
    // Nothing else is logged for the stopped lift: the flagged session is all there is.
    await seedHistory({
      exerciseId: stopped.exerciseId,
      loadKg: 70,
      daysAgo: 1,
      sessions: 1,
      pain: true,
      performed: false,
    });
    // This lift has real work behind it, then a flagged session where it stopped.
    await seedHistory({ exerciseId: earlier.exerciseId, loadKg: 50, daysAgo: 4 });
    await seedHistory({
      exerciseId: earlier.exerciseId,
      loadKg: 50,
      daysAgo: 1,
      sessions: 1,
      pain: true,
      performed: false,
    });

    for (const row of [stopped, earlier]) {
      const refused = await refusalOf([ask(row.id, { sets: row.sets! + 1 })]);
      expect(refused.reason).toBe("out_of_bounds");
      expect(refused.message).toMatch(/Pain was flagged/);
    }
    ok(await draft([ask(stopped.id, { sets: stopped.sets! - 1 })]));
  });

  it("leaves out of the pool an exercise whose only session flagged pain with nothing performed", async () => {
    const exerciseId = await addableTo(SECOND);
    await seedHistory({
      exerciseId,
      loadKg: 40,
      daysAgo: 1,
      sessions: 1,
      pain: true,
      performed: false,
    });

    for (const list of (await offersAt()).substitutesByPlanned.values())
      expect(list.some((candidate) => candidate.exerciseId === exerciseId)).toBe(false);
    const refused = await refusalOf([
      {
        mode: "add_exercise",
        dayOffset: SECOND,
        exerciseId,
        sets: 3,
        repMin: 10,
        repMax: 12,
      },
    ]);
    expect(refused.message).toMatch(/Pain was flagged on .* last time/);
  });

  it("blocks nothing for an exercise nobody flagged, a flag a later session cleared, or one past the history window", async () => {
    const flagged = await loadRowOn(SECOND);
    const control = await otherRowOn(THIRD, flagged.exerciseId);
    const stale = await otherRowOn(FIRST, flagged.exerciseId, control.exerciseId);
    await seedHistory({
      exerciseId: flagged.exerciseId,
      loadKg: 70,
      daysAgo: 3,
      pain: true,
    });

    ok(await draft([ask(control.id, { sets: control.sets! + 1 })]));
    expect(
      (await refusalOf([ask(flagged.id, { sets: flagged.sets! + 1 })])).message,
    ).toMatch(/Pain was flagged/);

    // A newer session without the flag lifts the hold: the weight hold reads the same one.
    await seedHistory({
      exerciseId: flagged.exerciseId,
      loadKg: 70,
      daysAgo: 1,
      sessions: 1,
    });
    ok(await draft([ask(flagged.id, { sets: flagged.sets! + 1 })]));

    // A flag older than the window the engine reads holds nothing at all.
    await seedHistory({
      exerciseId: stale.exerciseId,
      loadKg: 70,
      daysAgo: 90,
      sessions: 1,
      pain: true,
    });
    ok(await draft([ask(stale.id, { sets: stale.sets! + 1 })]));
  });

  it("is left out of the pool Kai adds from, and refused when named anyway", async () => {
    const exerciseId = await addableTo(SECOND);
    const poolOf = async () =>
      new Set(
        [...(await offersAt()).substitutesByPlanned.values()].flatMap((list) =>
          list.map((candidate) => candidate.exerciseId),
        ),
      );
    expect((await poolOf()).has(exerciseId)).toBe(true);

    await seedHistory({ exerciseId, loadKg: 40, daysAgo: 3, pain: true });

    expect((await poolOf()).has(exerciseId)).toBe(false);
    const refused = await refusalOf([
      {
        mode: "add_exercise",
        dayOffset: SECOND,
        exerciseId,
        sets: 3,
        repMin: 10,
        repMax: 12,
      },
    ]);
    expect(refused.reason).toBe("out_of_bounds");
    expect(refused.message).toMatch(/Pain was flagged on .* last time/);
    expect(await editDrafts()).toHaveLength(0);
  });

  it("is not offered to Kai as a replacement either", async () => {
    const exerciseId = await addableTo(SECOND);
    const before = (await offersAt()).substitutesByPlanned;
    const holder = [...before.entries()].find(([, list]) =>
      list.some((candidate) => candidate.exerciseId === exerciseId),
    );
    expect(holder).toBeDefined();

    await seedHistory({ exerciseId, loadKg: 40, daysAgo: 3, pain: true });

    for (const list of (await offersAt()).substitutesByPlanned.values())
      expect(list.some((candidate) => candidate.exerciseId === exerciseId)).toBe(false);
    const refused = await refusalOf([
      {
        mode: "substitute",
        plannedExerciseId: holder![0],
        replacementExerciseId: exerciseId,
      },
    ]);
    expect(refused.reason).toBe("out_of_bounds");
    expect(refused.message).toMatch(/Pain was flagged on .* last time/);
  });

  it("is checked again at approval: a flag raised after the proposal stops the raise", async () => {
    const row = await loadRowOn(SECOND);
    const outcome = ok(await draft([ask(row.id, { sets: row.sets! + 1 })]));
    await seedHistory({
      exerciseId: row.exerciseId,
      loadKg: 70,
      daysAgo: 1,
      sessions: 1,
      pain: true,
    });
    const revision = await revisionOf();

    const applied = await approve(outcome.requestId);

    expect(applied.ok).toBe(false);
    expect(await revisionOf()).toBe(revision);
    expect((await rowById(row.id))!.sets).toBe(row.sets);
  });

  it("answers a turn that asks for more sets with the server's reason and records nothing", async () => {
    const row = await loadRowOn(SECOND);
    await seedHistory({
      exerciseId: row.exerciseId,
      loadKg: 70,
      daysAgo: 3,
      pain: true,
    });
    answerWith(() => ({
      kind: "edit_days",
      items: [
        {
          mode: "coach_targets",
          plannedExerciseId: row.id,
          sets: row.sets! + 1,
          repMin: null,
          repMax: null,
          targetLoad: null,
        },
      ],
    }));

    const { response, json } = await send(await openThread(), "Add a set to that lift");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect((json["message"] as { text: string }).text).toMatch(/Pain was flagged/);
    expect(await requests()).toHaveLength(0);
    expect(await editDrafts()).toHaveLength(0);
  });

  it("answers a turn that names it as an addition with the reason, since it was never in the pool", async () => {
    const exerciseId = await addableTo(SECOND);
    await seedHistory({ exerciseId, loadKg: 40, daysAgo: 3, pain: true });
    answerWith(() => ({
      kind: "edit_days",
      items: [
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 3,
          repMin: 10,
          repMax: 12,
          targetLoad: null,
        },
      ],
    }));

    const { response, json } = await send(await openThread(), "Add that back");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect((json["message"] as { text: string }).text).toMatch(
      /Pain was flagged on .* last time, so it is not added back/,
    );
    expect(await requests()).toHaveLength(0);
    expect(await editDrafts()).toHaveLength(0);
  });

  it("answers a turn that names it as a replacement with the reason", async () => {
    const exerciseId = await addableTo(SECOND);
    const holder = [...(await offersAt()).substitutesByPlanned.entries()].find(
      ([, list]) => list.some((candidate) => candidate.exerciseId === exerciseId),
    );
    expect(holder).toBeDefined();
    await seedHistory({ exerciseId, loadKg: 40, daysAgo: 3, pain: true });
    answerWith(() => ({
      kind: "substitute_exercise",
      plannedExerciseId: holder![0],
      replacementExerciseId: exerciseId,
    }));

    const { response, json } = await send(await openThread(), "Swap that in");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect((json["message"] as { text: string }).text).toMatch(
      /Pain was flagged on .* last time, so it is not swapped back in/,
    );
    expect(await requests()).toHaveLength(0);
    expect(await editDrafts()).toHaveLength(0);
  });

  it("still fails a turn that names an exercise nobody flagged and the offers never listed", async () => {
    answerWith(() => ({
      kind: "edit_days",
      items: [
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId: uuidv7(),
          sets: 3,
          repMin: 10,
          repMax: 12,
          targetLoad: null,
        },
      ],
    }));

    const { response } = await send(await openThread(), "Add that");

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
  });
});

describe("a plan that already has problems", () => {
  const removal = (plannedExerciseId: string): EnvelopeItem => ({
    mode: "remove_exercise",
    plannedExerciseId,
  });

  /** A restriction made after the plan was generated, on the last exercise of a day. */
  async function restrictLastRowOn(dayOffset: number) {
    const rows = await rowsOn(dayOffset);
    const last = rows[rows.length - 1]!;
    await db.insert(movementRestrictions).values({
      id: uuidv7(),
      userId,
      description: "Flagged after the plan was made",
      exerciseId: last.exerciseId,
      active: true,
    });
    return { rows, last };
  }

  it("lets an earlier row come off when a later row already fails a check", async () => {
    const { rows, last } = await restrictLastRowOn(THIRD);
    const first = rows.find(
      (row) => row.groupId === null && row.exerciseId !== last.exerciseId,
    )!;
    expect(rows.indexOf(first)).toBeLessThan(rows.length - 1);

    const outcome = ok(await draft([removal(first.id)]));
    ok(await approve(outcome.requestId));

    expect(await rowById(first.id)).toBeUndefined();
    expect(await rowById(last.id)).toBeDefined();
  });

  it("lets an exercise go in ahead of a row that already fails a check", async () => {
    const { last } = await restrictLastRowOn(THIRD);
    const exerciseId = await addableTo(THIRD);

    ok(
      await draft([
        {
          mode: "add_exercise",
          dayOffset: THIRD,
          exerciseId,
          sets: 2,
          repMin: 10,
          repMax: 12,
          position: 0,
        },
      ]),
    );
    expect(await rowById(last.id)).toBeDefined();
  });

  it("holds a day to every limit it was already over only by refusing a rise", async () => {
    // A week whose busiest muscle is already past the limit, as a generated plan can be.
    const days = [SECOND, THIRD, NEXT_WEEK];
    for (const offset of days)
      for (const row of (await rowsOn(offset)).filter(
        (entry) => entry.plannedSets === null,
      ))
        await db
          .update(plannedExercises)
          .set({ sets: offset === NEXT_WEEK ? 1 : 6 })
          .where(eq(plannedExercises.id, row.id));
    // Busiest first, ties by name, and only a muscle some exercise trains alone,
    // so the add below raises that muscle and nothing else.
    const over = [...(await weekTotals(SECOND)).entries()]
      .filter(([, sets]) => sets > COACH_EDIT_LIMITS.setsPerMusclePerWeek)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    let picked: { crowded: string; held: number; addId: string } | undefined;
    for (const [muscle, sets] of over) {
      const addId = await addableTo(NEXT_WEEK, "strength", muscle).catch(
        () => undefined,
      );
      if (addId) {
        picked = { crowded: muscle, held: sets, addId };
        break;
      }
    }
    expect(picked).toBeDefined();
    const { crowded, held, addId } = picked!;

    // An edit that leaves every figure alone is not blamed for the old ones.
    const unrelated = await plainRowOn(SECOND);
    ok(
      await draft([
        {
          mode: "coach_targets",
          plannedExerciseId: unrelated.id,
          repMin: 6,
          repMax: 9,
        },
      ]),
    );

    // One that raises a muscle already over the limit is refused, with the figures.
    const refused = await refusalOf([
      {
        mode: "add_exercise",
        dayOffset: NEXT_WEEK,
        exerciseId: addId,
        sets: 1,
        repMin: 10,
        repMax: 12,
      },
    ]);
    expect(refused.reason).toBe("out_of_bounds");
    expect(refused.message).toContain(
      `${crowded} would go from ${String(held)} to ${String(held + 1)} working sets this week`,
    );

    // Trimming it is allowed.
    const muscleOf = await targetMusclesOf(
      (await rowsOn(SECOND)).map((row) => row.exerciseId),
    );
    const trim = (await rowsOn(SECOND)).find(
      (row) =>
        row.plannedSets === null &&
        row.groupId === null &&
        row.repMin !== null &&
        (muscleOf.get(row.exerciseId) ?? []).includes(crowded),
    )!;
    ok(
      await draft([
        { mode: "coach_targets", plannedExerciseId: trim.id, sets: trim.sets! - 1 },
      ]),
    );
  });

  it("refuses the same exercise added twice to one day in a batch", async () => {
    const exerciseId = await addableTo(SECOND);
    const add: EnvelopeItem = {
      mode: "add_exercise",
      dayOffset: SECOND,
      exerciseId,
      sets: 2,
      repMin: 10,
      repMax: 12,
    };

    const refused = await refusalOf([add, add]);

    expect(refused.reason).toBe("invalid_edit");
    expect(await editDrafts()).toHaveLength(0);
    // Additions to different days are separate.
    ok(
      await draft([
        add,
        { ...add, dayOffset: THIRD, exerciseId: await addableTo(THIRD) },
      ]),
    );
  });

  it("leaves the day's positions running 0, 1, 2 after an add and a removal in one batch", async () => {
    const [first] = await rowsOn(SECOND);
    const exerciseId = await addableTo(SECOND);
    const outcome = ok(
      await draft([
        removal(first!.id),
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId,
          sets: 2,
          repMin: 10,
          repMax: 12,
        },
        removal((await rowsOn(SECOND))[1]!.id),
      ]),
    );
    ok(await approve(outcome.requestId));

    const rows = await rowsOn(SECOND);
    expect(rows.map((row) => row.position)).toEqual(rows.map((_, index) => index));
    expect(rows[rows.length - 1]!.exerciseId).toBe(exerciseId);
  });
});

describe("a coach turn that proposes direct edits", () => {
  const targets = (plannedExerciseId: string, overrides = {}) => ({
    mode: "coach_targets" as const,
    plannedExerciseId,
    sets: null,
    repMin: null,
    repMax: null,
    targetLoad: null,
    ...overrides,
  });

  const replyOf = (json: Record<string, unknown>) =>
    (json["message"] as { text: string }).text;

  it("fails the turn for an exercise outside the pool the offer named, and records nothing", async () => {
    answerWith(() => ({
      kind: "edit_days",
      items: [
        {
          mode: "add_exercise",
          dayOffset: SECOND,
          exerciseId: uuidv7(),
          sets: 3,
          repMin: 10,
          repMax: 12,
          targetLoad: null,
        },
      ],
    }));

    const { response } = await send(await openThread(), "Add something");

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
    expect(await editDrafts()).toHaveLength(0);
  });

  it("fails the turn for a row or day the offer never listed", async () => {
    const [late] = await rowsOn(LATE);
    const exerciseId = await addableTo(SECOND);
    for (const item of [
      targets(late!.id, { sets: 3 }),
      targets(uuidv7(), { sets: 3 }),
      {
        mode: "add_exercise" as const,
        dayOffset: LATE,
        exerciseId,
        sets: 3,
        repMin: 10,
        repMax: 12,
        targetLoad: null,
      },
      {
        mode: "add_exercise" as const,
        dayOffset: 2,
        exerciseId,
        sets: 3,
        repMin: 10,
        repMax: 12,
        targetLoad: null,
      },
    ]) {
      answerWith(() => ({ kind: "edit_days", items: [item] }));
      const { response } = await send(await openThread(), "Change that");
      expect(response.status, JSON.stringify(item)).toBe(503);
    }
    expect(await requests()).toHaveLength(0);
  });

  it("fails the turn for a client that was never offered the capability", async () => {
    const [row] = await rowsOn(SECOND);
    answerWith(() => ({
      kind: "edit_days",
      items: [{ mode: "remove_exercise", plannedExerciseId: row!.id }],
    }));

    const { response } = await send(await openThread(), "Drop it", uuidv7(), LACKING);

    expect(response.status).toBe(503);
    expect(await requests()).toHaveLength(0);
    expect(await rowById(row!.id)).toBeDefined();
  });

  it("keeps the reply and drops the proposal when a number is past the limits", async () => {
    const row = await plainRowOn(SECOND);
    answerWith(() => ({ kind: "edit_days", items: [targets(row.id, { sets: 9 })] }));

    const { response, json } = await send(await openThread(), "Make it nine sets");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(replyOf(json).length).toBeGreaterThan(0);
    expect(await requests()).toHaveLength(0);
    expect((await rowById(row.id))!.sets).toBe(row.sets);
  });

  it("keeps the reply and drops the proposal for a row offered only for removal", async () => {
    const [week2] = await rowsOn(NEXT_WEEK);
    answerWith(() => ({ kind: "edit_days", items: [targets(week2!.id, { sets: 3 })] }));

    const { response, json } = await send(
      await openThread(),
      "More sets next Saturday",
    );

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(await requests()).toHaveLength(0);
  });

  it("keeps the reply and drops a list in which an edit names nothing to change", async () => {
    const row = await plainRowOn(SECOND);
    answerWith(() => ({ kind: "edit_days", items: [targets(row.id)] }));

    const { response, json } = await send(await openThread(), "Change it");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(await requests()).toHaveLength(0);
  });

  it("says why an edit past the plan's limits was not drafted, in the server's words", async () => {
    const row = await loadRowOn(SECOND);
    await seedHistory({ exerciseId: row.exerciseId, loadKg: 70, daysAgo: 3 });
    const range = (await loadRangeOf(row.id))!;
    answerWith(() => ({
      kind: "edit_days",
      items: [targets(row.id, { targetLoad: range.max * 2 })],
    }));

    const { response, json } = await send(await openThread(), "Double it");

    expect(response.status).toBe(200);
    expect(json["proposal"]).toBeNull();
    expect(replyOf(json)).toMatch(/within 20%/);
    expect(await requests()).toHaveLength(0);
    expect(await editDrafts()).toHaveLength(0);
  });

  it("returns the proposal on replay to a client that can show it and withholds it from one that cannot", async () => {
    const [row] = await rowsOn(SECOND);
    answerWith(() => ({
      kind: "edit_days",
      items: [{ mode: "remove_exercise", plannedExerciseId: row!.id }],
    }));
    const threadId = await openThread();
    const first = await send(threadId, "Drop it");
    const proposalId = (first.json["proposal"] as { proposalId: string }).proposalId;

    const shown = await send(threadId, "Drop it", first.requestId);
    expect(shown.json["replayed"]).toBe(true);
    expect(shown.json["proposal"]).toMatchObject({ proposalId, kind: "edit" });

    const withheld = await send(threadId, "Drop it", first.requestId, LACKING);
    expect(withheld.json["replayed"]).toBe(true);
    expect(withheld.json["proposal"]).toBeNull();
    // Withheld is not withdrawn.
    const [recorded] = await requests();
    expect(recorded).toMatchObject({ id: proposalId, kind: "edit", status: "pending" });
  });

  it("still shows a computed option to a client without the capability on replay", async () => {
    answerWith(() => null);
    const computed = await offersAt();
    const option = [...computed.optionsById.values()][0]!;
    answerWith(() => ({ kind: "apply_target_option", optionId: option.optionId }));
    const threadId = await openThread();
    const first = await send(threadId, "Keep it", uuidv7(), LACKING);
    expect(first.json["proposal"]).toMatchObject({ kind: "edit" });

    const replayed = await send(threadId, "Keep it", first.requestId, LACKING);
    expect(replayed.json["proposal"]).toMatchObject({ kind: "edit" });
  });
});

function workingSetsOfRows(
  rows: { sets: number | null; plannedSets: unknown }[],
): number {
  return rows.reduce((sum, row) => sum + workingSetsOf(row), 0);
}
