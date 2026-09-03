"use client";

/**
 * The form primitives every RHF surface in the app repeats.
 *
 * Extracted from the create-custom-exercise form once onboarding and the cycle
 * builder needed the same ones: an error line that renders nothing when there
 * is no error, a multi-select chip group, and a single-choice group whose
 * options each carry a one-line explanation. All are presentation only — they
 * take a value and a callback and know nothing about RHF, so a caller is free
 * to drive them from `setValue`, from a controller, or from local state.
 */

export function FieldError({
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

/**
 * One choice among a few, each explained. Used where the option shapes the
 * programme (training experience, variety) so every explanation is visible at
 * once rather than one at a time in a select. Pressed buttons rather than
 * radios: each is its own tab stop and there is no arrow-key movement, so the
 * control should not announce itself as a radio group.
 */
export function ChoiceField<Value extends string>({
  label,
  testId,
  options,
  value,
  onChange,
  error,
}: {
  label: string;
  testId: string;
  options: { value: Value; label: string; description: string }[];
  value: Value | undefined;
  onChange: (value: Value) => void;
  error?: string | undefined;
}) {
  return (
    <fieldset
      role="group"
      aria-label={label}
      data-testid={testId}
      className="flex flex-col gap-2"
    >
      <legend className="text-sm">{label}</legend>
      {options.map((option) => {
        const selected = option.value === value;

        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
            data-testid={`${testId}-${option.value}`}
            className={`flex flex-col items-start gap-1 rounded-lg border px-4 py-3 text-left ${
              selected
                ? "border-[var(--color-accent)] bg-[var(--color-surface-raised)]"
                : "border-[var(--color-border-subtle)]"
            }`}
          >
            <span className="text-sm font-medium">{option.label}</span>
            <span className="text-xs text-[var(--color-ink-muted)]">
              {option.description}
            </span>
          </button>
        );
      })}
      <FieldError message={error} testId={`${testId}-error`} />
    </fieldset>
  );
}

export function ChipField({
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
