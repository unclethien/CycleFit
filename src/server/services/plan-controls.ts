import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  previewRestDayRotation,
  type RestDayRotation,
} from "@/domain/planning/rotate-rest-day";
import {
  catchUpMissedDay,
  missedDaysFor,
  type CatchUp,
  type CatchUpFailure,
  type MissedDay,
} from "@/domain/planning/catch-up-missed-day";
import {
  previewWorkoutDayReschedule,
  type RescheduleAssignment,
  type WorkoutDayReschedule,
} from "@/domain/planning/reschedule-workout-days";
import {
  previewWorkoutDaySwap,
  swapDayOptions,
  type SwapDayOption,
  type WorkoutDaySwap,
} from "@/domain/planning/swap-workout-days";
import {
  planControlPreviewSchema,
  type PlanChangeApproval,
  type PlanControlPreviewInput,
} from "@/lib/cycles/plan-controls";
import { valueByKey } from "@/server/db/batch-update";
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
  recheckWithinLock,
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
  hasActiveSession,
  trainedDayIds,
  type PlanControlContext,
} from "@/server/services/plan-control-context";
import { endActiveCycleWithin } from "@/server/services/plan-ending";
import { dayNameKey } from "@/domain/planning/start-with-day";
import { countsAsTrained } from "@/domain/workouts/trained-session";
import {
  applyExtendWithin,
  previewExtendDetails,
  type ExtendFailure,
  type ExtendPreviewDetails,
  type PlanExtendedResult,
} from "@/server/services/plan-extension";
import {
  approveReplacementWithin,
  resetRefusal,
  type PlanReplacementResult,
  type ReplacementFailure,
} from "@/server/services/plan-replacement";
import {
  applyRewriteWithin,
  previewRewriteDetails,
  REWRITE_MESSAGES,
  type PlanRewriteResult,
  type RewriteFailure,
  type RewritePreviewDetails,
} from "@/server/services/plan-rewrite";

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
      /** The day the replacement would open on: the one named, else today. */
      startsOn: string;
      /** The training day the replacement should open on, when one was asked for. */
      startWith?: string;
      /** Workouts the plan's history keeps when it is archived, from the sessions the fingerprint covers. */
      loggedWorkouts: number;
      keepsCurrentPlan: true;
      requiresReplacementApproval: true;
    })
  | (PreviewBase &
      RestDayRotation & { kind: "skip"; requiresAvailabilityConfirmation: boolean })
  | (PreviewBase &
      WorkoutDaySwap & { kind: "swap"; requiresAvailabilityConfirmation: boolean })
  | (PreviewBase &
      WorkoutDayReschedule & {
        kind: "reschedule";
        requiresAvailabilityConfirmation: boolean;
        /** Present when the arrangement is a catch-up the server computed. */
        catchUp?: CatchUpPreview;
      })
  | (PreviewBase &
      RewritePreviewDetails & {
        kind: "rewrite";
        /** The session the first replaced training day should carry, when one was asked for. */
        startWith?: string;
      })
  | (PreviewBase & {
      kind: "end";
      /** Workouts that stay in the history, from the sessions the fingerprint covers. */
      loggedWorkouts: number;
    })
  | (PreviewBase & ExtendPreviewDetails & { kind: "extend" });

/**
 * What a catch-up adds to a reschedule preview: the skipped date, the
 * arrangement the server computed for it (which the client records beside
 * `catchUpFrom`, and which approval recomputes and compares), and the workout
 * that will not happen this cycle when no rest day was left to absorb the slide.
 */
export type CatchUpPreview = {
  missedDate: string;
  assignments: RescheduleAssignment[];
  dropped: CatchUp["dropped"];
};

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
  | "no_future_rest"
  | "same_date"
  | "rest_to_rest"
  | "in_past"
  | "not_a_permutation"
  | "no_change"
  | "nothing_to_rewrite"
  | "workout_in_progress"
  | "trained_today"
  | "invalid_start_date"
  | "not_onboarded"
  | "too_long"
  | "ended"
  | "schedule_changed"
  | "not_missed"
  | "missed_rest_day"
  | "missed_outside_cycle"
  | "catch_up_trained_today"
  | "catch_up_workout_open";

export type PlanControlPreviewOutcome =
  | { ok: true; preview: PlanControlPreview }
  | { ok: false; reason: PlanControlFailure; message: string };

