"use client";

import { useState } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { uuidv7 } from "uuidv7";

import { ExercisePicker } from "./exercise-picker";
import { FieldError } from "@/features/forms/fields";
import { EXERCISE_GROUP_KIND_LABELS } from "@/lib/cycles/labels";
import { nullableNumber } from "@/lib/forms/numbers";
import {
  EXERCISE_GROUP_KINDS,
  MAX_EXERCISES_PER_DAY,
  MAX_GROUPS_PER_DAY,
  PROGRESSION_STRATEGIES,
  type CyclePlanInput,
} from "@/lib/cycles/plan-input";

/**
 * One of the fourteen days.
 *
 * Reads the form through context rather than taking twenty props: the editor is
 * a single `useForm` over the whole plan, because the schema's cross-day rules
 * (fourteen distinct offsets) can only be validated against the whole tree, and
 * threading `control` down by hand for that would be noise.
 *
 * Custom UI, never a table — PRODUCT_SPEC §13 puts planning in the same class
 * as the logger, and FRONTEND_DATA_ARCHITECTURE.md §5 says so explicitly.
 */

const INPUT_CLASS =
  "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2";

const NUMBER_CLASS = `${INPUT_CLASS} w-20`;

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** The weekday a day offset lands on, so the plan reads like a calendar. */
function weekdayFor(startsOn: string, dayOffset: number): string {
  const date = new Date(`${startsOn}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return DAY_LABELS[date.getUTCDay()] ?? "";
}

export function DayCard({
  dayIndex,
  startsOn,
  exerciseNames,
  onNameExercise,
}: {
  dayIndex: number;
  startsOn: string;
  exerciseNames: Map<string, string>;
  onNameExercise: (exerciseId: string, name: string) => void;
}) {
  const form = useFormContext<CyclePlanInput>();
  const [picking, setPicking] = useState(false);

  const groups = useFieldArray({
    control: form.control,
    name: `days.${dayIndex}.groups`,
  });
  const exercises = useFieldArray({
    control: form.control,
    name: `days.${dayIndex}.exercises`,
  });

  const isRest = useWatch({ control: form.control, name: `days.${dayIndex}.isRest` });

  const dayErrors = form.formState.errors.days?.[dayIndex];

  function addGroup(): void {
    groups.append({ id: uuidv7(), kind: "superset", label: null, rounds: null });
  }

  /**
   * Removing a group must also un-group its exercises. The schema refuses an
   * exercise pointing at a group that is not on its day, so leaving the
   * reference behind would make the whole plan unsaveable with an error
   * attached to a day the user is not looking at.
   */
  function removeGroup(groupIndex: number): void {
    const removedId = form.getValues(`days.${dayIndex}.groups.${groupIndex}.id`);
    const current = form.getValues(`days.${dayIndex}.exercises`) ?? [];

    current.forEach((exercise, index) => {
      if (exercise.groupId === removedId) {
        form.setValue(`days.${dayIndex}.exercises.${index}.groupId`, null);
      }
    });

    groups.remove(groupIndex);
  }

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-[var(--color-border-subtle)] px-4 py-4"
      data-testid={`day-card-${dayIndex}`}
    >
      <header className="flex items-center justify-between gap-2">
        <h3 className="font-medium">
          Day {dayIndex + 1}
          <span className="ml-2 text-sm text-[var(--color-ink-muted)]">
            {weekdayFor(startsOn, dayIndex)}
          </span>
        </h3>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-testid={`rest-toggle-${dayIndex}`}
            {...form.register(`days.${dayIndex}.isRest`)}
          />
          Rest day
        </label>
      </header>

      {isRest ? (
        <p className="text-sm text-[var(--color-ink-muted)]">Nothing scheduled.</p>
      ) : (
        <>
          <input
            type="text"
            placeholder="Name this day, e.g. Upper A"
            data-testid={`day-name-${dayIndex}`}
            className={INPUT_CLASS}
            {...form.register(`days.${dayIndex}.name`)}
          />

          {groups.fields.length > 0 ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm text-[var(--color-ink-muted)]">Groups</legend>
              {groups.fields.map((group, groupIndex) => (
                <div key={group.id} className="flex flex-wrap items-center gap-2">
                  <select
                    data-testid={`group-kind-${dayIndex}-${groupIndex}`}
                    className={INPUT_CLASS}
                    {...form.register(`days.${dayIndex}.groups.${groupIndex}.kind`)}
                  >
                    {EXERCISE_GROUP_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {EXERCISE_GROUP_KIND_LABELS[kind]}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    maxLength={8}
                    placeholder="Label"
                    data-testid={`group-label-${dayIndex}-${groupIndex}`}
                    className={`${INPUT_CLASS} w-24`}
                    {...form.register(`days.${dayIndex}.groups.${groupIndex}.label`)}
                  />
                  <button
                    type="button"
                    onClick={() => removeGroup(groupIndex)}
                    data-testid={`remove-group-${dayIndex}-${groupIndex}`}
                    className="rounded-lg border border-[var(--color-border-subtle)] px-3 py-2 text-sm"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </fieldset>
          ) : null}

          <ul className="flex flex-col gap-3">
            {exercises.fields.map((field, exerciseIndex) => (
              <ExerciseRow
                key={field.id}
                dayIndex={dayIndex}
                exerciseIndex={exerciseIndex}
                exerciseNames={exerciseNames}
                groupOptions={groups.fields.map((_group, index) => ({
                  id: form.getValues(`days.${dayIndex}.groups.${index}.id`) ?? "",
                  label:
                    form.getValues(`days.${dayIndex}.groups.${index}.label`) ??
                    `Group ${index + 1}`,
                }))}
                onRemove={() => exercises.remove(exerciseIndex)}
              />
            ))}
          </ul>

          {picking ? (
            <ExercisePicker
              onCancel={() => setPicking(false)}
              onPick={(exercise) => {
                onNameExercise(exercise.id, exercise.name);
                exercises.append({
                  id: uuidv7(),
                  exerciseId: exercise.id,
                  groupId: null,
                  sets: 3,
                  repMin: 8,
                  repMax: 12,
                });
                setPicking(false);
              }}
            />
          ) : (
            <div className="flex flex-wrap gap-2">
              {exercises.fields.length < MAX_EXERCISES_PER_DAY ? (
                <button
                  type="button"
                  onClick={() => setPicking(true)}
                  data-testid={`add-exercise-${dayIndex}`}
                  className="rounded-lg border border-[var(--color-border-subtle)] px-3 py-2 text-sm"
                >
                  Add exercise
                </button>
              ) : null}
              {groups.fields.length < MAX_GROUPS_PER_DAY ? (
                <button
                  type="button"
                  onClick={addGroup}
                  data-testid={`add-group-${dayIndex}`}
                  className="rounded-lg border border-[var(--color-border-subtle)] px-3 py-2 text-sm"
                >
                  Add group
                </button>
              ) : null}
            </div>
          )}
        </>
      )}

      {/*
        `exercises.root`, not `exercises.message`: react-hook-form files an
        error that belongs to a field array as a whole under `root`, leaving the
        indexed entries for per-item errors. Read the wrong one and the save is
        held back with nothing on screen to say why.
      */}
      <FieldError
        message={dayErrors?.exercises?.root?.message ?? dayErrors?.root?.message}
        testId={`day-error-${dayIndex}`}
      />
    </section>
  );
}

function ExerciseRow({
  dayIndex,
  exerciseIndex,
  exerciseNames,
  groupOptions,
  onRemove,
}: {
  dayIndex: number;
  exerciseIndex: number;
  exerciseNames: Map<string, string>;
  groupOptions: { id: string; label: string }[];
  onRemove: () => void;
}) {
  const form = useFormContext<CyclePlanInput>();
  const base = `days.${dayIndex}.exercises.${exerciseIndex}` as const;

  const exerciseId = useWatch({ control: form.control, name: `${base}.exerciseId` });

  const errors = form.formState.errors.days?.[dayIndex]?.exercises?.[exerciseIndex];

  /**
   * Every optional numeric target here is genuinely optional — a timed exercise
   * has no load — so an empty box has to reach the schema as null rather than
   * as the 0 or NaN a raw conversion would produce.
   */
  const numeric = { setValueAs: nullableNumber };

  return (
    <li
      className="flex flex-col gap-2 rounded-lg bg-[var(--color-surface-raised)] px-3 py-3"
      data-testid={`exercise-row-${dayIndex}-${exerciseIndex}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-sm font-medium"
          data-testid={`exercise-name-${dayIndex}-${exerciseIndex}`}
        >
          {(exerciseId === undefined ? undefined : exerciseNames.get(exerciseId)) ??
            "Exercise"}
        </span>
        <button
          type="button"
          onClick={onRemove}
          data-testid={`remove-exercise-${dayIndex}-${exerciseIndex}`}
          className="rounded-lg border border-[var(--color-border-subtle)] px-3 py-1 text-sm"
        >
          Remove
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-1">
          Sets
          <input
            type="number"
            min={1}
            data-testid={`sets-${dayIndex}-${exerciseIndex}`}
            className={NUMBER_CLASS}
            {...form.register(`${base}.sets`, numeric)}
          />
        </label>
        <label className="flex items-center gap-1">
          Reps
          <input
            type="number"
            min={0}
            data-testid={`rep-min-${dayIndex}-${exerciseIndex}`}
            className={NUMBER_CLASS}
            {...form.register(`${base}.repMin`, numeric)}
          />
        </label>
        <span aria-hidden>–</span>
        <input
          type="number"
          min={0}
          aria-label="Maximum reps"
          data-testid={`rep-max-${dayIndex}-${exerciseIndex}`}
          className={NUMBER_CLASS}
          {...form.register(`${base}.repMax`, numeric)}
        />
        <label className="flex items-center gap-1">
          kg
          <input
            type="number"
            min={0}
            step="0.5"
            data-testid={`load-${dayIndex}-${exerciseIndex}`}
            className={NUMBER_CLASS}
            {...form.register(`${base}.targetLoadKg`, numeric)}
          />
        </label>
        <label className="flex items-center gap-1">
          Rest s
          <input
            type="number"
            min={0}
            data-testid={`rest-${dayIndex}-${exerciseIndex}`}
            className={NUMBER_CLASS}
            {...form.register(`${base}.restSeconds`, numeric)}
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-1">
          Progression
          <select
            data-testid={`progression-${dayIndex}-${exerciseIndex}`}
            className={INPUT_CLASS}
            {...form.register(`${base}.progressionStrategy`)}
          >
            {PROGRESSION_STRATEGIES.map((strategy) => (
              <option key={strategy} value={strategy}>
                {strategy.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>

        {groupOptions.length > 0 ? (
          <label className="flex items-center gap-1">
            Group
            <select
              data-testid={`group-${dayIndex}-${exerciseIndex}`}
              className={INPUT_CLASS}
              {...form.register(`${base}.groupId`, {
                setValueAs: (value: string) => (value === "" ? null : value),
              })}
            >
              <option value="">Ungrouped</option>
              {groupOptions.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      <FieldError
        message={errors?.repMax?.message ?? errors?.targetLoadKg?.message}
        testId={`exercise-error-${dayIndex}-${exerciseIndex}`}
      />
    </li>
  );
}
