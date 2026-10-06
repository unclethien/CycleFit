"use client";

import { useWatch, type UseFormReturn } from "react-hook-form";

import { FieldError, Row, Section, Segmented, Stepper, Switch } from "@/components/nx";
import {
  CARDIO_BLOCK_MINUTES,
  MIN_MINUTES_FOR_CARDIO,
} from "@/domain/planning/day-kind";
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
 * available, how many of them are trained, how long a session may run and
 * whether it ends with cardio.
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
  const includeCardio = useWatch({ control: form.control, name: "includeCardio" });
  /**
   * Below the minimum the switch is shown off and cannot be turned on, but the
   * stored answer is kept: lengthening the session brings it back as it was.
   */
  const roomForCardio = maxMinutes >= MIN_MINUTES_FOR_CARDIO;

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
          title="Effort per set"
          subtitle={EFFORT_SCALE_LABELS[effortScale]}
        >
          <Segmented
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
        <Row icon="timer" title="Session length">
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

      <Section
        title="Cardio"
        footer={
          roomForCardio
            ? `The lifting fills the other ${String(maxMinutes - CARDIO_BLOCK_MINUTES)} minutes. Leg days get an incline walk, a bike or an elliptical.`
            : `Needs a session of at least ${String(MIN_MINUTES_FOR_CARDIO)} minutes, so ${String(MIN_MINUTES_FOR_CARDIO - CARDIO_BLOCK_MINUTES)} are left for lifting.`
        }
      >
        <Row
          icon="figureRun"
          title={`Add ${String(CARDIO_BLOCK_MINUTES)} min cardio after lifting`}
          subtitle="Low-impact on leg days"
        >
          <Switch
            checked={roomForCardio && includeCardio === true}
            disabled={!roomForCardio}
            aria-label={`Add ${String(CARDIO_BLOCK_MINUTES)} min cardio after lifting`}
            data-testid="include-cardio"
            onChange={(checked) => form.setValue("includeCardio", checked, write)}
          />
        </Row>
      </Section>
    </>
  );
}
