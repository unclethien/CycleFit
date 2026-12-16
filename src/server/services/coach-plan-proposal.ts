import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { restrictedPatternSlugsOf } from "@/domain/planning/candidate-pool";
import {
  COACH_EDIT_MESSAGES,
  checkAddedExercise,
  checkLoad,
  checkNewRow,
  checkRemoval,
  checkTargets,
  checkVolume,
  coachLoadAnchor,
  loadRange,
  painFlaggedExerciseIds,
  workingSetsOf,
  type CoachEditRefusalResult,
  type LoadAnchorResult,
  type VolumeRow,
} from "@/domain/planning/coach-edit-bounds";
import type { PlannerProfile } from "@/domain/planning/contract";
import {
  describe,
  EDIT_PERMISSION_POLICY_VERSION,
  editPermissionsFor,
  type EditPermission,
  sameBundle,
  type TargetBundle,
  type TargetOption,
} from "@/domain/planning/edit-permissions";
import { planExercise } from "@/domain/planning/prescribe-exercise";
import { gateDayMinutes } from "@/domain/planning/validate-first-cycle";
import { introducedIssues } from "@/domain/planning/extend-cycle";
import type { HistorySession } from "@/domain/progression/from-cyclefit";
import { strategyAllowsModality } from "@/domain/progression/strategy-map";
import { historySinceOf, type RowHistory } from "@/domain/progression/starting-load";
import type { Unit } from "@/domain/progression/policies";
import { coachEditWindow } from "@/lib/coach/plan-window";
import {
  editProposalSchema,
  isCoachEditItem,
  type CoachEditItem,
  type EditProposal,
  type EnvelopeItem,
} from "@/lib/cycles/edit-proposal";
import {
  cyclePlanSchema,
  PROGRESSION_STRATEGIES,
  type CyclePlan,
  type CyclePlanDay,
} from "@/lib/cycles/plan-input";
import type { PlanChangeApproval } from "@/lib/cycles/plan-controls";
import { entryUnitFor, fromKilograms, toKilograms } from "@/lib/workouts/load-units";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";
import {
  describePlanProblem,
  plannedTargetProblem,
} from "@/domain/workouts/planned-targets";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";
import type {
  CoachActionOffer,
  CoachDayEditRow,
  CoachEditLimit,
} from "@/server/ai/gateway/types";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  exerciseMovementPatterns,
  exercises,
  movementPatterns,
  planChangeRequests,
  planDrafts,
  plannedExercises,
  users,
  workoutDays,
} from "@/server/db/schema";
import {
  CoachRepositoryError,
  recordPlanChangeRequest,
} from "@/server/repositories/coach";
import {
  advanceCycleRevision,
  captureCycleRevision,
  plannedDate,
} from "@/server/repositories/cycle-revisions";
import { findPlannedExerciseProgressionConfigs } from "@/server/repositories/cycles";
import { findExerciseProgressionFacts } from "@/server/repositories/exercises";
import { markDecided } from "@/server/repositories/plan-drafts";
import {
  findPlanningCandidates,
  type PlanningCandidatePool,
} from "@/server/repositories/planning-candidates";
import { findPainFlagRows, findRowHistory } from "@/server/repositories/session-reads";
import {
  markApplied,
  markStale,
  type RecordedPlanChange,
} from "@/server/services/plan-change-approval";
import {
  loadPlanControlContext,
  storedPlanOf,
  trainedDayIds,
  type PlanControlContext,
} from "@/server/services/plan-control-context";
import { withPlannedInspirationCandidates } from "@/server/services/cycle-activation";
import {
  loadPlanningContext,
  type PlanningContext,
} from "@/server/services/planning-context";
import { HISTORY_SESSIONS } from "@/server/services/workout-prescriptions";
import { hashPayload } from "@/server/workouts/payload-hash";

/**
 * Edits to an active plan's future, untouched workouts, as a reviewable
 * proposal and then as an atomic apply (plan: "Deterministic edit permissions").
 *
 * Three provenances, one envelope. The coach may point at a target bundle the
 * server computed or at a substitution from the candidate pool; a person may
 * also confirm exact values. Recording verifies every item against options
 * recomputed from the live plan; approval recomputes them again under the
 * cycle's row lock and compares whole bundles. A prescription derived from the
 * log is applied at most once per evidence fingerprint: asking twice does not
 * compound the same increase.
 */

export type EditOffers = {
  offers: CoachActionOffer[];
  /**
   * The rows and days Kai may edit directly, or null when there are none. Kept
   * apart from `offers` because only a client that can show these edits is told
   * about them.
   */
  dayEdits: DayEditOffers | null;
  optionsById: Map<string, TargetOption>;
  substitutesByPlanned: Map<string, { exerciseId: string; name: string }[]>;
  /** Why a planned exercise has no prescribed option, by planned exercise id. */
  /** Why a planned row has no numeric option, keyed by planned exercise id. */
  explanations: Map<string, CoachEditLimit>;
};

/** What `offersFrom` works out for the coach's direct edits, before the prompt's pool is known. */
export type DayEditOffers = {
  rows: CoachDayEditRow[];
  addDays: number[];
};

export type PlanEditChange = {
  /** The row's id; an added exercise has no row yet, so this is a stand-in key for the card, not the id it is written with. */
  plannedExerciseId: string;
  dayOffset: number;
  /** The day's calendar date, so a card can say "Tue" without counting offsets. */
  date: string;
  exerciseName: string;
  mode: EnvelopeItem["mode"];
  before: TargetBundle & { exerciseId: string };
  after: TargetBundle & { exerciseId: string };
  /** The engine's account, for a prescribed bundle. */
  why: readonly (string | number)[] | null;
};

export type PlanEditPreview = {
  kind: "edit";
  cycleId: string;
  expectedRevision: number;
  contextHash: string;
  unit: Unit;
  changes: PlanEditChange[];
  warnings: string[];
};

export type PlanEditResult = {
  kind: "edit";
  cycleId: string;
  appliedAt: string;
  revision: number;
  changes: PlanEditChange[];
  /** Evidence keys this apply used up. Read back by later applies. */
  consumed: { exerciseId: string; evidenceFingerprint: string }[];
};

export type EditFailure =
  | "not_found"
  | "not_active"
  | "stale_revision"
  | "invalid_edit"
  | "not_editable"
  | "out_of_bounds"
  | "evidence_consumed"
  | "context_changed";

export type EditDraftOutcome =
  | {
      ok: true;
      requestId: string;
      proposalId: string;
      draftId: string;
      replayed: boolean;
      preview: PlanEditPreview;
    }
  | { ok: false; reason: EditFailure; message: string };

export const EDIT_MESSAGES: Record<EditFailure, string> = {
  not_found: "That cycle does not exist.",
  not_active: "Only the current active plan can be edited.",
  stale_revision: "The plan changed. Refresh it before editing again.",
  invalid_edit: "That edit names something the plan does not offer.",
  not_editable: "Only future workouts that have not been started can be edited.",
  out_of_bounds: "That edit goes beyond what the coach may set on a plan.",
  evidence_consumed:
    "That progression was already applied from the same workouts. Log another workout before raising it again.",
  context_changed: "The plan changed since you reviewed this edit. Review it again.",
};

type PlannedRow = {
  id: string;
  workoutDayId: string;
  groupId: string | null;
  exerciseId: string;
  exerciseName: string;
  /** The row's own exercise's, which a pool reshaped since may no longer hold. */
  exerciseModality: string;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetLoadKg: string | null;
  targetLoadSource: PlannedLoadSource | null;
  targetDurationSeconds: number | null;
  /** Read only so a changed row can be judged whole by the planned-target rule. */
  targetAssistedLoadKg: string | null;
  targetRir: number | null;
  targetRpe: string | null;
  targetDistanceM: string | null;
  restSeconds: number | null;
  progressionStrategy: string;
  plannedSets: unknown;
};

type PlannedLoadSource = NonNullable<
  (typeof plannedExercises.$inferSelect)["targetLoadSource"]
>;

/** The row's weight is one the lifter or Kai set, not one the engine seeded. */
const isChosenLoad = (row: Pick<PlannedRow, "targetLoadKg" | "targetLoadSource">) =>
  row.targetLoadKg !== null &&
  (row.targetLoadSource === "user" || row.targetLoadSource === "coach");

/** The planning state a coach edit is judged against, read only when one is proposed. */
type CoachPlanInputs = {
  planning: PlanningContext;
  stored: CyclePlan;
  gates: PlanningContext["gates"];
};

