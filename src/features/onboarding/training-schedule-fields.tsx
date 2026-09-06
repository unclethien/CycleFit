"use client";

import { FieldError, Section, SelectRow } from "@/components/controls";
import { scheduleIssue } from "@/lib/onboarding/training-schedule";

const DAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const FREQUENCY_OPTIONS = [
  { value: "every", label: "Every available day" },
  ...[2, 3, 4, 5, 6, 7].map((count) => ({
    value: String(count),
    label: `${String(count)} workouts per week`,
  })),
];

export function TrainingScheduleFields({
  availableDays,
  workoutsPerWeek,
  onDaysChange,
  onFrequencyChange,
  dayError,
  frequencyError,
  testIdPrefix = "",
}: {
  availableDays: number[];
  workoutsPerWeek: number | null | undefined;
  onDaysChange: (days: number[]) => void;
  onFrequencyChange: (count: number | null) => void;
  dayError?: string | undefined;
  frequencyError?: string | undefined;
  testIdPrefix?: string;
}) {
  const countError =
    scheduleIssue({ availableDays, workoutsPerWeek: workoutsPerWeek ?? null }) ??
    frequencyError;

  return (
    <>
      <section className="sect" role="group" aria-label="Which days can you train?">
        <h2 className="sect-t">Which days can you train?</h2>
        <div className="chips wrap">
          {DAY_LABELS.map((label, day) => {
            const selected = availableDays.includes(day);
            return (
              <button
                key={label}
                type="button"
                className={selected ? "chip on" : "chip"}
                aria-pressed={selected}
                aria-label={label}
                onClick={() =>
                  onDaysChange(
                    selected
                      ? availableDays.filter((entry) => entry !== day)
                      : [...availableDays, day],
                  )
                }
                data-testid={`${testIdPrefix}pick-day-${String(day)}`}
              >
                {label.slice(0, 3)}
              </button>
            );
          })}
        </div>
        <p className="sect-f">
          <FieldError message={dayError} testId={`${testIdPrefix}day-error`} />
          {dayError
            ? null
            : "Pick at least two available days. Choose how many workouts below."}
        </p>
      </section>
      <Section
        title="How often do you want to train?"
        footer={
          <>
            <FieldError
              message={countError}
              testId={`${testIdPrefix}frequency-error`}
            />
            {countError
              ? null
              : "Choose two to seven workouts per week, up to your number of available days. Every available day uses all the days selected above."}
          </>
        }
      >
        <SelectRow
          title="Workouts per week"
          value={workoutsPerWeek == null ? "every" : String(workoutsPerWeek)}
          options={FREQUENCY_OPTIONS}
          onChange={(value) =>
            onFrequencyChange(value === "every" ? null : Number(value))
          }
          testId={`${testIdPrefix}workouts-per-week`}
        />
      </Section>
    </>
  );
}
