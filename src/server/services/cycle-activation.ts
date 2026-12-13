import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import {
  refreshGateOffers,
  refreshOffersOf,
  rotatePreviousCycle,
} from "@/domain/review";
import { strategyAllowsModality } from "@/domain/progression/strategy-map";
import { revalidateStoredCycle } from "@/domain/planning/validate-first-cycle";
import { validateNextCycle } from "@/domain/planning/validate-next-cycle";
import { dayCountOf } from "@/lib/cycles/cycle-length";
import { cyclePlanSchema } from "@/lib/cycles/plan-input";
import { storedPlanDraftSchema } from "@/server/ai/schemas/plan-draft";
import { db, type TransactionRunner } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import {
  exerciseGroups,
  exercises,
  planDrafts,
  plannedExercises,
  trainingCycles,
  userProfiles,
  workoutDays,
} from "@/server/db/schema";
import { visibleExercisesFor } from "@/server/repositories/exercises";
import { markDecided } from "@/server/repositories/plan-drafts";
import {
  captureCycleRevision,
  advanceCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { findPlanningCandidatesByIds } from "@/server/repositories/planning-candidates";
import { findReviewById, findReviewEvidence } from "@/server/repositories/reviews";
import {
  gateActionsOf,
  previousCycleForGates,
} from "@/server/services/deterministic-plan";
import { parseNumeric } from "@/lib/numeric";
import {
  inspirationGateOffer,
  inspirationOfferOf,
} from "@/server/services/inspirations";
import {
  loadPlanningContext,
  type PlanningContext,
} from "@/server/services/planning-context";
import {
  plannedTargetProblem,
  type PlanProblem,
} from "@/domain/workouts/planned-targets";
import { localDate, resolveTimeZone } from "@/server/time/zone";

/**
 * Making a cycle live.
 *
 * The one-active-cycle rule is a partial unique index on `training_cycles`
 * (`status = 'active'`), not an application check, because an application check
 * races under READ COMMITTED — two activations arriving together would both
 * read "no active cycle" and both write one. So the index is allowed to be the
 * arbiter and its violation is translated here, rather than being pre-empted by
 * a read that cannot be trusted.
 */

export type ActivationOutcome =
  | { ok: true; activatedAt: Date }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_draft"
        | "already_active"
        /** Every day of the plan is already behind the user; there is nothing to start. */
        | "window_passed";
    }
  | {
      ok: false;
      reason: "invalid";
      /**
       * Everything found wrong, in plan order: the day and exercise each one is
       * about, so the plan screen can point at the row, and a plain reason.
       */
      problems: PlanProblem[];
    };

/** The name an exercise the lifter can no longer see is given. */
export const UNAVAILABLE_EXERCISE_NAME = "Unavailable exercise";

/** The plain reason for each planning gate a stored plan can fail at approval. */
const GATE_REASONS: Partial<Record<number, string>> = {
  2: "this workout falls on a day you do not train. Move it to a training day or make it a rest day.",
  3: "this exercise is no longer one the planner offers you. Replace it or remove it.",
  4: "this exercise needs equipment you no longer have. Replace it or remove it.",
  5: "this exercise is one you have restricted. Replace it or remove it.",
  7: "this exercise cannot be given these targets. Check its settings.",
  8: "the groups on this day no longer hold together. Check its groups.",
  9: "this workout is longer than the time you have for one. Remove an exercise or a set.",
  15: "this workout misses a muscle group it should train. Add an exercise for it or plan again.",
};

/**
 * The plain reason for one gate issue. Gate 2 asks three different questions
 * of a stored plan, so its reason follows the part of the plan the issue names:
 * the whole schedule, one day's exercises, or one day's weekday.
 */
function gateReason(issue: { gate: number; path: string }): string {
  if (issue.gate === 7 && issue.path.endsWith(".progressionStrategy"))
    return "this exercise cannot use its progression rule. Pick another rule in its settings.";
  if (issue.gate === 2 && issue.path === "days")
    return "this plan no longer matches your training schedule. Plan it again or edit its days to match.";
  if (issue.gate === 2 && issue.path.endsWith(".exercises"))
    return "this workout has no exercises. Add one or make it a rest day.";
  return (
    GATE_REASONS[issue.gate] ??
    "this plan no longer passes the checks a planned plan must pass. Plan it again."
  );
}

