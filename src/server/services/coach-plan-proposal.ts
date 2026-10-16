import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { restrictedPatternSlugsOf } from "@/domain/planning/candidate-pool";
import type { PlannerProfile } from "@/domain/planning/contract";
import {
  describe,
  EDIT_PERMISSION_POLICY_VERSION,
  editPermissionsFor,
  type EditPermission,
  type TargetBundle,
  type TargetOption,
} from "@/domain/planning/edit-permissions";
import type { HistorySession } from "@/domain/progression/from-cyclefit";
import { historySinceOf, type RowHistory } from "@/domain/progression/starting-load";
import type { Unit } from "@/domain/progression/policies";
import {
  editProposalSchema,
  type EditProposal,
  type EditProposalItem,
} from "@/lib/cycles/edit-proposal";
import type { PlanChangeApproval } from "@/lib/cycles/plan-controls";
import { entryUnitFor, fromKilograms, toKilograms } from "@/lib/workouts/load-units";
import type { CoachActionOffer, CoachEditLimit } from "@/server/ai/gateway/types";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  exerciseMovementPatterns,
  exercises,
  movementPatterns,
  planChangeRequests,
  planDrafts,
  plannedExercises,
  users,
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
import { findRowHistory } from "@/server/repositories/sessions";
import {
  markApplied,
  markStale,
  type RecordedPlanChange,
} from "@/server/services/plan-change-approval";
import {
  loadPlanControlContext,
  trainedDayIds,
  type PlanControlContext,
} from "@/server/services/plan-control-context";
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
  optionsById: Map<string, TargetOption>;
  substitutesByPlanned: Map<string, { exerciseId: string; name: string }[]>;
  /** Why a planned exercise has no prescribed option, by planned exercise id. */
  /** Why a planned row has no numeric option, keyed by planned exercise id. */
  explanations: Map<string, CoachEditLimit>;
};

export type PlanEditChange = {
  plannedExerciseId: string;
  dayOffset: number;
  exerciseName: string;
  mode: EditProposalItem["mode"];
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
  evidence_consumed:
    "That progression was already applied from the same workouts. Log another session before raising it again.",
  context_changed: "The plan changed since you reviewed this edit. Review it again.",
};

