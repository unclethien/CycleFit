import { formatLoad, loadFromText, type EntryUnit } from "./load-units";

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
  if (set.effortScale === "rir" && set.rir !== null) {
    parts.push(`RIR ${String(set.rir)}`);
  }
  if (set.effortScale === "rpe" && set.rpe !== null) parts.push(`RPE ${set.rpe}`);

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