const invalid = (problems: PlanProblem[]) =>
  ({ ok: false, reason: "invalid", problems }) as const;

/** A problem with the plan as a whole, which no row can show. */
const planProblem = (reason: string): PlanProblem => ({
  dayIndex: null,
  dayName: null,
  plannedExerciseId: null,
  exerciseName: null,
  reason,
});

export async function activateCycle(
  userId: string,
  cycleId: string,
  activatedAt: Date = new Date(),
): Promise<ActivationOutcome> {
  try {
    return await db.transaction((tx) =>
      activateDraftCycle(tx, userId, cycleId, activatedAt),
    );
  } catch (error) {
    // The index fired: this user already has a live cycle. A conflict, not a
    // fault — the caller has to finish or archive the current one first.
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "already_active" };
    }
    throw error;
  }
}

/**
 * The activation itself, inside a caller's transaction.
 *
 * Split from `activateCycle` so a plan replacement can archive the current
 * cycle and bring its successor live in one commit: the one-active index is
 * satisfied only because both writes land together. The unique violation is
 * left to propagate — the caller owns the transaction and decides what a
 * second live cycle means for it.
 */
export async function activateDraftCycle(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
  activatedAt: Date,
): Promise<ActivationOutcome> {
  const [cycle] = await tx
    .select({
      id: trainingCycles.id,
      status: trainingCycles.status,
      startsOn: trainingCycles.startsOn,
      endsOn: trainingCycles.endsOn,
      goal: trainingCycles.goal,
      planDraftId: trainingCycles.planDraftId,
      previousCycleId: trainingCycles.previousCycleId,
    })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .for("update")
    .limit(1);

  if (!cycle) return { ok: false, reason: "not_found" } as const;
  if (cycle.status !== "draft") return { ok: false, reason: "not_draft" } as const;

  /*
   * A draft that sat until its last day had passed would go live already over,
   * with Today and the history reading a plan nobody could train. A window that
   * has only begun is different: its past days are skipped days, which the
   * catch-up handles, and refusing it would make a plan reviewed yesterday
   * unstartable today.
   */
  const [owner] = await tx
    .select({ timezone: userProfiles.timezone })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  if (cycle.endsOn < localDate(activatedAt, resolveTimeZone(owner?.timezone)))
    return { ok: false, reason: "window_passed" } as const;

  const days = await tx
    .select({
      id: workoutDays.id,
      dayOffset: workoutDays.dayOffset,
      name: workoutDays.name,
      isRest: workoutDays.isRest,
      estimatedMinutes: workoutDays.estimatedMinutes,
      notes: workoutDays.notes,
    })
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset), asc(workoutDays.id));

  const dayIds = days.map((day) => day.id);
  // One connection serves a transaction, so its queries run one after another.
  const groups =
    dayIds.length === 0
      ? []
      : await tx
          .select({
            id: exerciseGroups.id,
            workoutDayId: exerciseGroups.workoutDayId,
            kind: exerciseGroups.kind,
            label: exerciseGroups.label,
            rounds: exerciseGroups.rounds,
            restSecondsAfter: exerciseGroups.restSecondsAfter,
            position: exerciseGroups.position,
          })
          .from(exerciseGroups)
          .where(inArray(exerciseGroups.workoutDayId, dayIds))
          .orderBy(asc(exerciseGroups.position), asc(exerciseGroups.id));
  const planned =
    dayIds.length === 0
      ? []
      : await tx
          .select({
            id: plannedExercises.id,
            workoutDayId: plannedExercises.workoutDayId,
            exerciseId: plannedExercises.exerciseId,
            groupId: plannedExercises.groupId,
            position: plannedExercises.position,
            groupPosition: plannedExercises.groupPosition,
            sets: plannedExercises.sets,
            plannedSets: plannedExercises.plannedSets,
            repMin: plannedExercises.repMin,
            repMax: plannedExercises.repMax,
            targetLoadKg: plannedExercises.targetLoadKg,
            targetAssistedLoadKg: plannedExercises.targetAssistedLoadKg,
            targetRir: plannedExercises.targetRir,
            targetRpe: plannedExercises.targetRpe,
            targetDurationSeconds: plannedExercises.targetDurationSeconds,
            targetDistanceM: plannedExercises.targetDistanceM,
            restSeconds: plannedExercises.restSeconds,
            progressionStrategy: plannedExercises.progressionStrategy,
            sourceType: plannedExercises.sourceType,
            note: plannedExercises.note,
          })
          .from(plannedExercises)
          .where(inArray(plannedExercises.workoutDayId, dayIds))
          .orderBy(asc(plannedExercises.position), asc(plannedExercises.id));

  const dayOrderingIsValid = (dayId: string) => {
    const dayGroups = groups.filter((group) => group.workoutDayId === dayId);
    const dayExercises = planned.filter((row) => row.workoutDayId === dayId);
    if (!hasContiguousPositions(dayGroups) || !hasContiguousPositions(dayExercises)) {
      return false;
    }

    const nextGroupPosition = new Map<string, number>();
    return dayExercises.every((row) => {
      if (row.groupId === null) return row.groupPosition === null;

      const expected = nextGroupPosition.get(row.groupId) ?? 0;
      nextGroupPosition.set(row.groupId, expected + 1);
      return row.groupPosition === expected;
    });
  };
  const storedOrderingIsValid = days.every((day) => dayOrderingIsValid(day.id));

  if (!storedOrderingIsValid) {
    const broken = days.findIndex((day) => !dayOrderingIsValid(day.id));
    const day = days[broken];
    return invalid([
      {
        dayIndex: broken === -1 ? null : broken,
        dayName: day?.name ?? null,
        plannedExerciseId: null,
        exerciseName: null,
        reason:
          "the order of this day's exercises is damaged. Save the plan again to repair it.",
      },
    ]);
  }

  const exerciseIds = [...new Set(planned.map((row) => row.exerciseId))];
  const canonical =
    exerciseIds.length === 0
      ? []
      : await tx
          .select({
            id: exercises.id,
            name: exercises.name,
            active: exercises.active,
            modality: exercises.modality,
            laterality: exercises.laterality,
            assisted: exercises.assisted,
          })
          .from(exercises)
          .where(and(inArray(exercises.id, exerciseIds), visibleExercisesFor(userId)))
          .for("share")
          .orderBy(asc(exercises.id));
  const canonicalById = new Map(canonical.map((row) => [row.id, row]));

  /**
   * Where each planned row sits, for pointing at it. Names come only from the
   * rows read through `visibleExercisesFor`: an exercise this lifter cannot see
   * is not named to them, whoever it belongs to.
   */
  const dayIndexById = new Map(days.map((day, index) => [day.id, index]));
  const rowProblem = (row: (typeof planned)[number], reason: string): PlanProblem => {
    const dayIndex = dayIndexById.get(row.workoutDayId) ?? null;
    return {
      dayIndex,
      dayName: dayIndex === null ? null : (days[dayIndex]?.name ?? null),
      plannedExerciseId: row.id,
      exerciseName:
        canonicalById.get(row.exerciseId)?.name ?? UNAVAILABLE_EXERCISE_NAME,
      reason,
    };
  };
  const rowsAt = (dayIndex: number) =>
    planned.filter((row) => row.workoutDayId === days[dayIndex]?.id);

  /*
   * A generated draft written before the pairing was refused may hold an
   * assisted exercise on a rule that reads a maximum in kilograms. The gates
   * below would turn that draft away, and the lifter could not repair it from
   * here: the rule is not theirs to have chosen. It is rewritten to `manual`,
   * the rule the engine already reads such a row by, in this transaction and
   * before the plan is read back, so approval enacts the plan they reviewed
   * and the row states no weight it cannot show. A hand-written draft is not
   * put through the gates, so its rows stay as the lifter wrote them.
   */
  if (cycle.planDraftId !== null) {
    const stale = planned.filter(
      (row) =>
        !strategyAllowsModality(
          row.progressionStrategy,
          canonicalById.get(row.exerciseId)?.modality ?? "strength",
          canonicalById.get(row.exerciseId)?.assisted,
        ),
    );
    if (stale.length > 0) {
      await tx
        .update(plannedExercises)
        .set({ progressionStrategy: "manual", trainingMaxKg: null })
        .where(
          inArray(
            plannedExercises.id,
            stale.map((row) => row.id),
          ),
        );
      for (const row of stale) row.progressionStrategy = "manual";
    }
  }

  const persistedPlan = cyclePlanSchema.safeParse({
    startsOn: cycle.startsOn,
    goal: cycle.goal,
    days: days.map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: day.estimatedMinutes,
      notes: day.notes ?? undefined,
      groups: groups
        .filter((group) => group.workoutDayId === day.id)
        .map((group) => ({
          id: group.id,
          kind: group.kind,
          label: group.label,
          rounds: group.rounds,
          restSecondsAfter: group.restSecondsAfter,
        })),
      exercises: planned
        .filter((row) => row.workoutDayId === day.id)
        .map((row) => ({
          id: row.id,
          exerciseId: row.exerciseId,
          groupId: row.groupId,
          sets: row.sets,
          plannedSets: row.plannedSets,
          repMin: row.repMin,
          repMax: row.repMax,
          targetLoadKg: parseNumeric(row.targetLoadKg),
          targetAssistedLoadKg: parseNumeric(row.targetAssistedLoadKg),
          targetRir: row.targetRir,
          targetRpe: parseNumeric(row.targetRpe),
          targetDurationSeconds: row.targetDurationSeconds,
          targetDistanceM: parseNumeric(row.targetDistanceM),
          restSeconds: row.restSeconds,
          progressionStrategy: row.progressionStrategy,
          sourceType: row.sourceType,
          note: row.note ?? undefined,
        })),
    })),
  });

  /*
   * Every row is judged before anything is refused, so a plan with three
   * mistakes says all three at once rather than one per tap.
   */
  const rowProblems: PlanProblem[] = [];
  for (const row of days.flatMap((_day, index) => rowsAt(index))) {
    const exercise = canonicalById.get(row.exerciseId);
    if (!exercise) {
      rowProblems.push(
        rowProblem(
          row,
          "this exercise is no longer available to you. Replace it or remove it.",
        ),
      );
      continue;
    }
    if (!exercise.active) {
      rowProblems.push(
        rowProblem(
          row,
          "this exercise has been retired from the library. Replace it or remove it.",
        ),
      );
      continue;
    }
    const problem = plannedTargetProblem(exercise, {
      repMin: row.repMin,
      plannedSets: row.plannedSets,
      repMax: row.repMax,
      targetLoadKg: row.targetLoadKg,
      targetAssistedLoadKg: row.targetAssistedLoadKg,
      targetRir: row.targetRir,
      targetRpe: row.targetRpe,
      targetDurationSeconds: row.targetDurationSeconds,
      targetDistanceM: row.targetDistanceM,
    });
    if (problem) rowProblems.push(rowProblem(row, problem.reason));
  }
  if (rowProblems.length > 0) return invalid(rowProblems);

  if (!persistedPlan.success) {
    return invalid(
      schemaProblems(persistedPlan.error.issues, (dayIndex, exerciseIndex) => {
        const row =
          exerciseIndex === null ? undefined : rowsAt(dayIndex)[exerciseIndex];
        return row
          ? rowProblem(
              row,
              "one of its numbers is outside what a plan can hold. Check its settings.",
            )
          : {
              ...planProblem(
                "something on this day is outside what a plan can hold. Check it and save the plan again.",
              ),
              dayIndex,
              dayName: days[dayIndex]?.name ?? null,
            };
      }),
    );
  }

  // The schema accepts any cycle length from eleven to nineteen days; the
  // cycle's own dates say which one this is. A day missing from the end would
  // otherwise activate and leave /today with nothing to schedule.
  const expectedDays = dayCountOf(cycle.startsOn, cycle.endsOn);
  if (persistedPlan.data.days.length !== expectedDays) {
    return invalid([
      planProblem(
        `this plan has ${String(persistedPlan.data.days.length)} days, and its dates need ${String(expectedDays)}. Check the start date and save the plan again.`,
      ),
    ]);
  }

  /**
   * A generated plan is checked once more against the user as they are
   * now, not as they were when it was written (docs/AI_SAFETY.md, the
   * human-approval step). Equipment gets unticked, restrictions get added,
   * exercises get retired, and a day can be dragged onto a weekday the
   * user does not train — all after the draft was accepted.
   *
   * A hand-written cycle skips this: its plan is the user's own decision,
   * and the gates exist to bound what a generator may hand them.
   */
  if (cycle.planDraftId !== null) {
    const planning = await loadPlanningContext(userId, tx);

    // No usable profile means the questions the gates ask have no answers,
    // and an unanswerable safety check is a failed one.
    if (planning === null)
      return invalid([
        planProblem(
          "your training profile is not complete. Finish setting it up, then start the plan.",
        ),
      ]);

    /*
     * An exercise approved from the inspiration inbox is not in the pool the
     * planner picks from — it was authorised one cycle at a time by the review
     * — so the candidate gate would refuse the row that enacts that approval.
     * It is added back by id, which leaves every other question the gates ask
     * about it (equipment, restrictions, targets) exactly as it was.
     */
    const gates = await withPlannedInspirationCandidates(
      userId,
      planning,
      /*
       * A refreshed row is in the same position as an approved one: the review
       * authorised the exercise for this cycle, and the pool the planner picks
       * from need never have carried it. Both are added back by id and by id
       * only, so every other question the gates ask about the row — equipment,
       * restrictions, targets — is asked exactly as it would be otherwise.
       */
      planned.flatMap((row) =>
        row.sourceType === "inspiration" || row.sourceType === "refresh"
          ? [row.exerciseId]
          : [],
      ),
      tx,
    );

    const stale = revalidateStoredCycle(persistedPlan.data, gates);
    if (stale.length > 0) {
      return invalid(
        dedupe(
          stale.map((issue) => {
            const reason = gateReason(issue);
            const at = gatePath(issue.path);
            if (at === null) return planProblem(reason);
            const row =
              at.exerciseIndex === null
                ? undefined
                : rowsAt(at.dayIndex)[at.exerciseIndex];
            return row
              ? rowProblem(row, reason)
              : {
                  ...planProblem(reason),
                  dayIndex: at.dayIndex,
                  dayName: days[at.dayIndex]?.name ?? null,
                };
          }),
        ),
      );
    }

    const enacted = await stillEnactsItsReview(
      tx,
      userId,
      cycle.planDraftId,
      cycle.startsOn,
      gates,
    );
    if (!enacted)
      return invalid([
        planProblem(
          "the review this plan was drafted from has changed since. Plan the next cycle again from the review.",
        ),
      ]);
  }

  /**
   * Only a draft goes live, and that is decided by the statement rather
   * than by the read above.
   *
   * Re-activating a completed cycle would reopen history that sessions are
   * already logged against — and a pre-read cannot prevent it, because
   * under READ COMMITTED two activations of the same draft both see
   * `draft` before either commits, and the second re-stamps `approved_at`
   * on a cycle that is already live. The same read-then-write shape had to
   * be fixed once already in the custom exercise create.
   */
  /*
   * The cycle this draft follows, if any, has to stop being live in the same
   * commit: the one-active index permits exactly one, so completing the old
   * fortnight and starting the new one are two halves of one act. A cycle
   * whose fortnight has not run out yet is not finished, and the honest answer
   * to "start the next one" is that one is already running.
   */
  if (cycle.previousCycleId !== null) {
    const closed = await completePreviousCycle(
      tx,
      userId,
      cycle.previousCycleId,
      activatedAt,
    );
    if (!closed.ok) return closed;
  }

  await captureCycleRevision(tx, userId, cycleId);
  const activated = await tx
    .update(trainingCycles)
    .set({ status: "active", approvedAt: activatedAt })
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.status, "draft")))
    .returning({ id: trainingCycles.id });

  if (activated.length === 0) return { ok: false, reason: "not_draft" } as const;
  await advanceCycleRevision(tx, userId, cycleId);

  // Stamped only now, once the cycle is actually live: the draft's record
  // of a decision and the cycle's state are written by the same commit, so
  // an approved draft always has a cycle behind it.
  if (cycle.planDraftId !== null) {
    await markDecided(tx, userId, cycle.planDraftId, "approved");
  }

  return { ok: true, activatedAt } as const;
}

