"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useForm, useWatch, type FieldErrors } from "react-hook-form";

import { Icon } from "@/components/icon";
import { Button, FieldError, Row, SelectRow, Switch, TextField } from "@/components/nx";
import {
  createCustomExerciseSchema,
  MAX_CUSTOM_EXERCISE_NAME_LENGTH,
  type CreateCustomExercise,
  type CreateCustomExerciseInput,
  isAssistableModality,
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
 * `/library/new`: an exercise the catalog does not have.
 *
 * The workbook only yields strength, bodyweight and isometric movements, so
 * this form is how timed, distance and cardio exercises come to exist at all,
 * which is why it offers all six modalities.
 *
 * It validates with `createCustomExerciseSchema`, the module the route handler
 * validates with (FRONTEND_DATA_ARCHITECTURE.md §6): the copy here helps the
 * person typing, the server's copy decides, and there is only one to drift.
 *
 * Opened from a workout import for a name the library does not know, the page
 * passes `importReturn`, and only once the server has confirmed the run is the
 * reader's. Then the name starts as the file spelled it, and back, cancel and
 * a created exercise all return to that run, by addresses built from the run
 * id and the name, never read from the link. Creating the exercise answers
 * nothing in the import: the import screen offers it and the reader chooses.
 */

const MODALITY_LABELS: Record<(typeof EXERCISE_MODALITIES)[number], string> = {
  strength: "Strength (load and reps)",
  bodyweight: "Bodyweight (reps)",
  timed: "Timed (seconds)",
  distance: "Distance (metres)",
  cardio: "Cardio (time and distance)",
  isometric: "Isometric (hold)",
};

const MODALITY_OPTIONS = EXERCISE_MODALITIES.map((value) => ({
  value,
  label: MODALITY_LABELS[value],
}));

type SlugField = "muscleSlugs" | "equipmentSlugs";

export function CustomExerciseForm({
  taxonomy,
  importReturn = null,
}: {
  taxonomy: ExerciseTaxonomy;
  importReturn?: ImportReturnContext | null;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const fromImport = importReturn !== null;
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
      assisted: false,
    },
  });

  // `useWatch` rather than `form.watch()`: the latter subscribes behind
  // React's back, which the compiler cannot memoise, so every keystroke in the
  // name would re-render the pick lists too.
  const modality = useWatch({ control: form.control, name: "modality" });
  const assisted = useWatch({ control: form.control, name: "assisted" }) ?? false;
  const muscleSlugs = useWatch({ control: form.control, name: "muscleSlugs" });
  const equipmentSlugs = useWatch({ control: form.control, name: "equipmentSlugs" });

  const create = useMutation({
    mutationFn: (input: CreateCustomExercise) =>
      fetchJson<{ slug: string; id: string }>("/api/exercises", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: (created) => {
      // The new row can land on any page of any filter, so every list goes
      // (§3). No detail changed.
      void queryClient.invalidateQueries({ queryKey: exerciseKeys.lists() });

      if (importReturn === null) {
        router.push(`/library/${created.slug}`);
        return;
      }
      // The run's suggestions can now include it. Replaced, so Back from the
      // run does not reopen a form that was already sent.
      void queryClient.invalidateQueries({
        queryKey: importKeys.run(importReturn.runId),
      });
      router.replace(importReturnHref(importReturn, created.id));
    },
  });

  // The picks and the modality are set by hand rather than registered: an
  // unticked checkbox group registers as `false`, not `[]`, and the schema
  // would answer with a type error instead of "pick at least one muscle".
  const flip = (field: SlugField, slug: string) => {
    const current = form.getValues(field);
    form.setValue(
      field,
      current.includes(slug) ? current.filter((s) => s !== slug) : [...current, slug],
      { shouldValidate: form.formState.isSubmitted },
    );
  };

  const errors = form.formState.errors;
  const muscleField = useRef<HTMLDivElement>(null);

  const focusMuscles = useRef(false);

  // The name is a registered input, so the form focuses it itself. The muscle
  // picks are set by hand and cannot be: when they are the only thing wrong,
  // focus moves to their field, which brings its message into view.
  const onInvalid = (invalid: FieldErrors<CreateCustomExerciseInput>) => {
    if (invalid.name === undefined && invalid.muscleSlugs !== undefined) {
      focusMuscles.current = true;
    }
  };

  // Focus waits for the render that draws the message and ties it to the
  // field, so a screen reader reads it as focus lands.
  const muscleError = errors.muscleSlugs?.message;
  useEffect(() => {
    if (focusMuscles.current && muscleError !== undefined) {
      focusMuscles.current = false;
      muscleField.current?.focus();
    }
  });

  return (
    <main className="nx-page">
      <header className="nx-pagehdr nx-exhdr">
        <Link
          href={backHref}
          className="nx-iconbtn"
          aria-label={fromImport ? "Back to the import" : "Back to library"}
          data-testid="new-exercise-back"
        >
          <Icon name="chevronLeft" />
        </Link>
        <div>
          <h1>New exercise</h1>
          {importReturn === null ? (
            <p className="nx-pagehdr-sub">Something the catalog does not have</p>
          ) : (
            <p className="nx-pagehdr-sub" data-testid="new-exercise-import-note">
              For &ldquo;{importReturn.sourceName}&rdquo; from your import
            </p>
          )}
        </div>
      </header>

      <form
        noValidate
        className="grid gap-4"
        onSubmit={(event) => {
          // Swallowed here only: the mutation's own error state still shows
          // the message below, and an unhandled rejection would be noise.
          void form.handleSubmit(
            (values) => create.mutateAsync(values).catch(() => undefined),
            onInvalid,
          )(event);
        }}
      >
        <div className="nx-box">
          <div className="nx-form">
            <div className="nx-field">
              <label className="nx-field-label" htmlFor="exercise-name-input">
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
              <FieldError message={errors.name?.message} testId="name-error" />
            </div>

            <div className="nx-field">
              <span className="nx-field-label">How is it measured?</span>
              <div className="nx-box">
                <SelectRow
                  title="Measured as"
                  value={modality}
                  options={MODALITY_OPTIONS}
                  onChange={(value) => {
                    form.setValue("modality", value, {
                      shouldValidate: form.formState.isSubmitted,
                    });
                    // Assistance only applies where the body is the load, so a
                    // switch left on would be refused when the form is sent.
                    if (!isAssistableModality(value)) form.setValue("assisted", false);
                  }}
                  sheetTitle="How is it measured?"
                  testId="modality"
                />
              </div>
              <FieldError message={errors.modality?.message} testId="modality-error" />
            </div>

            {isAssistableModality(modality) ? (
              <div className="nx-field">
                <div className="nx-box">
                  <Row
                    title="Assisted"
                    subtitle="A band or machine takes weight off. You log the help instead of a load."
                  >
                    <Switch
                      checked={assisted}
                      aria-label="Assisted"
                      data-testid="assisted-switch"
                      onChange={(checked) => form.setValue("assisted", checked)}
                    />
                  </Row>
                </div>
                <FieldError
                  message={errors.assisted?.message}
                  testId="assisted-error"
                />
              </div>
            ) : null}
          </div>
        </div>

        <PickBox
          title="Muscles"
          testId="muscle-chips"
          pickPrefix="pick-muscle"
          options={taxonomy.muscles.map((muscle) => ({
            slug: muscle.slug,
            label: muscle.parentId === null ? `${muscle.name} (group)` : muscle.name,
          }))}
          picked={muscleSlugs}
          onFlip={(slug) => flip("muscleSlugs", slug)}
          error={errors.muscleSlugs?.message}
          errorTestId="muscle-error"
          fieldRef={muscleField}
          fieldTestId="muscle-field"
        />

        <PickBox
          title="Equipment (optional)"
          testId="equipment-chips"
          pickPrefix="pick-equipment"
          options={taxonomy.equipment.map((item) => ({
            slug: item.slug,
            label: item.name,
          }))}
          picked={equipmentSlugs}
          onFlip={(slug) => flip("equipmentSlugs", slug)}
          error={errors.equipmentSlugs?.message}
          errorTestId="equipment-error"
        />

        <FieldError
          message={
            create.isError && !isStaleAccountError(create.error)
              ? create.error.message
              : undefined
          }
          testId="submit-error"
        />

        <div className="grid gap-2">
          <Button
            variant="primary"
            type="submit"
            className="w-full"
            disabled={create.isPending}
            data-testid="create-exercise"
          >
            {create.isPending ? "Creating…" : "Create exercise"}
          </Button>
          {fromImport ? (
            <Link
              href={backHref}
              className="nx-btn w-full"
              data-variant="ghost"
              data-testid="new-exercise-cancel"
            >
              Cancel
            </Link>
          ) : null}
        </div>
      </form>
    </main>
  );
}