type PlannedRow = {
  id: string;
  workoutDayId: string;
  exerciseId: string;
  exerciseName: string;
  /** The row's own exercise's, which a pool reshaped since may no longer hold. */
  exerciseModality: string;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetLoadKg: string | null;
  targetDurationSeconds: number | null;
  restSeconds: number | null;
  progressionStrategy: string;
  plannedSets: unknown;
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
  /** `exerciseId:evidenceFingerprint` keys already used by an applied edit. */
  consumed: Set<string>;
};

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
  "The app's next target was already applied from these workouts. Log another session before raising it again.";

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
          exerciseId: plannedExercises.exerciseId,
          exerciseName: exercises.name,
          exerciseModality: exercises.modality,
          sets: plannedExercises.sets,
          repMin: plannedExercises.repMin,
          repMax: plannedExercises.repMax,
          targetLoadKg: plannedExercises.targetLoadKg,
          targetDurationSeconds: plannedExercises.targetDurationSeconds,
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

  const [configs, facts, rowHistory, pool, patterns, consumed] = await Promise.all([
    findPlannedExerciseProgressionConfigs(
      planned.map((row) => row.id),
      tx,
    ),
    findExerciseProgressionFacts(exerciseIds, tx),
    loadRowSessions(tx, userId, context, planned, now),
    findPlanningCandidates(userId, experience, tx),
    exerciseIds.length
      ? tx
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
      : Promise.resolve([]),
    loadConsumedKeys(tx, userId),
  ]);

  return {
    context,
    unit,
    profileHash: hashPayload(context.profile ?? null),
    planned,
    configs,
    facts,
    sessions: rowHistory,
    pool,
    patternByExercise: new Map(patterns.map((row) => [row.exerciseId, row.slug])),
    restrictedPatterns: restrictedPatternSlugsOf({ restrictions: pool.restrictions }),
    restrictedExercises: new Set(pool.restrictedExerciseIds),
    consumed,
  };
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
  planned: readonly PlannedRow[],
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
 * Substitutes from the pool sharing the exercise's pattern; the pool already
 * honours equipment and restrictions. Cardio and lifts share the locomotion
 * pattern, so each is only offered for its own kind.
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

  for (const row of inputs.planned) {
    const computed = permissionFor(inputs, userId, row);
    if (!computed) continue;
    const { permission, dayOffset } = computed;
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
  return { offers, optionsById, substitutesByPlanned, explanations };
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

type Resolved = {
  row: PlannedRow;
  dayOffset: number;
  change: PlanEditChange;
  /** Set for a prescribed option; the key the apply consumes. */
  consumes: { exerciseId: string; evidenceFingerprint: string } | null;
  /** Kilograms to write; `null` clears the load (a substitution). */
  write: {
    exerciseId: string;
    sets: number | null;
    repMin: number | null;
    repMax: number | null;
    targetLoadKg: string | null;
    /**
     * Whose number the load is from now on. The user's own typed target is
     * `user`; every other write is the engine's number or no load, which nobody
     * needs to vouch for, so the previous owner's claim is cleared.
     */
    targetLoadSource: "user" | null;
    targetDurationSeconds: number | null;
    restSeconds: number | null;
  };
};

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

/**
 * Checks each item against options computed from the same inputs the caller
 * holds. The option id carries the whole bundle, so a match means the bundle,
 * the evidence and the binding all still hold.
 */
function resolveItems(
  inputs: EditInputs,
  userId: string,
  items: EditProposalItem[],
): { ok: true; resolved: Resolved[] } | { ok: false; reason: EditFailure } {
  const offers = offersFrom(inputs, userId, false);
  const resolved: Resolved[] = [];

  for (const item of items) {
    const row = inputs.planned.find(
      (candidate) => candidate.id === item.plannedExerciseId,
    );
    if (!row) return { ok: false, reason: "invalid_edit" };
    const computed = permissionFor(inputs, userId, row);
    if (!computed) return { ok: false, reason: "invalid_edit" };
    if (!computed.permission.ok) return { ok: false, reason: "not_editable" };
    const before = bundleOf(row, inputs.unit);

    if (item.mode === "permission") {
      const option = offers.optionsById.get(item.optionId);
      if (!option || option.plannedExerciseId !== row.id)
        return { ok: false, reason: "invalid_edit" };
      // The same completed workouts raise the same exercise once.
      if (option.mode === "prescribed" && isConsumed(inputs, option))
        return { ok: false, reason: "evidence_consumed" };
      resolved.push({
        row,
        dayOffset: computed.dayOffset,
        change: {
          plannedExerciseId: row.id,
          dayOffset: computed.dayOffset,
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
      if (!replacement) return { ok: false, reason: "invalid_edit" };
      // A new exercise starts the way the template starts one: the slot's sets
      // and reps, no load. The first working weight is the user's to log.
      resolved.push({
        row,
        dayOffset: computed.dayOffset,
        change: {
          plannedExerciseId: row.id,
          dayOffset: computed.dayOffset,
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
        },
      });
      continue;
    }

    // user_explicit: bounds were checked by the schema; eligibility above.
    const targets = item.targets;
    resolved.push({
      row,
      dayOffset: computed.dayOffset,
      change: {
        plannedExerciseId: row.id,
        dayOffset: computed.dayOffset,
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

  return { ok: true, resolved };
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
    items: EditProposalItem[];
    /** The client's request id for a user-drafted edit; minted for a coach one. */
    requestId?: string;
  },
  now = new Date(),
): Promise<EditDraftOutcome> {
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
      const inputs = await loadEditInputs(tx, userId, loaded.context, now);
      const items = resolveItems(inputs, userId, input.items);
      if (!items.ok) return items;
      return { ok: true as const, inputs, resolved: items.resolved };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  if (!drafted.ok) return fail(drafted.reason);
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

function warningsFor(item: Resolved, inputs: EditInputs): string[] {
  const warnings: string[] = [];
  if (item.change.mode === "substitute")
    warnings.push(
      `${item.change.exerciseName}: the new exercise starts without a target load; log the first working weight.`,
    );
  if (item.change.mode === "user_explicit") {
    const sessions = inputs.sessions.get(item.row.id) ?? [];
    const last = sessions.at(-1);
    if (last?.painFlag)
      warnings.push(
        `${item.row.exerciseName}: pain was flagged last time. This is your own target, not a prescription.`,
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

  const inputs = await loadEditInputs(tx, userId, context, now);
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
  }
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

function fail(reason: EditFailure): EditDraftOutcome {
  return { ok: false, reason, message: EDIT_MESSAGES[reason] };
}