const MESSAGES = {
  not_found: "That cycle does not exist.",
  unsupported_kind: "This version of the app cannot apply that change.",
  not_active: "Only the current active plan can use this control.",
  stale_revision: "The plan changed. Refresh it before previewing again.",
  invalid_request: "Preview today's workout using the current plan version.",
  profile_required: "Set your available training days before moving a workout.",
  started_workout: "A workout has already started. Its plan cannot be moved.",
  invalid_schedule:
    "This plan needs a day for every one of its dates before it can be moved.",
  outside_cycle: "Today is outside this plan's dates.",
  already_rest: "Today is already a rest day.",
  no_future_rest: "There is no later rest day in this plan week to bring forward.",
  same_date: "A swap needs two different dates.",
  rest_to_rest: "Both of those days are rest days, so swapping them changes nothing.",
  in_past: "Only today and the days after it can be moved to a new date.",
  not_a_permutation:
    "That arrangement has to place every day it moves exactly once. Name every date that changes.",
  no_change: "That arrangement leaves every day on the date it already has.",
  workout_in_progress:
    "Finish or abandon the workout in progress before ending or replacing this plan.",
  trained_today:
    "You trained today, so a new plan can start tomorrow at the earliest. Ask Kai to start it tomorrow.",
  invalid_start_date:
    "That start day is no longer available. A new plan starts today or within the next 6 days.",
  too_long: "A plan can run 28 days at most. Ask for a fresh plan to go further.",
  ended: "This plan has already run its last day. Review it and plan the next one.",
  schedule_changed:
    "This plan no longer fits your schedule, equipment or session length, or cannot be repeated as it stands. Ask for a fresh plan instead.",
  not_missed: "Only a day that has already passed can be caught up.",
  missed_rest_day: "That was a rest day, so there is nothing to catch up.",
  missed_outside_cycle:
    "That date is not in this plan. Only a day of the current plan can be caught up.",
  catch_up_trained_today:
    "You have already trained today, so a missed day cannot be moved onto it.",
  catch_up_workout_open:
    "Finish or end the workout in progress before catching up a missed day.",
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
  replacement_changed:
    "The replacement changed since you reviewed it. Review the new one before approving.",
  planning_in_progress: "A plan is already being drafted. Give it a moment.",
  draft_changed:
    "The plan you were replacing changed in the meantime. Reload and look again.",
  invalid_edit: "That edit names something the plan does not offer.",
  not_editable: "Only future workouts that have not been started can be edited.",
  out_of_bounds:
    "That edit goes beyond what the coach may set on a plan, or no longer fits it. Review it again.",
  evidence_consumed:
    "That progression was already applied from the same workouts. Log another session before raising it again.",
  ...REWRITE_MESSAGES,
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
      if (request.kind === "reset") {
        const refusal = await resetRefusal(tx, userId, context, request.startsOn);
        if (refusal !== null) return fail(refusal);
      }
      // A session to open with has to be one this plan trains; the card names
      // it, so a name the plan does not carry is not previewed. Only a reset or
      // a rewrite carries one.
      if (
        request.startWith !== undefined &&
        !context.days.some(
          (day) =>
            !day.isRest &&
            dayNameKey(day.name ?? "") === dayNameKey(request.startWith ?? ""),
        )
      )
        return fail("invalid_request");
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
            startsOn: request.startsOn ?? context.today,
            ...(request.startWith === undefined
              ? {}
              : { startWith: request.startWith }),
            loggedWorkouts: loggedWorkoutCount(context),
            keepsCurrentPlan: true,
            requiresReplacementApproval: true,
          },
        };
      if (request.kind === "end") {
        if (hasActiveSession(context)) return fail("workout_in_progress");
        return {
          ok: true,
          preview: {
            ...base,
            kind: "end",
            loggedWorkouts: loggedWorkoutCount(context),
          },
        };
      }
      if (request.kind === "extend") {
        // The schema requires the weeks on an extend; the check is for the types.
        if (request.weeks !== 1 && request.weeks !== 2) return fail("invalid_request");
        const extension = await previewExtendDetails(
          tx,
          userId,
          context,
          request.weeks,
        );
        if (!extension.ok) return fail(extension.reason);
        return { ok: true, preview: { ...base, ...extension.details, kind: "extend" } };
      }
      if (request.kind === "rewrite") {
        const rewrite = previewRewriteDetails(context);
        if (!rewrite.ok) return fail(rewrite.reason);
        return {
          ok: true,
          preview: {
            ...base,
            ...rewrite.details,
            kind: "rewrite",
            ...(request.startWith === undefined
              ? {}
              : { startWith: request.startWith }),
          },
        };
      }
      if (request.kind === "swap") {
        if (request.requestedDates === undefined) return fail("invalid_request");
        const swap = swapFor(context, request.requestedDates);
        if (!swap.ok) return fail(swap.reason);
        return {
          ok: true,
          preview: {
            ...base,
            ...swap.preview,
            kind: "swap",
            requiresAvailabilityConfirmation: swap.preview.unavailableDates.length > 0,
          },
        };
      }
      if (request.kind === "reschedule" && request.catchUpFrom !== undefined) {
        // Any assignments sent beside it are ignored: the server arranges a
        // catch-up itself, and what it arranged is what the client then records.
        const caught = catchUpFor(context, request.catchUpFrom);
        if (!caught.ok) return fail(caught.reason);
        return {
          ok: true,
          preview: {
            ...base,
            ...caught.preview,
            kind: "reschedule",
            requiresAvailabilityConfirmation:
              caught.preview.unavailableDates.length > 0,
            catchUp: {
              missedDate: request.catchUpFrom,
              assignments: caught.catchUp.assignments,
              dropped: caught.catchUp.dropped,
            },
          },
        };
      }
      if (request.kind === "reschedule") {
        if (request.assignments === undefined) return fail("invalid_request");
        const reschedule = rescheduleFor(context, request.assignments);
        if (!reschedule.ok) return fail(reschedule.reason);
        return {
          ok: true,
          preview: {
            ...base,
            ...reschedule.preview,
            kind: "reschedule",
            requiresAvailabilityConfirmation:
              reschedule.preview.unavailableDates.length > 0,
          },
        };
      }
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

