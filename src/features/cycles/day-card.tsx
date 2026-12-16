"use client";

import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { uuidv7 } from "uuidv7";

import { Icon } from "@/components/icon";
import { Button, FieldError, Row, Switch, TextField } from "@/components/nx";
import { TargetText } from "@/components/target-text";
import { toast, type SheetHandle } from "@/features/ui/sheet-store";
import { dayDate, exerciseLine, groupTitle } from "@/lib/cycles/describe";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import { bucketForSlug } from "@/domain/planning/pattern-slugs";
import { PROGRESSION_STRATEGY_LABELS } from "@/lib/cycles/labels";
import {
  MAX_EXERCISES_PER_DAY,
  MAX_GROUPS_PER_DAY,
  type CyclePlanInput,
} from "@/lib/cycles/plan-input";
import type { UnitSystem } from "@/lib/workouts/load-units";
import {
  defaultPlannedTargets,
  describePlanProblem,
} from "@/domain/workouts/planned-targets";

import { openExercisePicker } from "./exercise-picker";
import { openExerciseSettings } from "./exercise-settings-sheet";
import { openGroupSettings } from "./group-settings-sheet";
import { dayHeadingId } from "./day-navigation";
import { canonicalOf, rowTargetReason } from "./plan-target-check";

/**
 * One of the cycle's days, as a node on its plan week's rail.
 *
 * A workout day is a box hanging off the rail: its date and Rest switch in the
 * grey header, then its name, its exercises one row each, and what can be
 * added. A rest day keeps only that header line. It is the same element either
 * way, so flipping the switch never takes the switch (or its focus) away.
 *
 * The node says where the day stands without opening it: filled green once it
 * has exercises, hollow while it has none, a small dot on a rest day, and a
 * red ring when something on it will not save.
 *
 * Reads the form through context rather than taking twenty props: the editor is
 * a single `useForm` over the whole plan, because the schema's cross-day rules
 * (one distinct offset per date) can only be validated against the whole tree. The
 * sheets render outside this tree (they mount in the app layout), so they
 * receive the form object itself and write through `setValue`.
 */

type ExerciseErrors = {
  [field: string]: { message?: string } | undefined;
};

/** The first message on any of the exercise's own fields, whichever it is. */
function firstExerciseError(errors: ExerciseErrors | undefined): string | undefined {
  if (!errors) return undefined;
  if (errors["plannedSets"])
    return (
      errors["plannedSets"].message ??
      "Check the individual set targets in exercise settings."
    );
  for (const key of [
    "repMax",
    "repMin",
    "sets",
    "targetLoadKg",
    "targetDurationSeconds",
    "restSeconds",
    "targetRir",
    "targetRpe",
    "groupId",
  ]) {
    const message = errors[key]?.message;
    if (message) return message;
  }
  return undefined;
}

type DayState = "rest" | "empty" | "planned" | "error";

