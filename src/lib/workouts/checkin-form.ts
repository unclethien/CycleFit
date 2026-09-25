import {
  editCheckinDraft,
  emptyCheckinDraft,
  type CheckinDraft,
  type CheckinField,
  type CheckinFieldValues,
  type CheckinProjection,
  type FieldAnswer,
} from "@/lib/checkins/projection";

import { fromKilograms, toKilograms, type EntryUnit } from "./load-units";
import type { OperationOf } from "./operations";

/**
 * The daily check-in editor's rules: what a person may type, and which of it
 * becomes a `checkin` operation.
 *
 * Separate from `checkinPayload` in `operations.ts`, which is the wire shape the
 * server re-validates. The editor holds a draft of answers it may or may not
 * have been able to load (`src/lib/checkins/projection.ts`) plus a weight typed
 * in the unit beside the box; `toCheckinPatch` is the one place that becomes a
 * patch, and it sends only what the person actually changed.
 *
 * Browser-bundled, so no `server-only` and no Drizzle import.
 */

export const MAX_CHECKIN_NOTE_LENGTH = 500;

/** What `numeric(5,2)` can hold, in the kilograms the column stores. */
const MAX_BODYWEIGHT_KG = 999.99;

/**
 * Where a person's weight plausibly sits, per unit: the weigh-in sheet's
 * slider runs over it and onboarding refuses outside it.
 *
 * A different question from `isBodyweightInRange` below, which asks only
 * whether the column can hold the number. The pounds pair is the sheet's own
 * rounded display range rather than a converted copy of the kilograms one
 * (30 kg is 66.1 lb, 250 kg is 551.2 lb).
 */
export const BODYWEIGHT_RANGE = {
  kg: { min: 30, max: 250 },
  lb: { min: 66, max: 550 },
} as const;

/** Whether a typed weight is a weight a person has. */
export function isHumanBodyweight(value: number, unit: "kg" | "lb"): boolean {
  const { min, max } = BODYWEIGHT_RANGE[unit];
  return value >= min && value <= max;
}

/**
 * Whether a typed weight survives the trip into the column.
 *
 * Converted first, then bounded once. The column holds kilograms, so that is
 * the only ceiling there is — a per-unit table of limits would be two constants
 * that have to agree, and the pounds one would be the kilograms one rewritten.
 */
export function isBodyweightInRange(value: number, unit: "kg" | "lb"): boolean {
  const kg = toKilograms(value, unit);
  return kg > 0 && kg <= MAX_BODYWEIGHT_KG;
}

type CheckinPatch = OperationOf<"checkin">["payload"];

/**
 * What is in the bodyweight box once the person has touched it, in the unit
 * shown beside it. `value: null` is a box they emptied.
 */
export type TypedBodyweight = { value: number | null; unit: EntryUnit };

/** The questions a check-in answers, as opposed to the weight it may carry. */
const RECOVERY_FIELDS = ["energy", "soreness", "sleepQuality", "notes"] as const;

type RecoveryField = (typeof RECOVERY_FIELDS)[number];

/**
 * A typed note as the answer the server would store: `noteText` trims on the
 * way in, so surrounding spaces are not a change, and a note of nothing but
 * spaces is a blank.
 */
function settled<T>(answer: FieldAnswer<T>): FieldAnswer<T> {
  if (answer.kind !== "value" || typeof answer.value !== "string") return answer;
  const trimmed = answer.value.trim();
  return trimmed === "" ? { kind: "empty" } : { kind: "value", value: trimmed as T };
}

/**
 * The projection's answer for this draft's owner and day, or null when it
 * describes someone or something else and so says nothing here.
 */
function projectionFor(
  draft: CheckinDraft,
  projection: CheckinProjection | null,
): CheckinProjection | null {
  return projection !== null &&
    projection.ownerId === draft.ownerId &&
    projection.date === draft.date
    ? projection
    : null;
}

/**
 * The editor's draft, and which of its fields the person began editing over an
 * answer this device did not know.
 *
 * That second part is what the draft cannot say by itself. Once a field is
 * touched the merge leaves it alone, so an answer that lands afterwards is
 * never on screen; the projection then knows it, but the person does not.
 * Whether a later blank is a clear has to be decided by what they could see
 * when they started, which only the first edit records. Kept beside the draft
 * rather than in it, so the draft stays the projection's own shape.
 */
export type CheckinEdits = {
  draft: CheckinDraft;
  /** Edited fields whose first edit was made while their answer was unknown. */
  blind: ReadonlySet<CheckinField>;
};

/** A fresh editor for one owner's day: nothing touched, nothing hidden. */
export function emptyCheckinEdits(ownerId: string, date: string): CheckinEdits {
  return { draft: emptyCheckinDraft(ownerId, date), blind: new Set() };
}

