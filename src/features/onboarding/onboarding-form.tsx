"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useFieldArray, useForm, useWatch } from "react-hook-form";

import { ChipField, FieldError } from "@/features/forms/fields";
import {
  EFFORT_SCALES,
  MAX_GOAL_LENGTH,
  MAX_RESTRICTION_LENGTH,
  MAX_RESTRICTIONS,
  MAX_WORKOUT_MINUTES,
  MIN_WORKOUT_MINUTES,
  NOVELTY_PREFERENCES,
  onboardingSchema,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
  type Onboarding,
  type OnboardingInput,
} from "@/lib/onboarding/profile";
import { fetchJson } from "@/lib/query/fetch-json";
import { onboardingKeys } from "@/lib/query/keys";
import type { OnboardingState } from "@/server/repositories/profile";

/**
 * Onboarding (PRODUCT_SPEC §1 journey 3, FRONTEND_DATA_ARCHITECTURE.md §6).
 *
 * One form with sections rather than a wizard. The phase file keeps onboarding
 * minimal, a wizard is step-state machinery this does not need, and a single
 * submit is what makes the write idempotent — `PUT` replaces the whole answer,
 * so a half-finished wizard could never leave a half-written profile.
 *
 * Validation runs through `onboardingSchema`, the same module the Route Handler
 * re-validates with (§6). The client copy is a courtesy to the person typing;
 * the server's is the one that counts, and they cannot drift because there is
 * only one.
 */

const DAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const EFFORT_SCALE_LABELS: Record<(typeof EFFORT_SCALES)[number], string> = {
  rir: "RIR — reps left in the tank",
  rpe: "RPE — rating of perceived exertion",
};

const INPUT_CLASS =
  "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3";

export type OnboardingCatalogs = {
  equipment: { id: string; name: string; slug: string }[];
  movementPatterns: { id: string; name: string; slug: string }[];
};

