"use client";

import { useWatch, type UseFormReturn } from "react-hook-form";
import { z } from "zod";

import { FieldError, TextField } from "@/components/nx";
import { ChoiceSection } from "@/features/onboarding/choice-section";
import { firstCycleDayCount } from "@/lib/cycles/cycle-length";
import { dayDate } from "@/lib/cycles/describe";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";
import { MAX_START_OFFSET_DAYS, shiftDate } from "@/lib/cycles/start-date";
import { NOVELTY_PREFERENCE_LABELS } from "@/lib/onboarding/labels";
import {
  NOVELTY_PREFERENCES,
  type Onboarding,
  type OnboardingInput,
} from "@/lib/onboarding/profile";

/**
 * The last step: when the first cycle opens, and how much the plan may vary.
 *
 * The date is not part of `onboardingSchema` — it describes the cycle about to
 * be generated rather than the profile being saved — so it is held as state by
 * the form and checked by `startDateIssue` on both sides of the wire.
 */
/**
 * How long the first cycle runs from this date, and why.
 *
 * A first cycle ends on the first Sunday at least 13 days out, so the user is
 * told the length and the end before the plan is written rather than finding a
 * 19-day cycle on Today afterwards.
 */
function firstCycleNote(startsOn: string): string {
  if (!z.iso.date().safeParse(startsOn).success) {
    return "Your first cycle runs to the first Sunday at least 13 days out, so the next one starts on a Monday.";
  }
  const dayCount = firstCycleDayCount(startsOn);
  const through = `Your first cycle runs ${String(dayCount)} days, through ${dayDate(startsOn, dayCount - 1)}`;
  // Only a Monday start runs the ordinary length, and it needs no explaining.
  return dayCount === CYCLE_DAY_COUNT
    ? `${through}.`
    : `${through}, so the next one starts on a Monday.`;
}

export function StartStep({
  form,
  refused,
  startsOn,
  today,
  error,
  onStartsOnChange,
  showStartDate = true,
}: {
  form: UseFormReturn<OnboardingInput, unknown, Onboarding>;
  refused: boolean;
  startsOn: string;
  /** Today in the device's zone, which is the zone the profile is saved with. */
  today: string;
  error: string | null;
  onStartsOnChange: (startsOn: string) => void;
  showStartDate?: boolean;
}) {
  const novelty = useWatch({ control: form.control, name: "noveltyPreference" });

  const write = { shouldValidate: form.formState.isSubmitted || refused };

  return (
    <>
      {showStartDate ? (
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
              <p className="nx-form-note" data-testid="onboarding-cycle-length">
                {firstCycleNote(startsOn)} Today is fine. Nothing is planned before it.
              </p>
            </div>
          </div>
        </div>
      ) : null}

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
