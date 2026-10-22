import { z } from "zod";
import { plannedSetsSchema } from "./planned-set-prescription";
import { MAX_PREPARATION_TOKEN_LENGTH } from "@/lib/workouts/workout-preparation";
import {
  TIME_BUDGET_MAX_MINUTES,
  TIME_BUDGET_MIN_MINUTES,
} from "./time-budget-variant";

const nullableNumber = z.number().min(0).max(86400).nullable();
const numericText = z.string().max(64).nullable();
export const frozenSlotSchema = z.strictObject({
  id: z.uuid(),
  exerciseId: z.uuid(),
  exerciseLogId: z.uuid().nullable(),
  sourceType: z
    .enum(["established", "progression", "inspiration", "refresh"])
    .nullable()
    .optional(),
  laterality: z.string().max(64).nullable().optional(),
  name: z.string().max(200),
  modality: z.string().max(64).nullable(),
  position: z.int().min(0).max(200),
  groupId: z.uuid().nullable(),
  groupPosition: z.int().min(0).max(200).nullable(),
  sets: z.int().min(0).max(2147483647).nullable(),
  plannedSets: plannedSetsSchema.nullable(),
  repMin: nullableNumber,
  repMax: nullableNumber,
  targetLoadKg: numericText,
  targetRir: nullableNumber,
  targetRpe: numericText,
  targetDurationSeconds: nullableNumber,
  targetDistanceM: numericText,
  targetAssistedLoadKg: numericText,
  restSeconds: z.int().min(0).max(3600).nullable(),
  progressionStrategy: z.string().max(64),
  note: z.string().max(2000).nullable(),
  workingSets: z
    .array(
      z.strictObject({
        setNumber: z.int().min(1).max(100),
        sides: z
          .array(z.enum(["both", "left", "right"]))
          .min(1)
          .max(2),
      }),
    )
    .max(40),
});

/**
 * Why a session logs less than its plan prescribes.
 *
 * Carried on the session rather than inferred later, because "the user asked
 * for a 25-minute version" and "the user quit halfway" have to stay
 * distinguishable for as long as the session exists — the first is intent and
 * the second is a miss, and a review that confuses them punishes somebody for
 * training on a busy Tuesday.
 *
 * The proof is the server's own signed statement of the plan the choice was
 * made against; the version fields name the implementation that made it, so a
 * start queued before a deploy is judged by the rules it was made under.
 */
export const timeBudgetIntentSchema = z.strictObject({
  budgetMinutes: z.int().min(TIME_BUDGET_MIN_MINUTES).max(TIME_BUDGET_MAX_MINUTES),
  selectorVersion: z.literal(1),
  protectionPolicyVersion: z.union([z.literal(1), z.literal(2)]),
  durationEstimatorVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  proof: z.string().min(1).max(MAX_PREPARATION_TOKEN_LENGTH),
  baseEstimatedMinutes: z.int().min(0),
  acceptedEstimatedMinutes: z.int().min(0),
  retainedUnitIds: z.array(z.uuid()).max(40),
  deferredUnitIds: z.array(z.uuid()).min(1).max(40),
});

export type TimeBudgetIntent = z.infer<typeof timeBudgetIntentSchema>;

const frozenPlanShape = {
  cycleId: z.uuid(),
  workoutDayId: z.uuid(),
  planRevision: z.int().min(0).nullable(),
  plannedFor: z.iso.date(),
  name: z.string().max(200).nullable(),
  groups: z
    .array(
      z.strictObject({
        id: z.uuid(),
        kind: z.enum(["normal", "superset", "circuit"]),
        label: z.string().max(8).nullable(),
        rounds: z.int().min(1).max(40).nullable(),
        restSecondsAfter: z.int().min(0).max(3600).nullable(),
        position: z.int().min(0).max(200),
      }),
    )
    .max(40),
  baseSlots: z.array(frozenSlotSchema).max(40),
  acceptedSlotIds: z.array(z.uuid()).max(40),
} as const;

const sessionStartContextV1 = z.strictObject({
  version: z.literal(1),
  ...frozenPlanShape,
});

/**
 * An ordinary start stays version 1 forever.
 *
 * Version 2 says one extra thing — that the user accepted a shorter version of
 * this exact plan — and says it by ADDING a key rather than by changing the
 * meaning of any existing one. Every v1 field means in v2 what it meant before:
 * `baseSlots` is still the whole original day, `acceptedSlotIds` is still what
 * the session actually logs.
 */
const sessionStartContextV2 = z.strictObject({
  version: z.literal(2),
  ...frozenPlanShape,
  timeBudget: timeBudgetIntentSchema,
});

export type SessionStartContextV1 = z.infer<typeof sessionStartContextV1>;
export type SessionStartContextV2 = z.infer<typeof sessionStartContextV2>;