export function OnboardingForm({
  state,
  catalogs,
}: {
  state: OnboardingState;
  catalogs: OnboardingCatalogs;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const form = useForm<OnboardingInput, unknown, Onboarding>({
    resolver: zodResolver(onboardingSchema),
    // Seeded from what was saved last time so re-opening onboarding edits the
    // existing answers. A blank form here would submit blanks over them.
    defaultValues: {
      unitSystem: state.unitSystem,
      effortScale: state.effortScale,
      noveltyPreference: state.noveltyPreference,
      primaryGoal: state.primaryGoal ?? "",
      trainingExperience: state.trainingExperience ?? "beginner",
      availableDays: state.availableDays ?? [],
      maxWorkoutMinutes: state.maxWorkoutMinutes ?? 60,
      equipmentSlugs: state.equipmentSlugs,
      restrictions: state.restrictions.map((restriction) => ({
        description: restriction.description,
        ...(restriction.movementPatternSlug === null
          ? {}
          : { movementPatternSlug: restriction.movementPatternSlug }),
      })),
    },
  });

  /**
   * `useWatch`, not `form.watch()` — the latter subscribes outside React's
   * knowledge, which the React Compiler cannot memoize safely, re-rendering the
   * whole form on every keystroke in the goal field.
   */
  const availableDays = useWatch({ control: form.control, name: "availableDays" });
  const equipmentSlugs = useWatch({ control: form.control, name: "equipmentSlugs" });

  const restrictions = useFieldArray({ control: form.control, name: "restrictions" });

  const save = useMutation({
    mutationFn: (input: Onboarding) =>
      fetchJson<{ onboardedAt: string }>("/api/onboarding", {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSuccess: (_saved, submitted) => {
      /**
       * Prime the status key rather than only invalidating it.
       *
       * `/today` gates its redirect on this exact query, and an invalidation
       * leaves the stale answer in the cache until the refetch lands — so the
       * screen we are about to push to would read "not onboarded", bounce
       * straight back here, and the user would be stuck in a loop between two
       * screens that each think the other is where they belong.
       */
      queryClient.setQueryData(onboardingKeys.status(), {
        onboarded: true,
        unitSystem: submitted.unitSystem,
      });
      // The full read really is stale — this form is what changed it.
      void queryClient.invalidateQueries({ queryKey: onboardingKeys.state() });
      router.push("/today");
    },
  });

  /**
   * Day chips write through `setValue` rather than being registered checkboxes:
   * a checkbox group under `register` reports `false` rather than `[]` when
   * nothing is ticked, so the schema would answer with a type error instead of
   * the "pick at least two days" the user needs to read.
   */
  function toggleDay(day: number): void {
    const current = form.getValues("availableDays");
    const next = current.includes(day)
      ? current.filter((entry) => entry !== day)
      : [...current, day];

    form.setValue("availableDays", next, {
      shouldValidate: form.formState.isSubmitted,
    });
  }

  function toggleEquipment(slug: string): void {
    const current = form.getValues("equipmentSlugs");
    const next = current.includes(slug)
      ? current.filter((entry) => entry !== slug)
      : [...current, slug];

    form.setValue("equipmentSlugs", next, {
      shouldValidate: form.formState.isSubmitted,
    });
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">
          {state.onboardedAt === null ? "Set up CycleFit" : "Your training setup"}
        </h1>
        <p className="text-sm text-[var(--color-ink-muted)]">
          Enough to plan a cycle around you. You can change any of it later.
        </p>
      </header>

      <form
        className="flex flex-col gap-6"
        noValidate
        data-testid="onboarding-form"
        onSubmit={(event) => {
          // The `.catch` discards the rejection at this call site only; the
          // mutation's own isError/error still drive the message below. Without
          // it the rejected promise escapes as an unhandled rejection.
          void form.handleSubmit((values) =>
            save.mutateAsync(values).catch(() => undefined),
          )(event);
        }}
      >
        <label className="flex flex-col gap-2">
          <span className="text-sm">What are you training for?</span>
          <input
            type="text"
            maxLength={MAX_GOAL_LENGTH}
            data-testid="goal-input"
            aria-invalid={form.formState.errors.primaryGoal ? "true" : "false"}
            className={INPUT_CLASS}
            {...form.register("primaryGoal")}
          />
          <FieldError
            message={form.formState.errors.primaryGoal?.message}
            testId="goal-error"
          />
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-sm">How long have you been training?</span>
          <select
            data-testid="experience-select"
            className={INPUT_CLASS}
            {...form.register("trainingExperience")}
          >
            {TRAINING_EXPERIENCES.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
          <FieldError
            message={form.formState.errors.trainingExperience?.message}
            testId="experience-error"
          />
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-sm">Units</span>
          <select
            data-testid="unit-system-select"
            className={INPUT_CLASS}
            {...form.register("unitSystem")}
          >
            {UNIT_SYSTEMS.map((unit) => (
              <option key={unit} value={unit}>
                {unit === "imperial" ? "Pounds (lb)" : "Kilograms (kg)"}
              </option>
            ))}
          </select>
          <FieldError
            message={form.formState.errors.unitSystem?.message}
            testId="unit-system-error"
          />
        </label>

        <label className="flex flex-col gap-2">
          <span className="text-sm">How do you rate effort?</span>
          <select
            data-testid="effort-scale-select"
            className={INPUT_CLASS}
            {...form.register("effortScale")}
          >
            {EFFORT_SCALES.map((scale) => (
              <option key={scale} value={scale}>
                {EFFORT_SCALE_LABELS[scale]}
              </option>
            ))}
          </select>
          <FieldError
            message={form.formState.errors.effortScale?.message}
            testId="effort-scale-error"
          />
        </label>

        <ChipField
          label="Which days can you train?"
          testId="day"
          options={DAY_LABELS.map((label, day) => ({
            value: String(day),
            label: label.slice(0, 3),
          }))}
          selected={availableDays.map(String)}
          onToggle={(value) => toggleDay(Number(value))}
          error={form.formState.errors.availableDays?.message}
        />

        <label className="flex flex-col gap-2">
          <span className="text-sm">How long is a session, in minutes?</span>
          <input
            type="number"
            inputMode="numeric"
            min={MIN_WORKOUT_MINUTES}
            max={MAX_WORKOUT_MINUTES}
            data-testid="max-minutes-input"
            aria-invalid={form.formState.errors.maxWorkoutMinutes ? "true" : "false"}
            className={INPUT_CLASS}
            {...form.register("maxWorkoutMinutes", { valueAsNumber: true })}
          />
          <FieldError
            message={form.formState.errors.maxWorkoutMinutes?.message}
            testId="max-minutes-error"
          />
        </label>

        <ChipField
          label="What equipment can you reach?"
          testId="equipment"
          options={catalogs.equipment.map((item) => ({
            value: item.slug,
            label: item.name,
          }))}
          selected={equipmentSlugs}
          onToggle={toggleEquipment}
          error={form.formState.errors.equipmentSlugs?.message}
        />

        <label className="flex flex-col gap-2">
          <span className="text-sm">How much variety do you want?</span>
          <select
            data-testid="novelty-select"
            className={INPUT_CLASS}
            {...form.register("noveltyPreference")}
          >
            {NOVELTY_PREFERENCES.map((preference) => (
              <option key={preference} value={preference}>
                {preference}
              </option>
            ))}
          </select>
        </label>

        <fieldset className="flex flex-col gap-3">
          <legend className="text-sm">Anything you need to avoid?</legend>
          <p className="text-sm text-[var(--color-ink-muted)]">
            Movements to keep out of your plans. Leave it empty if there are none.
          </p>

          {restrictions.fields.map((field, index) => (
            <div key={field.id} className="flex flex-col gap-2">
              <input
                type="text"
                maxLength={MAX_RESTRICTION_LENGTH}
                placeholder="e.g. no overhead pressing"
                data-testid={`restriction-description-${index}`}
                className={INPUT_CLASS}
                {...form.register(`restrictions.${index}.description`)}
              />
              <div className="flex gap-2">
                <select
                  data-testid={`restriction-pattern-${index}`}
                  className={`${INPUT_CLASS} flex-1`}
                  {...form.register(`restrictions.${index}.movementPatternSlug`, {
                    // An empty select must reach the schema as an absent optional
                    // rather than as "", which the slug regex would reject with a
                    // message about lowercase characters.
                    setValueAs: (value: string) => (value === "" ? undefined : value),
                  })}
                >
                  <option value="">No specific pattern</option>
                  {catalogs.movementPatterns.map((pattern) => (
                    <option key={pattern.slug} value={pattern.slug}>
                      {pattern.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => restrictions.remove(index)}
                  data-testid={`remove-restriction-${index}`}
                  className="rounded-lg border border-[var(--color-border-subtle)] px-3 text-sm"
                >
                  Remove
                </button>
              </div>
              <FieldError
                message={
                  form.formState.errors.restrictions?.[index]?.description?.message
                }
                testId={`restriction-error-${index}`}
              />
            </div>
          ))}

          {restrictions.fields.length < MAX_RESTRICTIONS ? (
            <button
              type="button"
              onClick={() => restrictions.append({ description: "" })}
              data-testid="add-restriction"
              className="self-start rounded-lg border border-[var(--color-border-subtle)] px-3 py-2 text-sm"
            >
              Add a restriction
            </button>
          ) : null}
        </fieldset>

        {save.isError ? (
          <p className="text-sm text-[var(--color-danger)]" data-testid="submit-error">
            {save.error.message}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={save.isPending}
          data-testid="save-onboarding"
          className="rounded-lg bg-[var(--color-accent)] px-4 py-3 font-medium text-[var(--color-accent-ink)] disabled:opacity-40"
        >
          {save.isPending ? "Saving…" : "Save and continue"}
        </button>
      </form>
    </main>
  );
}