/**
 * A box of toggle pills, one per taxonomy entry. Each pill is a pressed or
 * unpressed button; the ticked ones fill with the ramp's quiet green and a check.
 *
 * Its message sits under the heading, before the pills: a list of fifty
 * muscles would push one placed after it off the screen, and the form would
 * seem to ignore the press. The box itself can take focus, so a refused
 * submit can lead the reader to it.
 */
function PickBox({
  title,
  testId,
  pickPrefix,
  options,
  picked,
  onFlip,
  error,
  errorTestId,
  fieldRef,
  fieldTestId,
}: {
  title: string;
  testId: string;
  pickPrefix: string;
  options: { slug: string; label: string }[];
  picked: readonly string[];
  onFlip: (slug: string) => void;
  error: string | undefined;
  errorTestId: string;
  fieldRef?: React.Ref<HTMLDivElement>;
  fieldTestId?: string;
}) {
  const headingId = `${testId}-heading`;
  const errorId = `${testId}-error`;
  return (
    <section>
      <div
        ref={fieldRef}
        className="nx-box nx-pickfield"
        role="group"
        tabIndex={-1}
        aria-labelledby={headingId}
        aria-describedby={error ? errorId : undefined}
        data-testid={fieldTestId}
      >
        <h2 className="nx-box-head" id={headingId}>
          {title}
        </h2>
        <FieldError message={error} testId={errorTestId} id={errorId} />
        <div className="nx-picks" data-testid={testId}>
          {options.map((option) => {
            const on = picked.includes(option.slug);
            return (
              <button
                key={option.slug}
                type="button"
                className="nx-pick"
                aria-pressed={on}
                onClick={() => onFlip(option.slug)}
                data-testid={`${pickPrefix}-${option.slug}`}
              >
                <span>
                  {on ? <Icon name="check" /> : null}
                  {option.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
