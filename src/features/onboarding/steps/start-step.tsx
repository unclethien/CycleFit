"use client";

import { useWatch, type UseFormReturn } from "react-hook-form";

import { FieldError, TextField } from "@/components/nx";
import { ChoiceSection } from "@/features/onboarding/choice-section";
import { MAX_START_OFFSET_DAYS, shiftDate } from "@/lib/cycles/start-date";
import { NOVELTY_PREFERENCE_LABELS } from "@/lib/onboarding/labels";
import {
  NOVELTY_PREFERENCES,
  type Onboarding,
  type OnboardingInput,
} from "@/lib/onboarding/profile";

/**
 * The last step: when the fortnight opens, and how much the plan may vary.
 *
 * The date is not part of `onboardingSchema` — it describes the cycle about to
 * be generated rather than the profile being saved — so it is held as state by
 * the form and checked by `startDateIssue` on both sides of the wire.
 */
export function StartStep({
  form,
  refused,
  startsOn,
  today,
  error,
  onStartsOnChange,
}: {
  form: UseFormReturn<OnboardingInput, unknown, Onboarding>;
  refused: boolean;
  startsOn: string;
  /** Today in the device's zone, which is the zone the profile is saved with. */
  today: string;
  error: string | null;
  onStartsOnChange: (startsOn: string) => void;
}) {
  const novelty = useWatch({ control: form.control, name: "noveltyPreference" });

  const write = { shouldValidate: form.formState.isSubmitted || refused };

  return (
    <>
      <div className="nx-box">
        <div className="nx-box-body">
          <div className="nx-field">
            <label className="nx-field-label" htmlFor="onboarding-starts-on">
              When should your first cycle start?
            </label>
            <TextField
              id="onboarding-starts-on"
              type="date"
              min={today}
              max={shiftDate(today, MAX_START_OFFSET_DAYS)}
              data-testid="onboarding-starts-on"
              aria-invalid={error === null ? "false" : "true"}
              aria-describedby={
                error === null ? undefined : "onboarding-starts-on-error"
              }
              value={startsOn}
              onChange={(event) => onStartsOnChange(event.target.value)}
            />
            <FieldError
              id="onboarding-starts-on-error"
              message={error ?? undefined}
              testId="onboarding-starts-on-error"
            />
            <p className="nx-form-note">
              Fourteen days from that day. Today is fine — nothing is planned before it.
            </p>
          </div>
        </div>
      </div>

      <ChoiceSection
        title="How much variety do you want?"
        testId="novelty-select"
        options={NOVELTY_PREFERENCES.map((preference) => ({
          value: preference,
          ...NOVELTY_PREFERENCE_LABELS[preference],
        }))}
        value={novelty}
        onChange={(value) => form.setValue("noveltyPreference", value, write)}
        error={form.formState.errors.noveltyPreference?.message}
      />
    </>
  );
}
