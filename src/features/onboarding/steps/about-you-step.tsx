"use client";

import { useState } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";

import {
  FieldError,
  NumberField,
  Row,
  Section,
  Segmented,
  TextField,
} from "@/components/nx";
import { ChoiceSection } from "@/features/onboarding/choice-section";
import { HeightFields } from "@/features/onboarding/height-fields";
import {
  TRAINING_EXPERIENCE_LABELS,
  UNIT_SYSTEM_LABELS,
} from "@/lib/onboarding/labels";
import {
  MAX_GOAL_LENGTH,
  TRAINING_EXPERIENCES,
  UNIT_SYSTEMS,
  type Onboarding,
  type OnboardingInput,
} from "@/lib/onboarding/profile";
import {
  entryUnitFor,
  fromKilograms,
  toKilograms,
  type UnitSystem,
} from "@/lib/workouts/load-units";

/**
 * Who is training: the units the rest of the app speaks, the two measurements
 * the plan and the logger read, and what the person is training for.
 *
 * Units lead the step because the two boxes under them are labelled in
 * whichever system is chosen, and a person should pick the labels before
 * typing numbers into them.
 */

const UNIT_OPTIONS = UNIT_SYSTEMS.map((unit) => ({
  value: unit,
  label: unit === "metric" ? "kg" : "lb",
}));

export function AboutYouStep({
  form,
  refused,
  draftRevision = 0,
}: {
  form: UseFormReturn<OnboardingInput, unknown, Onboarding>;
  refused: boolean;
  draftRevision?: number;
}) {
  const unitSystem = useWatch({ control: form.control, name: "unitSystem" });
  const heightCm = useWatch({ control: form.control, name: "heightCm" });
  const bodyweightKg = useWatch({ control: form.control, name: "bodyweightKg" });
  const experience = useWatch({ control: form.control, name: "trainingExperience" });

  const write = { shouldValidate: form.formState.isSubmitted || refused };
  const errors = form.formState.errors;
  const heightError = errors.heightCm?.message;
  const weightError = errors.bodyweightKg?.message;

  /**
   * Both measurements are required to submit and unanswered until someone types
   * them, which the field types — read from the schema, where they are plain
   * numbers — have no room for. The cast is exactly that gap: an unanswered
   * field reaches the resolver as `undefined` and is refused there, which is
   * what puts the message under the box.
   */
  const writeMeasurement = (
    field: "heightCm" | "bodyweightKg",
    value: number | undefined,
  ): void => {
    form.setValue(field, value as number, write);
  };

  return (
    <>
      <Section
        title="Measurements"
        footer={
          <>
            <FieldError
              message={errors.unitSystem?.message}
              testId="unit-system-error"
            />
            <FieldError id="height-error" message={heightError} testId="height-error" />
            <FieldError
              id="bodyweight-error"
              message={weightError}
              testId="bodyweight-error"
            />
            {(heightError ?? weightError) ? null : (
              <>
                Switching units later changes the labels, not the numbers you have
                logged.
              </>
            )}
          </>
        }
      >
        <Row icon="scale" title="Units" subtitle={UNIT_SYSTEM_LABELS[unitSystem]}>
          <Segmented
            aria-label="Units"
            testId="unit-system"
            options={UNIT_OPTIONS}
            value={unitSystem}
            onChange={(value) => form.setValue("unitSystem", value, write)}
          />
        </Row>
        {/*
          Both measurement fields are remounted when the units change, so each
          is re-seeded from the stored value once per toggle rather than
          converted back and forth while someone types.
        */}
        <Row icon="person" title="Height">
          <HeightFields
            key={`${unitSystem}-${String(draftRevision)}`}
            testIdPrefix="height"
            unitSystem={unitSystem}
            heightCm={heightCm}
            invalid={Boolean(heightError)}
            onChange={(cm) => writeMeasurement("heightCm", cm)}
          />
        </Row>
        <Row icon="figureStrength" title="Weight">
          <BodyweightField
            key={`${unitSystem}-${String(draftRevision)}`}
            unitSystem={unitSystem}
            bodyweightKg={bodyweightKg}
            invalid={Boolean(weightError)}
            onChange={(kg) => writeMeasurement("bodyweightKg", kg)}
          />
        </Row>
      </Section>

      <div className="nx-box">
        <div className="nx-box-body">
          <div className="nx-field">
            <label className="nx-field-label" htmlFor="primary-goal">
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
            <FieldError message={errors.primaryGoal?.message} testId="goal-error" />
          </div>
        </div>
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
    </>
  );
}

/**
 * Today's weight, typed in the unit the step is showing and stored in
 * kilograms.
 *
 * The working value is the display number and the crossing happens once per
 * keystroke from it, never from the kilograms back — the rule `load-units.ts`
 * states for every load in the app, and a weight is a load like any other.
 */
function BodyweightField({
  unitSystem,
  bodyweightKg,
  invalid,
  onChange,
}: {
  unitSystem: UnitSystem;
  bodyweightKg: number | undefined;
  invalid: boolean;
  onChange: (kg: number | undefined) => void;
}) {
  const unit = entryUnitFor(unitSystem);
  const [entered, setEntered] = useState<number | null>(() =>
    bodyweightKg === undefined ? null : fromKilograms(bodyweightKg, unit),
  );

  return (
    <span className="nx-measure">
      <NumberField
        aria-label={`Weight in ${unit === "kg" ? "kilograms" : "pounds"}`}
        aria-invalid={invalid}
        aria-describedby={invalid ? "bodyweight-error" : undefined}
        nullable
        className="nx-input"
        data-testid="bodyweight-input"
        value={entered}
        onChange={(value) => {
          setEntered(value);
          onChange(value === null ? undefined : toKilograms(value, unit));
        }}
      />
      <span className="nx-measure-unit">{unit}</span>
    </span>
  );
}