/**
 * Discriminated rather than a plain union, so a context from a future build
 * fails naming the version it claimed instead of reporting every field of both
 * shapes as wrong.
 */
export const sessionStartContextSchema = z
  .discriminatedUnion("version", [sessionStartContextV1, sessionStartContextV2])
  .superRefine((context, ctx) => {
    const groupIds = context.groups.map((group) => group.id);
    if (new Set(groupIds).size !== groupIds.length)
      ctx.addIssue({ code: "custom", message: "Duplicate group identities." });
    for (const slot of context.baseSlots) {
      if (slot.groupId !== null && !groupIds.includes(slot.groupId))
        ctx.addIssue({
          code: "custom",
          message: "A frozen slot references an unknown group.",
        });
      const numbers = slot.workingSets.map((set) => set.setNumber);
      if (
        new Set(numbers).size !== numbers.length ||
        slot.workingSets.some(
          (set) =>
            new Set(set.sides).size !== set.sides.length ||
            (set.sides.includes("both") && set.sides.length !== 1),
        )
      )
        ctx.addIssue({
          code: "custom",
          message: "Duplicate or incompatible logical working-set sides.",
        });
    }
    const ids = context.baseSlots.map((slot) => slot.id);
    if (
      new Set(ids).size !== ids.length ||
      new Set(context.acceptedSlotIds).size !== context.acceptedSlotIds.length
    )
      ctx.addIssue({ code: "custom", message: "Duplicate slot identities." });
    if (context.acceptedSlotIds.some((id) => !ids.includes(id)))
      ctx.addIssue({
        code: "custom",
        message: "Accepted work must belong to the original slots.",
      });
    if (context.version === 2) refineTimeBudget(context, ctx);
  });

/**
 * The partition has to be exact, disjoint and complete before anything reads it.
 *
 * Every later consumer — the logger's blocks, the completion denominator, the
 * skip counter — answers "was this deferred?" by set membership, and a slot
 * that is in neither list or in both makes all three disagree. Checking it here
 * means the question cannot be asked of a context that never answered it.
 */
function refineTimeBudget(context: SessionStartContextV2, ctx: z.RefinementCtx): void {
  const { retainedUnitIds, deferredUnitIds } = context.timeBudget;
  const retained = new Set(retainedUnitIds);
  const deferred = new Set(deferredUnitIds);
  if (
    retained.size !== retainedUnitIds.length ||
    deferred.size !== deferredUnitIds.length ||
    retainedUnitIds.some((id) => deferred.has(id))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["timeBudget"],
      message: "Retained and deferred work must be distinct.",
    });
    return;
  }

  const groupKind = new Map(context.groups.map((group) => [group.id, group.kind]));
  const unitOf = (slot: SessionStartContextV2["baseSlots"][number]): string =>
    slot.groupId !== null && groupKind.get(slot.groupId) !== "normal"
      ? slot.groupId
      : slot.id;

  const units = new Set(context.baseSlots.map(unitOf));
  if (
    units.size !== retained.size + deferred.size ||
    [...units].some((id) => retained.has(id) === deferred.has(id))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["timeBudget"],
      message:
        "Every original block must be either retained or deferred, exactly once.",
    });
    return;
  }

  const accepted = new Set(context.acceptedSlotIds);
  for (const slot of context.baseSlots) {
    const isRetained = retained.has(unitOf(slot));
    if (isRetained !== accepted.has(slot.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["acceptedSlotIds"],
        message: "Accepted work must be exactly the members of the retained blocks.",
      });
      return;
    }
    // Deferred work is intent, never a fabricated performance: it names no log,
    // so nothing downstream can look for a row that was deliberately not made.
    if (isRetained ? slot.exerciseLogId === null : slot.exerciseLogId !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["baseSlots"],
        message: "Only retained work carries a logged exercise.",
      });
      return;
    }
  }
}

export type SessionStartContext = z.infer<typeof sessionStartContextSchema>;

export function readSessionStartContext(input: unknown): SessionStartContext | null {
  const parsed = sessionStartContextSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** The accepted time budget, or null for an ordinary full-plan start. */
export function timeBudgetOf(
  context: SessionStartContext | null | undefined,
): TimeBudgetIntent | null {
  return context && context.version === 2 ? context.timeBudget : null;
}

/** The original slots this session deliberately did not log, in plan order. */
export function deferredSlotIdsOf(
  context: SessionStartContext | null | undefined,
): string[] {
  if (!context) return [];
  const accepted = new Set(context.acceptedSlotIds);
  return context.baseSlots
    .filter((slot) => !accepted.has(slot.id))
    .map((slot) => slot.id);
}