/** Everything the permission layer needs for one cycle, read once. */
type EditInputs = {
  context: PlanControlContext;
  unit: Unit;
  profileHash: string;
  planned: PlannedRow[];
  configs: Map<string, unknown>;
  facts: Awaited<ReturnType<typeof findExerciseProgressionFacts>>;
  /**
   * Each planned row's finished sessions, oldest first, read the way Today
   * reads them: the sessions of a day with the row's own day name before any
   * other day's. Keyed by row because two days may carry one exercise.
   */
  sessions: Map<string, HistorySession[]>;
  pool: PlanningCandidatePool;
  patternByExercise: Map<string, string>;
  restrictedPatterns: ReadonlySet<string>;
  restrictedExercises: Set<string>;
  /**
   * The exercises, among the plan's rows, the planner's pool and the ones being
   * added, whose newest finished session in the history window flagged pain. One
   * read decides the sets and reps hold on a row and the exercises Kai may offer
   * or add, and it counts a flagged session that performed nothing.
   */
  painFlagged: ReadonlySet<string>;
  /** `exerciseId:evidenceFingerprint` keys already used by an applied edit. */
  consumed: Set<string>;
  /**
   * The history of each exercise a proposal adds, read the way a row of that
   * day would be, keyed by `addKey`.
   */
  addedSessions: Map<string, HistorySession[]>;
  /** Present only while a coach edit is being judged. */
  coach: CoachPlanInputs | null;
  /** Why `coach` could not be assembled, when a coach edit needed it. */
  coachUnavailable: string | null;
};

const addKey = (dayOffset: number, exerciseId: string) =>
  `add:${String(dayOffset)}:${exerciseId}`;

const consumedKey = (key: { exerciseId: string; evidenceFingerprint: string }) =>
  `${key.exerciseId}:${key.evidenceFingerprint}`;

const isConsumed = (inputs: EditInputs, option: TargetOption) =>
  inputs.consumed.has(
    consumedKey({
      exerciseId: option.exerciseId,
      evidenceFingerprint: option.evidenceFingerprint,
    }),
  );

const CONSUMED_EXPLANATION =
  "The app's next target was already applied from these workouts. Log another workout before raising it again.";

/** Every evidence key an applied edit of this owner has used, across cycles. */
async function loadConsumedKeys(
  tx: TransactionRunner,
  userId: string,
): Promise<Set<string>> {
  const rows = await tx
    .select({ result: planChangeRequests.result })
    .from(planChangeRequests)
    .where(
      and(
        eq(planChangeRequests.userId, userId),
        eq(planChangeRequests.kind, "edit"),
        eq(planChangeRequests.status, "applied"),
      ),
    );
  const keys = new Set<string>();
  for (const row of rows) {
    const consumed = (row.result as { consumed?: unknown } | null)?.consumed;
    if (!Array.isArray(consumed)) continue;
    for (const key of consumed) {
      if (
        typeof key === "object" &&
        key !== null &&
        typeof (key as { exerciseId?: unknown }).exerciseId === "string" &&
        typeof (key as { evidenceFingerprint?: unknown }).evidenceFingerprint ===
          "string"
      )
        keys.add(
          consumedKey(key as { exerciseId: string; evidenceFingerprint: string }),
        );
    }
  }
  return keys;
}

async function loadEditInputs(
  tx: TransactionRunner,
  userId: string,
  context: PlanControlContext,
  now: Date,
  /** The items being judged, so history and planning state are read for what they add. */
  items: readonly EnvelopeItem[] = [],
): Promise<EditInputs> {
  const unit = entryUnitFor(
    context.profile?.unitSystem === "imperial" ? "imperial" : "metric",
  );
  const dayIds = context.days.map((day) => day.id);
  const planned: PlannedRow[] = dayIds.length
    ? await tx
        .select({
          id: plannedExercises.id,
          workoutDayId: plannedExercises.workoutDayId,
          groupId: plannedExercises.groupId,
          exerciseId: plannedExercises.exerciseId,
          exerciseName: exercises.name,
          exerciseModality: exercises.modality,
          sets: plannedExercises.sets,
          repMin: plannedExercises.repMin,
          repMax: plannedExercises.repMax,
          targetLoadKg: plannedExercises.targetLoadKg,
          targetLoadSource: plannedExercises.targetLoadSource,
          targetDurationSeconds: plannedExercises.targetDurationSeconds,
          targetAssistedLoadKg: plannedExercises.targetAssistedLoadKg,
          targetRir: plannedExercises.targetRir,
          targetRpe: plannedExercises.targetRpe,
          targetDistanceM: plannedExercises.targetDistanceM,
          restSeconds: plannedExercises.restSeconds,
          progressionStrategy: plannedExercises.progressionStrategy,
          plannedSets: plannedExercises.plannedSets,
        })
        .from(plannedExercises)
        .innerJoin(exercises, eq(exercises.id, plannedExercises.exerciseId))
        .where(inArray(plannedExercises.workoutDayId, dayIds))
        .orderBy(asc(plannedExercises.position), asc(plannedExercises.id))
    : [];
  const exerciseIds = [...new Set(planned.map((row) => row.exerciseId))];
  const experience = (context.profile?.trainingExperience ??
    "beginner") as PlannerProfile["experience"];

  const dayByOffset = new Map(context.days.map((day) => [day.dayOffset, day]));
  const additions = items.filter(
    (item): item is Extract<CoachEditItem, { mode: "add_exercise" }> =>
      item.mode === "add_exercise",
  );
  // An addition on a day the plan lacks resolves to a refusal, so it needs no history.
  const addedRows = additions.flatMap((item) => {
    const day = dayByOffset.get(item.dayOffset);
    return day
      ? [
          {
            id: addKey(item.dayOffset, item.exerciseId),
            workoutDayId: day.id,
            exerciseId: item.exerciseId,
          },
        ]
      : [];
  });
  const factIds = [...new Set([...exerciseIds, ...additions.map((i) => i.exerciseId)])];

  // One connection serves a transaction, so its queries run one after another.
  const configs = await findPlannedExerciseProgressionConfigs(
    planned.map((row) => row.id),
    tx,
  );
  const facts = await findExerciseProgressionFacts(factIds, userId, tx);
  const rowHistory = await loadRowSessions(
    tx,
    userId,
    context,
    [...planned, ...addedRows],
    now,
  );
  const pool = await findPlanningCandidates(userId, experience, tx);
  const patterns = exerciseIds.length
    ? await tx
        .select({
          exerciseId: exerciseMovementPatterns.exerciseId,
          slug: movementPatterns.slug,
        })
        .from(exerciseMovementPatterns)
        .innerJoin(
          movementPatterns,
          eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
        )
        .where(
          and(
            inArray(exerciseMovementPatterns.exerciseId, exerciseIds),
            eq(exerciseMovementPatterns.rank, 1),
          ),
        )
    : [];
  const consumed = await loadConsumedKeys(tx, userId);

  const painFlagged = await loadPainFlagged(
    tx,
    userId,
    [
      ...new Set([
        ...exerciseIds,
        ...pool.candidates.map((candidate) => candidate.exerciseId),
        ...additions.map((item) => item.exerciseId),
      ]),
    ],
    now,
  );

  const coachInputs = items.some(isCoachEditItem)
    ? await loadCoachPlanInputs(tx, userId, context, additions)
    : null;

  return {
    context,
    unit,
    profileHash: hashPayload(context.profile ?? null),
    planned,
    configs,
    facts,
    sessions: rowHistory,
    addedSessions: new Map(
      addedRows.flatMap((row) => {
        const sessions = rowHistory.get(row.id);
        return sessions ? [[row.id, sessions] as const] : [];
      }),
    ),
    pool,
    patternByExercise: new Map(patterns.map((row) => [row.exerciseId, row.slug])),
    restrictedPatterns: restrictedPatternSlugsOf({ restrictions: pool.restrictions }),
    restrictedExercises: new Set(pool.restrictedExerciseIds),
    painFlagged,
    consumed,
    coach: coachInputs && "planning" in coachInputs ? coachInputs : null,
    coachUnavailable:
      coachInputs && "unavailable" in coachInputs ? coachInputs.unavailable : null,
  };
}

/**
 * The exercises among `exerciseIds` whose newest finished session flagged pain,
 * over the same window the history reads use, so a flag older than the window
 * holds nothing. Read from the exercise logs directly, not from the history the
 * weight hold reads: that history leaves out a session in which nothing was
 * performed, and a flagged exercise the user stopped is the case that matters.
 */
async function loadPainFlagged(
  tx: TransactionRunner,
  userId: string,
  exerciseIds: readonly string[],
  now: Date,
): Promise<Set<string>> {
  return painFlaggedExerciseIds(
    await findPainFlagRows(userId, [...exerciseIds], historySinceOf(now), tx),
  );
}

/**
 * The refusal sentence for the first of `exerciseIds` that pain was flagged on,
 * or null when none was. For a proposal that named an exercise the offers left
 * out: pain is the reason a coach edit is kept from offering one, and the user
 * is told so rather than the turn failing.
 */
