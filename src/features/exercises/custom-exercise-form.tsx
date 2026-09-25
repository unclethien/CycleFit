/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/sheets.jsx, customExSheet — the name field and body-part chips),
 * licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: a route rather than a
 * sheet, validated by the shared Zod schema and posted to the server; the
 * chips pick taxonomy muscles and equipment, and a row picks the modality.
 */
"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";

import { Button, SelectRow, TextField } from "@/components/controls";
import { Icon } from "@/components/icon";
import {
  createCustomExerciseSchema,
  MAX_CUSTOM_EXERCISE_NAME_LENGTH,
  type CreateCustomExercise,
  type CreateCustomExerciseInput,
} from "@/lib/exercises/custom-exercise";
import { EXERCISE_MODALITIES } from "@/lib/exercises/list-params";
import {
  importReturnHref,
  importRunHref,
  type ImportReturnContext,
} from "@/lib/imports/client";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { fetchJson } from "@/lib/query/fetch-json";
import { exerciseKeys, importKeys } from "@/lib/query/keys";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * Create a custom exercise.
 *
 * The workbook can only produce strength, bodyweight and isometric exercises,
 * so without this form the timed, distance and cardio logging UIs would have
 * nothing to log. That is the reason it exists, and the reason the modality
 * picker offers all six rather than the three the catalog contains.
 *
 * Validation runs through `createCustomExerciseSchema` — the same module the
 * Route Handler validates with (FRONTEND_DATA_ARCHITECTURE.md §6). The client
 * copy is a courtesy to the person typing; the server's is the one that counts,
 * and they cannot drift because there is only one.
 *
 * Opened from a workout import for a name the library has never heard of, the
 * page hands over `importReturn`, which it only does once the server has
 * confirmed the run is the reader's. The form is otherwise the same form: the
 * name starts as the file spelled it, and back, cancel and a created exercise
 * all lead to that run. Every one of those addresses is built from the run id
 * and the name, never taken from the link, and creating the exercise answers
 * nothing — the import screen offers it, and the person chooses.
 */

const MODALITY_LABELS: Record<(typeof EXERCISE_MODALITIES)[number], string> = {
  strength: "Strength — load and reps",
  bodyweight: "Bodyweight — reps",
  timed: "Timed — seconds",
  distance: "Distance — metres",
  cardio: "Cardio — time and distance",
  isometric: "Isometric — hold",
};

const MODALITY_OPTIONS = EXERCISE_MODALITIES.map((modality) => ({
  value: modality,
  label: MODALITY_LABELS[modality],
}));

