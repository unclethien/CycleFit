"use client";

import { useFieldArray, useWatch, type UseFormReturn } from "react-hook-form";

import { FieldError, Row, Section, SelectRow, TextField } from "@/components/controls";
import { EquipmentPicker } from "@/features/onboarding/equipment-picker";
import type { OnboardingCatalogs } from "@/features/onboarding/onboarding-form";
import {
  MAX_RESTRICTION_LENGTH,
  MAX_RESTRICTIONS,
  type Onboarding,
  type OnboardingInput,
} from "@/lib/onboarding/profile";

/**
 * What the person trains with, and what their plans must leave out.
 *
 * The two belong together: both narrow the pool of exercises a cycle may be
 * built from, and neither is a question about the person or their week.
 */

const NO_PATTERN = "";

export function EquipmentStep({
  form,
  refused,
  catalogs,
}: {
  form: UseFormReturn<OnboardingInput, unknown, Onboarding>;
  refused: boolean;
  catalogs: OnboardingCatalogs;
}) {
  const equipmentSlugs = useWatch({ control: form.control, name: "equipmentSlugs" });
  const restrictionValues = useWatch({ control: form.control, name: "restrictions" });
  const restrictions = useFieldArray({ control: form.control, name: "restrictions" });

  const write = { shouldValidate: form.formState.isSubmitted || refused };
  const errors = form.formState.errors;

  const patternOptions = [
    { value: NO_PATTERN, label: "No specific pattern" },
    ...catalogs.movementPatterns.map((pattern) => ({
      value: pattern.slug,
      label: pattern.name,
    })),
  ];

  return (
    <>
      <EquipmentPicker
        catalog={catalogs.equipment}
        selected={equipmentSlugs}
        onChange={(slugs) => form.setValue("equipmentSlugs", slugs, write)}
        error={errors.equipmentSlugs?.message}
      />

      <Section
        title="Anything you need to avoid?"
        footer="Movements to keep out of your plans. Leave it empty if there are none."
      >
        {restrictions.fields.map((field, index) => (
          <div key={field.id} className="restriction">
            <div className="lrow col">
              <TextField
                type="text"
                maxLength={MAX_RESTRICTION_LENGTH}
                placeholder="e.g. no overhead pressing"
                aria-label={`Restriction ${String(index + 1)}`}
                data-testid={`restriction-description-${String(index)}`}
                {...form.register(`restrictions.${index}.description`)}
              />
              <FieldError
                message={errors.restrictions?.[index]?.description?.message}
                testId={`restriction-error-${String(index)}`}
              />
            </div>
            <SelectRow
              title="Movement pattern"
              sheetTitle="Which movement does this rule out?"
              value={restrictionValues?.[index]?.movementPatternSlug ?? NO_PATTERN}
              options={patternOptions}
              onChange={(value) =>
                // An empty choice must reach the schema as an absent optional
                // rather than as "", which the slug regex would reject with a
                // message about lowercase characters.
                form.setValue(
                  `restrictions.${index}.movementPatternSlug`,
                  value === NO_PATTERN ? undefined : value,
                  write,
                )
              }
              testId={`restriction-pattern-${String(index)}`}
            />
            <Row
              icon="trash"
              iconTint="var(--red)"
              title="Remove this restriction"
              danger
              onClick={() => restrictions.remove(index)}
              testId={`remove-restriction-${String(index)}`}
            />
          </div>
        ))}
        {restrictions.fields.length < MAX_RESTRICTIONS ? (
          <Row
            icon="plus"
            iconTint="var(--green)"
            title="Add a restriction"
            onClick={() => restrictions.append({ description: "" })}
            testId="add-restriction"
          />
        ) : null}
      </Section>
    </>
  );
}