/** Workouts the plan's history keeps, counted the way the delete refusal counts them. */
function loggedWorkoutCount(context: PlanControlContext): number {
  return context.sessions.filter(countsAsTrained).length;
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
    trainedDayIds: trainedDayIds(context),
  });
}

/**
 * The two dates a swap exchanges, computed from state read under the lock.
 *
 * A separate predicate from the rotation's because the two answer different
 * questions. A rotation asks what today implies; a swap is told which two dates
 * to exchange and asks only whether it may. Sharing a function would mean one
 * of them deciding the other's dates.
 */
function swapFor(
  context: PlanControlContext,
  dates: readonly [string, string],
): { ok: true; preview: WorkoutDaySwap } | { ok: false; reason: PlanControlFailure } {
  if (!context.profile?.availableDays?.length)
    return { ok: false, reason: "profile_required" };
  return previewWorkoutDaySwap({
    startsOn: context.cycle.startsOn,
    today: context.today,
    days: context.days,
    availableWeekdays: context.profile.availableDays,
    trainedDayIds: trainedDayIds(context),
    dates,
  });
}

/**
 * An arrangement of the remaining days, computed from state read under the lock.
 *
 * Its own predicate beside the swap's: a swap is told a pair and asks whether
 * it may, this is told a whole arrangement and asks the same. Both read the
 * profile first, because where a workout lands is only a problem against the
 * days the user trains.
 */
function rescheduleFor(
  context: PlanControlContext,
  assignments: readonly RescheduleAssignment[],
):
  | { ok: true; preview: WorkoutDayReschedule }
  | { ok: false; reason: PlanControlFailure } {
  if (!context.profile?.availableDays?.length)
    return { ok: false, reason: "profile_required" };
  return previewWorkoutDayReschedule({
    startsOn: context.cycle.startsOn,
    today: context.today,
    days: context.days,
    availableWeekdays: context.profile.availableDays,
    trainedDayIds: trainedDayIds(context),
    assignments,
  });
}

/** The refusal a catch-up's own rules give, in the words the controls share. */
const CATCH_UP_REASONS: Record<CatchUpFailure, PlanControlFailure> = {
  invalid_schedule: "invalid_schedule",
  outside_cycle: "outside_cycle",
  missed_outside_cycle: "missed_outside_cycle",
  not_missed: "not_missed",
  missed_rest_day: "missed_rest_day",
  started_workout: "started_workout",
  trained_today: "catch_up_trained_today",
};