export function DayCard({
  dayIndex,
  startsOn,
  exerciseNames,
  lateralities,
  patternSlugs,
  modalities,
  assisteds,
  loadNotes,
  rowProblems,
  unitSystem,
  onOpenSheet,
  onNameExercise,
}: {
  dayIndex: number;
  startsOn: string;
  /** The lifter's unit, which the exercise sheet reads and types loads in. */
  unitSystem: UnitSystem;
  exerciseNames: Map<string, string>;
  lateralities?: Map<string, string | null>;
  /**
   * What each exercise on this day is logged as, so the settings sheet can
   * withhold the rules a modality cannot carry. Absent for a row the catalog
   * has not been read for yet, which the sheet reads as "no restriction".
   */
  modalities?: Map<string, string | null>;
  /**
   * Which exercises on this day record assistance rather than a load, so the
   * settings sheet leaves the load field out. Absent for a row the catalog has
   * not been read for, which the sheet reads as "takes a load".
   */
  assisteds?: Map<string, boolean>;
  /**
   * Where a seeded load came from, by planned-exercise id, with the load the
   * line describes. The line is dropped as soon as the row's load is no longer
   * that number.
   */
  loadNotes?: ReadonlyMap<string, { text: string; loadKg: number }>;
  /**
   * Why the server last refused a row, by planned-exercise id: a reason the
   * editor cannot see for itself, such as an exercise retired from the library.
   */
  rowProblems?: ReadonlyMap<string, string>;
  /**
   * What each exercise's rank-1 movement pattern is, so the estimate can count
   * warm-up sets the way the server's stored estimate does. Absent for a row the
   * catalog has not been read for, which earns none.
   */
  patternSlugs?: Map<string, string | null>;
  /**
   * Tells the editor which sheets this day put on the screen.
   *
   * They write into the plan through `setValue` and render outside the form,
   * so the editor has to be able to take them off the screen before it starts
   * the cycle — a sheet left open would keep editing a plan that is already
   * being made live. Reported rather than closed globally so only the editor's
   * own sheets are ever dismissed.
   */
  onOpenSheet?: (handle: SheetHandle) => void;
  onNameExercise: (exercise: {
    id: string;
    name: string;
    laterality?: string | null;
    modality?: string | null;
    assisted?: boolean | undefined;
    primaryPatternSlug?: string | null;
  }) => void;
}) {
  const form = useFormContext<CyclePlanInput>();

  const groups = useFieldArray({
    control: form.control,
    name: `days.${dayIndex}.groups`,
  });
  const exercises = useFieldArray({
    control: form.control,
    name: `days.${dayIndex}.exercises`,
  });

  const isRest =
    useWatch({ control: form.control, name: `days.${dayIndex}.isRest` }) ?? false;
  const groupValues =
    useWatch({ control: form.control, name: `days.${dayIndex}.groups` }) ?? [];
  const exerciseValues =
    useWatch({ control: form.control, name: `days.${dayIndex}.exercises` }) ?? [];

  const dayErrors = form.formState.errors.days?.[dayIndex];
  const write = { shouldDirty: true } as const;

  /**
   * Removing a group must also un-group its exercises. The schema refuses an
   * exercise pointing at a group that is not on its day, so leaving the
   * reference behind would make the whole plan unsaveable with an error
   * attached to a day the user is not looking at.
   */
  function removeGroup(groupIndex: number): void {
    const removed = form.getValues(`days.${dayIndex}.groups.${groupIndex}`);
    if (removed === undefined) return;
    const current = form.getValues(`days.${dayIndex}.exercises`) ?? [];
    const members: string[] = [];

    current.forEach((exercise, index) => {
      if (exercise.groupId === removed.id) {
        members.push(exercise.id);
        form.setValue(`days.${dayIndex}.exercises.${index}.groupId`, null, write);
      }
    });

    groups.remove(groupIndex);

    // Nothing is lost for good: Undo puts the group back where it was and gives
    // it the exercises it had, as long as they are still on the day and still
    // ungrouped.
    toast("Group removed.", {
      label: "Undo",
      run: () => {
        const now = form.getValues(`days.${dayIndex}.groups`) ?? [];
        groups.insert(Math.min(groupIndex, now.length), removed, {
          shouldFocus: false,
        });
        (form.getValues(`days.${dayIndex}.exercises`) ?? []).forEach(
          (exercise, index) => {
            if (members.includes(exercise.id) && (exercise.groupId ?? null) === null) {
              form.setValue(
                `days.${dayIndex}.exercises.${index}.groupId`,
                removed.id,
                write,
              );
            }
          },
        );
      },
    });
  }

  /**
   * Takes an exercise off the day, with a way back. The restored row keeps its
   * place, and drops a group it belonged to only if that group has gone since.
   */
  function removeExercise(exerciseIndex: number): void {
    const removed = form.getValues(`days.${dayIndex}.exercises.${exerciseIndex}`);
    if (removed === undefined) return;
    exercises.remove(exerciseIndex);

    toast("Exercise removed from this day.", {
      label: "Undo",
      run: () => {
        const now = form.getValues(`days.${dayIndex}.exercises`) ?? [];
        const groupIds = (form.getValues(`days.${dayIndex}.groups`) ?? []).map(
          (group) => group.id,
        );
        exercises.insert(
          Math.min(exerciseIndex, now.length),
          removed.groupId != null && !groupIds.includes(removed.groupId)
            ? { ...removed, groupId: null }
            : removed,
          { shouldFocus: false },
        );
      },
    });
  }

  function openGroup(groupIndex: number): void {
    onOpenSheet?.(
      openGroupSettings({
        form,
        dayIndex,
        groupIndex,
        onRemove: () => removeGroup(groupIndex),
        // The kind selector opens a sheet of its own on top of this one, and
        // closing this one would leave it standing.
        onOpenSheet,
      }),
    );
  }

  function addGroup(): void {
    const groupIndex = groups.fields.length;
    groups.append({
      id: uuidv7(),
      kind: "superset",
      label: null,
      rounds: null,
      restSecondsAfter: null,
    });
    openGroup(groupIndex);
  }

  function openExercise(
    exerciseIndex: number,
    name: string,
    modality: string | null | undefined,
    assisted: boolean | undefined,
  ): void {
    onOpenSheet?.(
      openExerciseSettings({
        form,
        dayIndex,
        exerciseIndex,
        name,
        modality,
        assisted,
        unitSystem,
        onRemove: () => removeExercise(exerciseIndex),
        // Its rule, group and share selectors each open a sheet of their own
        // on top of this one, and closing this one would leave them standing.
        onOpenSheet,
      }),
    );
  }

  function addExercise(): void {
    onOpenSheet?.(
      openExercisePicker((exercise) => {
        onNameExercise(exercise);
        // In the kind the exercise is planned by: a plank starts as a hold.
        const canonical = canonicalOf(exercise.id, {
          modalities: new Map([[exercise.id, exercise.modality ?? null]]),
          assisteds: new Map([[exercise.id, exercise.assisted === true]]),
        });
        exercises.append({
          id: uuidv7(),
          exerciseId: exercise.id,
          groupId: null,
          sets: 3,
          ...(canonical === null
            ? { repMin: 8, repMax: 12 }
            : defaultPlannedTargets(canonical)),
        });
      }),
    );
  }

  const date = dayDate(startsOn, dayIndex);
  const groupIndexById = new Map(groupValues.map((group, index) => [group.id, index]));

  /**
   * The row that opens each group's bracket, decided before anything renders:
   * a set filled in while mapping would make the orphan-group list below
   * depend on the order the two maps happen to run in.
   */
  const bracketRowByGroupId = new Map<string, number>();
  exerciseValues.forEach((exercise, index) => {
    const groupId = exercise.groupId ?? null;
    if (groupId === null || !groupIndexById.has(groupId)) return;
    if (!bracketRowByGroupId.has(groupId)) bracketRowByGroupId.set(groupId, index);
  });

  /*
   * An error on the day's exercises as a whole lands under `root` when the
   * resolver can see registered rows below it, and on the array entry itself
   * when it cannot — the rows here are edited through a sheet, not through
   * registered inputs. Read only one of the two and the save is held back with
   * nothing on screen to say why.
   */
  const dayError =
    dayErrors?.exercises?.root?.message ??
    dayErrors?.exercises?.message ??
    dayErrors?.root?.message;

  const hasTargetProblem =
    !isRest &&
    exerciseValues.some(
      (exercise) =>
        rowTargetReason(exercise, { modalities, assisteds }) !== null ||
        rowProblems?.has(exercise.id) === true,
    );

  const state: DayState =
    dayErrors !== undefined || hasTargetProblem
      ? "error"
      : isRest
        ? "rest"
        : exerciseValues.length > 0
          ? "planned"
          : "empty";

  // Only a training day shows its estimate.
  const minutes = isRest
    ? null
    : estimateDayMinutes({
        groups: groupValues.map((group) => ({
          id: group.id,
          kind: group.kind ?? "normal",
          restSecondsAfter: group.restSecondsAfter ?? null,
        })),
        exercises: exerciseValues.map((exercise) => ({
          ...exercise,
          sets: exercise.sets ?? null,
          repMin: exercise.repMin ?? null,
          repMax: exercise.repMax ?? null,
          targetDurationSeconds: exercise.targetDurationSeconds ?? null,
          restSeconds: exercise.restSeconds ?? null,
          laterality: lateralities?.get(exercise.exerciseId),
          patternBucket: bucketForSlug(patternSlugs?.get(exercise.exerciseId)),
        })),
      });

  return (
    <li className="nx-rail-day" data-state={state}>
      <span className="nx-rail-node" aria-hidden="true" />
      <section
        className="nx-dayedit"
        data-rest={isRest || undefined}
        aria-label={`Day ${dayIndex + 1}`}
        data-testid={`day-card-${dayIndex}`}
      >
        <div className="nx-dayedit-head">
          <h3
            className="nx-dayedit-title"
            id={dayHeadingId(dayIndex)}
            tabIndex={-1}
            data-plan-day={dayIndex}
          >
            Day {dayIndex + 1}
            {date ? <span> · {date}</span> : null}
          </h3>
          <span className="nx-dayedit-rest">
            <span aria-hidden="true">{isRest ? "Rest day" : "Rest"}</span>
            <Switch
              checked={isRest}
              aria-label={`Day ${dayIndex + 1} is a rest day`}
              data-testid={`rest-toggle-${dayIndex}`}
              onChange={(checked) =>
                form.setValue(`days.${dayIndex}.isRest`, checked, write)
              }
            />
          </span>
        </div>

        {isRest ? null : (
          <>
            <div className="nx-dayedit-name">
              <TextField
                placeholder="Name this day, e.g. Upper A"
                aria-label={`Day ${dayIndex + 1} name`}
                data-testid={`day-name-${dayIndex}`}
                {...form.register(`days.${dayIndex}.name`)}
              />
            </div>

            {exercises.fields.length > 0 || groupValues.length > 0 ? (
              <ul className="nx-dayedit-list">
                {exercises.fields.map((field, exerciseIndex) => {
                  const exercise = exerciseValues[exerciseIndex];
                  const name =
                    (exercise === undefined
                      ? undefined
                      : exerciseNames.get(exercise.exerciseId)) ?? "Exercise";
                  const modality =
                    exercise === undefined
                      ? undefined
                      : modalities?.get(exercise.exerciseId);
                  const assisted =
                    exercise === undefined
                      ? undefined
                      : assisteds?.get(exercise.exerciseId);
                  const groupId = exercise?.groupId ?? null;
                  const groupIndex =
                    groupId === null ? undefined : groupIndexById.get(groupId);
                  const group =
                    groupIndex === undefined ? undefined : groupValues[groupIndex];
                  const opensBracket =
                    group !== undefined &&
                    bracketRowByGroupId.get(group.id) === exerciseIndex;
                  const strategy = exercise?.progressionStrategy ?? "manual";
                  const note =
                    exercise === undefined ? undefined : loadNotes?.get(exercise.id);
                  const sourceLine =
                    note !== undefined && Number(exercise?.targetLoadKg) === note.loadKg
                      ? note.text
                      : null;
                  /*
                   * The same rule activation applies, read live, so a draft that
                   * already holds a target its exercise cannot record says so at
                   * the row as it opens; the row is never rewritten behind the
                   * person's back. A reason only the server knows comes after.
                   */
                  const targetReason =
                    exercise === undefined
                      ? null
                      : (rowTargetReason(exercise, { modalities, assisteds }) ??
                        rowProblems?.get(exercise.id) ??
                        null);
                  const rowError =
                    firstExerciseError(
                      dayErrors?.exercises?.[exerciseIndex] as
                        ExerciseErrors | undefined,
                    ) ??
                    (targetReason === null
                      ? undefined
                      : describePlanProblem({
                          dayIndex,
                          exerciseName: name,
                          reason: targetReason,
                        }));
                  /* The row a refusal moves focus to reads its reason out with it. */
                  const rowErrorId =
                    rowError === undefined
                      ? undefined
                      : `exercise-error-text-${dayIndex}-${exerciseIndex}`;

                  return (
                    <li key={field.id} data-grouped={group !== undefined || undefined}>
                      {opensBracket && groupIndex !== undefined ? (
                        <button
                          type="button"
                          className="nx-dayedit-group"
                          data-testid={`edit-group-${dayIndex}-${groupIndex}`}
                          onClick={() => openGroup(groupIndex)}
                        >
                          <Icon name="link" />
                          {groupTitle(group, groupIndex)}
                        </button>
                      ) : null}
                      <Row
                        className="nx-dayedit-ex"
                        title={
                          <span
                            data-testid={`exercise-name-${dayIndex}-${exerciseIndex}`}
                          >
                            {name}
                          </span>
                        }
                        subtitle={
                          <>
                            {exercise === undefined ? (
                              ""
                            ) : (
                              <TargetText
                                text={exerciseLine(
                                  {
                                    ...exercise,
                                    laterality: lateralities?.get(exercise.exerciseId),
                                  },
                                  unitSystem,
                                )}
                                spoken={exerciseLine(
                                  {
                                    ...exercise,
                                    laterality: lateralities?.get(exercise.exerciseId),
                                  },
                                  unitSystem,
                                  undefined,
                                  "spoken",
                                )}
                              />
                            )}
                            {strategy === "manual" ? null : (
                              <span className="nx-label">
                                {PROGRESSION_STRATEGY_LABELS[strategy]}
                              </span>
                            )}
                            {sourceLine === null ? null : (
                              <span
                                className="block text-nx-muted"
                                data-testid={`exercise-load-source-${dayIndex}-${exerciseIndex}`}
                              >
                                {sourceLine}
                              </span>
                            )}
                          </>
                        }
                        accessory="chevron"
                        onClick={() =>
                          openExercise(exerciseIndex, name, modality, assisted)
                        }
                        testId={`exercise-row-${dayIndex}-${exerciseIndex}`}
                        aria-describedby={rowErrorId}
                        aria-invalid={rowError === undefined ? undefined : true}
                      />
                      <FieldError
                        id={rowErrorId}
                        message={rowError}
                        testId={`exercise-error-${dayIndex}-${exerciseIndex}`}
                      />
                    </li>
                  );
                })}
                {groupValues.map((group, groupIndex) =>
                  bracketRowByGroupId.has(group.id) ? null : (
                    <li key={group.id}>
                      <button
                        type="button"
                        className="nx-dayedit-group"
                        data-testid={`edit-group-${dayIndex}-${groupIndex}`}
                        onClick={() => openGroup(groupIndex)}
                      >
                        <Icon name="link" />
                        {groupTitle(group, groupIndex)}
                        <span className="text-nx-muted"> · no exercises yet</span>
                      </button>
                    </li>
                  ),
                )}
              </ul>
            ) : (
              <p className="nx-dayedit-empty">No exercises yet.</p>
            )}

            <div className="nx-dayedit-foot">
              {exercises.fields.length < MAX_EXERCISES_PER_DAY ? (
                <Button
                  size="sm"
                  variant="tinted"
                  icon="plus"
                  onClick={addExercise}
                  data-testid={`add-exercise-${dayIndex}`}
                >
                  Add exercise
                </Button>
              ) : null}
              {groups.fields.length < MAX_GROUPS_PER_DAY ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="link"
                  onClick={addGroup}
                  data-testid={`add-group-${dayIndex}`}
                >
                  Add group
                </Button>
              ) : null}
              {/* A day with nothing on it has no time to estimate. */}
              {exercises.fields.length > 0 || groupValues.length > 0 ? (
                <p
                  className="nx-dayedit-estimate"
                  data-testid={`day-estimate-${dayIndex}`}
                >
                  Estimated {minutes} minutes, with warm-up and setup; a busy gym may
                  add to it.
                </p>
              ) : null}
            </div>
          </>
        )}

        <FieldError message={dayError} testId={`day-error-${dayIndex}`} />
      </section>
    </li>
  );
}