/**
 * One edit from the editor, applied to the draft.
 *
 * A blank over an answer the person has not seen is not an edit at all. They
 * tapped a scale on and off, or typed into a box and emptied it, where the
 * device showed nothing — either because nothing was known, or because what
 * became known arrived behind their own edit and so never replaced it on
 * screen. Recorded as an edited blank, it would stop the merge from filling
 * that field, and the save would then find a blank over a known answer and
 * send it as a clear of something nobody here saw. So the field snaps back to
 * untouched and to whatever the projection now says: a late answer shows, and
 * the person can clear it knowing what they are clearing; an answer still
 * unknown stays "Unchanged".
 *
 * "Blank" is judged as it would be stored: a note of nothing but spaces is
 * trimmed to nothing on the way in, so it is a blank too.
 *
 * A field that was known at its first edit keeps the ordinary rule: a blank
 * over it is a deliberate clear. So does a value over an unknown answer, which
 * replaces it — that is the partial edit the editor exists for.
 */
export function editCheckinAnswer<F extends CheckinField>(
  edits: CheckinEdits,
  field: F,
  answer: FieldAnswer<CheckinFieldValues[F]>,
  projection: CheckinProjection | null,
): CheckinEdits {
  const { draft } = edits;
  const known = projectionFor(draft, projection);
  const now = known?.fields[field].projected ?? { kind: "unknown" };
  const startedBlind = draft.edited.has(field)
    ? edits.blind.has(field)
    : now.kind === "unknown";
  const blind = new Set(edits.blind);

  if (settled(answer).kind === "empty" && startedBlind) {
    const edited = new Set(draft.edited);
    edited.delete(field);
    blind.delete(field);
    return {
      draft: { ...draft, fields: { ...draft.fields, [field]: now }, edited },
      blind,
    };
  }

  if (startedBlind) blind.add(field);
  else blind.delete(field);
  return { draft: editCheckinDraft(draft, field, answer), blind };
}

/**
 * The patch for what the person changed, or null when they changed nothing.
 *
 * Per recovery field, only a field in `draft.edited` is ever considered, and
 * then:
 *
 * - a value different from what the device believes the field holds is sent;
 * - the same value is not — it would write nothing, and echoing it is how a
 *   stale copy overwrites a correction made meanwhile on another surface;
 * - a blank over a known answer is a deliberate clear, sent as null for that
 *   field alone;
 * - a blank over a blank, or over an answer that could not be loaded, is not
 *   sent. The second is the case this function exists for: the person never
 *   saw a note to clear, so an emptied box must not erase one.
 *
 * "Believes" is `projection.fields[f].projected`: the server's answer with this
 * device's queued check-ins laid over it. A projection for another owner or day
 * says nothing about this draft, and is treated as knowing nothing.
 *
 * Weight: untouched or emptied is omitted, because the operation has no way to
 * delete a reading — absent means "not weighed" and the stored one stands. A
 * typed weight is converted to kilograms once, here, and omitted when it is the
 * weight already recorded. "The weight already recorded" includes the number
 * the box showed for it in the current unit: pounds are snapped for display, so
 * 80.5 kg shows as 177.45 lb, and 177.45 lb converts back to 80.49 kg. Retyping
 * what the box said is not a new measurement.
 */
export function toCheckinPatch({
  draft,
  projection,
  bodyweight = null,
}: {
  draft: CheckinDraft;
  projection: CheckinProjection | null;
  bodyweight?: TypedBodyweight | null;
}): CheckinPatch | null {
  const known = projectionFor(draft, projection);

  const patch: CheckinPatch = { date: draft.date };
  let changed = false;

  for (const field of RECOVERY_FIELDS) {
    if (!draft.edited.has(field)) continue;
    const next = settled<unknown>(draft.fields[field]);
    const before = settled<unknown>(
      known?.fields[field].projected ?? { kind: "unknown" },
    );

    if (next.kind === "unknown") continue;
    if (next.kind === "empty") {
      if (before.kind !== "value") continue;
      setRecovery(patch, field, null);
      changed = true;
      continue;
    }
    if (before.kind === "value" && Object.is(before.value, next.value)) continue;
    setRecovery(patch, field, next.value);
    changed = true;
  }

  if (bodyweight !== null && bodyweight.value !== null) {
    const kg = toKilograms(bodyweight.value, bodyweight.unit);
    const before = known?.fields.bodyweightKg.projected;
    const unchanged =
      before?.kind === "value" &&
      (before.value === kg ||
        fromKilograms(before.value, bodyweight.unit) === bodyweight.value);
    if (!unchanged) {
      patch.bodyweightKg = kg;
      changed = true;
    }
  }

  return changed ? patch : null;
}

/**
 * One recovery answer onto the patch. The draft's value types follow the field
 * (`CheckinFieldValues`), so the cast only restates what the loop lost by
 * iterating over a union of keys.
 */
function setRecovery(patch: CheckinPatch, field: RecoveryField, value: unknown): void {
  (patch as Record<RecoveryField, unknown>)[field] = value;
}