/**
 * Bringing a skipped day to today, computed from state read under the lock.
 *
 * Its own predicate beside the reschedule's: a reschedule is told a whole
 * arrangement and asks whether it may, this is told one date and works the
 * arrangement out. What it works out then goes through the reschedule's own
 * validation, with the catch-up named, so the two cannot disagree about a
 * trained day, a date outside the plan or where a workout lands. A workout that
 * is open anywhere on the plan holds it, since a forgotten session from
 * yesterday is the one thing that would otherwise be slid under the user.
 */
function catchUpFor(
  context: PlanControlContext,
  missedDate: string,
):
  | { ok: true; preview: WorkoutDayReschedule; catchUp: CatchUp }
  | { ok: false; reason: PlanControlFailure } {
  if (!context.profile?.availableDays?.length)
    return { ok: false, reason: "profile_required" };
  if (hasActiveSession(context)) return { ok: false, reason: "catch_up_workout_open" };
  const computed = catchUpMissedDay({
    startsOn: context.cycle.startsOn,
    today: context.today,
    days: context.days,
    trainedDayIds: trainedDayIds(context),
    missedDate,
  });
  if (!computed.ok) return { ok: false, reason: CATCH_UP_REASONS[computed.reason] };
  const checked = previewWorkoutDayReschedule({
    startsOn: context.cycle.startsOn,
    today: context.today,
    days: context.days,
    availableWeekdays: context.profile.availableDays,
    trainedDayIds: trainedDayIds(context),
    assignments: computed.catchUp.assignments,
    catchUp: { missedOffset: computed.catchUp.missedOffset },
  });
  if (!checked.ok) return { ok: false, reason: checked.reason };
  return { ok: true, preview: checked.preview, catchUp: computed.catchUp };
}

/** The same arrangement, whichever order the dates were listed in. */
function sameAssignments(
  a: readonly RescheduleAssignment[],
  b: readonly RescheduleAssignment[] | undefined,
): boolean {
  if (b === undefined || a.length !== b.length) return false;
  const key = (entry: RescheduleAssignment) => `${entry.date}<${entry.from}`;
  const recorded = new Set(b.map(key));
  return a.every((entry) => recorded.has(key(entry)));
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

export type WorkoutDaySwapResult = {
  kind: "swap";
  cycleId: string;
  appliedAt: string;
  revision: number;
  today: string;
  /** The exact pair that was exchanged, in calendar order. */
  dates: [string, string];
  moves: {
    workoutDayId: string;
    fromDate: string;
    toDate: string;
    landsInPast: boolean;
  }[];
  unavailableDates: string[];
};

export type WorkoutDayRescheduleResult = {
  kind: "reschedule";
  cycleId: string;
  appliedAt: string;
  revision: number;
  today: string;
  /** Only the days that changed date, in calendar order. */
  moves: {
    workoutDayId: string;
    fromDate: string;
    toDate: string;
    landsInPast: boolean;
  }[];
  unavailableDates: string[];
};

export type PlanEndedResult = {
  kind: "end";
  cycleId: string;
  appliedAt: string;
  loggedWorkouts: number;
};

export type PlanChangeResult =
  | PlanEndedResult
  | PlanExtendedResult
  | RestDayRotationResult
  | WorkoutDaySwapResult
  | WorkoutDayRescheduleResult
  | PlanReplacementResult
  | PlanEditResult
  | PlanRewriteResult;

export type PlanControlApplyOutcome =
  | { ok: true; result: PlanChangeResult; replayed: boolean }
  | {
      ok: false;
      reason:
        | PlanControlFailure
        | ReplacementFailure
        | EditFailure
        | RewriteFailure
        | ExtendFailure
        | "context_changed"
        | "not_pending"
        | "availability_unconfirmed"
        | "approval_mismatch"
        | "unsupported_kind";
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
      const outcome = await applyRecordedPlanChange(
        tx,
        userId,
        recorded,
        approval,
        now,
      );
      if (!outcome.ok) return fail(outcome.reason);
      await markOthersStale(tx, userId, cycleId, recorded.id, now);
      return { ok: true, result: outcome.result, replayed: false };
    });
  } catch (error) {
    if (error instanceof PlanChangeRolledBack && isKnownReason(error.reason))
      return fail(error.reason);
    throw error;
  }
}

/** What running a recorded change answers, before replay and stale-marking are added. */
type RecordedChangeOutcome =
  | { ok: true; result: PlanChangeResult }
  | { ok: false; reason: Extract<PlanControlApplyOutcome, { ok: false }>["reason"] };