export async function painRefusalFor(
  userId: string,
  exerciseIds: readonly string[],
  use: "add" | "replace",
  now: Date,
): Promise<string | null> {
  if (exerciseIds.length === 0) return null;
  const flagged = await loadPainFlagged(db, userId, exerciseIds, now);
  const hit = exerciseIds.find((id) => flagged.has(id));
  if (hit === undefined) return null;
  const [row] = await db
    .select({ name: exercises.name })
    .from(exercises)
    .where(eq(exercises.id, hit));
  return (
    checkAddedExercise({ name: row?.name ?? "that exercise", painFlagged: true }, use)
      ?.message ?? null
  );
}

/**
 * The planning state a coach edit is held to: the plan as the stored schema reads
 * it, and the gates a generated plan is held to, against the user as they are
 * now. Rows an earlier review or inspiration put on the plan, and the exercises
 * being added, are added back to the gates' pool by id.
 */
async function loadCoachPlanInputs(
  tx: TransactionRunner,
  userId: string,
  context: PlanControlContext,
  additions: readonly { exerciseId: string }[],
): Promise<CoachPlanInputs | { unavailable: string }> {
  const planning = await loadPlanningContext(userId, tx);
  if (planning === null)
    return { unavailable: "Finish onboarding before the plan can be edited." };
  const stored = storedPlanOf(context);
  if (!stored.success)
    return {
      unavailable:
        "This plan cannot be checked for an edit as it stands. Ask for a fresh plan.",
    };
  const gates = await withPlannedInspirationCandidates(
    userId,
    planning,
    [
      ...stored.data.days.flatMap((day) => day.exercises.map((row) => row.exerciseId)),
      ...additions.map((item) => item.exerciseId),
    ],
    tx,
  );
  return { planning, stored: stored.data, gates };
}

/**
 * Sessions for each planned row, one history query per distinct day name.
 * `findRowHistory` is the function Today and the seeding read, so the number an
 * edit is anchored to is the number the logger shows.
 */
async function loadRowSessions(
  tx: TransactionRunner,
  userId: string,
  context: PlanControlContext,
  planned: readonly Pick<PlannedRow, "id" | "workoutDayId" | "exerciseId">[],
  now: Date,
): Promise<Map<string, HistorySession[]>> {
  const nameOfDay = new Map(context.days.map((day) => [day.id, day.name]));
  const idsByName = new Map<
    string,
    { name: string | null; exerciseIds: Set<string> }
  >();
  for (const row of planned) {
    const name = nameOfDay.get(row.workoutDayId) ?? null;
    const key = name?.trim().toLowerCase() ?? "";
    const group = idsByName.get(key) ?? { name, exerciseIds: new Set<string>() };
    group.exerciseIds.add(row.exerciseId);
    idsByName.set(key, group);
  }

  const window = { since: historySinceOf(now), sessionsPerExercise: HISTORY_SESSIONS };
  const byName = new Map<string, Map<string, RowHistory>>();
  for (const [key, group] of idsByName) {
    byName.set(
      key,
      await findRowHistory(userId, group.name, [...group.exerciseIds], window, tx),
    );
  }

  const out = new Map<string, HistorySession[]>();
  for (const row of planned) {
    const key = nameOfDay.get(row.workoutDayId)?.trim().toLowerCase() ?? "";
    const history = byName.get(key)?.get(row.exerciseId);
    if (history) out.set(row.id, history.sessions);
  }
  return out;
}

function permissionFor(
  inputs: EditInputs,
  userId: string,
  row: PlannedRow,
): { permission: EditPermission; dayOffset: number } | null {
  const day = inputs.context.days.find(
    (candidate) => candidate.id === row.workoutDayId,
  );
  if (!day) return null;
  const trained = new Set(trainedDayIds(inputs.context));
  const pattern = inputs.patternByExercise.get(row.exerciseId);
  const facts = inputs.facts.get(row.exerciseId);
  const permission = editPermissionsFor({
    ownerId: userId,
    cycleId: inputs.context.cycle.id,
    baseRevision: inputs.context.cycle.revision,
    dayOffset: day.dayOffset,
    dayDate: plannedDate(inputs.context.cycle.startsOn, day.dayOffset),
    today: inputs.context.today,
    dayStarted: trained.has(day.id),
    planned: {
      id: row.id,
      exerciseId: row.exerciseId,
      exerciseName: row.exerciseName,
      sets: row.sets,
      repMin: row.repMin,
      repMax: row.repMax,
      targetLoad:
        row.targetLoadKg === null
          ? null
          : fromKilograms(Number(row.targetLoadKg), inputs.unit),
      targetLoadChosen: isChosenLoad(row),
      targetDurationSeconds: row.targetDurationSeconds,
      progressionStrategy: row.progressionStrategy,
      progressionConfig: inputs.configs.get(row.id),
      plannedSets: row.plannedSets,
    },
    facts: facts ?? null,
    sessions: inputs.sessions.get(row.id) ?? [],
    unit: inputs.unit,
    restricted:
      inputs.restrictedExercises.has(row.exerciseId) ||
      (pattern !== undefined && inputs.restrictedPatterns.has(pattern)),
    profileHash: inputs.profileHash,
    hash: hashPayload,
  });
  return { permission, dayOffset: day.dayOffset };
}

/**
 * Whether the row's progression rule can be read for the exercise that takes
 * its place. A rule that reads a maximum in kilograms needs a set row with a
 * weight box, which an assisted exercise (or a plank) does not have, so the
 * row changes to `manual` with the swap rather than refusing an exercise the
 * offers listed.
 */
function keepsItsRule(
  inputs: EditInputs,
  row: PlannedRow,
  replacementExerciseId: string,
): boolean {
  const replacement = inputs.pool.candidates.find(
    (candidate) => candidate.exerciseId === replacementExerciseId,
  );
  return (
    replacement === undefined ||
    strategyAllowsModality(
      row.progressionStrategy,
      replacement.modality,
      replacement.assisted,
    )
  );
}

/**
 * Substitutes from the pool sharing the exercise's pattern; the pool already
 * honours equipment and restrictions. Cardio and lifts share the locomotion
 * pattern, so each is only offered for its own kind. An exercise pain was
 * flagged on last time is never offered, so it is neither a replacement nor,
 * since the coach adds only from these, an addition.
 */
const MAX_SUBSTITUTES = 6;

function substitutesFor(inputs: EditInputs, row: PlannedRow) {
  const pattern = inputs.patternByExercise.get(row.exerciseId);
  if (pattern === undefined) return [];
  const rowIsCardio = row.exerciseModality === "cardio";
  return inputs.pool.candidates
    .filter(
      (c) =>
        c.patternSlug === pattern &&
        c.exerciseId !== row.exerciseId &&
        !inputs.painFlagged.has(c.exerciseId) &&
        (c.modality === "cardio") === rowIsCardio,
    )
    .slice(0, MAX_SUBSTITUTES)
    .map((c) => ({ exerciseId: c.exerciseId, name: c.name }));
}

function offersFrom(
  inputs: EditInputs,
  userId: string,
  /**
   * Offers hide an option whose evidence was already used; resolution keeps it,
   * so an id drafted before that says "already applied" rather than "unknown".
   */
  hideConsumed = true,
): EditOffers {
  const offers: CoachActionOffer[] = [];
  const optionsById = new Map<string, TargetOption>();
  const substitutesByPlanned = new Map<
    string,
    { exerciseId: string; name: string }[]
  >();
  const explanations = new Map<string, CoachEditLimit>();
  const editable = new Set<string>();

  for (const row of inputs.planned) {
    const computed = permissionFor(inputs, userId, row);
    if (!computed) continue;
    const { permission, dayOffset } = computed;
    if (permission.ok) editable.add(row.id);
    const limit = (reason: string): CoachEditLimit => ({
      plannedExerciseId: row.id,
      exerciseName: row.exerciseName,
      dayOffset,
      reason,
    });
    if (!permission.ok) {
      explanations.set(row.id, limit(permission.explanation));
      continue;
    }
    if (permission.missingEvidence)
      explanations.set(row.id, limit(permission.missingEvidence));
    for (const option of permission.options) {
      if (option.mode === "prescribed" && isConsumed(inputs, option)) {
        explanations.set(row.id, limit(CONSUMED_EXPLANATION));
        if (hideConsumed) continue;
      }
      optionsById.set(option.optionId, option);
      offers.push({
        kind: "target_option",
        optionId: option.optionId,
        plannedExerciseId: row.id,
        exerciseName: row.exerciseName,
        dayOffset,
        mode: option.mode,
        summary: option.summary,
      });
    }
    const substitutes = substitutesFor(inputs, row);
    if (substitutes.length > 0) {
      substitutesByPlanned.set(row.id, substitutes);
      offers.push({
        kind: "substitute",
        plannedExerciseId: row.id,
        exerciseName: row.exerciseName,
        dayOffset,
        candidates: substitutes,
      });
    }
  }
  return {
    offers,
    dayEdits: dayEditOffersFrom(inputs, editable),
    optionsById,
    substitutesByPlanned,
    explanations,
  };
}

