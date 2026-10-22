import { z } from "zod";
import { TEMPLATE_BUCKETS } from "@/domain/planning/pattern-slugs";

/**
 * The authoritative facts a shorter version of a workout may be chosen from
 * (docs/OFFLINE_SYNC.md §2).
 *
 * The server signs these alongside the snapshot and the device carries them
 * back on the start operation, because the choice is made offline: a phone in
 * airplane mode cannot ask which movement pattern an exercise belongs to, and a
 * claim the device made up about its own plan is not evidence the server can
 * act on. So the proof certifies IDENTITY (whose plan, which cycle, day,
 * revision and date), STRUCTURE (which slots exist, where, in which group) and
 * the PROTECTION facts (each slot's movement-pattern bucket) — and nothing
 * else.
 *
 * The estimator's inputs — sets, reps, duration, rest, prescribed set lists,
 * laterality — are deliberately absent. Those already reach the server on the
 * frozen start context and are checked there against the planned rows (or the
 * immutable revision), so signing them a second time would add bytes and a
 * second source of truth without adding a check.
 *
 * Browser-safe: zod only, no `server-only`, no Node crypto. The device decodes
 * the body to preview a shorter version; only the server can sign or verify
 * one (`src/server/workouts/preparation-token.ts`).
 */

export const WORKOUT_PREPARATION_VERSION = 1 as const;

/**
 * The encoded token's ceiling, counted in characters because that is what the
 * wire and the context schema bound.
 *
 * Generous against the real maximum: forty slots and forty groups of bounded
 * UUIDs and enum labels serialize to roughly 11 KB, so base64 expansion still
 * leaves better than half the budget unused. The bound exists so a malformed or
 * hostile token is rejected before any HMAC work, not to be approached.
 */
export const MAX_PREPARATION_TOKEN_LENGTH = 32 * 1024;

/** Supersets and circuits; a `normal` group only carries rest after its row. */
export const preparationGroupSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(["normal", "superset", "circuit"]),
  restSecondsAfter: z.int().min(0).max(3600).nullable(),
  position: z.int().min(0).max(200),
});

/**
 * One planned slot as the proof describes it.
 *
 * `patternBucket` is the server's own reading of the exercise's rank-1 movement
 * pattern at the moment the snapshot was built. Null means the exercise has no
 * ranked pattern, which the selector treats as a reason to PROTECT the unit
 * rather than as permission to drop it.
 *
 * `cardio` is whether the exercise's modality is cardio, stated from protection
 * policy 2 onward. A proof issued under policy 1 omits it, and its bytes stay
 * exactly as they were signed.
 */
export const preparationSlotSchema = z.strictObject({
  id: z.uuid(),
  exerciseId: z.uuid(),
  position: z.int().min(0).max(200),
  groupId: z.uuid().nullable(),
  patternBucket: z.enum(TEMPLATE_BUCKETS).nullable(),
  cardio: z.boolean().optional(),
});

/**
 * No mint time, and that absence is load-bearing.
 *
 * The React Query client refetches the snapshot whenever the window regains
 * focus, so a timestamp inside the body would change the signed token every
 * time the user glanced at a notification — and the duration chooser compares
 * the token it previewed against the token it is accepting. Without a mint time
 * the token is a pure function of plan state: the same revision of the same day
 * signs to the same bytes, however many times it is fetched.
 *
 * There is no expiry either, and for the same reason the recovery token has
 * one: a workout begun offline may sync days later, and refusing it then would
 * park real training as permanently unverifiable.
 */
export const workoutPreparationFactsSchema = z.strictObject({
  version: z.literal(WORKOUT_PREPARATION_VERSION),
  userId: z.uuid(),
  cycleId: z.uuid(),
  workoutDayId: z.uuid(),
  planRevision: z.int().min(0),
  plannedFor: z.iso.date(),
  selectorVersion: z.literal(1),
  protectionPolicyVersion: z.union([z.literal(1), z.literal(2)]),
  durationEstimatorVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  groups: z.array(preparationGroupSchema).max(40),
  slots: z.array(preparationSlotSchema).max(40),
});

export type WorkoutPreparationFacts = z.infer<typeof workoutPreparationFactsSchema>;
export type PreparationSlot = z.infer<typeof preparationSlotSchema>;
export type PreparationGroup = z.infer<typeof preparationGroupSchema>;

/**
 * The exact bytes a proof is signed over.
 *
 * Written field by field, with both collections sorted, rather than handed to
 * `JSON.stringify` as it arrived: the signer is the only side that serializes,
 * and two snapshot reads that return the same rows in a different order must
 * produce the same token or the chooser's stale guard fires on a plan nobody
 * changed.
 */