/**
 * Whether a plan drafted from a review still enacts that review's decisions.
 *
 * The gates every draft passes ask about the user; these ask about the engine's
 * own choices, and those can stop being true while a draft waits: recomputing
 * the review after another session is logged rewrites the moves it offers, and
 * a set increase that was authorised on Sunday may be blocked by Wednesday. A
 * plan that would enact a withdrawn decision is not approved, it is refused
 * (docs/AI_SAFETY.md, gates 11 to 13, re-run at approval).
 *
 * The stored draft payload is what gets re-gated, not the plan tree: an action
 * id is provenance, recorded in the payload and not on `planned_exercises`, so
 * the rows alone could not say which decision they came from. That also keeps
 * a user's own edits to a draft cycle out of these gates, which judge what the
 * generator proposed.
 *
 * A manual cycle never reaches here — it has no draft — and a first cycle
 * returns true, having no review behind it to disagree with.
 */
async function stillEnactsItsReview(
  tx: TransactionRunner,
  userId: string,
  planDraftId: string,
  startsOn: string,
  gates: PlanningContext["gates"],
): Promise<boolean> {
  const [draft] = await tx
    .select({
      cycleReviewId: planDrafts.cycleReviewId,
      payload: planDrafts.payload,
    })
    .from(planDrafts)
    .where(and(eq(planDrafts.id, planDraftId), eq(planDrafts.userId, userId)))
    .limit(1);

  if (!draft) return false;
  if (draft.cycleReviewId === null) return true;

  const payload = storedPlanDraftSchema.safeParse(draft.payload);

  // A payload this app can no longer read cannot be checked against anything,
  // and an unanswerable safety question is a failed one.
  if (!payload.success) return false;

  const review = await findReviewById(userId, draft.cycleReviewId, tx);
  if (!review) return false;

  const evidence = await findReviewEvidence(userId, review.cycleId, tx);
  if (!evidence) return false;

  const gated = validateNextCycle(payload.data, {
    ...gates,
    startsOn,
    newId: uuidv7,
    actions: gateActionsOf(review.actions),
    previous: previousCycleForGates(rotatePreviousCycle(evidence.structure, startsOn)),
    /*
     * The offer comes out of the stored review rather than out of the inbox: by
     * now the draft's own row makes the exercise "already planned", so reading
     * the inbox again would return nothing and refuse every activation. The
     * review is also the thing gate 13 is checking the plan against.
     */
    inspiration: inspirationGateOffer(inspirationOfferOf(review.actions)),
    /*
     * The refresh offers come out of the same stored review, and for the same
     * reason: gate 13 is asking whether this plan still enacts the decisions
     * that review made, and the offers are those decisions. A review recomputed
     * since — a late log arrived, the user disliked something — mints new action
     * ids, so a draft that no longer matches its review is refused here rather
     * than going live on an authority nothing holds any more.
     */
    refresh: refreshGateOffers(refreshOffersOf(review.actions)),
  });

  return gated.ok;
}