export function CustomExerciseForm({
  taxonomy,
  importReturn = null,
}: {
  taxonomy: ExerciseTaxonomy;
  importReturn?: ImportReturnContext | null;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const backHref =
    importReturn === null ? "/library" : importRunHref(importReturn.runId);

  const form = useForm<CreateCustomExerciseInput, unknown, CreateCustomExercise>({
    resolver: zodResolver(createCustomExerciseSchema),
    defaultValues: {
      name:
        importReturn === null
          ? ""
          : importReturn.sourceName.slice(0, MAX_CUSTOM_EXERCISE_NAME_LENGTH),
      modality: "strength",
      muscleSlugs: [],
      equipmentSlugs: [],
    },
  });

  /**
   * `useWatch`, not `form.watch()`. The latter subscribes outside React's
   * knowledge, which the React Compiler cannot memoize safely — it re-renders
   * this component on every field change, including keystrokes in the name
   * input that the chip lists do not care about.
   */
  const modality = useWatch({ control: form.control, name: "modality" });
  const muscleSlugs = useWatch({ control: form.control, name: "muscleSlugs" });
  const equipmentSlugs = useWatch({ control: form.control, name: "equipmentSlugs" });

  const create = useMutation({
    mutationFn: (input: CreateCustomExercise) =>
      fetchJson<{ slug: string; id: string }>("/api/exercises", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: (created) => {
      // A new row can appear on any page of any filter, so the lists go as a
      // group (§3). Details are untouched — none of them changed.
      void queryClient.invalidateQueries({ queryKey: exerciseKeys.lists() });

      if (importReturn === null) {
        router.push(`/library/${created.slug}`);
        return;
      }

      // The run's suggestions may now include this exercise. Replaced, not
      // pushed: back from the run should not reopen a form already submitted.
      void queryClient.invalidateQueries({
        queryKey: importKeys.run(importReturn.runId),
      });
      router.replace(importReturnHref(importReturn, created.id));
    },
  });

  /**
   * Chips and the modality row write through `setValue` rather than being
   * registered inputs.
   *
   * A checkbox group under `register` reports `false` rather than `[]` when
   * nothing is ticked, which the schema then rejects with a type error instead
   * of the "pick at least one muscle" the user needs to read.
   */
  function toggle(field: "muscleSlugs" | "equipmentSlugs", slug: string): void {
    const current = form.getValues(field);
    const next = current.includes(slug)
      ? current.filter((entry) => entry !== slug)
      : [...current, slug];

    form.setValue(field, next, { shouldValidate: form.formState.isSubmitted });
  }

  const errors = form.formState.errors;

  return (
    <main className="page">
      <div className="hdr back">
        <Link
          href={backHref}
          className="iconbtn"
          aria-label={importReturn === null ? "Back to library" : "Back to the import"}
          data-testid="new-exercise-back"
        >
          <Icon name="chevronLeft" />
        </Link>
        <div className="grow">
          <h1>New exercise</h1>
          {importReturn === null ? (
            <div className="sub">Something the catalog does not have</div>
          ) : (
            <div className="sub" data-testid="new-exercise-import-note">
              For &ldquo;{importReturn.sourceName}&rdquo; from your import
            </div>
          )}
        </div>
      </div>

      <form
        noValidate
        onSubmit={(event) => {
          // The `.catch` discards the rejection at this call site only; the
          // mutation's own `isError`/`error` still drive the message below.
          // Without it the rejected promise escapes as an unhandled rejection.
          void form.handleSubmit((values) =>
            create.mutateAsync(values).catch(() => undefined),
          )(event);
        }}
      >
        <section className="card">
          <div className="q">
            <label className="lbl" htmlFor="exercise-name-input">
              Name
            </label>
            <TextField
              id="exercise-name-input"
              type="text"
              maxLength={MAX_CUSTOM_EXERCISE_NAME_LENGTH}
              placeholder="e.g. Rowing Machine Intervals"
              data-testid="exercise-name-input"
              aria-invalid={errors.name ? "true" : "false"}
              {...form.register("name")}
            />
            {errors.name?.message ? (
              <p className="small err" role="alert" data-testid="name-error">
                {errors.name.message}
              </p>
            ) : null}
          </div>

          <div className="q">
            <span className="lbl">How is it measured?</span>
            <div className="sect-b">
              <SelectRow
                title="Measured as"
                value={modality}
                options={MODALITY_OPTIONS}
                onChange={(value) =>
                  form.setValue("modality", value, {
                    shouldValidate: form.formState.isSubmitted,
                  })
                }
                sheetTitle="How is it measured?"
                testId="modality"
              />
            </div>
            {errors.modality?.message ? (
              <p className="small err" role="alert" data-testid="modality-error">
                {errors.modality.message}
              </p>
            ) : null}
          </div>
        </section>

        <h4 className="sec">Muscles</h4>
        <div className="chips wrap" data-testid="muscle-chips">
          {taxonomy.muscles.map((muscle) => {
            const on = muscleSlugs.includes(muscle.slug);
            return (
              <button
                key={muscle.slug}
                type="button"
                className={on ? "chip on" : "chip"}
                aria-pressed={on}
                onClick={() => toggle("muscleSlugs", muscle.slug)}
                data-testid={`pick-muscle-${muscle.slug}`}
              >
                {muscle.parentId === null ? `${muscle.name} (group)` : muscle.name}
              </button>
            );
          })}
        </div>
        {errors.muscleSlugs?.message ? (
          <p className="small err" role="alert" data-testid="muscle-error">
            {errors.muscleSlugs.message}
          </p>
        ) : null}

        <h4 className="sec">Equipment (optional)</h4>
        <div className="chips wrap" data-testid="equipment-chips">
          {taxonomy.equipment.map((item) => {
            const on = equipmentSlugs.includes(item.slug);
            return (
              <button
                key={item.slug}
                type="button"
                className={on ? "chip on" : "chip"}
                aria-pressed={on}
                onClick={() => toggle("equipmentSlugs", item.slug)}
                data-testid={`pick-equipment-${item.slug}`}
              >
                {item.name}
              </button>
            );
          })}
        </div>
        {errors.equipmentSlugs?.message ? (
          <p className="small err" role="alert" data-testid="equipment-error">
            {errors.equipmentSlugs.message}
          </p>
        ) : null}

        {create.isError && !isStaleAccountError(create.error) ? (
          <p className="small err" role="alert" data-testid="submit-error">
            {create.error.message}
          </p>
        ) : null}

        <Button
          variant="primary"
          type="submit"
          className="formsubmit"
          disabled={create.isPending}
          data-testid="create-exercise"
        >
          {create.isPending ? "Creating…" : "Create exercise"}
        </Button>

        {importReturn === null ? null : (
          <Link
            href={backHref}
            className="btn ghost formsubmit"
            data-testid="new-exercise-cancel"
          >
            Cancel
          </Link>
        )}
      </form>
    </main>
  );
}