/**
 * Whether a row may be edited directly, and how.
 *
 * Targets are offered through the offer window and structure (add, remove)
 * through the days the coach reads in full, both only for a row the permission
 * layer already allows: a future, untouched day, an exercise nothing restricts.
 */
function dayEditOffersFrom(
  inputs: EditInputs,
  editable: ReadonlySet<string>,
): DayEditOffers | null {
  const { context } = inputs;
  const window = coachEditWindow(context.cycle, context.today);
  const dayById = new Map(context.days.map((day) => [day.id, day]));
  const trained = new Set(trainedDayIds(context));
  const countByDay = new Map<string, number>();
  for (const row of inputs.planned)
    countByDay.set(row.workoutDayId, (countByDay.get(row.workoutDayId) ?? 0) + 1);

  const rows: CoachDayEditRow[] = [];
  for (const row of inputs.planned) {
    const day = dayById.get(row.workoutDayId);
    if (!day || !editable.has(row.id)) continue;
    const date = plannedDate(context.cycle.startsOn, day.dayOffset);
    const grouped = row.groupId !== null;
    const targets = date <= window.targetsThrough;
    const remove =
      date <= window.structureThrough &&
      !grouped &&
      (countByDay.get(row.workoutDayId) ?? 0) > 1;
    if (!targets && !remove) continue;

    const anchor = targets ? anchorOf(inputs, row) : null;
    rows.push({
      plannedExerciseId: row.id,
      exerciseName: row.exerciseName,
      dayOffset: day.dayOffset,
      targets,
      sets: targets && !grouped && row.plannedSets === null,
      remove,
      ...(anchor?.ok ? { load: loadRange(anchor.anchor) } : {}),
    });
  }

  const addDays = context.days
    .filter(
      (day) =>
        !day.isRest &&
        !trained.has(day.id) &&
        plannedDate(context.cycle.startsOn, day.dayOffset) > context.today &&
        plannedDate(context.cycle.startsOn, day.dayOffset) <= window.structureThrough,
    )
    .map((day) => day.dayOffset);

  return rows.length === 0 && addDays.length === 0 ? null : { rows, addDays };
}

/** The anchor a weight edit on a planned row is held to, from the row's own history. */
function anchorOf(inputs: EditInputs, row: PlannedRow): LoadAnchorResult {
  const facts = inputs.facts.get(row.exerciseId);
  if (!facts) return { ok: false, reason: "load_not_applicable" };
  return coachLoadAnchor({
    row: {
      sets: row.sets,
      repMin: row.repMin,
      repMax: row.repMax,
      targetDurationSeconds: row.targetDurationSeconds,
      progressionStrategy: row.progressionStrategy,
      plannedSets: row.plannedSets,
    },
    facts,
    sessions: inputs.sessions.get(row.id) ?? [],
    unit: inputs.unit,
    chosenLoad: isChosenLoad(row)
      ? fromKilograms(Number(row.targetLoadKg), inputs.unit)
      : null,
  });
}