/**
 * The gate context with the plan's approved exercises added back by id.
 *
 * Only the ids the plan actually claims came from the inbox, and only the ones
 * the pool does not already carry: this is the narrowest thing that lets the
 * candidate gate see an authorised exercise, and it deliberately does not
 * loosen what the pool means for every other row.
 */
export async function withPlannedInspirationCandidates(
  userId: string,
  planning: PlanningContext,
  exerciseIds: readonly string[],
  tx: TransactionRunner,
): Promise<PlanningContext["gates"]> {
  const missing = [...new Set(exerciseIds)].filter(
    (exerciseId) => !planning.gates.candidatesById.has(exerciseId),
  );

  if (missing.length === 0) return planning.gates;

  const extra = await findPlanningCandidatesByIds(userId, missing, tx);
  if (extra.length === 0) return planning.gates;

  const candidatesById = new Map(planning.gates.candidatesById);
  for (const candidate of extra) candidatesById.set(candidate.exerciseId, candidate);

  return { ...planning.gates, candidatesById };
}

/**
 * Ends the fortnight the draft succeeds, when it is still running.
 *
 * A previous cycle that is already archived or completed needs nothing — the
 * reset workflow archives it before activating the replacement, and reviewing
 * a cycle completes it — so only a live one is touched here. Its snapshot is
 * appended after the status change, matching every other close, because
 * recovery reads only the revisions that were active.
 */
