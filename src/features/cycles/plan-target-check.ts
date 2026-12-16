import {
  plannedTargetProblem,
  type CanonicalExercise,
  type PlanProblem,
} from "@/domain/workouts/planned-targets";
import type { CyclePlanInput } from "@/lib/cycles/plan-input";

/**
 * The plan editor's side of the planned-target rule.
 *
 * The editor knows each exercise only by the lookups it keeps beside the form,
 * so this turns those into the canonical shape the shared rule reads, and asks
 * the rule about the rows on screen. A row whose exercise the catalog has not
 * been read for yet is not judged at all: the server judges it on save and on
 * start, and guessing its variant here would raise a problem that is not there.
 */

type FormDay = NonNullable<CyclePlanInput["days"]>[number];
type FormExercise = NonNullable<FormDay["exercises"]>[number];

export type ExerciseFacts = {
  modalities?: ReadonlyMap<string, string | null> | undefined;
  assisteds?: ReadonlyMap<string, boolean> | undefined;
};

/** The exercise as the rule reads it, or null while its modality is unknown. */
export function canonicalOf(
  exerciseId: string,
  facts: ExerciseFacts,
  targetAssistedLoadKg?: number | null,
): CanonicalExercise | null {
  const modality = facts.modalities?.get(exerciseId);
  if (modality == null || modality === "") return null;
  return {
    modality,
    laterality: null,
    assisted: facts.assisteds?.get(exerciseId) === true,
    targetAssistedLoadKg:
      targetAssistedLoadKg == null ? null : String(targetAssistedLoadKg),
  };
}

/** The plain reason a row's targets cannot be recorded, or null. */
export function rowTargetReason(
  exercise: FormExercise,
  facts: ExerciseFacts,
): string | null {
  const canonical = canonicalOf(exercise.exerciseId, facts);
  if (canonical === null) return null;
  return (
    plannedTargetProblem(canonical, {
      plannedSets: exercise.plannedSets,
      repMin: exercise.repMin,
      repMax: exercise.repMax,
      targetLoadKg: exercise.targetLoadKg,
      targetAssistedLoadKg: exercise.targetAssistedLoadKg,
      targetRir: exercise.targetRir,
      targetRpe: exercise.targetRpe,
      targetDurationSeconds: exercise.targetDurationSeconds,
      targetDistanceM: exercise.targetDistanceM,
    })?.reason ?? null
  );
}

/** Every row on a training day whose targets activation would refuse, in plan order. */
export function planTargetProblems(
  days: CyclePlanInput["days"],
  facts: ExerciseFacts & { names: ReadonlyMap<string, string> },
): PlanProblem[] {
  return days.flatMap((day, dayIndex) =>
    day.isRest === true
      ? []
      : (day.exercises ?? []).flatMap((exercise): PlanProblem[] => {
          const reason = rowTargetReason(exercise, facts);
          return reason === null
            ? []
            : [
                {
                  dayIndex,
                  dayName: day.name ?? null,
                  plannedExerciseId: exercise.id,
                  exerciseName: facts.names.get(exercise.exerciseId) ?? "Exercise",
                  reason,
                },
              ];
        }),
  );
}

/** The row a problem points at, as the editor draws it, or null. */
export function problemRowTestId(
  problem: Pick<PlanProblem, "dayIndex" | "plannedExerciseId">,
  days: CyclePlanInput["days"],
): string | null {
  if (problem.dayIndex === null) return null;
  const exercises = days[problem.dayIndex]?.exercises ?? [];
  const index = exercises.findIndex(
    (exercise) => exercise.id === problem.plannedExerciseId,
  );
  return index === -1
    ? `day-card-${String(problem.dayIndex)}`
    : `exercise-row-${String(problem.dayIndex)}-${String(index)}`;
}

/**
 * Brings a row into view and puts focus on it, so a refusal lands where the
 * fix is. Scrolls without animation when the person asked for reduced motion.
 */
export function focusPlanRow(testId: string | null): void {
  if (testId === null || typeof document === "undefined") return;
  const element = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!element) return;
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView?.({ block: "center", behavior: reduced ? "auto" : "smooth" });
  // A day card is a section; it takes focus only for this.
  if (element.tabIndex < 0 && !element.hasAttribute("tabindex")) element.tabIndex = -1;
  element.focus({ preventScroll: true });
}
