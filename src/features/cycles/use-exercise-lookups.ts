"use client";

import { useState } from "react";

import type { EditableCycle } from "@/server/repositories/cycle-editor";

/** Where a seeded load came from. */
type LoadNote = NonNullable<
  EditableCycle["days"][number]["exercises"][number]["loadSourceNote"]
>;

/** An exercise as the picker hands it back, with the columns the editor keeps. */
export type NamedExercise = {
  id: string;
  name: string;
  laterality?: string | null;
  modality?: string | null;
  assisted?: boolean | undefined;
  primaryPatternSlug?: string | null;
};

/**
 * What the editor knows about each exercise on the plan, beside the plan itself.
 *
 * The plan carries only ids, which is what the tables store. So a saved cycle
 * reads as exercise names rather than uuids, the day cards know whether a set is
 * one line or a pair, and the settings sheet knows the catalog's modality and
 * movement pattern to decide which progression rules an exercise can carry, and
 * whether it takes a load at all. All
 * are seeded from the server's join and added to as the picker resolves new
 * exercises.
 */
export function useExerciseLookups(cycle: EditableCycle | undefined): {
  exerciseNames: Map<string, string>;
  lateralities: Map<string, string | null>;
  modalities: Map<string, string | null>;
  /** Which exercises record assistance rather than a load. */
  assisteds: Map<string, boolean>;
  patternSlugs: Map<string, string | null>;
  /** Where each seeded load came from, as the server read it when the plan loaded. */
  loadNotes: Map<string, LoadNote>;
  nameExercise: (exercise: NamedExercise) => void;
} {
  const [exerciseNames, setExerciseNames] = useState<Map<string, string>>(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) => [exercise.exerciseId, exercise.exerciseName] as const,
          ),
        ),
      ),
  );

  const [lateralities, setLateralities] = useState(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) => [exercise.exerciseId, exercise.laterality ?? null] as const,
          ),
        ),
      ),
  );

  const [modalities, setModalities] = useState(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) => [exercise.exerciseId, exercise.modality ?? null] as const,
          ),
        ),
      ),
  );

  const [assisteds, setAssisteds] = useState(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) => [exercise.exerciseId, exercise.assisted === true] as const,
          ),
        ),
      ),
  );

  const loadNotes = new Map(
    (cycle?.days ?? []).flatMap((day) =>
      day.exercises.flatMap((exercise) =>
        exercise.loadSourceNote
          ? [[exercise.id, exercise.loadSourceNote] as const]
          : [],
      ),
    ),
  );

  const [patternSlugs, setPatternSlugs] = useState(
    () =>
      new Map(
        (cycle?.days ?? []).flatMap((day) =>
          day.exercises.map(
            (exercise) =>
              [exercise.exerciseId, exercise.primaryPatternSlug ?? null] as const,
          ),
        ),
      ),
  );

  function nameExercise(exercise: NamedExercise): void {
    setExerciseNames((current) => new Map(current).set(exercise.id, exercise.name));
    setLateralities((current) =>
      new Map(current).set(exercise.id, exercise.laterality ?? null),
    );
    setModalities((current) =>
      new Map(current).set(exercise.id, exercise.modality ?? null),
    );
    setAssisteds((current) =>
      new Map(current).set(exercise.id, exercise.assisted === true),
    );
    setPatternSlugs((current) =>
      new Map(current).set(exercise.id, exercise.primaryPatternSlug ?? null),
    );
  }

  return {
    exerciseNames,
    lateralities,
    modalities,
    assisteds,
    patternSlugs,
    loadNotes,
    nameExercise,
  };
}
