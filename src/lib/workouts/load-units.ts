import type { ENTRY_UNITS } from "./operations";

/**
 * Loads, in the unit the user works in and the unit the column stores.
 *
 * `set_logs.load_kg` is `numeric(6,2)`, so kilograms with a 0.01 quantum are the
 * only thing that persists. Everything a person touches in the logger — the
 * number in the box, the step a button takes — is in their own unit, and this
 * module is the single crossing between the two.
 *
 * The crossing has to be one-directional per write to be safe. A stepper that
 * incremented the stored kilograms would round at every press and drift: 135 lb
 * up five presses is not 160 lb. So the working value is always the display
 * number, and kilograms are derived fresh from it each time an operation is
 * built. Three presses produce three independent conversions rather than a
 * chain of them, and error cannot accumulate because nothing is ever converted
 * back to be converted forward again.
 *
 * Browser-bundled: no `server-only`, no Drizzle.
 */

export type EntryUnit = (typeof ENTRY_UNITS)[number];
export type UnitSystem = "imperial" | "metric";

export const LB_PER_KG = 2.2046226218;

/**
 * The finest reading a load is snapped to, in whichever unit it is in.
 *
 * Storage is 0.01 kg, which is about 0.011 lb, so a pound value that made the
 * round trip lands within half of this of where it started. Snapping therefore
 * recovers exactly any entered value that is a multiple of 0.05 lb — every real
 * loading down to a pair of quarter-pound microplates. A hand-typed 135.13 lb
 * reads back as 135.1; that is the honest cost of a kilogram column, and it is
 * finer than a barbell can be loaded.
 *
 * The progression engine snaps its prescriptions with the same quantum, through
 * `snapToLoadQuantum`, so a weight it names and the weight that reads back from
 * the column are never one rounding apart.
 */
export const LOAD_QUANTUM = 0.05;

/** The nearest multiple of `LOAD_QUANTUM`, free of float residue. */
export function snapToLoadQuantum(value: number): number {
  return round(Math.round(value / LOAD_QUANTUM) * LOAD_QUANTUM, 2);
}

/** What the user types in, given the system they chose at onboarding. */
export function entryUnitFor(unitSystem: UnitSystem): EntryUnit {
  return unitSystem === "metric" ? "kg" : "lb";
}

/**
 * The step a +/- button takes.
 *
 * A pair of the smallest plate most gyms actually own: 2.5 lb each side is
 * 5 lb on the bar, 1.25 kg each side is 2.5 kg. The field stays directly
 * editable, so anything the steppers cannot reach is still one tap away.
 *
 * Takes a context object rather than a bare unit so that per-equipment
 * increments — a dumbbell rack that jumps in fives, a machine's stack —
 * can be added when PROGRESSION_ENGINE.md's rounding config exists, without
 * every call site changing shape.
 */
export function loadIncrement(context: { unitSystem: UnitSystem }): number {
  return context.unitSystem === "metric" ? 2.5 : 5;
}

/**
 * Kilograms, rounded to the two decimals the column stores.
 *
 * Rounded here rather than at the boundary so what the queue holds is what the
 * server will persist — otherwise the value shown offline and the value read
 * back from the database afterwards could differ in the last digit.
 */
export function toKilograms(value: number, unit: EntryUnit): number {
  const kg = unit === "kg" ? value : value / LB_PER_KG;
  return round(kg, 2);
}

/**
 * The stored kilograms as the user's own number.
 *
 * Pounds are snapped; kilograms are not, because in kilograms the stored text
 * IS what was typed and there is nothing to recover.
 */
export function fromKilograms(kg: number, unit: EntryUnit): number {
  if (unit === "kg") return round(kg, 2);

  return snapToLoadQuantum(kg * LB_PER_KG);
}

/**
 * A `numeric` column's text as the user's own number, or null when unset.
 *
 * The snapshot carries numerics as text (`"52.50"`) because the repositories
 * pass Postgres output through unparsed. Parsing is this module's job rather
 * than each screen's, so there is one place that knows the stored unit is
 * always kilograms.
 */
export function loadFromText(text: string | null, unit: EntryUnit): number | null {
  if (text === null) return null;

  const kg = Number(text);
  if (!Number.isFinite(kg)) return null;

  return fromKilograms(kg, unit);
}

/** A load for display: no trailing zeros, because `135.00 lb` reads as noise. */
export function formatLoad(value: number): string {
  return String(round(value, 2));
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
