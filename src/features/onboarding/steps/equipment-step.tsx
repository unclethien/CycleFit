"use client";

import { useState } from "react";
import { useFieldArray, useWatch, type UseFormReturn } from "react-hook-form";

import { Button, FieldError, Row, Section, TextField } from "@/components/nx";
import { EquipmentPicker } from "@/features/onboarding/equipment-picker";
import type { OnboardingCatalogs } from "@/features/onboarding/onboarding-form";
import {
  MAX_RESTRICTION_LENGTH,
  MAX_RESTRICTIONS,
  type Onboarding,
  type OnboardingInput,
} from "@/lib/onboarding/profile";
import {
  COMMON_RESTRICTION_PATTERN_SLUGS,
  RESTRICTION_EXAMPLES,
  defaultPatternRestrictionLabel,
  formatPatternOption,
  type RestrictionExample,
} from "@/lib/onboarding/restrictions";

/**
 * What the person trains with, and what their plans must leave out.
 *
 * Filtering restrictions are movement patterns chosen from the catalog (with
 * plain examples above the picker). Free-text entries are separate notes:
 * recorded only, never parsed, and never used to filter exercises.
 */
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
  const [showAllPatterns, setShowAllPatterns] = useState(false);

  const write = { shouldValidate: form.formState.isSubmitted || refused };
  const errors = form.formState.errors;

  const catalogBySlug = new Map(
    catalogs.movementPatterns.map((pattern) => [pattern.slug, pattern]),
  );

  const selectedPatternSlugs = new Set(
    (restrictionValues ?? [])
      .map((entry) => entry?.movementPatternSlug)
      .filter((slug): slug is string => typeof slug === "string" && slug !== ""),
  );

  const availableExamples = RESTRICTION_EXAMPLES.filter((example) =>
    example.patternSlugs.every((slug) => catalogBySlug.has(slug)),
  );

  function togglePattern(slug: string, customLabel?: string): void {
    const current = form.getValues("restrictions") ?? [];
    if (selectedPatternSlugs.has(slug)) {
      const next = current.filter((entry) => entry.movementPatternSlug !== slug);
      form.setValue("restrictions", next, write);
      return;
    }
    if (current.length >= MAX_RESTRICTIONS) return;
    const catalogPattern = catalogBySlug.get(slug);
    const label =
      customLabel ?? defaultPatternRestrictionLabel(slug, catalogPattern?.name);
    form.setValue(
      "restrictions",
      [...current, { description: label, movementPatternSlug: slug }],
      write,
    );
  }

  function toggleExample(example: RestrictionExample): void {
    const current = form.getValues("restrictions") ?? [];
    const allSelected = example.patternSlugs.every((slug) =>
      selectedPatternSlugs.has(slug),
    );
    if (allSelected) {
      const toRemove = new Set<string>(example.patternSlugs);
      form.setValue(
        "restrictions",
        current.filter(
          (entry) =>
            entry.movementPatternSlug === undefined ||
            !toRemove.has(entry.movementPatternSlug),
        ),
        write,
      );
      return;
    }

    const next = [...current];
    for (const slug of example.patternSlugs) {
      if (selectedPatternSlugs.has(slug)) continue;
      if (next.length >= MAX_RESTRICTIONS) break;
      next.push({ description: example.label, movementPatternSlug: slug });
    }
    form.setValue("restrictions", next, write);
  }

  const commonOrder = new Set<string>(COMMON_RESTRICTION_PATTERN_SLUGS);
  const prioritizedPatterns = [
    ...COMMON_RESTRICTION_PATTERN_SLUGS.map((slug) => catalogBySlug.get(slug)).filter(
      (entry): entry is NonNullable<typeof entry> => entry !== undefined,
    ),
    ...catalogs.movementPatterns.filter(
      (pattern) =>
        !commonOrder.has(pattern.slug) && selectedPatternSlugs.has(pattern.slug),
    ),
  ];
  const extraPatterns = catalogs.movementPatterns.filter(
    (pattern) =>
      !commonOrder.has(pattern.slug) && !selectedPatternSlugs.has(pattern.slug),
  );
  const visiblePatterns =
    showAllPatterns || prioritizedPatterns.length === 0
      ? [...prioritizedPatterns, ...extraPatterns]
      : prioritizedPatterns;

  const selectedPatternLabels = [...selectedPatternSlugs].map((slug) => {
    const pattern = catalogBySlug.get(slug);
    const formatted = formatPatternOption(pattern ?? { slug, name: slug });
    return formatted.secondary
      ? `${formatted.primary} (${formatted.secondary})`
      : formatted.primary;
  });

  const noteFields = restrictions.fields
    .map((field, fieldIndex) => ({
      field,
      fieldIndex,
      slug: restrictionValues?.[fieldIndex]?.movementPatternSlug,
    }))
    .filter((item) => item.slug === undefined || item.slug === "");

  return (
    <>
      <EquipmentPicker
        catalog={catalogs.equipment}
        selected={equipmentSlugs}
        onChange={(slugs) => form.setValue("equipmentSlugs", slugs, write)}
        error={errors.equipmentSlugs?.message}
      />

      <Section
        title="Movements to keep out of your plans"
        footer="Only chosen movement patterns filter exercises out of generated plans. Leave everything unticked if there are none."
      >
        {availableExamples.length > 0 ? (
          <div className="nx-restriction-group" data-testid="restriction-examples">
            <h3 className="nx-eqgroup-head">Common examples</h3>
            <p className="nx-box-text">
              Tap an example to select its movement pattern. You can untick any pattern
              below.
            </p>
            <div className="nx-picks">
              {availableExamples.map((example) => {
                const pressed = example.patternSlugs.every((slug) =>
                  selectedPatternSlugs.has(slug),
                );
                return (
                  <button
                    key={example.id}
                    type="button"
                    className="nx-pick"
                    aria-pressed={pressed}
                    onClick={() => toggleExample(example)}
                    data-testid={`restriction-example-${example.id}`}
                  >
                    <span>{example.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {selectedPatternLabels.length > 0 ? (
          <p
            className="nx-box-text nx-restriction-selected"
            role="status"
            aria-live="polite"
            data-testid="selected-restriction-patterns"
          >
            Selected patterns: {selectedPatternLabels.join(", ")}.
          </p>
        ) : null}

        <div className="nx-restriction-group" data-testid="restriction-pattern-picker">
          <h3 className="nx-eqgroup-head">Movement patterns</h3>
          <div className="nx-picks">
            {visiblePatterns.map((pattern) => {
              const pressed = selectedPatternSlugs.has(pattern.slug);
              const formatted = formatPatternOption(pattern);
              return (
                <button
                  key={pattern.slug}
                  type="button"
                  className="nx-pick nx-pattern-pick"
                  aria-pressed={pressed}
                  onClick={() => togglePattern(pattern.slug)}
                  data-testid={`pick-restriction-pattern-${pattern.slug}`}
                >
                  <span>
                    <span className="nx-pattern-pick-primary">{formatted.primary}</span>
                    {/* Read aloud and copied as two words, not one run-on name. */}
                    {formatted.secondary ? " " : null}
                    {formatted.secondary ? (
                      <span className="nx-pattern-pick-secondary">
                        {formatted.secondary}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          {extraPatterns.length > 0 && prioritizedPatterns.length > 0 ? (
            <div className="nx-restriction-more">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowAllPatterns((open) => !open)}
                data-testid="toggle-all-patterns"
              >
                {showAllPatterns
                  ? "Show fewer patterns"
                  : `Show all ${String(catalogs.movementPatterns.length)} patterns`}
              </Button>
            </div>
          ) : null}
        </div>
      </Section>

      <Section title="Notes">
        <p className="nx-box-text" data-testid="restriction-notes-disclaimer">
          Recorded only, does not filter.
        </p>
        {noteFields.map(({ field, fieldIndex }, noteIndex) => {
          const inputId = `restriction-note-${field.id}`;
          const hintId = `restriction-note-hint-${field.id}`;
          const errorId = `restriction-note-error-${field.id}`;
          const noteError = errors.restrictions?.[fieldIndex]?.description?.message;
          return (
            <div key={field.id} className="nx-restriction">
              <div className="nx-restriction-text nx-field">
                <label className="nx-field-label" htmlFor={inputId}>
                  Note {noteFields.length > 1 ? String(noteIndex + 1) : ""}
                </label>
                <TextField
                  id={inputId}
                  type="text"
                  maxLength={MAX_RESTRICTION_LENGTH}
                  placeholder="e.g. left shoulder feels tight on heavy days"
                  aria-invalid={noteError ? "true" : "false"}
                  aria-describedby={noteError ? `${hintId} ${errorId}` : hintId}
                  data-testid={`restriction-description-${String(noteIndex)}`}
                  {...form.register(`restrictions.${fieldIndex}.description`)}
                />
                <p
                  id={hintId}
                  className="nx-form-note"
                  data-testid={`restriction-note-hint-${String(noteIndex)}`}
                >
                  Recorded only, does not filter.
                </p>
                <FieldError
                  id={errorId}
                  message={noteError}
                  testId={`restriction-error-${String(noteIndex)}`}
                />
              </div>
              <Row
                icon="trash"
                title="Remove this note"
                danger
                onClick={() => restrictions.remove(fieldIndex)}
                testId={`remove-restriction-${String(noteIndex)}`}
              />
            </div>
          );
        })}
        {restrictions.fields.length < MAX_RESTRICTIONS ? (
          <Row
            icon="plus"
            title="Add a note"
            onClick={() => restrictions.append({ description: "" })}
            testId="add-restriction"
          />
        ) : null}
      </Section>
    </>
  );
}
