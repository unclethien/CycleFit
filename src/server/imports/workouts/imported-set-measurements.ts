import { setVariantFor } from "@/lib/workouts/modality";

/**
 * The longest hold a set can store: the logger's own limit
 * (`durationSeconds` in `src/lib/workouts/operations.ts`).
 */
export const MAX_HOLD_SECONDS = 86_400;

/** The measurements of one imported set that depend on the exercise's type. */
export type ImportedSetMeasurements = {
  loadKg: string | null;
  addedLoadKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
};

/**
 * One imported set's measurements, read the way the exercise it resolved to
 * logs them.
 *
 * A history file has a single weight column, and the importer first reads it as
 * an ordinary load. That is right for every type but a hold. A hold logs its
 * seconds and an optional added weight, a plate on the back or a bell in the
 * hands, never a load, so the file's weight is the added weight. A hold logs no
 * reps, so a rep count is dropped, and its seconds stop at the logger's limit.
 *
 * A weight of zero or below adds nothing to a hold and is left out, the way the
 * logger leaves a blank added weight. The file's row is kept verbatim on the
 * import record, so nothing dropped here is lost.
 *
 * Every other type is returned exactly as given.
 */
export function importedSetMeasurements(
  modality: string,
  set: ImportedSetMeasurements,
): ImportedSetMeasurements {
  if (setVariantFor({ modality }).kind !== "isometric") return set;

  const weight = set.loadKg === null ? null : Number(set.loadKg);

  return {
    loadKg: null,
    addedLoadKg: weight !== null && weight > 0 ? set.loadKg : null,
    reps: null,
    durationSeconds:
      set.durationSeconds === null
        ? null
        : Math.min(set.durationSeconds, MAX_HOLD_SECONDS),
  };
}