/** Read-only: the edit actions the coach may offer for an active cycle right now. */
export async function computeEditOffers(
  userId: string,
  cycleId: string,
  expectedRevision: number,
  now: Date,
): Promise<EditOffers | null> {
  return db.transaction(
    async (tx) => {
      const loaded = await loadPlanControlContext(tx, {
        userId,
        cycleId,
        kind: "edit",
        expectedRevision,
        now,
        lock: false,
      });
      if (!loaded.ok) return null;
      const inputs = await loadEditInputs(tx, userId, loaded.context, now);
      return offersFrom(inputs, userId);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

// --- resolving items against live options -----------------------------------

/** The columns an update writes to a planned row. */
type RowWrite = {
  exerciseId: string;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  /** Kilograms to write; `null` clears the load (a substitution). */
  targetLoadKg: string | null;
  /**
   * Whose number the load is from now on. The user's own typed target is
   * `user` and Kai's is `coach`; every other write is the engine's number or no
   * load, which nobody needs to vouch for, so the previous owner's claim is
   * cleared. A coach edit that leaves the load alone leaves its owner alone too.
   */
  targetLoadSource: PlannedLoadSource | null;
  targetDurationSeconds: number | null;
  restSeconds: number | null;
  /**
   * Set when the row's rule cannot be read for the exercise it now holds: a
   * substitute whose set row has no weight box takes `manual` in place of a
   * rule that reads a maximum in kilograms, and the stored maximum goes with
   * it. Absent leaves the rule alone.
   */
  progressionStrategy?: "manual";
};

/** A row Kai adds, as it will be written. */
type NewRow = {
  id: string;
  dayId: string;
  exerciseId: string;
  position: number;
  sets: number;
  repMin: number | null;
  repMax: number | null;
  targetLoadKg: string | null;
  targetLoadSource: "coach" | null;
  targetRir: number | null;
  targetDurationSeconds: number | null;
  restSeconds: number | null;
  progressionStrategy: ProgressionStrategy;
};

type ProgressionStrategy = (typeof PROGRESSION_STRATEGIES)[number];

type Resolved = {
  dayOffset: number;
  change: PlanEditChange;
  /** Set for a prescribed option; the key the apply consumes. */
  consumes: { exerciseId: string; evidenceFingerprint: string } | null;
} & (
  | { op: "update"; row: PlannedRow; write: RowWrite }
  | { op: "insert"; insert: NewRow }
  | { op: "delete"; row: PlannedRow }
);

type ResolveOutcome =
  | {
      ok: true;
      resolved: Resolved[];
      /** Whole minutes of each day a coach edit added to or removed from. */
      minutes: Map<number, number>;
      /** Every touched day's exercises in their final order, by id. */
      order: Map<number, string[]>;
    }
  | { ok: false; reason: EditFailure; message?: string };

function bundleOf(row: PlannedRow, unit: Unit): TargetBundle & { exerciseId: string } {
  return {
    exerciseId: row.exerciseId,
    sets: row.sets,
    repMin: row.repMin,
    repMax: row.repMax,
    targetLoad:
      row.targetLoadKg === null ? null : fromKilograms(Number(row.targetLoadKg), unit),
    targetDurationSeconds: row.targetDurationSeconds,
  };
}

function kgText(load: number | null, unit: Unit): string | null {
  return load === null ? null : toKilograms(load, unit).toFixed(2);
}

const refused = (
  verdict: CoachEditRefusalResult,
): { ok: false; reason: "out_of_bounds"; message: string } => ({
  ok: false,
  reason: "out_of_bounds",
  message: verdict.message,
});

/**
 * Checks each item against options computed from the same inputs the caller
 * holds. The option id carries the whole bundle, so a match means the bundle,
 * the evidence and the binding all still hold.
 *
 * A coach edit has no option id to match: its numbers are checked against the
 * coach limits and the weight band instead, and the whole batch is then judged
 * as the plan it would leave behind.
 */
function resolveItems(
  inputs: EditInputs,
  userId: string,
  items: readonly EnvelopeItem[],
): ResolveOutcome {
  const offers = offersFrom(inputs, userId, false);
  const resolved: Resolved[] = [];
  const lists = new CoachDayLists(inputs);

  for (const item of items) {
    if (item.mode === "add_exercise") {
      const added = resolveAddition(inputs, item, lists);
      if (!added.ok) return added;
      resolved.push(added.resolved);
      continue;
    }

    const row = inputs.planned.find(
      (candidate) => candidate.id === item.plannedExerciseId,
    );
    if (!row) return { ok: false, reason: "invalid_edit" };
    const computed = permissionFor(inputs, userId, row);
    if (!computed) return { ok: false, reason: "invalid_edit" };
    if (!computed.permission.ok) return { ok: false, reason: "not_editable" };
    const before = bundleOf(row, inputs.unit);
    const date = plannedDate(inputs.context.cycle.startsOn, computed.dayOffset);

    if (item.mode === "coach_targets" || item.mode === "remove_exercise") {
      const outcome =
        item.mode === "coach_targets"
          ? resolveTargets(inputs, item, row, computed.dayOffset, date, before)
          : resolveRemoval(inputs, row, computed.dayOffset, date, before, lists);
      if (!outcome.ok) return outcome;
      resolved.push(outcome.resolved);
      continue;
    }

    if (item.mode === "permission") {
      const option = offers.optionsById.get(item.optionId);
      if (!option || option.plannedExerciseId !== row.id)
        return { ok: false, reason: "invalid_edit" };
      // The same completed workouts raise the same exercise once.
      if (option.mode === "prescribed" && isConsumed(inputs, option))
        return { ok: false, reason: "evidence_consumed" };
      resolved.push({
        op: "update",
        row,
        dayOffset: computed.dayOffset,
        change: {
          plannedExerciseId: row.id,
          dayOffset: computed.dayOffset,
          date,
          exerciseName: row.exerciseName,
          mode: "permission",
          before,
          after: { ...option.bundle, exerciseId: row.exerciseId },
          why: option.prescription?.why ?? null,
        },
        consumes:
          option.mode === "prescribed"
            ? {
                exerciseId: row.exerciseId,
                evidenceFingerprint: option.evidenceFingerprint,
              }
            : null,
        write: {
          exerciseId: row.exerciseId,
          sets: option.bundle.sets,
          repMin: option.bundle.repMin,
          repMax: option.bundle.repMax,
          targetLoadKg: kgText(option.bundle.targetLoad, inputs.unit),
          targetLoadSource: null,
          targetDurationSeconds: option.bundle.targetDurationSeconds,
          restSeconds: row.restSeconds,
        },
      });
      continue;
    }

    if (item.mode === "substitute") {
      const candidates = offers.substitutesByPlanned.get(row.id) ?? [];
      const replacement = candidates.find(
        (c) => c.exerciseId === item.replacementExerciseId,
      );
      if (!replacement) {
        // Pain keeps an exercise out of the offers, so naming it is a refusal
        // that says why, not an unknown name.
        const named = inputs.pool.candidates.find(
          (entry) => entry.exerciseId === item.replacementExerciseId,
        );
        const painful =
          named &&
          checkAddedExercise(
            {
              name: named.name,
              painFlagged: inputs.painFlagged.has(named.exerciseId),
            },
            "replace",
          );
        return painful ? refused(painful) : { ok: false, reason: "invalid_edit" };
      }
      // A new exercise starts the way the template starts one: the slot's sets
      // and reps, no load. The first working weight is the user's to log.
      resolved.push({
        op: "update",
        row,
        dayOffset: computed.dayOffset,
        change: {
          plannedExerciseId: row.id,
          dayOffset: computed.dayOffset,
          date,
          exerciseName: `${row.exerciseName} → ${replacement.name}`,
          mode: "substitute",
          before,
          after: { ...before, exerciseId: replacement.exerciseId, targetLoad: null },
          why: null,
        },
        consumes: null,
        write: {
          exerciseId: replacement.exerciseId,
          sets: row.sets,
          repMin: row.repMin,
          repMax: row.repMax,
          targetLoadKg: null,
          targetLoadSource: null,
          targetDurationSeconds: row.targetDurationSeconds,
          restSeconds: row.restSeconds,
          ...(keepsItsRule(inputs, row, replacement.exerciseId)
            ? {}
            : { progressionStrategy: "manual" as const }),
        },
      });
      continue;
    }

    // user_explicit: bounds were checked by the schema; eligibility above.
    const targets = item.targets;
    resolved.push({
      op: "update",
      row,
      dayOffset: computed.dayOffset,
      change: {
        plannedExerciseId: row.id,
        dayOffset: computed.dayOffset,
        date,
        exerciseName: row.exerciseName,
        mode: "user_explicit",
        before,
        after: {
          exerciseId: row.exerciseId,
          sets: targets.sets,
          repMin: targets.repMin,
          repMax: targets.repMax,
          targetLoad: targets.targetLoad,
          targetDurationSeconds: targets.targetDurationSeconds,
        },
        why: null,
      },
      consumes: null,
      write: {
        exerciseId: row.exerciseId,
        sets: targets.sets,
        repMin: targets.repMin,
        repMax: targets.repMax,
        targetLoadKg: kgText(targets.targetLoad, inputs.unit),
        targetLoadSource: targets.targetLoad === null ? null : "user",
        targetDurationSeconds: targets.targetDurationSeconds,
        restSeconds: targets.restSeconds,
      },
    });
  }

  const misfit = targetMisfit(inputs, resolved);
  if (misfit) return misfit;

  if (!items.some(isCoachEditItem))
    return { ok: true, resolved, minutes: new Map(), order: new Map() };
  const judged = judgeEditedPlan(inputs, resolved, lists);
  if (!judged.ok) return judged;
  return { ok: true, resolved, minutes: judged.minutes, order: lists.finalOrder() };
}

/**
 * The first changed row whose targets its exercise could not record, as a
 * refusal, or null.
 *
 * The same rule activation and the workout start apply
 * (`@/domain/workouts/planned-targets`), asked of each row as the edit would
 * leave it: a substitute keeps the slot's reps or seconds, a person's typed
 * targets replace the old ones, and nothing else on the row moves. A running
 * plan never takes a row the next workout start would then refuse.
 */
function targetMisfit(
  inputs: EditInputs,
  resolved: readonly Resolved[],
): { ok: false; reason: "out_of_bounds"; message: string } | null {
  for (const item of resolved) {
    if (item.op === "delete") continue;
    const exerciseId =
      item.op === "update" ? item.write.exerciseId : item.insert.exerciseId;
    const canonical =
      inputs.facts.get(exerciseId) ??
      inputs.pool.candidates.find((candidate) => candidate.exerciseId === exerciseId);
    // An exercise neither read is one the resolution above already refused.
    if (canonical === undefined) continue;
    const targets =
      item.op === "update"
        ? {
            plannedSets: item.row.plannedSets as PlannedSets | null,
            repMin: item.write.repMin,
            repMax: item.write.repMax,
            targetLoadKg: item.write.targetLoadKg,
            targetAssistedLoadKg:
              item.change.mode === "substitute" ? null : item.row.targetAssistedLoadKg,
            targetRir: item.row.targetRir,
            targetRpe: item.row.targetRpe,
            targetDurationSeconds: item.write.targetDurationSeconds,
            targetDistanceM: item.row.targetDistanceM,
          }
        : {
            plannedSets: null,
            repMin: item.insert.repMin,
            repMax: item.insert.repMax,
            targetLoadKg: item.insert.targetLoadKg,
            targetAssistedLoadKg: null,
            targetRir: item.insert.targetRir,
            targetRpe: null,
            targetDurationSeconds: item.insert.targetDurationSeconds,
            targetDistanceM: null,
          };
    const problem = plannedTargetProblem(
      { modality: canonical.modality, laterality: null, assisted: canonical.assisted },
      targets,
    );
    if (problem)
      return {
        ok: false,
        reason: "out_of_bounds",
        message: describePlanProblem({
          dayIndex: item.dayOffset,
          exerciseName: item.change.exerciseName,
          reason: problem.reason,
        }),
      };
  }
  return null;
}

/**
 * The exercises of each day a coach edit touches, in order, as the batch has
 * left them so far. Two removals from a two-exercise day, or an addition placed
 * after a removal, are judged against what the earlier items did, not against the
 * day as it was stored.
 */
class CoachDayLists {
  private readonly lists = new Map<number, string[]>();
  private readonly touched = new Set<number>();
  private readonly added = new Set<string>();

  constructor(private readonly inputs: EditInputs) {}

  /** The day's exercise ids as they stand, loading the stored order on first use. */
  of(dayOffset: number): string[] {
    const existing = this.lists.get(dayOffset);
    if (existing) return existing;
    const day = this.inputs.context.days.find((entry) => entry.dayOffset === dayOffset);
    const ids = this.inputs.planned
      .filter((row) => row.workoutDayId === day?.id)
      .map((row) => row.id);
    this.lists.set(dayOffset, ids);
    return ids;
  }

  remove(dayOffset: number, id: string): void {
    const list = this.of(dayOffset);
    list.splice(list.indexOf(id), 1);
    this.touched.add(dayOffset);
  }

  insert(
    dayOffset: number,
    id: string,
    exerciseId: string,
    position: number | undefined,
  ): number {
    const list = this.of(dayOffset);
    const at = position ?? list.length;
    list.splice(at, 0, id);
    this.touched.add(dayOffset);
    this.added.add(addKey(dayOffset, exerciseId));
    return at;
  }

  /** An earlier item in the batch already added this exercise to the day. */
  hasAdded(dayOffset: number, exerciseId: string): boolean {
    return this.added.has(addKey(dayOffset, exerciseId));
  }

  finalOrder(): Map<number, string[]> {
    return new Map([...this.touched].map((offset) => [offset, [...this.of(offset)]]));
  }
}

function resolveTargets(
  inputs: EditInputs,
  item: Extract<CoachEditItem, { mode: "coach_targets" }>,
  row: PlannedRow,
  dayOffset: number,
  date: string,
  before: TargetBundle & { exerciseId: string },
):
  | { ok: true; resolved: Resolved }
  | { ok: false; reason: "out_of_bounds" | "not_editable"; message?: string } {
  if (date > coachEditWindow(inputs.context.cycle, inputs.context.today).targetsThrough)
    return { ok: false, reason: "not_editable" };
  const facts = inputs.facts.get(row.exerciseId);
  if (!facts) return { ok: false, reason: "not_editable" };

  const change = {
    sets: item.sets,
    repMin: item.repMin,
    repMax: item.repMax,
    targetLoad: item.targetLoad,
  };
  const structure = checkTargets(
    {
      sets: row.sets,
      repMin: row.repMin,
      repMax: row.repMax,
      hasSetSequence: row.plannedSets !== null,
      grouped: row.groupId !== null,
      repBased: variantHasField(setVariantFor({ modality: facts.modality }), "reps"),
      painHold: inputs.painFlagged.has(row.exerciseId),
    },
    change,
  );
  if (structure) return refused(structure);
  if (item.targetLoad !== undefined) {
    const bad = checkLoad(item.targetLoad, anchorOf(inputs, row), inputs.unit);
    if (bad) return refused(bad);
  }

  const after = {
    ...before,
    sets: item.sets ?? before.sets,
    repMin: item.repMin ?? before.repMin,
    repMax: item.repMax ?? before.repMax,
    targetLoad: item.targetLoad ?? before.targetLoad,
  };
  if (sameBundle(after, before))
    return refused({ reason: "no_change", message: COACH_EDIT_MESSAGES.no_change });

  return {
    ok: true,
    resolved: {
      op: "update",
      row,
      dayOffset,
      change: {
        plannedExerciseId: row.id,
        dayOffset,
        date,
        exerciseName: row.exerciseName,
        mode: "coach_targets",
        before,
        after,
        why: null,
      },
      consumes: null,
      write: {
        exerciseId: row.exerciseId,
        sets: after.sets,
        repMin: after.repMin,
        repMax: after.repMax,
        targetLoadKg:
          item.targetLoad === undefined
            ? row.targetLoadKg
            : kgText(item.targetLoad, inputs.unit),
        targetLoadSource:
          item.targetLoad === undefined ? row.targetLoadSource : "coach",
        targetDurationSeconds: row.targetDurationSeconds,
        restSeconds: row.restSeconds,
      },
    },
  };
}

function resolveRemoval(
  inputs: EditInputs,
  row: PlannedRow,
  dayOffset: number,
  date: string,
  before: TargetBundle & { exerciseId: string },
  lists: CoachDayLists,
):
  | { ok: true; resolved: Resolved }
  | { ok: false; reason: "out_of_bounds" | "not_editable"; message?: string } {
  if (
    date > coachEditWindow(inputs.context.cycle, inputs.context.today).structureThrough
  )
    return { ok: false, reason: "not_editable" };
  const bad = checkRemoval({
    grouped: row.groupId !== null,
    dayExerciseCount: lists.of(dayOffset).length,
  });
  if (bad) return refused(bad);
  lists.remove(dayOffset, row.id);

  return {
    ok: true,
    resolved: {
      op: "delete",
      row,
      dayOffset,
      change: {
        plannedExerciseId: row.id,
        dayOffset,
        date,
        exerciseName: row.exerciseName,
        mode: "remove_exercise",
        before,
        after: {
          exerciseId: row.exerciseId,
          sets: null,
          repMin: null,
          repMax: null,
          targetLoad: null,
          targetDurationSeconds: null,
        },
        why: null,
      },
      consumes: null,
    },
  };
}

/**
 * An exercise added to a future day from the planner's own pool.
 *
 * It starts the way the template starts an accessory (the app's rest, effort
 * and progression rule for its kind), with the sets and reps Kai names. It never
 * joins a group. Its weight is held to the band around the engine's number for
 * the exercise's own history, and there is no weight at all without one.
 */
function resolveAddition(
  inputs: EditInputs,
  item: Extract<CoachEditItem, { mode: "add_exercise" }>,
  lists: CoachDayLists,
):
  | { ok: true; resolved: Resolved }
  | { ok: false; reason: EditFailure; message?: string } {
  const { context } = inputs;
  const day = context.days.find((entry) => entry.dayOffset === item.dayOffset);
  if (!day || day.isRest) return { ok: false, reason: "invalid_edit" };
  const date = plannedDate(context.cycle.startsOn, day.dayOffset);
  if (
    date <= context.today ||
    new Set(trainedDayIds(context)).has(day.id) ||
    date > coachEditWindow(context.cycle, context.today).structureThrough
  )
    return { ok: false, reason: "not_editable" };

  // Only the planner's own candidates: the pool already honours the user's
  // equipment, experience and restrictions.
  const candidate = inputs.pool.candidates.find(
    (entry) => entry.exerciseId === item.exerciseId,
  );
  const profile = inputs.coach?.planning.profile;
  if (!candidate || !profile) return { ok: false, reason: "invalid_edit" };
  if (
    lists.hasAdded(day.dayOffset, item.exerciseId) ||
    inputs.planned.some(
      (row) => row.workoutDayId === day.id && row.exerciseId === item.exerciseId,
    )
  )
    return {
      ok: false,
      reason: "invalid_edit",
      message: `${candidate.name} is already on that day.`,
    };
  const painful = checkAddedExercise({
    name: candidate.name,
    painFlagged: inputs.painFlagged.has(item.exerciseId),
  });
  if (painful) return refused(painful);
  const base = planExercise(candidate, profile, "accessory");
  const progressionStrategy = PROGRESSION_STRATEGIES.find(
    (strategy) => strategy === base?.progressionStrategy,
  );
  if (!base || !progressionStrategy) return { ok: false, reason: "invalid_edit" };

  const repBased = base.repMin !== null;
  const bounds = checkNewRow({
    sets: item.sets,
    repMin: item.repMin ?? null,
    repMax: item.repMax ?? null,
    repBased,
  });
  if (bounds) return refused(bounds);

  // The weekly limit reads the exercise's muscles; without them it would be
  // skipped, so an exercise the facts do not know cannot be added.
  const facts = inputs.facts.get(item.exerciseId);
  if (!facts) return { ok: false, reason: "invalid_edit" };
  let targetLoad: number | null = null;
  if (item.targetLoad !== undefined) {
    const anchor = coachLoadAnchor({
      row: {
        sets: item.sets,
        repMin: item.repMin ?? null,
        repMax: item.repMax ?? null,
        targetDurationSeconds: base.targetDurationSeconds,
        progressionStrategy: base.progressionStrategy,
        plannedSets: null,
      },
      facts,
      sessions: inputs.addedSessions.get(addKey(item.dayOffset, item.exerciseId)) ?? [],
      unit: inputs.unit,
    });
    const bad = checkLoad(item.targetLoad, anchor, inputs.unit);
    if (bad) return refused(bad);
    targetLoad = item.targetLoad;
  }

  const list = lists.of(item.dayOffset);
  if (item.position !== undefined && item.position > list.length)
    return {
      ok: false,
      reason: "invalid_edit",
      message: `That day has ${String(list.length)} exercises, so an exercise goes at a place from 0 to ${String(list.length)}.`,
    };
  const id = uuidv7();
  const position = lists.insert(item.dayOffset, id, item.exerciseId, item.position);

  const insert: NewRow = {
    id,
    dayId: day.id,
    exerciseId: item.exerciseId,
    position,
    sets: item.sets,
    repMin: repBased ? (item.repMin ?? null) : null,
    repMax: repBased ? (item.repMax ?? null) : null,
    targetLoadKg: kgText(targetLoad, inputs.unit),
    targetLoadSource: targetLoad === null ? null : "coach",
    targetRir: base.targetRir,
    targetDurationSeconds: base.targetDurationSeconds,
    restSeconds: base.restSeconds,
    progressionStrategy,
  };
  return {
    ok: true,
    resolved: {
      op: "insert",
      insert,
      dayOffset: day.dayOffset,
      change: {
        plannedExerciseId: id,
        dayOffset: day.dayOffset,
        date,
        exerciseName: candidate.name,
        mode: "add_exercise",
        before: {
          exerciseId: item.exerciseId,
          sets: null,
          repMin: null,
          repMax: null,
          targetLoad: null,
          targetDurationSeconds: null,
        },
        after: {
          exerciseId: item.exerciseId,
          sets: insert.sets,
          repMin: insert.repMin,
          repMax: insert.repMax,
          targetLoad,
          targetDurationSeconds: insert.targetDurationSeconds,
        },
        why: null,
      },
      consumes: null,
    },
  };
}

/** What each gate protects, as a sentence safe to show: the gate's own text names rows and paths. */
const GATE_CAUSES: Record<number, string> = {
  2: "a workout would no longer match the days the user trains",
  3: "an exercise would fall outside what the planner offers",
  4: "an exercise would need equipment the user does not have",
  5: "an exercise would use a movement or exercise the user has restricted",
  7: "an exercise would hold targets it cannot be given",
  8: "the plan would no longer hold together",
  15: "a push, pull or leg day would miss a muscle group it trains",
};

/**
 * The whole batch of coach edits, judged as the plan it leaves behind.
 *
 * The edited plan must still read as a stored plan, stay inside the volume
 * limits, fit the user's session length, and raise no gate problem the plan did
 * not already have: a stored plan can never become one that a later rewrite or
 * extension would refuse. Run when a proposal is drafted and again under the
 * lock when it is approved, on the plan read in that transaction.
 */
function judgeEditedPlan(
  inputs: EditInputs,
  resolved: readonly Resolved[],
  lists: CoachDayLists,
):
  | { ok: true; minutes: Map<number, number> }
  | { ok: false; reason: "out_of_bounds"; message: string } {
  const coach = inputs.coach;
  if (!coach)
    return {
      ok: false,
      reason: "out_of_bounds",
      message: inputs.coachUnavailable ?? EDIT_MESSAGES.out_of_bounds,
    };

  const edited = cyclePlanSchema.safeParse({
    ...coach.stored,
    days: coach.stored.days.map((day) => editedDay(day, resolved, lists)),
  });
  if (!edited.success)
    return {
      ok: false,
      reason: "out_of_bounds",
      message: "That edit would leave the plan in a state it cannot hold.",
    };

  const rowsOf = (plan: CyclePlan): VolumeRow[] =>
    plan.days.flatMap((day) =>
      day.exercises.map((exercise) => ({
        dayOffset: day.dayOffset,
        workingSets: workingSetsOf(exercise),
        muscles: inputs.facts.get(exercise.exerciseId)?.targetMuscleSlugs ?? [],
      })),
    );
  const touchedDays = [...new Set(resolved.map((item) => item.dayOffset))];
  const volume = checkVolume({
    before: rowsOf(coach.stored),
    after: rowsOf(edited.data),
    touchedDays,
    dayCount: edited.data.days.length,
  });
  if (volume) return refused(volume);

  // A day over the user's session length is refused only when the edit made it
  // longer; a day that was already long can still be trimmed.
  const minutes = new Map<number, number>();
  const limit = coach.planning.profile.maxWorkoutMinutes;
  for (const dayOffset of touchedDays) {
    const was = coach.stored.days.find((day) => day.dayOffset === dayOffset);
    const now = edited.data.days.find((day) => day.dayOffset === dayOffset);
    if (!was || !now || now.isRest) continue;
    const after = gateDayMinutes(now, coach.gates);
    if (after > limit && after > gateDayMinutes(was, coach.gates))
      return {
        ok: false,
        reason: "out_of_bounds",
        message: `That day would take about ${String(after)} minutes, and ${String(limit)} is the most the user has for a workout.`,
      };
    minutes.set(dayOffset, after);
  }

  // Gate 9 is judged above, by the change in minutes; its message changes with
  // every edit, so comparing it by text would flag a day that only got shorter.
  const issue = introducedIssues(
    coach.stored,
    edited.data,
    coach.gates,
    "exercise",
  ).find((entry) => entry.gate !== 9);
  if (issue)
    return {
      ok: false,
      reason: "out_of_bounds",
      message: `That edit would break a check on the plan: ${GATE_CAUSES[issue.gate] ?? GATE_CAUSES[8]}.`,
    };
  return { ok: true, minutes };
}

/** One stored day with the batch's edits applied to its exercises. */
function editedDay(
  day: CyclePlanDay,
  resolved: readonly Resolved[],
  lists: CoachDayLists,
): CyclePlanDay {
  const here = resolved.filter((item) => item.dayOffset === day.dayOffset);
  if (here.length === 0) return day;

  const byId = new Map(day.exercises.map((exercise) => [exercise.id, exercise]));
  const writes = new Map(
    here.flatMap((item) =>
      item.op === "update" ? [[item.row.id, item.write] as const] : [],
    ),
  );
  const inserts = new Map(
    here.flatMap((item) =>
      item.op === "insert" ? [[item.insert.id, item.insert] as const] : [],
    ),
  );
  const kg = (value: string | null) => (value === null ? null : Number(value));

  const exercises = lists.of(day.dayOffset).flatMap((id): CyclePlanDay["exercises"] => {
    const insert = inserts.get(id);
    if (insert)
      return [
        {
          id,
          exerciseId: insert.exerciseId,
          groupId: null,
          sets: insert.sets,
          plannedSets: null,
          repMin: insert.repMin,
          repMax: insert.repMax,
          targetLoadKg: kg(insert.targetLoadKg),
          targetLoadSource: insert.targetLoadSource,
          targetAssistedLoadKg: null,
          targetRir: insert.targetRir,
          targetRpe: null,
          targetDurationSeconds: insert.targetDurationSeconds,
          targetDistanceM: null,
          restSeconds: insert.restSeconds,
          progressionStrategy: insert.progressionStrategy,
          trainingMaxKg: null,
          percentOfMax: null,
          sourceType: "established",
        },
      ];
    const existing = byId.get(id);
    if (!existing) return [];
    const write = writes.get(id);
    return [
      write
        ? {
            ...existing,
            exerciseId: write.exerciseId,
            sets: write.sets,
            repMin: write.repMin,
            repMax: write.repMax,
            targetLoadKg: kg(write.targetLoadKg),
            targetLoadSource: write.targetLoadSource,
            ...(write.progressionStrategy === undefined
              ? {}
              : {
                  progressionStrategy: write.progressionStrategy,
                  trainingMaxKg: null,
                  percentOfMax: null,
                }),
          }
        : existing,
    ];
  });
  return { ...day, exercises };
}

// --- drafting ---------------------------------------------------------------

/**
 * Records an edit as a draft envelope plus a pending request, after checking
 * every item against the live plan. Nothing changes here.
 */
export async function draftEditProposal(
  userId: string,
  cycleId: string,
  input: {
    expectedRevision: number;
    source: EditProposal["source"];
    reason: string | null;
    items: EnvelopeItem[];
    /** The client's request id for a user-drafted edit; minted for a coach one. */
    requestId?: string;
  },
  now = new Date(),
): Promise<EditDraftOutcome> {
  // A coach edit belongs to a coach proposal. The route's own schema already
  // refuses one from a person; this is the same rule for any other caller.
  if (input.source !== "coach" && input.items.some(isCoachEditItem))
    return fail("invalid_edit");
  const drafted = await db.transaction(
    async (tx) => {
      const loaded = await loadPlanControlContext(tx, {
        userId,
        cycleId,
        kind: "edit",
        expectedRevision: input.expectedRevision,
        now,
        lock: false,
      });
      if (!loaded.ok) return { ok: false as const, reason: loaded.reason };
      const inputs = await loadEditInputs(tx, userId, loaded.context, now, input.items);
      const items = resolveItems(inputs, userId, input.items);
      if (!items.ok) return items;
      return { ok: true as const, inputs, resolved: items.resolved };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  if (!drafted.ok)
    return fail(drafted.reason, "message" in drafted ? drafted.message : undefined);
  const { inputs, resolved } = drafted;

  const envelope = editProposalSchema.safeParse({
    kind: "edit_proposal",
    schemaVersion: 1,
    cycleId,
    baseRevision: inputs.context.cycle.revision,
    unit: inputs.unit,
    policyVersion: EDIT_PERMISSION_POLICY_VERSION,
    source: input.source,
    reason: input.reason,
    items: input.items,
  } satisfies EditProposal);
  if (!envelope.success) return fail("invalid_edit");

  const draftId = uuidv7();
  await db.insert(planDrafts).values({
    id: draftId,
    userId,
    cycleReviewId: null,
    aiRunId: null,
    payload: envelope.data,
    status: "draft",
  });

  const requestId = input.requestId ?? uuidv7();
  try {
    const recorded = await recordPlanChangeRequest(userId, {
      schemaVersion: 1,
      requestId,
      cycleId,
      kind: "edit",
      expectedRevision: inputs.context.cycle.revision,
      contextHash: inputs.context.contextHash,
      draftId,
    });
    return {
      ok: true,
      requestId,
      proposalId: recorded.request.id,
      draftId: recorded.request.draftId ?? draftId,
      replayed: recorded.replayed,
      preview: {
        kind: "edit",
        cycleId,
        expectedRevision: inputs.context.cycle.revision,
        contextHash: inputs.context.contextHash,
        unit: inputs.unit,
        changes: resolved.map((item) => item.change),
        warnings: [...new Set(resolved.flatMap((item) => warningsFor(item, inputs)))],
      },
    };
  } catch (error) {
    if (error instanceof CoachRepositoryError) {
      await db.delete(planDrafts).where(eq(planDrafts.id, draftId));
      return fail(error.reason === "conflict" ? "stale_revision" : "not_found");
    }
    throw error;
  }
}

/**
 * Whether a recorded edit draft holds one of the coach's direct edits, which only
 * a client that can show them is told about.
 */
export async function draftCarriesCoachEdits(
  userId: string,
  draftId: string,
): Promise<boolean> {
  const [draft] = await db
    .select({ payload: planDrafts.payload })
    .from(planDrafts)
    .where(and(eq(planDrafts.id, draftId), eq(planDrafts.userId, userId)));
  const envelope = draft ? editProposalSchema.safeParse(draft.payload) : null;
  return envelope?.success === true && envelope.data.items.some(isCoachEditItem);
}

function warningsFor(item: Resolved, inputs: EditInputs): string[] {
  const warnings: string[] = [];
  if (item.change.mode === "add_exercise" && item.change.after.targetLoad === null) {
    const key = addKey(item.dayOffset, item.change.after.exerciseId);
    if ((inputs.addedSessions.get(key) ?? []).length === 0)
      warnings.push(
        `${item.change.exerciseName}: no workouts of it are logged, so it starts without a target load; log the first working weight.`,
      );
  }
  if (
    item.change.mode === "coach_targets" &&
    item.op === "update" &&
    inputs.painFlagged.has(item.row.exerciseId)
  )
    warnings.push(
      `${item.row.exerciseName}: pain was flagged last time, so its sets, reps and weight can stay or go down here, not up.`,
    );
  if (item.change.mode === "substitute")
    warnings.push(
      `${item.change.exerciseName}: the new exercise starts without a target load; log the first working weight.`,
    );
  if (item.change.mode === "user_explicit" && item.op === "update") {
    if (inputs.painFlagged.has(item.row.exerciseId))
      warnings.push(
        `${item.row.exerciseName}: pain was flagged last time. This is your own target, not one the app worked out.`,
      );
    warnings.push(
      `${item.row.exerciseName}: ${describe(item.change.after, inputs.unit)} is a user-entered target the app has not checked against your log.`,
    );
  }
  return warnings;
}

// --- applying ---------------------------------------------------------------

/**
 * Applies a recorded edit under the cycle's row lock.
 *
 * Every item is recomputed from fresh inputs and must match the recorded
 * option exactly; a prescribed bundle is also refused when the same evidence
 * already produced an applied edit for the same exercise. The owner row is
 * locked too, so two devices approving different proposals from the same
 * evidence cannot both pass the check.
 */
export async function applyEditWithin(
  tx: TransactionRunner,
  userId: string,
  recorded: RecordedPlanChange,
  _approval: PlanChangeApproval,
  now: Date,
): Promise<{ ok: true; result: PlanEditResult } | { ok: false; reason: EditFailure }> {
  await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");

  const loaded = await loadPlanControlContext(tx, {
    userId,
    cycleId: recorded.cycleId,
    kind: "edit",
    expectedRevision: recorded.baseRevision,
    now,
    lock: true,
  });
  if (!loaded.ok) {
    if (loaded.reason === "stale_revision") await markStale(tx, recorded, now);
    return { ok: false, reason: loaded.reason };
  }
  const context = loaded.context;
  if (context.contextHash !== recorded.contextHash) {
    await markStale(tx, recorded, now);
    return { ok: false, reason: "context_changed" };
  }

  if (recorded.draftId === null) return { ok: false, reason: "invalid_edit" };
  const [draft] = await tx
    .select({ payload: planDrafts.payload, status: planDrafts.status })
    .from(planDrafts)
    .where(and(eq(planDrafts.id, recorded.draftId), eq(planDrafts.userId, userId)))
    .for("update");
  const envelope = draft ? editProposalSchema.safeParse(draft.payload) : null;
  if (
    !draft ||
    draft.status !== "draft" ||
    !envelope?.success ||
    envelope.data.cycleId !== recorded.cycleId ||
    envelope.data.baseRevision !== recorded.baseRevision ||
    envelope.data.policyVersion !== EDIT_PERMISSION_POLICY_VERSION
  ) {
    await markStale(tx, recorded, now);
    return { ok: false, reason: "invalid_edit" };
  }

  const inputs = await loadEditInputs(tx, userId, context, now, envelope.data.items);
  if (inputs.unit !== envelope.data.unit) {
    await markStale(tx, recorded, now);
    return { ok: false, reason: "context_changed" };
  }
  const items = resolveItems(inputs, userId, envelope.data.items);
  if (!items.ok) {
    await markStale(tx, recorded, now);
    // An id that no longer resolves means the plan or the log moved under the
    // review; the specific reasons keep their own message.
    return {
      ok: false,
      reason: items.reason === "invalid_edit" ? "context_changed" : items.reason,
    };
  }

  const consumed = items.resolved.flatMap((item) =>
    item.consumes ? [item.consumes] : [],
  );

  await captureCycleRevision(tx, userId, recorded.cycleId);
  for (const item of items.resolved) {
    if (item.op === "update")
      await tx
        .update(plannedExercises)
        .set({
          exerciseId: item.write.exerciseId,
          sets: item.write.sets,
          repMin: item.write.repMin,
          repMax: item.write.repMax,
          targetLoadKg: item.write.targetLoadKg,
          targetLoadSource: item.write.targetLoadSource,
          targetDurationSeconds: item.write.targetDurationSeconds,
          restSeconds: item.write.restSeconds,
          ...(item.change.mode === "substitute" ? { targetAssistedLoadKg: null } : {}),
          ...(item.write.progressionStrategy === undefined
            ? {}
            : {
                progressionStrategy: item.write.progressionStrategy,
                trainingMaxKg: null,
              }),
        })
        // The day is named as well as the row. The row id came from the locked
        // owned cycle, so this cannot narrow the write today; it means the
        // statement is still safe read on its own tomorrow.
        .where(
          and(
            eq(plannedExercises.id, item.row.id),
            eq(plannedExercises.workoutDayId, item.row.workoutDayId),
          ),
        );
    else if (item.op === "delete")
      await tx
        .delete(plannedExercises)
        .where(
          and(
            eq(plannedExercises.id, item.row.id),
            eq(plannedExercises.workoutDayId, item.row.workoutDayId),
          ),
        );
    else
      await tx.insert(plannedExercises).values({
        id: item.insert.id,
        workoutDayId: item.insert.dayId,
        exerciseId: item.insert.exerciseId,
        position: item.insert.position,
        sets: item.insert.sets,
        repMin: item.insert.repMin,
        repMax: item.insert.repMax,
        targetLoadKg: item.insert.targetLoadKg,
        targetLoadSource: item.insert.targetLoadSource,
        targetRir: item.insert.targetRir,
        targetDurationSeconds: item.insert.targetDurationSeconds,
        restSeconds: item.insert.restSeconds,
        progressionStrategy: item.insert.progressionStrategy,
        sourceType: "established",
      });
  }
  await renumberTouchedDays(tx, inputs, items.order, items.minutes);
  await advanceCycleRevision(tx, userId, recorded.cycleId);
  await markDecided(tx, userId, recorded.draftId, "approved");

  const result: PlanEditResult = {
    kind: "edit",
    cycleId: recorded.cycleId,
    appliedAt: now.toISOString(),
    revision: context.cycle.revision + 1,
    changes: items.resolved.map((item) => item.change),
    consumed,
  };
  await markApplied(tx, recorded.id, result, now);
  return { ok: true, result };
}

/**
 * Gives every row of a day a coach edit touched the position it now holds, so
 * positions run 0, 1, 2 whatever was added or removed around them, and the
 * day's estimate matches what it now holds. Run after the inserts and deletes.
 */
async function renumberTouchedDays(
  tx: TransactionRunner,
  inputs: EditInputs,
  order: ReadonlyMap<number, string[]>,
  minutes: ReadonlyMap<number, number>,
): Promise<void> {
  for (const [dayOffset, ids] of order) {
    const day = inputs.context.days.find((entry) => entry.dayOffset === dayOffset);
    if (!day) continue;
    for (const [position, id] of ids.entries())
      await tx
        .update(plannedExercises)
        .set({ position })
        .where(
          and(eq(plannedExercises.id, id), eq(plannedExercises.workoutDayId, day.id)),
        );
    const estimate = minutes.get(dayOffset);
    if (estimate !== undefined)
      await tx
        .update(workoutDays)
        .set({ estimatedMinutes: Math.min(estimate, 600) })
        .where(eq(workoutDays.id, day.id));
  }
}

function fail(reason: EditFailure, message?: string): EditDraftOutcome {
  return { ok: false, reason, message: message ?? EDIT_MESSAGES[reason] };
}