/**
 * Runs the change a recorded request names.
 *
 * Every kind is named. A swap that fell through to the edit handler would be
 * approved as something the user never reviewed, so the dispatch is exhaustive
 * rather than an else: a kind added to the schema without a branch here fails
 * to compile, and one that reaches the end at runtime is refused, leaving the
 * request pending, instead of applying as whatever the last branch happens to
 * do. A kind a newer build recorded and this one cannot run is the same
 * refusal.
 */
export async function applyRecordedPlanChange(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  approval: PlanChangeApproval,
  now: Date,
): Promise<RecordedChangeOutcome> {
  const kind = recorded.kind;
  switch (kind) {
    case "reset":
      return approveReplacementWithin(tx, userId, recorded, approval, now);
    case "skip":
      return applyRotationWithin(tx, userId, recorded, approval, now);
    case "swap":
      return applySwapWithin(tx, userId, recorded, approval, now);
    case "reschedule":
      return applyRescheduleWithin(tx, userId, recorded, approval, now);
    case "edit":
      return applyEditWithin(tx, userId, recorded, approval, now);
    case "rewrite":
      return applyRewriteWithin(tx, userId, recorded, approval, now);
    case "end":
      return applyEndWithin(tx, userId, recorded, now);
    case "extend":
      return applyExtendWithin(tx, userId, recorded, now);
    case "delete":
      return fail("unsupported_kind");
    default: {
      const unhandled: never = kind;
      void unhandled;
      return fail("unsupported_kind");
    }
  }
}

/**
 * Ends the plan through the same function the Plan page's route calls. The
 * request being applied is excluded from the sweep of pending changes, so the
 * approval ends `applied` rather than being cancelled by its own effect.
 */
