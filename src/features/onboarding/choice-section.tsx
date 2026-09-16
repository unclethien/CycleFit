"use client";

import { FieldError } from "@/components/controls";
import { Icon } from "@/components/icon";
import type { ChoiceLabel } from "@/lib/onboarding/labels";

/**
 * One choice among a few, each explained, every explanation visible at once:
 * the option shapes the programme, so a person should not have to open a sheet
 * to compare them. Pressed buttons rather than radios: each is its own tab
 * stop and there is no arrow-key movement, so the group should not announce
 * itself as a radio group.
 *
 * Its own module because two of onboarding's steps ask a question this shape.
 */
export function ChoiceSection<Value extends string>({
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
