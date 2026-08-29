import type { SET_SIDES } from "./operations";

/**
 * Which controls a set row shows, and how many rows a planned set becomes.
 *
 * PRODUCT_SPEC §9 is blunt about the reason: never assume weight×reps, and
 * irrelevant fields are never shown. A treadmill interval and a plank are both
 * "a set", and a row offering LOAD for either is asking the user to answer a
 * question their exercise does not pose.
 *
 * Pure and separate from the row that renders it because the mapping is the
 * part that is easy to get quietly wrong: a cardio exercise handed the strength
 * variant still logs — it just logs nothing anybody performed.
 *
 * Two axes, deliberately not one. `modality` is a column on the exercise and
 * picks the FIELDS. `laterality` is a different column and decides the ROW
 * COUNT. DATA_MODEL.md is explicit that neither `assisted` nor `unilateral` is
 * a modality: assisted is a property of the planning row, and unilateral is
 * laterality. Collapsing them into one enum is the mistake this module exists
 * to make unrepresentable.
 */

type SetSide = (typeof SET_SIDES)[number];

/** Every control a set row can show. Not every variant shows every one. */
export const SET_FIELDS = [
  "load",
  "addedLoad",
  "assistedLoad",
  "reps",
  "duration",
  "distance",
  "speed",
  "incline",
  "effort",
] as const;

export type SetField = (typeof SET_FIELDS)[number];

export type SetVariantKind =
  | "strength"
  | "bodyweight"
  | "assisted"
  | "timed"
  | "distance"
  | "cardio"
  | "isometric";

export type SetVariant = {
  kind: SetVariantKind;
  /** In the order the row lays them out, which is the order PRODUCT_SPEC §13 lists. */
  fields: readonly SetField[];
};

/**
 * The variants, keyed by what PRODUCT_SPEC §13 "Modality UIs" calls them.
 *
 * `isometric` has no line in that list, and is given `timed`'s fields: a held
 * position is measured by how long it was held, which is what §9 says its
 * measurement is. It is a real modality with 148 exercises behind it, so
 * leaving it to fall through to strength would put a LOAD box in front of
 * every plank in the catalog.
 */
const VARIANTS: Record<SetVariantKind, readonly SetField[]> = {
  strength: ["load", "reps", "effort"],
  bodyweight: ["reps", "addedLoad", "effort"],
  assisted: ["reps", "assistedLoad", "effort"],
  timed: ["duration"],
  distance: ["distance", "duration"],
  cardio: ["duration", "distance", "speed", "incline"],
  isometric: ["duration"],
};

/**
 * Which modalities an assisted planning row overrides.
 *
 * Assistance takes weight OFF a movement the body is otherwise moving, so it is
 * only meaningful where the body is the load. Applying it to a treadmill would
 * offer to subtract kilograms from a distance.
 */
const ASSISTABLE = new Set<string>(["strength", "bodyweight"]);

/**
 * The row variant for one planned exercise.
 *
 * `assisted` is not read from the exercise but from the plan: DATA_MODEL.md
 * says an exercise is assisted-loggable when its planning row carries a target
 * assisted load, derived at planning time from the equipment mapping or from
 * the user's own toggle. The same pull-up is an assisted row on a day the plan
 * put a band on it and a bodyweight row on a day it did not.
 *
 * An unrecognised modality falls back to `strength` rather than throwing. The
 * enum is documented as extensible by additive migration, and a client that
 * outlives the deploy it was served by must still render a workout — the same
 * reasoning §11 applies to unknown snapshot keys.
 */
export function setVariantFor(input: {
  modality: string;
  /** Explicitly `undefined`-able: callers reach it through an optional plan row. */
  targetAssistedLoadKg?: string | null | undefined;
}): SetVariant {
  const modality =
    input.modality in VARIANTS ? (input.modality as SetVariantKind) : "strength";

  const kind: SetVariantKind =
    input.targetAssistedLoadKg != null && ASSISTABLE.has(modality)
      ? "assisted"
      : modality;

  return { kind, fields: VARIANTS[kind] };
}

/** Whether a variant records an effort rating at all (§9: never show what does not apply). */
export function variantHasField(variant: SetVariant, field: SetField): boolean {
  return variant.fields.includes(field);
}

/**
 * The sides one planned set becomes rows for.
 *
 * DATA_MODEL.md fixes the convention: unilateral logging is two `set_logs` rows
 * with side `left` and `right` sharing one set number — never reps doubled into
 * a single row. Two rows are what makes "eight on the left, six on the right"
 * representable, and that asymmetry is the thing a unilateral exercise exists
 * to reveal.
 *
 * Only `unilateral` splits. `contralateral` and `ipsilateral` describe which
 * side carries the load relative to the working side, and DATA_MODEL.md names
 * only `unilateral` in the convention — so they stay single-row until the
 * product says otherwise, rather than having per-side semantics invented for
 * them here.
 */
export function sidesFor(laterality: string | null | undefined): readonly SetSide[] {
  return laterality === "unilateral" ? ["left", "right"] : ["both"];
}
