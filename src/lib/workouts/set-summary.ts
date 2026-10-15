import { feelOf, type Feel } from "@/domain/progression/effort";

import { formatLoad, loadFromText, type EntryUnit } from "./load-units";
import type { SetField, SetVariant } from "./modality";

/**
 * A recorded set as one line of text.
 *
 * PRODUCT_SPEC §9 is explicit that a set is described by what it actually
 * recorded and never assumed to be weight × reps: a plank rendered as "— × —"
 * tells the user nothing about a minute they held, and a treadmill interval
 * nothing at all. So the line is assembled from whichever measurements are
 * present, in the order §13 lists them, and a set with nothing recorded says so
 * rather than printing an empty string.
 *
 * Extracted from the logger's previous-performance line once history needed the
 * same sentence. Two copies of this would drift the first time a modality gained
 * a measurement, and the screen that lost the update would be quietly
 * misreporting a workout — which is the one thing §17 does not tolerate.
 *
 * Structurally typed rather than tied to either caller's row type: the offline
 * snapshot's `previousPerformance` sets and the server's history rows carry the
 * same measurement columns under the same names, and both hand `numeric` through
 * as text. Anything with these fields can be summarised.
 *
 * Browser-bundled: no `server-only`, no Drizzle.
 */

export type SummarizableSet = {
  side: "both" | "left" | "right";
  isWarmup: boolean;
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  bodyweightKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  speedKmh: string | null;
  inclinePct: string | null;
  rir: number | null;
  rpe: string | null;
  effortScale: "rir" | "rpe" | null;
};

/** The words the three feelings go by on every screen. */
export const FEEL_WORDS: Record<Feel, string> = {
  hard: "Hard",
  right: "Right",
  easy: "Easy",
};

/**
 * How a recorded set felt, or null when nobody rated it. Reads either scale a
 * set was logged on, so old RIR and RPE history lands in the same three words
 * as a tap does.
 */
export function feelOfSet(set: Pick<SummarizableSet, "rir" | "rpe">): Feel | null {
  return feelOf({ rir: set.rir, rpe: set.rpe === null ? null : Number(set.rpe) });
}

/** One set, without its side prefix. */
export function summarizeSetMeasurements(
  set: SummarizableSet,
  unit: EntryUnit,
): string {
  const parts: string[] = [];
  const load = loadFromText(set.loadKg, unit);
  const added = loadFromText(set.addedLoadKg, unit);
  const assisted = loadFromText(set.assistedLoadKg, unit);
  const bodyweight = loadFromText(set.bodyweightKg, unit);

  if (set.reps !== null) parts.push(`${String(set.reps)} reps`);
  if (load !== null) parts.push(`${formatLoad(load)} ${unit}`);
  if (added !== null) parts.push(`+${formatLoad(added)} ${unit}`);
  if (assisted !== null) parts.push(`−${formatLoad(assisted)} ${unit}`);
  if (bodyweight !== null) parts.push(`bodyweight ${formatLoad(bodyweight)} ${unit}`);
  if (set.durationSeconds !== null) parts.push(`${String(set.durationSeconds)}s`);
  if (set.distanceM !== null) parts.push(`${set.distanceM} m`);
  if (set.speedKmh !== null) parts.push(`${set.speedKmh} km/h`);
  if (set.inclinePct !== null) parts.push(`${set.inclinePct}%`);
  const feel = feelOfSet(set);
  if (feel !== null) parts.push(FEEL_WORDS[feel]);

  return parts.length === 0 ? "—" : parts.join(" · ");
}

/**
 * One set, prefixed with its side when it has one.
 *
 * A unilateral set is two rows sharing a set number (DATA_MODEL.md), so without
 * the prefix the pair reads as two identical sets — and the asymmetry between
 * them is the thing a unilateral exercise exists to reveal.
 */
export function summarizeSet(set: SummarizableSet, unit: EntryUnit): string {
  const summary = summarizeSetMeasurements(set, unit);

  return set.side === "both"
    ? summary
    : `${set.side[0]?.toUpperCase() ?? ""} ${summary}`;
}

/**
 * The working sets of one exercise, comma-separated.
 *
 * Warm-ups are excluded for the same reason the prefill skips them: they are not
 * what a session should be compared against.
 */
export function summarizeWorkingSets(
  sets: readonly SummarizableSet[],
  unit: EntryUnit,
): string {
  const working = sets.filter((set) => !set.isWarmup);
  if (working.length === 0) return "no working sets recorded";

  return working.map((set) => summarizeSet(set, unit)).join(", ");
}

/**
 * What a set did, in the few characters a Last column has: "135×5", "45s",
 * "1200m 300s". Only the measurements the row itself poses are said, so the
 * column compares like with like, and null means there is nothing to compare.
 */
export function lastSetText(
  set: SummarizableSet | null,
  variant: SetVariant,
  unit: EntryUnit,
): string | null {
  if (set === null) return null;

  const load = (kg: string | null, sign = "") => {
    const value = loadFromText(kg, unit);
    return value === null ? null : `${sign}${formatLoad(value)}`;
  };
  const text: Record<Exclude<SetField, "effort">, string | null> = {
    load: load(set.loadKg),
    addedLoad: load(set.addedLoadKg, "+"),
    assistedLoad: load(set.assistedLoadKg, "−"),
    reps: set.reps === null ? null : String(set.reps),
    duration: set.durationSeconds === null ? null : `${String(set.durationSeconds)}s`,
    distance: set.distanceM === null ? null : `${set.distanceM}m`,
    speed: set.speedKmh === null ? null : `${set.speedKmh}km/h`,
    incline: set.inclinePct === null ? null : `${set.inclinePct}%`,
  };
  const said = (field: SetField): string | null =>
    field === "effort" ? null : text[field];

  const weighted = (field: SetField) =>
    field === "load" || field === "addedLoad" || field === "assistedLoad";
  const weight = variant.fields
    .filter(weighted)
    .map(said)
    .find((part) => part !== null);
  const reps = variant.fields.includes("reps") ? text.reps : null;
  const lead = weight != null && reps != null ? `${weight}×${reps}` : (weight ?? reps);
  const rest = variant.fields
    .filter((field) => !weighted(field) && field !== "reps")
    .map(said);

  const parts = [lead, ...rest].filter((part): part is string => part != null);
  return parts.length === 0 ? null : parts.join(" ");
}

/**
 * The Last column in words: its text is narrow and may be clipped on a small
 * phone, so a reader (and a long value) gets the whole of it with the unit the
 * load is in. `lastSetText` writes a load and reps as `135×5`.
 */
export function lastSetLabel(text: string | null, unit: EntryUnit): string {
  if (text === null) return "No previous set";

  return `Last time ${text.replace("×", ` ${unit} by `)}`;
}