async function completePreviousCycle(
  tx: TransactionRunner,
  userId: string,
  previousCycleId: string,
  activatedAt: Date,
): Promise<ActivationOutcome> {
  const [previous] = await tx
    .select({
      id: trainingCycles.id,
      status: trainingCycles.status,
      endsOn: trainingCycles.endsOn,
    })
    .from(trainingCycles)
    .where(
      and(eq(trainingCycles.id, previousCycleId), eq(trainingCycles.userId, userId)),
    )
    .for("update")
    .limit(1);

  if (!previous || previous.status !== "active") return { ok: true, activatedAt };

  const [profile] = await tx
    .select({ timezone: userProfiles.timezone })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  const today = localDate(activatedAt, resolveTimeZone(profile?.timezone));

  if (today <= previous.endsOn) return { ok: false, reason: "already_active" };

  await captureCycleRevision(tx, userId, previous.id);
  const completed = await tx
    .update(trainingCycles)
    .set({ status: "completed" })
    .where(and(eq(trainingCycles.id, previous.id), eq(trainingCycles.status, "active")))
    .returning({ id: trainingCycles.id });

  // Something else changed it under the lock we thought we held.
  if (completed.length === 0) return { ok: false, reason: "already_active" };
  await advanceCycleRevision(tx, userId, previous.id);

  return { ok: true, activatedAt };
}

