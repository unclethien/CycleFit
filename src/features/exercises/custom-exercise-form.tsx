"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";

import {
  createCustomExerciseSchema,
  MAX_CUSTOM_EXERCISE_NAME_LENGTH,
  type CreateCustomExercise,
  type CreateCustomExerciseInput,
} from "@/lib/exercises/custom-exercise";
import { EXERCISE_MODALITIES } from "@/lib/exercises/list-params";
import { fetchJson } from "@/lib/query/fetch-json";
import { exerciseKeys } from "@/lib/query/keys";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * Create a custom exercise.
 *
 * The workbook can only produce strength, bodyweight and isometric exercises,
 * so without this form Phase 3's timed, distance and cardio logging UIs would
 * have nothing to log. That is the reason it exists, and the reason the
 * modality select offers all six rather than the three the catalog contains.
 *
 * Validation runs through `createCustomExerciseSchema` — the same module the
 * Route Handler validates with (FRONTEND_DATA_ARCHITECTURE.md §6). The client
 * copy is a courtesy to the person typing; the server's is the one that counts,
 * and they cannot drift because there is only one.
 */

export function CustomExerciseForm({ taxonomy }: { taxonomy: ExerciseTaxonomy }) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const form = useForm<CreateCustomExerciseInput, unknown, CreateCustomExercise>({
    resolver: zodResolver(createCustomExerciseSchema),
    defaultValues: {
      name: "",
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
      router.push(`/library/${created.slug}`);
    },
  });

  /**
   * Chips write through `setValue` rather than being registered checkboxes.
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

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-8">
      <header className="flex flex-col gap-2">
        <Link
          href="/library"
          className="text-sm text-[var(--color-ink-muted)] underline"
        >
          ← Library
        </Link>
        <h1 className="text-2xl font-semibold">New exercise</h1>
      </header>

      <form
        className="flex flex-col gap-5"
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
        <label className="flex flex-col gap-2">
          <span className="text-sm">Name</span>
          <input
            type="text"
            maxLength={MAX_CUSTOM_EXERCISE_NAME_LENGTH}
            data-testid="exercise-name-input"
            aria-invalid={form.formState.errors.name ? "true" : "false"}
            className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
            {...form.register("name")}
          />
          <FieldError
            message={form.formState.errors.name?.message}
            testId="name-error"
          />
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-sm">How is it measured?</span>
          <select
            data-testid="modality-select"
            className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
            {...form.register("modality")}
          >
            {EXERCISE_MODALITIES.map((modality) => (
              <option key={modality} value={modality}>
                {modality}
              </option>
            ))}
          </select>
          <FieldError
            message={form.formState.errors.modality?.message}
            testId="modality-error"
          />
        </label>

        <ChipField
          label="Muscles"
          testId="muscle"
          options={taxonomy.muscles.map((muscle) => ({
            value: muscle.slug,
            label: muscle.parentId === null ? `${muscle.name} (group)` : muscle.name,
          }))}
          selected={muscleSlugs}
          onToggle={(slug) => toggle("muscleSlugs", slug)}
          error={form.formState.errors.muscleSlugs?.message}
        />

        <ChipField
          label="Equipment (optional)"
          testId="equipment"
          options={taxonomy.equipment.map((item) => ({
            value: item.slug,
            label: item.name,
          }))}
          selected={equipmentSlugs}
          onToggle={(slug) => toggle("equipmentSlugs", slug)}
          error={form.formState.errors.equipmentSlugs?.message}
        />

        {create.isError ? (
          <p className="text-sm text-[var(--color-danger)]" data-testid="submit-error">
            {create.error.message}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={create.isPending}
          data-testid="create-exercise"
          className="rounded-lg bg-[var(--color-accent)] px-4 font-medium text-[var(--color-accent-ink)] disabled:opacity-40"
        >
          {create.isPending ? "Creating…" : "Create exercise"}
        </button>
      </form>
    </main>
  );
}

function FieldError({
  message,
  testId,
}: {
  // `| undefined` is explicit because the project runs with
  // exactOptionalPropertyTypes, and every caller passes an error that may be
  // absent rather than omitting the prop.
  message?: string | undefined;
  testId: string;
}) {
  if (!message) return null;

  return (
    <span
      className="text-sm text-[var(--color-danger)]"
      data-testid={testId}
      role="alert"
    >
      {message}
    </span>
  );
}

function ChipField({
  label,
  testId,
  options,
  selected,
  onToggle,
  error,
}: {
  label: string;
  testId: string;
  options: { value: string; label: string }[];
  selected: string[];
  onToggle: (value: string) => void;
  error?: string | undefined;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm">{label}</legend>
      <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
        {options.map((option) => {
          const isSelected = selected.includes(option.value);

          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onToggle(option.value)}
              data-testid={`pick-${testId}-${option.value}`}
              className={`rounded-full border px-3 text-sm ${
                isSelected
                  ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-accent-ink)]"
                  : "border-[var(--color-border-subtle)]"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      <FieldError message={error} testId={`${testId}-error`} />
    </fieldset>
  );
}
