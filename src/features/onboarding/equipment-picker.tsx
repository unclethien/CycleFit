"use client";

import { useState } from "react";

import { ChipField, FieldError } from "@/features/forms/fields";
import {
  bucketLabel,
  bucketsOf,
  EQUIPMENT_PRESETS,
  groupByBucket,
  selectPreset,
  type EquipmentBucket,
  type EquipmentCatalogItem,
  type EquipmentPreset,
} from "@/lib/onboarding/equipment-presets";

/**
 * Preset-first equipment picker.
 *
 * Thirty-nine chips at once was the flat field this replaces; nobody reads
 * that. A preset checks a whole bucket union in one press and reveals only
 * those buckets, so what is on screen is what was chosen and the work left is
 * unticking the odd item. "Add more equipment" reveals the remaining buckets
 * unchecked, "Other" included, so a row imported since the last curation pass
 * is reachable rather than silently unpickable.
 *
 * Presentation only — value in, callback out, no form library — so the settings
 * screen can drive the same component from its own form state. The chips are
 * the existing `ChipField` with the same `testId`, so every
 * `pick-equipment-<slug>` id that onboarding's tests reach is unchanged.
 */
export function EquipmentPicker({
  catalog,
  selected,
  onChange,
  error,
}: {
  catalog: readonly EquipmentCatalogItem[];
  selected: readonly string[];
  onChange: (slugs: string[]) => void;
  error?: string | undefined;
}) {
  const groups = groupByBucket(catalog);

  /**
   * Buckets the user asked to see — by pressing a preset or "Add more".
   *
   * What is actually on screen is this set PLUS every bucket holding a selected
   * slug, recomputed on each render rather than seeded once: a chip that is
   * ticked must always be visible to untick, including when the selection
   * arrives after mount (a settings form seeding itself from a query) or is
   * replaced from outside. A first visit starts with nothing revealed and the
   * presets doing the talking.
   */
  const [revealed, setRevealed] = useState<Set<EquipmentBucket>>(() => new Set());
  const visible = new Set([...revealed, ...bucketsOf(catalog, selected)]);

  const hasHiddenBuckets = [...groups.keys()].some((bucket) => !visible.has(bucket));

  function applyPreset(preset: EquipmentPreset): void {
    setRevealed(new Set(preset.buckets));
    onChange(selectPreset(preset, catalog));
  }

  function revealEverything(): void {
    setRevealed(new Set(groups.keys()));
  }

  function toggle(slug: string): void {
    onChange(
      selected.includes(slug)
        ? selected.filter((entry) => entry !== slug)
        : [...selected, slug],
    );
  }

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-sm">What equipment can you reach?</legend>
      <p className="text-sm text-[var(--color-ink-muted)]">
        Start from a preset, then untick what you do not have.
      </p>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Equipment presets">
        {EQUIPMENT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => applyPreset(preset)}
            data-testid={`equipment-preset-${preset.id}`}
            className="rounded-lg border border-[var(--color-border-subtle)] px-3 py-2 text-sm"
          >
            {preset.action}
          </button>
        ))}
      </div>

      {[...groups]
        .filter(([bucket]) => visible.has(bucket))
        .map(([bucket, items]) => (
          <ChipField
            key={bucket ?? "other"}
            label={bucketLabel(bucket)}
            testId="equipment"
            options={items.map((item) => ({ value: item.slug, label: item.name }))}
            selected={[...selected]}
            onToggle={toggle}
          />
        ))}

      {hasHiddenBuckets ? (
        <button
          type="button"
          onClick={revealEverything}
          data-testid="equipment-add-more"
          className="self-start rounded-lg border border-[var(--color-border-subtle)] px-3 py-2 text-sm"
        >
          Add more equipment
        </button>
      ) : null}

      <FieldError message={error} testId="equipment-error" />
    </fieldset>
  );
}
