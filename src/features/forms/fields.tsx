"use client";

/**
 * The two form primitives every RHF surface in the app repeats.
 *
 * Extracted from the create-custom-exercise form once onboarding and the cycle
 * builder needed the same two: an error line that renders nothing when there is
 * no error, and a multi-select chip group. Both are presentation only — they
 * take a value and a callback and know nothing about RHF, so a caller is free
 * to drive them from `setValue`, from local state, or from a field array.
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
