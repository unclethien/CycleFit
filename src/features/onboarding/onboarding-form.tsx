/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Settings.jsx, the section-and-row layout with inline
 * segmented controls and steppers, and frontend/src/components/ui.jsx
 * `SelectRow` for the checked option list), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: the rows are bound to a React Hook Form validated by the
 * onboarding schema and saved with one explicit PUT; the questions, the day
 * chips, the equipment picker and the restrictions are CycleFit's own.
 */
"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFieldArray, useForm, useWatch } from "react-hook-form";

import {
  Button,
  FieldError,
  Row,
  Section,
  Segmented,
  SelectRow,
  Stepper,
  TextField,
} from "@/components/controls";
import { Icon } from "@/components/icon";
import { EquipmentPicker } from "@/features/onboarding/equipment-picker";
import { useGenerateFirstCycle } from "@/lib/cycles/generate";
import {
  EFFORT_SCALE_LABELS,
  NOVELTY_PREFERENCE_LABELS,
  TRAINING_EXPERIENCE_LABELS,
  UNIT_SYSTEM_LABELS,
  type ChoiceLabel,
} from "@/lib/onboarding/labels";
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
import type { EquipmentOption } from "@/server/repositories/taxonomy";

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

const UNIT_OPTIONS = UNIT_SYSTEMS.map((unit) => ({
  value: unit,
  label: unit === "metric" ? "kg" : "lb",
}));

const EFFORT_OPTIONS = EFFORT_SCALES.map((scale) => ({
  value: scale,
  label: scale.toUpperCase(),
}));

/** The session stepper moves in five-minute steps; the field still takes any minute. */
const MINUTES_STEP = 5;

const NO_PATTERN = "";

