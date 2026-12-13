"use client";

import { useWatch, type UseFormReturn } from "react-hook-form";

import { Button, Segmented, SelectRow, Stepper } from "@/components/nx";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { groupTitle } from "@/lib/cycles/describe";
import {
  LOADED_REPS_STRATEGY_NOTE,
  PROGRESSION_STRATEGY_HINTS,
  PROGRESSION_STRATEGY_LABELS,
} from "@/lib/cycles/labels";
import { PROGRESSION_STRATEGIES, type CyclePlanInput } from "@/lib/cycles/plan-input";
import {
  DEFAULT_PERCENT_OF_MAX,
  PERCENT_OF_MAX_BOUNDS,
} from "@/domain/progression/policies";
import {
  modalityCarriesLoadedReps,
  needsLoadedReps,
  TRAINING_MAX_STRATEGIES,
} from "@/domain/progression/strategy-map";
import {
  needsManualSetProgression,
  MANUAL_SET_SEQUENCE_REASON,
} from "@/domain/workouts/planned-set-prescription";
import {
  describePlanProblem,
  plannedTargetFields,
  plannedTargetKindOf,
  plannedTargetProblem,
  type CanonicalExercise,
  type PlannedTargetKind,
} from "@/domain/workouts/planned-targets";
import {
  entryUnitFor,
  fromKilograms,
  loadIncrement,
  toKilograms,
  type UnitSystem,
} from "@/lib/workouts/load-units";
import { PlannedSetsEditor } from "./planned-sets-editor";

/**
 * Everything about one planned exercise that is not its name: how many sets,
 * what each set aims at, how long to rest, how the target moves, and which
 * group it runs in. Opened from the exercise's row on its day card.
 */

export type EditorForm = UseFormReturn<CyclePlanInput>;

const DEFAULT_REP_MIN = 8;
const DEFAULT_REP_MAX = 12;
const DEFAULT_HOLD_SECONDS = 45;

const NO_GROUP = "none";

const TARGET_MODES = [
  { value: "reps", label: "Reps" },
  { value: "time", label: "Time" },
] as const;

const PROGRESSION_OPTIONS = PROGRESSION_STRATEGIES.map((strategy) => ({
  value: strategy,
  label: PROGRESSION_STRATEGY_LABELS[strategy],
  subtitle: PROGRESSION_STRATEGY_HINTS[strategy],
}));

/**
 * The percentage, training-max, volume and wave rules take a share of a
 * maximum for a set of reps, so neither a hold measured in seconds nor an
 * exercise the logger shows no weight box for can use one, and they are not
 * offered on such a row at all. Offering them anyway is what let a plan reach
 * activation carrying a rule the cycle gates then refused.
 */
const PLAIN_PROGRESSION_OPTIONS = PROGRESSION_OPTIONS.filter(
  (option) => !needsLoadedReps(option.value),
);

/** What the percentage fields say for themselves, one line each. */
const TRAINING_MAX_NOTE =
  "The number the percentages are taken of: around 90 % of a max you could hit today, not your best ever.";
const PERCENT_OF_MAX_NOTE =
  "Every working set is taken at this share of the reference.";

/**
 * The share is picked, not typed. It is bounded (30 % to 100 %), and a stepper
 * that silently corrected a half-typed 8 into 30 would fight the person using
 * it; a bounded list cannot hold a value the plan would refuse to save.
 */
const SHARE_STEP_PERCENT = 5;
const SHARE_OPTIONS = Array.from(
  {
    length:
      Math.round((PERCENT_OF_MAX_BOUNDS.max - PERCENT_OF_MAX_BOUNDS.min) * 100) /
        SHARE_STEP_PERCENT +
      1,
  },
  (_, index) => {
    const percent =
      Math.round(PERCENT_OF_MAX_BOUNDS.min * 100) + index * SHARE_STEP_PERCENT;
    return { value: String(percent), label: `${String(percent)} %` };
  },
);

