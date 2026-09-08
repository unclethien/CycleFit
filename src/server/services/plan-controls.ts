import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  previewRestDayRotation,
  type RestDayRotation,
} from "@/domain/planning/rotate-rest-day";
import {
  planControlPreviewSchema,
  type PlanChangeApproval,
  type PlanControlPreviewInput,
} from "@/lib/cycles/plan-controls";
import { db } from "@/server/db/client";
import type { TransactionRunner } from "@/server/db/client";
import { workoutDays } from "@/server/db/schema";
import {
  advanceCycleRevision,
  captureCycleRevision,
} from "@/server/repositories/cycle-revisions";
import {
  markApplied,
  markOthersStale,
  markStale,
  PlanChangeRolledBack,
  resolveApproval,
  type RecordedPlanChange,
} from "@/server/services/plan-change-approval";
import {
  applyEditWithin,
  type EditFailure,
  type PlanEditResult,
} from "@/server/services/coach-plan-proposal";
import {
  loadPlanControlContext,
  startedDayIds,
  type PlanControlContext,
} from "@/server/services/plan-control-context";
import {
  approveReplacementWithin,
  type PlanReplacementResult,
  type ReplacementFailure,
} from "@/server/services/plan-replacement";

type PreviewBase = {
  cycleId: string;
  expectedRevision: number;
  contextHash: string;
  today: string;
  /** A schedule preview is never an approval or a training-safety clearance. */
  previewOnly: true;
};
export type PlanControlPreview =
  | (PreviewBase & {
      kind: "reset";
      currentStartsOn: string;
      currentEndsOn: string;
      keepsCurrentPlan: true;
      requiresReplacementApproval: true;
    })
  | (PreviewBase &
      RestDayRotation & { kind: "skip"; requiresAvailabilityConfirmation: boolean });

type PlanControlFailure =
  | "not_found"
  | "not_active"
  | "stale_revision"
  | "invalid_request"
  | "profile_required"
  | "started_workout"
  | "invalid_schedule"
  | "outside_cycle"
  | "already_rest"
  | "no_future_rest";

export type PlanControlPreviewOutcome =
  | { ok: true; preview: PlanControlPreview }
  | { ok: false; reason: PlanControlFailure; message: string };

const MESSAGES = {
  not_found: "That cycle does not exist.",
  not_active: "Only the current active plan can use this control.",
  stale_revision: "The plan changed. Refresh it before previewing again.",
  invalid_request: "Preview today's workout using the current plan version.",
  profile_required: "Set your available training days before moving a workout.",
  started_workout: "A workout has already started. Its plan cannot be moved or reset.",
  invalid_schedule:
    "This plan needs a complete fourteen-day schedule before it can be moved.",
  outside_cycle: "Today is outside this plan's dates.",
  already_rest: "Today is already a rest day.",
  no_future_rest: "There is no later rest day in this plan week to bring forward.",
  context_changed: "The plan changed since you reviewed this move. Review it again.",
  not_pending: "That request was already decided.",
  availability_unconfirmed:
    "Confirm the days this move makes unavailable before applying it.",
  approval_mismatch: "That approval does not match the request it names.",
  not_onboarded: "Finish onboarding before planning a replacement.",
  unsupported_schedule: "Adjust your training schedule before planning a replacement.",
  no_replacement: "Plan a replacement before approving the reset.",
  replacement_invalid:
    "The replacement no longer passes its checks. Plan it again before approving.",
  invalid_edit: "That edit names something the plan does not offer.",
  not_editable: "Only future workouts that have not been started can be edited.",
  evidence_consumed:
    "That progression was already applied from the same workouts. Log another session before raising it again.",
} as const;

const isKnownReason = (reason: string): reason is keyof typeof MESSAGES =>
  reason in MESSAGES;

const fail = <Reason extends keyof typeof MESSAGES>(
  reason: Reason,
): { ok: false; reason: Reason; message: string } => ({
  ok: false,
  reason,
  message: MESSAGES[reason],
});

