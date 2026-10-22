"use client";

import { FieldError } from "@/components/nx";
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
  footer,
}: {
  title: string;
  testId: string;
  options: (ChoiceLabel & { value: Value })[];
  value: Value | undefined;
  onChange: (value: Value) => void;
  error?: string | undefined;
  /** A line under the choices that says what the choice changes. */
  footer?: string | undefined;
}) {
  const box = (
    <section className="nx-box" role="group" aria-label={title} data-testid={testId}>
      <h2 className="nx-box-head">{title}</h2>
      <div>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              className="nx-row"
              data-tappable="true"
              aria-pressed={selected}
              onClick={() => onChange(option.value)}
              data-testid={`${testId}-${option.value}`}
            >
              <span className="nx-row-main">
                <span className="nx-row-title">{option.label}</span>
                <span className="nx-row-sub">{option.description}</span>
              </span>
              {selected ? <Icon name="check" className="nx-row-mark" /> : null}
            </button>
          );
        })}
      </div>
      <FieldError message={error} testId={`${testId}-error`} />
    </section>
  );

  // The note sits under the box, as a section's footer does, so the box keeps
  // the markup the other steps' choices have.
  if (footer === undefined) return box;
  return (
    <>
      {box}
      <p className="nx-box-foot">{footer}</p>
    </>
  );
}