/** What the engine works at when the plan states no share of its own. */
const DEFAULT_SHARE_PERCENT = Math.round(DEFAULT_PERCENT_OF_MAX * 100);

export type ExerciseSettingsSheetProps = {
  form: EditorForm;
  dayIndex: number;
  exerciseIndex: number;
  name: string;
  /**
   * What the catalog logs this exercise as. Undefined when the caller has not
   * resolved it, which leaves every rule on offer — the same behaviour as
   * before the modality was threaded through.
   */
  modality?: string | null | undefined;
  /**
   * Whether a set of this exercise records assistance, never a load. Undefined
   * when the caller has not resolved it, which keeps the load field on offer —
   * the same behaviour as before the flag was threaded through.
   */
  assisted?: boolean | undefined;
  /**
   * The unit the lifter chose. The plan stores kilograms; the load and the
   * training max are read and typed in this unit and converted at the field.
   */
  unitSystem: UnitSystem;
  onRemove: () => void;
  close: () => void;
  /**
   * Passed on to the selectors below, which each open a sheet of their own.
   *
   * Closing this sheet removes this sheet only, so an owner that has to be
   * sure nothing can still write into the plan needs the nested handles too.
   */
  onOpenSheet?: ((handle: SheetHandle) => void) | undefined;
};

