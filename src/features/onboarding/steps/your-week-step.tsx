"use client";

import { useWatch, type UseFormReturn } from "react-hook-form";

import { FieldError, Row, Section, Segmented, Stepper } from "@/components/controls";
import { TrainingScheduleFields } from "@/features/onboarding/training-schedule-fields";
import { EFFORT_SCALE_LABELS } from "@/lib/onboarding/labels";
import {
  EFFORT_SCALES,
  MAX_WORKOUT_MINUTES,
  MIN_WORKOUT_MINUTES,
  type Onboarding,
  type OnboardingInput,
} from "@/lib/onboarding/profile";

/**
 * The week the plan is built into: how effort is recorded, which days are
 * available, how many of them are trained and how long a session may run.
 */

const EFFORT_OPTIONS = EFFORT_SCALES.map((scale) => ({
  value: scale,
  label: scale.toUpperCase(),
}));

/** The session stepper moves in five-minute steps; the field still takes any minute. */
const MINUTES_STEP = 5;

export function YourWeekStep({
  form,
  refused,
}: {
  form: UseFormReturn<OnboardingInput, unknown, Onboarding>;
  refused: boolean;
}) {
  const effortScale = useWatch({ control: form.control, name: "effortScale" });
  const availableDays = useWatch({ control: form.control, name: "availableDays" });
  const workoutsPerWeek = useWatch({ control: form.control, name: "workoutsPerWeek" });
  const maxMinutes = useWatch({ control: form.control, name: "maxWorkoutMinutes" });

  const write = { shouldValidate: form.formState.isSubmitted || refused };
  const errors = form.formState.errors;

  return (
    <>
      <Section
        title="How you log"
        footer={
          <>
            <FieldError
              message={errors.effortScale?.message}
              testId="effort-scale-error"
            />
            Switching later changes the labels, not the numbers you have logged.
          </>
        }
      >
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

      <TrainingScheduleFields
        availableDays={availableDays}
        workoutsPerWeek={workoutsPerWeek}
        onDaysChange={(days) => {
          form.setValue("availableDays", days, write);
          if (write.shouldValidate) void form.trigger("workoutsPerWeek");
        }}
        onFrequencyChange={(count) => form.setValue("workoutsPerWeek", count, write)}
        dayError={errors.availableDays?.message}
        frequencyError={errors.workoutsPerWeek?.message}
      />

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
            onChange={(value) => form.setValue("maxWorkoutMinutes", value ?? 0, write)}
          />
        </Row>
      </Section>
    </>
  );
}