/** Read-only: no reset intent, archive, day update or approval is written here. */
export async function previewPlanControl(
  userId: string,
  cycleId: string,
  input: PlanControlPreviewInput,
  now = new Date(),
): Promise<PlanControlPreviewOutcome> {
  const parsed = planControlPreviewSchema.safeParse(input);
  if (!parsed.success) return fail("invalid_request");
  if (!z.uuid().safeParse(cycleId).success) return fail("not_found");
  const request = parsed.data;
  return db.transaction(
    async (tx) => {
      const loaded = await loadPlanControlContext(tx, {
        userId,
        cycleId,
        kind: request.kind,
        expectedRevision: request.expectedRevision,
        now,
        lock: false,
      });
      if (!loaded.ok) return fail(loaded.reason);
      const context = loaded.context;
      if (
        request.requestedDate !== undefined &&
        request.requestedDate !== context.today
      )
        return fail("invalid_request");
      if (request.kind === "reset" && context.sessions.length > 0)
        return fail("started_workout");
      const base: PreviewBase = {
        cycleId,
        expectedRevision: context.cycle.revision,
        contextHash: context.contextHash,
        today: context.today,
        previewOnly: true,
      };
      if (request.kind === "reset")
        return {
          ok: true,
          preview: {
            ...base,
            kind: "reset",
            currentStartsOn: context.cycle.startsOn,
            currentEndsOn: context.cycle.endsOn,
            keepsCurrentPlan: true,
            requiresReplacementApproval: true,
          },
        };
      const rotation = rotationFor(context);
      if (!rotation.ok) return fail(rotation.reason);
      return {
        ok: true,
        preview: {
          ...base,
          ...rotation.preview,
          kind: "skip",
          requiresAvailabilityConfirmation:
            rotation.preview.unavailableDates.length > 0,
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

function rotationFor(
  context: PlanControlContext,
): { ok: true; preview: RestDayRotation } | { ok: false; reason: PlanControlFailure } {
  if (!context.profile?.availableDays?.length)
    return { ok: false, reason: "profile_required" };
  return previewRestDayRotation({
    startsOn: context.cycle.startsOn,
    today: context.today,
    days: context.days,
    availableWeekdays: context.profile.availableDays,
    startedDayIds: startedDayIds(context),
  });
}

export type RestDayRotationResult = {
  kind: "skip";
  cycleId: string;
  appliedAt: string;
  revision: number;
  today: string;
  moves: { workoutDayId: string; fromDate: string; toDate: string }[];
  unavailableDates: string[];
};

export type PlanChangeResult =
  RestDayRotationResult | PlanReplacementResult | PlanEditResult;

export type PlanControlApplyOutcome =
  | { ok: true; result: PlanChangeResult; replayed: boolean }
  | {
      ok: false;
      reason:
        | PlanControlFailure
        | ReplacementFailure
        | EditFailure
        | "context_changed"
        | "not_pending"
        | "availability_unconfirmed"
        | "approval_mismatch";
      message: string;
    };

/**
 * Applies a recorded plan change under the cycle's row lock.
 *
 * The approval names a request that was already recorded as intent; nothing a
 * client sends describes the change itself. The server recomputes the change
 * from state read inside the lock and refuses when that no longer matches the
 * context the user approved — a workout started, a preference changed, another
 * device edited the plan. A forged mapping has nowhere to enter. Which change
 * runs is decided by the recorded request's kind, never by the caller.
 */
export async function applyPlanChange(
  userId: string,
  cycleId: string,
  approval: PlanChangeApproval,
  now = new Date(),
): Promise<PlanControlApplyOutcome> {
  if (!z.uuid().safeParse(cycleId).success) return fail("not_found");
  try {
    return await db.transaction(async (tx) => {
      const resolved = await resolveApproval(tx, userId, cycleId, approval);
      if (resolved.kind === "refused") return fail(resolved.reason);
      if (resolved.kind === "replay")
        return {
          ok: true,
          result: resolved.result as PlanChangeResult,
          replayed: true,
        };
      const { recorded } = resolved;
      const outcome =
        recorded.kind === "reset"
          ? await approveReplacementWithin(tx, userId, recorded, approval, now)
          : recorded.kind === "skip"
            ? await applyRotationWithin(tx, userId, recorded, approval, now)
            : await applyEditWithin(tx, userId, recorded, approval, now);
      if (!outcome.ok) return fail(outcome.reason);
      await markOthersStale(tx, cycleId, recorded.id, now);
      return { ok: true, result: outcome.result, replayed: false };
    });
  } catch (error) {
    if (error instanceof PlanChangeRolledBack && isKnownReason(error.reason))
      return fail(error.reason);
    throw error;
  }
}

async function applyRotationWithin(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  approval: PlanChangeApproval,
  now: Date,
): Promise<PlanControlApplyOutcome> {
  const loaded = await loadPlanControlContext(tx, {
    userId,
    cycleId: recorded.cycleId,
    kind: "skip",
    expectedRevision: recorded.baseRevision,
    now,
    lock: true,
  });
  if (!loaded.ok) {
    if (loaded.reason === "stale_revision") await markStale(tx, recorded.id, now);
    return fail(loaded.reason);
  }
  const context = loaded.context;
  if (context.contextHash !== recorded.contextHash) {
    await markStale(tx, recorded.id, now);
    return fail("context_changed");
  }
  // A rotation approved yesterday must not move today's plan: the date the
  // user reviewed is part of the request, not re-derived at apply time.
  if (recorded.payload.requestedDate !== context.today) {
    await markStale(tx, recorded.id, now);
    return fail("context_changed");
  }
  const rotation = rotationFor(context);
  if (!rotation.ok) {
    await markStale(tx, recorded.id, now);
    return fail(rotation.reason);
  }
  if (
    rotation.preview.unavailableDates.length > 0 &&
    !approval.acknowledgeAvailabilityException
  )
    return fail("availability_unconfirmed");

  await captureCycleRevision(tx, userId, recorded.cycleId);
  await moveDayOffsets(tx, recorded.cycleId, rotation.preview.moves);
  await advanceCycleRevision(tx, userId, recorded.cycleId);

  const result: RestDayRotationResult = {
    kind: "skip",
    cycleId: recorded.cycleId,
    appliedAt: now.toISOString(),
    revision: context.cycle.revision + 1,
    today: context.today,
    moves: rotation.preview.moves.map((move) => ({
      workoutDayId: move.workoutDayId,
      fromDate: move.fromDate,
      toDate: move.toDate,
    })),
    unavailableDates: rotation.preview.unavailableDates,
  };
  await markApplied(tx, recorded.id, result, now);
  return { ok: true, result, replayed: false };
}

/**
 * Rewrites day offsets in two passes.
 *
 * `workout_days_cycle_day_offset_key` is a plain unique constraint, checked per
 * row rather than at commit, so shifting a run of days one place forward would
 * collide with a day that has not moved yet. The first pass parks every moving
 * row in a range no real offset occupies and the second lands them, which keeps
 * one statement's intermediate state legal without deferring the constraint.
 * `day_offset` carries no bound check, so the parking range is permitted; it
 * never survives the transaction.
 */
const PARKING_OFFSET = 1000;

async function moveDayOffsets(
  tx: TransactionRunner,
  cycleId: string,
  moves: readonly { workoutDayId: string; toOffset: number }[],
): Promise<void> {
  for (const move of moves) {
    await tx
      .update(workoutDays)
      .set({ dayOffset: PARKING_OFFSET + move.toOffset })
      .where(
        and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.id, move.workoutDayId)),
      );
  }
  for (const move of moves) {
    await tx
      .update(workoutDays)
      .set({ dayOffset: move.toOffset })
      .where(
        and(eq(workoutDays.cycleId, cycleId), eq(workoutDays.id, move.workoutDayId)),
      );
  }
  const [remaining] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(workoutDays)
    .where(and(eq(workoutDays.cycleId, cycleId), sql`${workoutDays.dayOffset} > 13`));
  if ((remaining?.count ?? 0) > 0)
    throw new Error("Rotation left a temporary day offset in place.");
}
