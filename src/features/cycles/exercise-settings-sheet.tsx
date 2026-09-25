/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/sheets.jsx `ExConfig` and `ProgressionFields`), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: the sheet writes straight into
 * the cycle editor's react-hook-form tree instead of holding a local config,
 * the fields are CycleFit's planned-exercise targets (rep range, rest, effort
 * target, group), and there is no bodyweight or per-side switch.
 */
"use client";

import { useWatch, type UseFormReturn } from "react-hook-form";

import { Button, Segmented, SelectRow, Stepper } from "@/components/controls";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { groupTitle, isTimedTarget } from "@/lib/cycles/describe";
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
const DEFAULT_RIR = 2;
const DEFAULT_RPE = 8;

const NO_GROUP = "none";

const TARGET_MODES = [
  { value: "reps", label: "Reps" },
  { value: "time", label: "Time" },
] as const;

const EFFORT_SCALES = [
  { value: "off", label: "Off" },
  { value: "rir", label: "RIR" },
  { value: "rpe", label: "RPE" },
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
  "The number the percentages are taken of — around 90 % of a max you could hit today, not your best ever.";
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
  const timed = isTimedTarget(exercise);
  const scale =
    exercise.targetRir != null ? "rir" : exercise.targetRpe != null ? "rpe" : "off";
  const strategy = exercise.progressionStrategy ?? "manual";
  const usesTrainingMax = TRAINING_MAX_STRATEGIES.some((value) => value === strategy);
  const usesShare = strategy === "percentage_based";
  const share = exercise.percentOfMax ?? null;
  /** A weight and reps on the same set row: what the four loaded rules need. */
  const carriesLoadedReps = modality == null || modalityCarriesLoadedReps(modality);
  const ruleOptions = needsManualSetProgression(exercise.plannedSets)
    ? PROGRESSION_OPTIONS.filter((option) => option.value === "manual")
    : timed || !carriesLoadedReps
      ? PLAIN_PROGRESSION_OPTIONS
      : PROGRESSION_OPTIONS;

  /**
   * Reps and time are two shapes of the same target, never both: a timed hold
   * with a rep range attached would prefill the logger with reps nobody counts.
   */
  function setMode(mode: (typeof TARGET_MODES)[number]["value"]): void {
    if (mode === "time" && !timed) {
      form.setValue(`${base}.repMin`, null, write);
      form.setValue(`${base}.repMax`, null, write);
      form.setValue(`${base}.targetDurationSeconds`, DEFAULT_HOLD_SECONDS, write);
      /* A percentage of a maximum means nothing for a hold, so it goes with the reps. */
      if (needsLoadedReps(strategy)) setStrategy("manual");
    } else if (mode === "reps" && timed) {
      form.setValue(`${base}.targetDurationSeconds`, null, write);
      form.setValue(`${base}.repMin`, DEFAULT_REP_MIN, write);
      form.setValue(`${base}.repMax`, DEFAULT_REP_MAX, write);
    }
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

  /** RIR and RPE run in opposite directions, so only one may be set at a time. */
  function setScale(next: (typeof EFFORT_SCALES)[number]["value"]): void {
    form.setValue(`${base}.targetRir`, next === "rir" ? DEFAULT_RIR : null, write);
    form.setValue(`${base}.targetRpe`, next === "rpe" ? DEFAULT_RPE : null, write);
  }

  const groupOptions = [
    { value: NO_GROUP, label: "None" },
    ...(groups ?? []).map((group, index) => ({
      value: group.id,
      label: groupTitle(group, index),
    })),
  ];

  return (
    <div data-testid="exercise-settings">
      <h3>{name}</h3>
      <div className="small dim sheet-sub">Day {dayIndex + 1}</div>

      <div className="q">
        <Segmented
          aria-label="Target"
          testId={`target-mode-${id}`}
          options={TARGET_MODES}
          value={timed ? "time" : "reps"}
          onChange={setMode}
        />
      </div>

      <div className="row cfgrow">
        {exercise.plannedSets ? (
          <p className="small dim">
            {exercise.plannedSets.items.length} sets — edit the sequence below.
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
      </div>

      <div className="row cfgrow">
        <Stepper
          label="Load (kg)"
          testId={`load-${id}`}
          value={exercise.targetLoadKg ?? null}
          step={2.5}
          nullable
          onChange={(value) => form.setValue(`${base}.targetLoadKg`, value, write)}
        />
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
        onChange={(value) => {
          form.setValue(`${base}.plannedSets`, value, write);
          if (value) form.setValue(`${base}.sets`, value.items.length, write);
          if (needsManualSetProgression(value))
            form.setValue(`${base}.progressionStrategy`, "manual", write);
        }}
      />
      {needsManualSetProgression(exercise.plannedSets) ? (
        <p className="small dim">{MANUAL_SET_SEQUENCE_REASON}</p>
      ) : null}

      <h4 className="sec">Effort target</h4>
      <div className="row cfgrow">
        <Segmented
          aria-label="Effort scale"
          testId={`effort-scale-${id}`}
          options={EFFORT_SCALES}
          value={scale}
          onChange={setScale}
        />
        {scale === "rir" ? (
          <Stepper
            label="Reps in reserve"
            testId={`effort-${id}`}
            value={exercise.targetRir ?? null}
            step={1}
            decimal={false}
            onChange={(value) => form.setValue(`${base}.targetRir`, value, write)}
          />
        ) : null}
        {scale === "rpe" ? (
          <Stepper
            label="RPE"
            testId={`effort-${id}`}
            value={exercise.targetRpe ?? null}
            step={0.5}
            onChange={(value) => form.setValue(`${base}.targetRpe`, value, write)}
          />
        ) : null}
      </div>

      <h4 className="sec">Progression</h4>
      <div className="sect-b">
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
              form.setValue(`${base}.groupId`, value === NO_GROUP ? null : value, write)
            }
            onOpenSheet={onOpenSheet}
          />
        ) : null}
      </div>
      <p className="small dim sect-note">{PROGRESSION_STRATEGY_HINTS[strategy]}</p>
      {timed || !carriesLoadedReps ? (
        <p className="small dim">{LOADED_REPS_STRATEGY_NOTE}</p>
      ) : null}

      {usesTrainingMax ? (
        <>
          <div className="row cfgrow">
            <Stepper
              label="Training max (kg)"
              testId={`training-max-${id}`}
              value={exercise.trainingMaxKg ?? null}
              step={2.5}
              nullable
              onChange={(value) => form.setValue(`${base}.trainingMaxKg`, value, write)}
            />
          </div>
          <p className="small dim">{TRAINING_MAX_NOTE}</p>
        </>
      ) : null}

      {usesShare ? (
        <>
          <div className="sect-b">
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
          <p className="small dim sect-note">{PERCENT_OF_MAX_NOTE}</p>
        </>
      ) : null}

      <Button
        variant="primary"
        icon="check"
        onClick={close}
        data-testid={`exercise-settings-done-${id}`}
      >
        Done
      </Button>
      <div style={{ height: 8 }} />
      <Button
        variant="danger"
        icon="trash"
        onClick={() => {
          close();
          onRemove();
        }}
        data-testid={`remove-exercise-${id}`}
      >
        Remove from this day
      </Button>
    </div>
  );
}

export function openExerciseSettings(
  props: Omit<ExerciseSettingsSheetProps, "close">,
): SheetHandle {
  return openSheet((close) => <ExerciseSettingsSheet {...props} close={close} />);
}