export function ExerciseSettingsSheet({
  form,
  dayIndex,
  exerciseIndex,
  name,
  modality,
  assisted,
  unitSystem,
  onRemove,
  close,
  onOpenSheet,
}: ExerciseSettingsSheetProps) {
  const base = `days.${dayIndex}.exercises.${exerciseIndex}` as const;
  const exercise = useWatch({ control: form.control, name: base });
  const groups = useWatch({ control: form.control, name: `days.${dayIndex}.groups` });

  if (exercise === undefined) return null;

  const id = `${dayIndex}-${exerciseIndex}`;
  const write = { shouldDirty: true } as const;
  const unit = entryUnitFor(unitSystem);
  const loadStep = loadIncrement({ unitSystem });
  /** Stored kilograms as the lifter's number, and back; empty stays empty. */
  const shown = (kg: number | null | undefined) =>
    kg == null ? null : fromKilograms(kg, unit);
  const stored = (value: number | null) =>
    value === null ? null : toKilograms(value, unit);
  const strategy = exercise.progressionStrategy ?? "manual";
  const usesTrainingMax = TRAINING_MAX_STRATEGIES.some((value) => value === strategy);
  const usesShare = strategy === "percentage_based";
  const share = exercise.percentOfMax ?? null;
  /** A weight and reps on the same set row: what the four loaded rules need. */
  const carriesLoadedReps =
    modality == null || modalityCarriesLoadedReps(modality, assisted);

  /**
   * The exercise as the shared target rule reads it, or null while the catalog
   * has not been read for it (every kind stays on offer then, and the server
   * judges the row when it is saved).
   */
  const canonical: CanonicalExercise | null =
    modality == null
      ? null
      : {
          modality,
          laterality: null,
          assisted: assisted === true,
          targetAssistedLoadKg:
            exercise.targetAssistedLoadKg == null
              ? null
              : String(exercise.targetAssistedLoadKg),
        };
  const fields =
    canonical === null
      ? null
      : plannedTargetFields(canonical, exercise.targetAssistedLoadKg);
  const kinds: PlannedTargetKind[] | undefined =
    fields === null
      ? undefined
      : TARGET_MODES.map((mode) => mode.value).filter((value) => fields[value]);
  /**
   * The kind the row is planned by. A row with neither reps nor seconds, as a
   * box is while its number is retyped, keeps the kind its exercise records,
   * so clearing a plank's seconds never turns it into a rep target.
   */
  const kind: PlannedTargetKind = plannedTargetKindOf(exercise) ?? kinds?.[0] ?? "reps";
  const timed = kind === "time";
  const ruleOptions = needsManualSetProgression(exercise.plannedSets)
    ? PROGRESSION_OPTIONS.filter((option) => option.value === "manual")
    : timed || !carriesLoadedReps
      ? PLAIN_PROGRESSION_OPTIONS
      : PROGRESSION_OPTIONS;
  /**
   * Only the kinds this exercise's set row records. A row that already holds
   * another kind keeps it in the list, so the person sees what it is and can
   * switch away from it; the sheet never rewrites a stored row on its own.
   */
  const targetModes = TARGET_MODES.filter(
    (mode) => mode.value === kind || fields === null || fields[mode.value],
  );
  const problem = canonical === null ? null : plannedTargetProblem(canonical, exercise);
  /**
   * Targets the row holds that this exercise records nowhere and the sheet has
   * no box for: an effort, a distance or an assistance left by an older plan,
   * or a time stored beside reps. Only these are cleared by the one action the
   * problem offers; sets, rest, group and notes stay as they are.
   */
  const strayTime =
    exercise.targetDurationSeconds != null &&
    (exercise.repMin != null || exercise.repMax != null);
  const unsupported =
    fields === null
      ? []
      : [
          ...(!fields.effort && exercise.targetRir != null
            ? (["targetRir"] as const)
            : []),
          ...(!fields.effort && exercise.targetRpe != null
            ? (["targetRpe"] as const)
            : []),
          ...(!fields.distance && exercise.targetDistanceM != null
            ? (["targetDistanceM"] as const)
            : []),
          ...(!fields.assistedLoad && exercise.targetAssistedLoadKg != null
            ? (["targetAssistedLoadKg"] as const)
            : []),
          ...(!fields.load && exercise.targetLoadKg != null
            ? (["targetLoadKg", "targetLoadSource"] as const)
            : []),
          // Both shapes at once: the one the exercise does not record goes.
          ...(strayTime && fields.time && !fields.reps
            ? (["repMin", "repMax"] as const)
            : strayTime
              ? (["targetDurationSeconds"] as const)
              : []),
        ];

  function clearUnsupported(): void {
    for (const field of unsupported) form.setValue(`${base}.${field}`, null, write);
  }
  /** A load the row cannot carry is still shown while it holds one, so it can be cleared. */
  const offersLoad =
    fields === null ? assisted !== true : fields.load || exercise.targetLoadKg != null;

  /**
   * Reps and time are two shapes of the same target, never both: a timed hold
   * with a rep range attached would prefill the logger with reps nobody counts.
   * Whatever else the exercise's set row has no place for goes with the switch,
   * so the row that is left is one the plan can start with.
   */
  function setMode(mode: PlannedTargetKind): void {
    if (mode === kind) return;
    if (mode === "time") {
      form.setValue(`${base}.repMin`, null, write);
      form.setValue(`${base}.repMax`, null, write);
      form.setValue(`${base}.targetDurationSeconds`, DEFAULT_HOLD_SECONDS, write);
      /* A percentage of a maximum means nothing for a hold, so it goes with the reps. */
      if (needsLoadedReps(strategy)) setStrategy("manual");
    } else {
      form.setValue(`${base}.targetDurationSeconds`, null, write);
      form.setValue(`${base}.repMin`, DEFAULT_REP_MIN, write);
      form.setValue(`${base}.repMax`, DEFAULT_REP_MAX, write);
    }
    if (exercise?.plannedSets) {
      form.setValue(
        `${base}.plannedSets`,
        {
          ...exercise.plannedSets,
          /*
           * Each set keeps its place and its role, warm-ups included, and takes
           * the new kind's opening target: the old number cannot be read as
           * the new kind, and dropping the sets would lose the sequence.
           */
          items: exercise.plannedSets.items.map((item) =>
            mode === "time"
              ? {
                  ...item,
                  reps: null,
                  durationSeconds: DEFAULT_HOLD_SECONDS,
                  tempo: null,
                }
              : { ...item, reps: DEFAULT_REP_MIN, durationSeconds: null },
          ),
        },
        write,
      );
    }
    if (fields === null) return;
    if (!fields.load) {
      form.setValue(`${base}.targetLoadKg`, null, write);
      form.setValue(`${base}.targetLoadSource`, null, write);
    }
    if (!fields.effort) {
      form.setValue(`${base}.targetRir`, null, write);
      form.setValue(`${base}.targetRpe`, null, write);
    }
    if (!fields.distance) form.setValue(`${base}.targetDistanceM`, null, write);
  }

  /**
   * A reference belongs to the rule that reads it. Leaving a training max
   * behind on a rule that ignores it would show a number the app never uses,
   * so switching rules clears whichever reference the new rule does not read.
   */
  function setStrategy(next: (typeof PROGRESSION_STRATEGIES)[number]): void {
    form.setValue(`${base}.progressionStrategy`, next, write);
    if (!TRAINING_MAX_STRATEGIES.some((value) => value === next))
      form.setValue(`${base}.trainingMaxKg`, null, write);
    if (!needsLoadedReps(next)) form.setValue(`${base}.percentOfMax`, null, write);
  }

  const groupOptions = [
    { value: NO_GROUP, label: "None" },
    ...(groups ?? []).map((group, index) => ({
      value: group.id,
      label: groupTitle(group, index),
    })),
  ];

  return (
    <div className="grid gap-4" data-testid="exercise-settings">
      <div>
        <h3>{name}</h3>
        <p className="nx-sheet-sub">Day {dayIndex + 1}</p>
      </div>

      {problem === null ? null : (
        <p
          className="nx-field-error"
          role="alert"
          data-testid={`exercise-settings-problem-${id}`}
        >
          {describePlanProblem({
            dayIndex: null,
            exerciseName: null,
            reason: problem.reason,
          })}
        </p>
      )}
      {problem === null || unsupported.length === 0 ? null : (
        <Button
          variant="ghost"
          onClick={clearUnsupported}
          data-testid={`exercise-settings-clear-unsupported-${id}`}
        >
          Clear targets this exercise doesn&rsquo;t record
        </Button>
      )}

      {targetModes.length > 1 ? (
        <Segmented
          aria-label="Target"
          testId={`target-mode-${id}`}
          options={targetModes}
          value={kind}
          onChange={setMode}
        />
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        {exercise.plannedSets ? (
          <p className="nx-sheet-note col-span-2">
            {exercise.plannedSets.items.length} sets. Edit the sequence below.
          </p>
        ) : (
          <Stepper
            label="Sets"
            testId={`sets-${id}`}
            value={exercise.sets ?? null}
            step={1}
            decimal={false}
            nullable
            onChange={(value) => form.setValue(`${base}.sets`, value, write)}
          />
        )}
        {timed ? (
          <Stepper
            label="Seconds"
            testId={`duration-${id}`}
            value={exercise.targetDurationSeconds ?? null}
            step={5}
            decimal={false}
            nullable
            onChange={(value) =>
              form.setValue(`${base}.targetDurationSeconds`, value, write)
            }
          />
        ) : (
          <>
            <Stepper
              label="Reps from"
              testId={`rep-min-${id}`}
              value={exercise.repMin ?? null}
              step={1}
              decimal={false}
              nullable
              onChange={(value) => form.setValue(`${base}.repMin`, value, write)}
            />
            <Stepper
              label="Reps to"
              testId={`rep-max-${id}`}
              value={exercise.repMax ?? null}
              step={1}
              decimal={false}
              nullable
              onChange={(value) => form.setValue(`${base}.repMax`, value, write)}
            />
          </>
        )}
        {!offersLoad ? null : (
          <Stepper
            label={`Load (${unit})`}
            testId={`load-${id}`}
            value={shown(exercise.targetLoadKg)}
            step={loadStep}
            nullable
            onChange={(value) => {
              form.setValue(`${base}.targetLoadKg`, stored(value), write);
              // A number typed here is an ordinary plan load, whoever supplied the last one.
              form.setValue(`${base}.targetLoadSource`, null, write);
            }}
          />
        )}
        <Stepper
          label="Rest (s)"
          testId={`rest-${id}`}
          value={exercise.restSeconds ?? null}
          step={15}
          decimal={false}
          nullable
          onChange={(value) => form.setValue(`${base}.restSeconds`, value, write)}
        />
      </div>

      <PlannedSetsEditor
        value={exercise.plannedSets}
        count={exercise.sets}
        kinds={kinds}
        onChange={(value) => {
          form.setValue(`${base}.plannedSets`, value, write);
          if (value) form.setValue(`${base}.sets`, value.items.length, write);
          if (needsManualSetProgression(value))
            form.setValue(`${base}.progressionStrategy`, "manual", write);
        }}
      />
      {needsManualSetProgression(exercise.plannedSets) ? (
        <p className="nx-sheet-note">{MANUAL_SET_SEQUENCE_REASON}</p>
      ) : null}

      <section className="grid gap-3">
        <h4 className="nx-sheet-head">Progression</h4>
        <div className="nx-box">
          <SelectRow
            icon="chartLine"
            title="Rule"
            sheetTitle="Progression"
            testId={`progression-${id}`}
            value={strategy}
            options={ruleOptions}
            onChange={setStrategy}
            onOpenSheet={onOpenSheet}
          />
          {groupOptions.length > 1 ? (
            <SelectRow
              icon="link"
              title="Group"
              sheetTitle="Group"
              testId={`group-${id}`}
              value={exercise.groupId ?? NO_GROUP}
              options={groupOptions}
              onChange={(value) =>
                form.setValue(
                  `${base}.groupId`,
                  value === NO_GROUP ? null : value,
                  write,
                )
              }
              onOpenSheet={onOpenSheet}
            />
          ) : null}
        </div>
        <p className="nx-sheet-note">{PROGRESSION_STRATEGY_HINTS[strategy]}</p>
        {timed || !carriesLoadedReps ? (
          <p className="nx-sheet-note">{LOADED_REPS_STRATEGY_NOTE}</p>
        ) : null}

        {usesTrainingMax ? (
          <>
            <Stepper
              label={`Training max (${unit})`}
              testId={`training-max-${id}`}
              value={shown(exercise.trainingMaxKg)}
              step={loadStep}
              nullable
              onChange={(value) =>
                form.setValue(`${base}.trainingMaxKg`, stored(value), write)
              }
            />
            <p className="nx-sheet-note">{TRAINING_MAX_NOTE}</p>
          </>
        ) : null}

        {usesShare ? (
          <>
            <div className="nx-box">
              <SelectRow
                icon="chartLine"
                title="Share of max"
                sheetTitle="Share of max"
                testId={`percent-of-max-${id}`}
                value={String(
                  share === null ? DEFAULT_SHARE_PERCENT : Math.round(share * 100),
                )}
                options={SHARE_OPTIONS}
                onChange={(value) =>
                  form.setValue(`${base}.percentOfMax`, Number(value) / 100, write)
                }
                onOpenSheet={onOpenSheet}
              />
            </div>
            <p className="nx-sheet-note">{PERCENT_OF_MAX_NOTE}</p>
          </>
        ) : null}
      </section>

      <div className="grid gap-2">
        <Button
          variant="primary"
          icon="check"
          className="w-full"
          onClick={close}
          data-testid={`exercise-settings-done-${id}`}
        >
          Done
        </Button>
        <Button
          variant="danger"
          icon="trash"
          className="w-full"
          onClick={() => {
            close();
            onRemove();
          }}
          data-testid={`remove-exercise-${id}`}
        >
          Remove from this day
        </Button>
      </div>
    </div>
  );
}

export function openExerciseSettings(
  props: Omit<ExerciseSettingsSheetProps, "close">,
): SheetHandle {
  return openSheet((close) => <ExerciseSettingsSheet {...props} close={close} />);
}
