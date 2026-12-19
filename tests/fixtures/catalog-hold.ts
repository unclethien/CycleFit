import { isHoldExercise } from "@/server/imports/exercise-database/hold-exercises";

/**
 * The modality a catalog exercise carries once the hold list has run over it:
 * isometric for a listed hold, otherwise what the workbook filed it as.
 *
 * Planning, the editor and Kai read only the stored modality, so a test that
 * names a real hold asks the list rather than writing "isometric" by hand. A
 * name dropped from the list then fails here instead of passing on a label.
 */
export function catalogModality(name: string, filedAs = "bodyweight"): string {
  return isHoldExercise(name) ? "isometric" : filedAs;
}
