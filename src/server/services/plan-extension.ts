import "server-only";
import { uuidv7 } from "uuidv7";

import {
  EXTEND_WEEKS,
  introducedIssues,
  previewExtend,
  type ExtendWeeks,
} from "@/domain/planning/extend-cycle";
import { readPercentOfMax } from "@/domain/progression/from-cyclefit";
import { dayCountOf } from "@/lib/cycles/cycle-length";
import {
  cyclePlanSchema,
  type CyclePlan,
  type CyclePlanDay,
} from "@/lib/cycles/plan-input";
import type { UnitSystem } from "@/lib/workouts/load-units";
import type { TransactionRunner } from "@/server/db/client";
import { appendCycleDays } from "@/server/repositories/cycle-editor";
import {
  advanceCycleRevision,
  captureCycleRevision,
  plannedDate,
} from "@/server/repositories/cycle-revisions";
import { withPlannedInspirationCandidates } from "@/server/services/cycle-activation";
import {
  markApplied,
  markStale,
  recheckWithinLock,
  type RecordedPlanChange,
} from "@/server/services/plan-change-approval";
import type { PlanControlContext } from "@/server/services/plan-control-context";
import { loadPlanningContext } from "@/server/services/planning-context";
import {
  seedStartingLoads,
  withPlanLoads,
} from "@/server/services/seed-starting-loads";

/**
 * Adding whole weeks to the plan being lived.
 *
 * The preview and the approval ask one question of one function, so the card
 * never offers a week the approval would refuse: the plan is read as stored,
 * each added day copies the day a week before it (`previewExtend`), and the
 * result is held to the same gates a generated plan is held to, against the user
 * as they are now. Approval repeats all of it under the cycle's row lock, then
 * writes only the new days and the cycle's last date; every day the plan already
 * has, trained or not, is left exactly as it is.
 */

/** Why a week cannot be added, which the preview and the approval both give. */
export type ExtendRefusal = "not_onboarded" | "too_long" | "ended" | "schedule_changed";

export type ExtendFailure =
  | ExtendRefusal
  | "not_found"
  | "not_active"
  | "stale_revision"
  | "context_changed"
  | "invalid_request";

export type ExtendPreviewDetails = {
  weeks: ExtendWeeks;
  currentEndsOn: string;
  endsOn: string;
  dayCount: number;
  /** Every day the extension adds, rest days included. */
  days: { dayOffset: number; date: string; name: string | null; isRest: boolean }[];
};

export type PlanExtendedResult = {
  kind: "extend";
  cycleId: string;
  appliedAt: string;
  revision: number;
  weeks: ExtendWeeks;
  endsOn: string;
  dayCount: number;
};

/** What `extendFor` works out: the days to write and what the card says about them. */
type Extension = {
  details: ExtendPreviewDetails;
  stored: CyclePlan;
  added: CyclePlanDay[];
  gates: Awaited<ReturnType<typeof withPlannedInspirationCandidates>>;
  unitSystem: UnitSystem;
};

/** The plan as the stored schema reads it, from rows the context already holds. */
function storedPlanOf(context: PlanControlContext) {
  const byPosition = <T extends { position: number; id: string }>(a: T, b: T) =>
    a.position - b.position || a.id.localeCompare(b.id);
  const numeric = (value: string | null) => (value === null ? null : Number(value));

  return cyclePlanSchema.safeParse({
    startsOn: context.cycle.startsOn,
    goal: context.cycle.goal,
    days: context.days.map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: day.estimatedMinutes,
      notes: day.notes ?? undefined,
      groups: context.groups
        .filter((group) => group.workoutDayId === day.id)
        .sort(byPosition)
        .map((group) => ({
          id: group.id,
          kind: group.kind,
          label: group.label,
          rounds: group.rounds,
          restSecondsAfter: group.restSecondsAfter,
        })),
      exercises: context.planned
        .filter((row) => row.workoutDayId === day.id)
        .sort(byPosition)
        .map((row) => ({
          id: row.id,
          exerciseId: row.exerciseId,
          groupId: row.groupId,
          sets: row.sets,
          plannedSets: row.plannedSets,
          repMin: row.repMin,
          repMax: row.repMax,
          targetLoadKg: numeric(row.targetLoadKg),
          targetLoadSource: row.targetLoadSource,
          targetAssistedLoadKg: numeric(row.targetAssistedLoadKg),
          targetRir: row.targetRir,
          targetRpe: numeric(row.targetRpe),
          targetDurationSeconds: row.targetDurationSeconds,
          targetDistanceM: numeric(row.targetDistanceM),
          restSeconds: row.restSeconds,
          progressionStrategy: row.progressionStrategy,
          trainingMaxKg: numeric(row.trainingMaxKg),
          percentOfMax: readPercentOfMax(row.progressionConfig) ?? null,
          sourceType: row.sourceType,
          note: row.note ?? undefined,
        })),
    })),
  });
}