export function serializePreparationFacts(facts: WorkoutPreparationFacts): string {
  const byPositionThenId = <T extends { id: string; position: number }>(
    rows: readonly T[],
  ): T[] =>
    [...rows].sort((a, b) =>
      a.position === b.position
        ? a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0
        : a.position - b.position,
    );

  return JSON.stringify({
    version: facts.version,
    userId: facts.userId,
    cycleId: facts.cycleId,
    workoutDayId: facts.workoutDayId,
    planRevision: facts.planRevision,
    plannedFor: facts.plannedFor,
    selectorVersion: facts.selectorVersion,
    protectionPolicyVersion: facts.protectionPolicyVersion,
    durationEstimatorVersion: facts.durationEstimatorVersion,
    groups: byPositionThenId(facts.groups).map((group) => ({
      id: group.id,
      kind: group.kind,
      restSecondsAfter: group.restSecondsAfter,
      position: group.position,
    })),
    slots: byPositionThenId(facts.slots).map((slot) => ({
      id: slot.id,
      exerciseId: slot.exerciseId,
      position: slot.position,
      groupId: slot.groupId,
      patternBucket: slot.patternBucket,
      ...(slot.cardio === undefined ? {} : { cardio: slot.cardio }),
    })),
  });
}

/**
 * Reads the token BODY without verifying anything.
 *
 * For the offline preview only: the device has no key, so it cannot tell a
 * signed proof from an invented one, and nothing it decides from these facts is
 * accepted by the server without the server verifying the signature itself. A
 * tampered body therefore buys a wrong preview and a rejected start, not a
 * shorter workout.
 */
export function readPreparationFacts(token: string): WorkoutPreparationFacts | null {
  if (typeof token !== "string" || token.length > MAX_PREPARATION_TOKEN_LENGTH)
    return null;
  const [body, signature, ...rest] = token.split(".");
  if (!body || !signature || rest.length > 0) return null;
  const json = decodeBase64Url(body);
  if (json === null) return null;
  try {
    const parsed = workoutPreparationFactsSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function groupKey(group: {
  id: string;
  kind: string;
  restSecondsAfter: number | null;
  position: number;
}): string {
  return `${group.id}|${group.kind}|${group.restSecondsAfter === null ? "" : String(group.restSecondsAfter)}|${String(group.position)}`;
}

/**
 * Whether the proof describes exactly the plan the device is holding.
 *
 * Both collections are compared as SETS, on the same fields the server checks
 * the frozen context on: the proof carries its own ordering and the cached plan
 * carries the server's, and a difference in array order is not a difference in
 * plan. Identity is compared field by field, except that a
 * snapshot cached before revisions were carried states no revision at all —
 * there is nothing to disagree with, so it is not made to disagree.
 */
export function preparationMatchesPlan(
  facts: WorkoutPreparationFacts,
  plan: {
    cycleId: string;
    workoutDayId: string;
    planRevision?: number | undefined;
    date: string;
    groups: readonly {
      id: string;
      kind: "normal" | "superset" | "circuit";
      restSecondsAfter: number | null;
      position: number;
    }[];
    plannedExercises: readonly {
      id: string;
      exerciseId: string;
      position: number;
      groupId: string | null;
    }[];
  },
): boolean {
  if (
    facts.cycleId !== plan.cycleId ||
    facts.workoutDayId !== plan.workoutDayId ||
    facts.plannedFor !== plan.date ||
    (plan.planRevision !== undefined && facts.planRevision !== plan.planRevision)
  )
    return false;

  // The same four fields the server checks the frozen context's groups on. An
  // id-only comparison would let a superset re-made as a normal group, or a
  // rest interval edited underneath the cache, pass the preview and then be
  // refused at sync — after the workout had been performed.
  const groupKeys = new Set(plan.groups.map(groupKey));
  if (
    facts.groups.length !== groupKeys.size ||
    facts.groups.some((group) => !groupKeys.has(groupKey(group)))
  )
    return false;

  const slotKeys = new Set(
    plan.plannedExercises.map(
      (row) =>
        `${row.id}|${row.exerciseId}|${String(row.position)}|${row.groupId ?? ""}`,
    ),
  );
  return (
    facts.slots.length === slotKeys.size &&
    facts.slots.every((slot) =>
      slotKeys.has(
        `${slot.id}|${slot.exerciseId}|${String(slot.position)}|${slot.groupId ?? ""}`,
      ),
    )
  );
}

/**
 * base64url → UTF-8, using only what both a browser and Node provide.
 *
 * `Buffer` would pull a Node polyfill into the client bundle for a module whose
 * whole point is being browser-safe.
 */
function decodeBase64Url(value: string): string | null {
  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(
      base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "="),
    );
    return new TextDecoder().decode(
      Uint8Array.from(binary, (character) => character.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}