function hasContiguousPositions(rows: readonly { position: number }[]): boolean {
  return rows.every((row, index) => row.position === index);
}

/** `days[3].exercises[1].exerciseId` as day 3, exercise 1; null for the plan as a whole. */
function gatePath(
  path: string,
): { dayIndex: number; exerciseIndex: number | null } | null {
  const match = /^days\[(\d+)\](?:\.exercises\[(\d+)\])?/.exec(path);
  if (!match) return null;
  return {
    dayIndex: Number(match[1]),
    exerciseIndex: match[2] === undefined ? null : Number(match[2]),
  };
}

/** The schema's issues as problems, one per row or day, in plan order. */
function schemaProblems(
  issues: readonly { path: readonly PropertyKey[] }[],
  at: (dayIndex: number, exerciseIndex: number | null) => PlanProblem,
): PlanProblem[] {
  const found = issues.map((issue) => {
    const [days, dayIndex, exercises, exerciseIndex] = issue.path;
    if (days !== "days" || typeof dayIndex !== "number")
      return planProblem(
        "the plan holds something it cannot keep. Check the start date and goal, then save it again.",
      );
    return at(
      dayIndex,
      exercises === "exercises" && typeof exerciseIndex === "number"
        ? exerciseIndex
        : null,
    );
  });
  return dedupe(found);
}

/** The same row or day said once, for the first reason found about it. */
function dedupe(problems: readonly PlanProblem[]): PlanProblem[] {
  const seen = new Set<string>();
  return problems.filter((problem) => {
    const key = `${String(problem.dayIndex)}:${problem.plannedExerciseId ?? ""}:${problem.dayIndex === null ? problem.reason : ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