/**
 * The extension for `weeks`, from state read in the caller's transaction, or why
 * there is none. Read-only: it is the preview's whole answer and the first half
 * of the approval's.
 */
async function extendFor(
  tx: TransactionRunner,
  userId: string,
  context: PlanControlContext,
  weeks: ExtendWeeks,
): Promise<{ ok: true; extension: Extension } | { ok: false; reason: ExtendRefusal }> {
  const planning = await loadPlanningContext(userId, tx);
  if (planning === null) return { ok: false, reason: "not_onboarded" };

  const stored = storedPlanOf(context);
  // A plan the stored schema cannot read, or one whose days do not run to its
  // own last date, is not one a week can be copied from.
  if (
    !stored.success ||
    stored.data.days.length !== dayCountOf(context.cycle.startsOn, context.cycle.endsOn)
  )
    return { ok: false, reason: "schedule_changed" };

  // Rows an inspiration or a refresh put on the plan are not in the pool the
  // planner picks from, so the plan's own exercises are added back by id.
  const gates = await withPlannedInspirationCandidates(
    userId,
    planning,
    stored.data.days.flatMap((day) => day.exercises.map((row) => row.exerciseId)),
    tx,
  );
  const previewed = previewExtend(
    {
      plan: stored.data,
      today: context.today,
      gates,
      newId: uuidv7,
    },
    weeks,
  );
  if (!previewed.ok) return { ok: false, reason: previewed.reason };

  const longer = cyclePlanSchema.safeParse({
    ...stored.data,
    days: [...stored.data.days, ...previewed.days],
  });
  if (!longer.success) return { ok: false, reason: "schedule_changed" };

  return {
    ok: true,
    extension: {
      details: {
        weeks,
        currentEndsOn: context.cycle.endsOn,
        endsOn: previewed.endsOn,
        dayCount: previewed.dayCount,
        days: previewed.days.map((day) => ({
          dayOffset: day.dayOffset,
          date: plannedDate(context.cycle.startsOn, day.dayOffset),
          name: day.name,
          isRest: day.isRest,
        })),
      },
      stored: stored.data,
      added: previewed.days,
      gates,
      unitSystem: planning.profile.unitSystem,
    },
  };
}

export async function previewExtendDetails(
  tx: TransactionRunner,
  userId: string,
  context: PlanControlContext,
  weeks: ExtendWeeks,
): Promise<
  { ok: true; details: ExtendPreviewDetails } | { ok: false; reason: ExtendRefusal }
> {
  const extended = await extendFor(tx, userId, context, weeks);
  return extended.ok ? { ok: true, details: extended.extension.details } : extended;
}

/**
 * Applies a recorded extension under the cycle's row lock.
 *
 * The weeks come from the recorded request, never from the approval. Everything
 * else is recomputed from state read inside the lock and compared against the
 * fingerprint the user approved: a set logged, a workout started, a changed
 * profile or an edited plan closes the request instead of writing. The days
 * written are the ones just recomputed, with their starting weights seeded from
 * the lifter's own recent days, and nothing is written until every check has
 * passed.
 */
export async function applyExtendWithin(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  now: Date,
): Promise<
  { ok: true; result: PlanExtendedResult } | { ok: false; reason: ExtendFailure }
> {
  const checked = await recheckWithinLock(tx, recorded, userId, now, "extend");
  if (!checked.ok) return checked;
  const { context } = checked;

  const stale = async (reason: ExtendFailure) => {
    await markStale(tx, recorded, now);
    return { ok: false as const, reason };
  };
  const weeks = EXTEND_WEEKS.find((candidate) => candidate === recorded.payload.weeks);
  // A recorded extension always carries its weeks; a row without them is
  // broken, and refusing beats adding weeks nobody named.
  if (weeks === undefined) return stale("invalid_request");

  const extended = await extendFor(tx, userId, context, weeks);
  if (!extended.ok) return stale(extended.reason);
  const { details, stored, added, gates, unitSystem } = extended.extension;

  const seeded = withPlanLoads(
    added,
    await seedStartingLoads(userId, added, { unitSystem, now }, tx),
  );
  // Seeding only improves the new days. A seed that would break a gate the
  // unseeded days pass is left out rather than refusing the extension.
  const days =
    introducedIssues(stored, { ...stored, days: [...stored.days, ...seeded] }, gates)
      .length === 0
      ? seeded
      : added;

  await captureCycleRevision(tx, userId, recorded.cycleId);
  await appendCycleDays(tx, userId, recorded.cycleId, days, details.endsOn);
  await advanceCycleRevision(tx, userId, recorded.cycleId);

  const result: PlanExtendedResult = {
    kind: "extend",
    cycleId: recorded.cycleId,
    appliedAt: now.toISOString(),
    revision: context.cycle.revision + 1,
    weeks,
    endsOn: details.endsOn,
    dayCount: details.dayCount,
  };
  await markApplied(tx, recorded.id, result, now);
  return { ok: true, result };
}