export type OnboardingCatalogs = {
  equipment: EquipmentOption[];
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
  const unitSystem = useWatch({ control: form.control, name: "unitSystem" });
  const effortScale = useWatch({ control: form.control, name: "effortScale" });
  const experience = useWatch({ control: form.control, name: "trainingExperience" });
  const novelty = useWatch({ control: form.control, name: "noveltyPreference" });
  const availableDays = useWatch({ control: form.control, name: "availableDays" });
  const maxMinutes = useWatch({ control: form.control, name: "maxWorkoutMinutes" });
  const equipmentSlugs = useWatch({ control: form.control, name: "equipmentSlugs" });
  const restrictionValues = useWatch({ control: form.control, name: "restrictions" });

  const restrictions = useFieldArray({ control: form.control, name: "restrictions" });

  const generate = useGenerateFirstCycle();

  /**
   * Where a saved profile lands the user.
   *
   * Answering the questions is the whole input a first cycle needs, so someone
   * who has no cycle yet gets one written and opens on it to review
   * (docs/AI_SAFETY.md: a generated plan is a proposal, not a schedule). Anyone
   * who already has cycles came here to change their answers, not to be handed
   * another plan, so they go to today as before.
   */
  async function landAfterSaving(): Promise<void> {
    const { cycles } = await fetchJson<{ cycles: unknown[] }>("/api/cycles");

    if (cycles.length > 0) {
      router.push("/today");
      return;
    }

    const generated = await generate.mutateAsync({});
    router.push(`/plan/${generated.cycleId}`);
  }

  const land = useMutation({ mutationFn: landAfterSaving });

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
      // Landing runs as its own mutation so its slower, failable half reports
      // separately: the profile is already saved and must not read as lost.
      land.mutate();
    },
  });

  const busy = save.isPending || land.isPending;

  // Controls write through `setValue`: none of them is a native input that
  // `register` could own. Validating only after the first submit keeps the
  // errors quiet while the form is still being filled in.
  const write = { shouldValidate: form.formState.isSubmitted };
  const errors = form.formState.errors;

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
    form.setValue("availableDays", next, write);
  }

  const patternOptions = [
    { value: NO_PATTERN, label: "No specific pattern" },
    ...catalogs.movementPatterns.map((pattern) => ({
      value: pattern.slug,
      label: pattern.name,
    })),
  ];

  return (
    <main className="page">
      <div className="hdr">
        <div>
          <h1>
            {state.onboardedAt === null ? "Set up CycleFit" : "Your training setup"}
          </h1>
          <div className="sub">
            Enough to plan a cycle around you. You can change any of it later in{" "}
            <Link href="/settings">Settings</Link>.
          </div>
        </div>
      </div>

      <form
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
        <div className="card">
          <div className="q">
            <label className="lbl" htmlFor="primary-goal">
              What are you training for?
            </label>
            <TextField
              id="primary-goal"
              type="text"
              maxLength={MAX_GOAL_LENGTH}
              placeholder="e.g. Squat 405, or just feel stronger"
              data-testid="goal-input"
              aria-invalid={errors.primaryGoal ? "true" : "false"}
              {...form.register("primaryGoal")}
            />
          </div>
          <FieldError message={errors.primaryGoal?.message} testId="goal-error" />
        </div>

        <ChoiceSection
          title="How long have you been training?"
          testId="experience-select"
          options={TRAINING_EXPERIENCES.map((level) => ({
            value: level,
            ...TRAINING_EXPERIENCE_LABELS[level],
          }))}
          value={experience}
          onChange={(value) => form.setValue("trainingExperience", value, write)}
          error={errors.trainingExperience?.message}
        />

        <Section
          title="How you log"
          footer={
            <>
              <FieldError
                message={errors.unitSystem?.message}
                testId="unit-system-error"
              />
              <FieldError
                message={errors.effortScale?.message}
                testId="effort-scale-error"
              />
              Switching later changes the labels, not the numbers you have logged.
            </>
          }
        >
          <Row
            icon="scale"
            iconTint="var(--teal)"
            title="Units"
            subtitle={UNIT_SYSTEM_LABELS[unitSystem]}
          >
            <Segmented
              className="seg-inline"
              aria-label="Units"
              testId="unit-system"
              options={UNIT_OPTIONS}
              value={unitSystem}
              onChange={(value) => form.setValue("unitSystem", value, write)}
            />
          </Row>
          <Row
            icon="flame"
            iconTint="var(--purple)"
            title="Effort per set"
            subtitle={EFFORT_SCALE_LABELS[effortScale]}
          >
            <Segmented
              className="seg-inline"
              aria-label="Effort per set"
              testId="effort-scale"
              options={EFFORT_OPTIONS}
              value={effortScale}
              onChange={(value) => form.setValue("effortScale", value, write)}
            />
          </Row>
        </Section>

        <section className="sect" role="group" aria-label="Which days can you train?">
          <h2 className="sect-t">Which days can you train?</h2>
          <div className="chips wrap">
            {DAY_LABELS.map((label, day) => {
              const on = availableDays.includes(day);
              return (
                <button
                  key={label}
                  type="button"
                  className={on ? "chip on" : "chip"}
                  aria-pressed={on}
                  aria-label={label}
                  onClick={() => toggleDay(day)}
                  data-testid={`pick-day-${String(day)}`}
                >
                  {label.slice(0, 3)}
                </button>
              );
            })}
          </div>
          <p className="sect-f">
            <FieldError message={errors.availableDays?.message} testId="day-error" />
            {errors.availableDays
              ? null
              : "At least two; the plan spreads the work over them."}
          </p>
        </section>

        <Section
          title="How long is a session?"
          footer={
            errors.maxWorkoutMinutes ? (
              <FieldError
                message={errors.maxWorkoutMinutes.message}
                testId="max-minutes-error"
              />
            ) : (
              `Between ${String(MIN_WORKOUT_MINUTES)} and ${String(MAX_WORKOUT_MINUTES)} minutes, warm-up included.`
            )
          }
        >
          <Row icon="timer" iconTint="var(--orange)" title="Session length">
            <Stepper
              ariaLabel="Session length, in minutes"
              unit="min"
              step={MINUTES_STEP}
              decimal={false}
              testId="max-minutes-input"
              value={maxMinutes}
              onChange={(value) =>
                form.setValue("maxWorkoutMinutes", value ?? 0, write)
              }
            />
          </Row>
        </Section>

        <EquipmentPicker
          catalog={catalogs.equipment}
          selected={equipmentSlugs}
          onChange={(slugs) => form.setValue("equipmentSlugs", slugs, write)}
          error={errors.equipmentSlugs?.message}
        />

        <ChoiceSection
          title="How much variety do you want?"
          testId="novelty-select"
          options={NOVELTY_PREFERENCES.map((preference) => ({
            value: preference,
            ...NOVELTY_PREFERENCE_LABELS[preference],
          }))}
          value={novelty}
          onChange={(value) => form.setValue("noveltyPreference", value, write)}
          error={errors.noveltyPreference?.message}
        />

        <Section
          title="Anything you need to avoid?"
          footer="Movements to keep out of your plans. Leave it empty if there are none."
        >
          {restrictions.fields.map((field, index) => (
            <div key={field.id} className="restriction">
              <div className="lrow col">
                <TextField
                  type="text"
                  maxLength={MAX_RESTRICTION_LENGTH}
                  placeholder="e.g. no overhead pressing"
                  aria-label={`Restriction ${String(index + 1)}`}
                  data-testid={`restriction-description-${String(index)}`}
                  {...form.register(`restrictions.${index}.description`)}
                />
                <FieldError
                  message={errors.restrictions?.[index]?.description?.message}
                  testId={`restriction-error-${String(index)}`}
                />
              </div>
              <SelectRow
                title="Movement pattern"
                sheetTitle="Which movement does this rule out?"
                value={restrictionValues?.[index]?.movementPatternSlug ?? NO_PATTERN}
                options={patternOptions}
                onChange={(value) =>
                  // An empty choice must reach the schema as an absent optional
                  // rather than as "", which the slug regex would reject with a
                  // message about lowercase characters.
                  form.setValue(
                    `restrictions.${index}.movementPatternSlug`,
                    value === NO_PATTERN ? undefined : value,
                    write,
                  )
                }
                testId={`restriction-pattern-${String(index)}`}
              />
              <Row
                icon="trash"
                iconTint="var(--red)"
                title="Remove this restriction"
                danger
                onClick={() => restrictions.remove(index)}
                testId={`remove-restriction-${String(index)}`}
              />
            </div>
          ))}
          {restrictions.fields.length < MAX_RESTRICTIONS ? (
            <Row
              icon="plus"
              iconTint="var(--green)"
              title="Add a restriction"
              onClick={() => restrictions.append({ description: "" })}
              testId="add-restriction"
            />
          ) : null}
        </Section>

        {save.isError ? (
          <p className="small err" role="alert" data-testid="submit-error">
            {save.error.message}
          </p>
        ) : null}

        {land.isError ? (
          <p className="small err" role="alert" data-testid="planning-error">
            {land.error.message} Your answers are saved —{" "}
            <Link href="/plan/new">plan manually</Link> instead.
          </p>
        ) : null}

        <Button
          variant="primary"
          type="submit"
          className="formsubmit"
          disabled={busy}
          data-testid="save-onboarding"
        >
          {land.isPending
            ? "Planning your first cycle…"
            : save.isPending
              ? "Saving…"
              : "Save and continue"}
        </Button>
      </form>
    </main>
  );
}

/**
 * One choice among a few, each explained, every explanation visible at once:
 * the option shapes the programme, so a person should not have to open a sheet
 * to compare them. Pressed buttons rather than radios: each is its own tab
 * stop and there is no arrow-key movement, so the group should not announce
 * itself as a radio group.
 */
function ChoiceSection<Value extends string>({
  title,
  testId,
  options,
  value,
  onChange,
  error,
}: {
  title: string;
  testId: string;
  options: (ChoiceLabel & { value: Value })[];
  value: Value | undefined;
  onChange: (value: Value) => void;
  error?: string | undefined;
}) {
  return (
    <section className="sect" role="group" aria-label={title} data-testid={testId}>
      <h2 className="sect-t">{title}</h2>
      <div className="sect-b">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              className="lrow tap"
              aria-pressed={selected}
              onClick={() => onChange(option.value)}
              data-testid={`${testId}-${option.value}`}
            >
              <span className="lrow-m">
                <span className="lrow-t">{option.label}</span>
                <span className="lrow-s">{option.description}</span>
              </span>
              {selected ? <Icon name="check" className="lrow-k" /> : null}
            </button>
          );
        })}
      </div>
      <FieldError message={error} testId={`${testId}-error`} />
    </section>
  );
}