async function applyEndWithin(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  now: Date,
): Promise<PlanControlApplyOutcome> {
  const checked = await recheckWithinLock(tx, recorded, userId, now, "end");
  if (!checked.ok) return fail(checked.reason);

  const ended = await endActiveCycleWithin(tx, userId, recorded.cycleId, now, {
    exceptRequestId: recorded.id,
  });
  if (!ended.ok) {
    await markStale(tx, recorded, now);
    return fail(ended.reason);
  }
  const result: PlanEndedResult = {
    kind: "end",
    cycleId: recorded.cycleId,
    appliedAt: now.toISOString(),
    loggedWorkouts: loggedWorkoutCount(checked.context),
  };
  await markApplied(tx, recorded.id, result, now);
  return { ok: true, result, replayed: false };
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
    if (loaded.reason === "stale_revision") await markStale(tx, recorded, now);
    return fail(loaded.reason);
  }
  const context = loaded.context;
  if (context.contextHash !== recorded.contextHash) {
    await markStale(tx, recorded, now);
    return fail("context_changed");
  }
  // A rotation approved yesterday must not move today's plan: the date the
  // user reviewed is part of the request, not re-derived at apply time.
  if (recorded.payload.requestedDate !== context.today) {
    await markStale(tx, recorded, now);
    return fail("context_changed");
  }
  const rotation = rotationFor(context);
  if (!rotation.ok) {
    await markStale(tx, recorded, now);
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
 * Exchanges two exact dates under the cycle's row lock.
 *
 * The dates come from the recorded request, never from the approval: the pair
 * the user reviewed is part of the intent, and re-deriving it here would let an
 * approval sent tonight exchange whichever dates tomorrow's reasoning picked.
 * Everything else — whether a session has since started on either day, whether
 * the profile or the plan moved — is recomputed from state read inside the lock
 * and compared against the fingerprint that was approved.
 */
async function applySwapWithin(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  approval: PlanChangeApproval,
  now: Date,
): Promise<PlanControlApplyOutcome> {
  const loaded = await loadPlanControlContext(tx, {
    userId,
    cycleId: recorded.cycleId,
    kind: "swap",
    expectedRevision: recorded.baseRevision,
    now,
    lock: true,
  });
  if (!loaded.ok) {
    if (loaded.reason === "stale_revision") await markStale(tx, recorded, now);
    return fail(loaded.reason);
  }
  const context = loaded.context;
  if (context.contextHash !== recorded.contextHash) {
    await markStale(tx, recorded, now);
    return fail("context_changed");
  }
  const dates = recorded.payload.requestedDates;
  // A recorded swap always carries its pair; a row without one is broken, and
  // refusing beats exchanging a pair nobody named.
  if (dates === undefined) {
    await markStale(tx, recorded, now);
    return fail("invalid_request");
  }
  const swap = swapFor(context, dates);
  if (!swap.ok) {
    await markStale(tx, recorded, now);
    return fail(swap.reason);
  }
  if (
    swap.preview.unavailableDates.length > 0 &&
    !approval.acknowledgeAvailabilityException
  )
    return fail("availability_unconfirmed");

  await captureCycleRevision(tx, userId, recorded.cycleId);
  await moveDayOffsets(tx, recorded.cycleId, swap.preview.moves);
  await advanceCycleRevision(tx, userId, recorded.cycleId);

  const result: WorkoutDaySwapResult = {
    kind: "swap",
    cycleId: recorded.cycleId,
    appliedAt: now.toISOString(),
    revision: context.cycle.revision + 1,
    today: context.today,
    dates: swap.preview.dates,
    moves: swap.preview.moves.map((move) => ({
      workoutDayId: move.workoutDayId,
      fromDate: move.fromDate,
      toDate: move.toDate,
      landsInPast: move.landsInPast,
    })),
    unavailableDates: swap.preview.unavailableDates,
  };
  await markApplied(tx, recorded.id, result, now);
  return { ok: true, result, replayed: false };
}

/**
 * Applies a recorded arrangement of the remaining days under the cycle's row lock.
 *
 * The assignments come from the recorded request, never from the approval, and
 * everything that decides whether they still hold — a session started since, a
 * profile or plan that moved, a new day — is recomputed from state read inside
 * the lock and compared against the fingerprint that was approved. Exercises
 * are not touched: only the offsets the moved days sit at.
 */
async function applyRescheduleWithin(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  approval: PlanChangeApproval,
  now: Date,
): Promise<PlanControlApplyOutcome> {
  const loaded = await loadPlanControlContext(tx, {
    userId,
    cycleId: recorded.cycleId,
    kind: "reschedule",
    expectedRevision: recorded.baseRevision,
    now,
    lock: true,
  });
  if (!loaded.ok) {
    if (loaded.reason === "stale_revision") await markStale(tx, recorded, now);
    return fail(loaded.reason);
  }
  const context = loaded.context;
  if (context.contextHash !== recorded.contextHash) {
    await markStale(tx, recorded, now);
    return fail("context_changed");
  }
  const assignments = recorded.payload.assignments;
  // A recorded reschedule always carries its arrangement; a row without one is
  // broken, and refusing beats applying an arrangement nobody named.
  if (assignments === undefined) {
    await markStale(tx, recorded, now);
    return fail("invalid_request");
  }
  const catchUpFrom = recorded.payload.catchUpFrom;
  let reschedule:
    | { ok: true; preview: WorkoutDayReschedule }
    | { ok: false; reason: PlanControlFailure };
  if (catchUpFrom === undefined) {
    reschedule = rescheduleFor(context, assignments);
  } else {
    // A catch-up is worked out again from the skipped date, never read from the
    // list: what was recorded has to be what the server arranges now, or the plan
    // is not the one the user reviewed and the request closes as stale.
    const caught = catchUpFor(context, catchUpFrom);
    if (caught.ok && !sameAssignments(caught.catchUp.assignments, assignments)) {
      await markStale(tx, recorded, now);
      return fail("context_changed");
    }
    reschedule = caught;
  }
  if (!reschedule.ok) {
    await markStale(tx, recorded, now);
    return fail(reschedule.reason);
  }
  if (
    reschedule.preview.unavailableDates.length > 0 &&
    !approval.acknowledgeAvailabilityException
  )
    return fail("availability_unconfirmed");

  await captureCycleRevision(tx, userId, recorded.cycleId);
  await moveDayOffsets(tx, recorded.cycleId, reschedule.preview.moves);
  await advanceCycleRevision(tx, userId, recorded.cycleId);

  const result: WorkoutDayRescheduleResult = {
    kind: "reschedule",
    cycleId: recorded.cycleId,
    appliedAt: now.toISOString(),
    revision: context.cycle.revision + 1,
    today: context.today,
    moves: reschedule.preview.moves.map((move) => ({
      workoutDayId: move.workoutDayId,
      fromDate: move.fromDate,
      toDate: move.toDate,
      landsInPast: move.landsInPast,
    })),
    unavailableDates: reschedule.preview.unavailableDates,
  };
  await markApplied(tx, recorded.id, result, now);
  return { ok: true, result, replayed: false };
}

/**
 * The cycle's dates a swap could name, and why some of them cannot be chosen.
 *
 * Read by the manual picker and by the coach's capability alike, so both offer
 * exactly what the server would accept. Read-only and unlocked, like every
 * other preview: approval recomputes all of it under the lock.
 */
export type SwapDayOptionsOutcome =
  | {
      ok: true;
      today: string;
      expectedRevision: number;
      contextHash: string;
      options: SwapDayOption[];
    }
  | { ok: false; reason: PlanControlFailure; message: string };

export async function readSwapDayOptions(
  userId: string,
  cycleId: string,
  expectedRevision: number,
  now = new Date(),
): Promise<SwapDayOptionsOutcome> {
  if (!z.uuid().safeParse(cycleId).success) return fail("not_found");
  return db.transaction(
    async (tx) => {
      const loaded = await loadPlanControlContext(tx, {
        userId,
        cycleId,
        kind: "swap",
        expectedRevision,
        now,
        lock: false,
      });
      if (!loaded.ok) return fail(loaded.reason);
      const context = loaded.context;
      if (!context.profile?.availableDays?.length) return fail("profile_required");
      return {
        ok: true as const,
        today: context.today,
        expectedRevision: context.cycle.revision,
        contextHash: context.contextHash,
        options: swapDayOptions({
          startsOn: context.cycle.startsOn,
          today: context.today,
          days: context.days,
          trainedDayIds: trainedDayIds(context),
        }),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * The skipped days a catch-up could bring to today, and why there may be none.
 *
 * Read by the Plan menu and by the coach's offer, so both list exactly what the
 * preview would accept. Read-only and unlocked, like every other preview: the
 * approval recomputes the arrangement under the lock.
 */
export type CatchUpOfferOutcome =
  | {
      ok: true;
      today: string;
      expectedRevision: number;
      contextHash: string;
      /** Most recent first; the first is the one to default to. */
      missed: MissedDay[];
    }
  | { ok: false; reason: PlanControlFailure; message: string };

export async function readCatchUpOffer(
  userId: string,
  cycleId: string,
  expectedRevision: number,
  now = new Date(),
): Promise<CatchUpOfferOutcome> {
  if (!z.uuid().safeParse(cycleId).success) return fail("not_found");
  return db.transaction(
    async (tx) => {
      const loaded = await loadPlanControlContext(tx, {
        userId,
        cycleId,
        kind: "reschedule",
        expectedRevision,
        now,
        lock: false,
      });
      if (!loaded.ok) return fail(loaded.reason);
      const context = loaded.context;
      if (!context.profile?.availableDays?.length) return fail("profile_required");
      const missed = missedDaysFor({
        startsOn: context.cycle.startsOn,
        today: context.today,
        days: context.days,
        trainedDayIds: trainedDayIds(context),
      });
      // Nothing skipped means nothing to offer, whatever else is running; the
      // open workout only matters once there is a day it would hold back.
      if (missed.length > 0 && hasActiveSession(context))
        return fail("catch_up_workout_open");
      return {
        ok: true as const,
        today: context.today,
        expectedRevision: context.cycle.revision,
        contextHash: context.contextHash,
        missed,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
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
  // A day listed twice lands where its last move put it.
  const target = new Map(moves.map((move) => [move.workoutDayId, move.toOffset]));
  const landings = [...target.entries()];
  if (landings.length > 0) {
    const ids = landings.map(([workoutDayId]) => workoutDayId);
    for (const parking of [PARKING_OFFSET, 0]) {
      await tx
        .update(workoutDays)
        .set({
          dayOffset: valueByKey(
            workoutDays.id,
            "integer",
            landings.map(([workoutDayId, toOffset]) => [
              workoutDayId,
              parking + toOffset,
            ]),
          ),
        })
        .where(and(eq(workoutDays.cycleId, cycleId), inArray(workoutDays.id, ids)));
    }
  }
  const [remaining] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(workoutDays)
    // Parked rows are the only offsets this far out, whatever the cycle's length.
    .where(
      and(
        eq(workoutDays.cycleId, cycleId),
        sql`${workoutDays.dayOffset} >= ${PARKING_OFFSET}`,
      ),
    );
  if ((remaining?.count ?? 0) > 0)
    throw new Error("Rotation left a temporary day offset in place.");
}
