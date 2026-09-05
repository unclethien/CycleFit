"use client";

import { useState } from "react";

import { Button, FieldError } from "@/components/controls";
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
 * screen can drive the same component from its own form state. Every chip
 * keeps its `pick-equipment-<slug>` id, so the ids onboarding's tests reach are
 * unchanged.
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
    <section className="sect" data-testid="equipment-picker">
      <h2 className="sect-t">What equipment can you reach?</h2>
      <div className="card">
        <p className="small dim">
          Start from a preset, then untick what you do not have.
        </p>

        <div className="presets" role="group" aria-label="Equipment presets">
          {EQUIPMENT_PRESETS.map((preset) => (
            <Button
              key={preset.id}
              variant="tinted"
              size="sm"
              onClick={() => applyPreset(preset)}
              data-testid={`equipment-preset-${preset.id}`}
            >
              {preset.action}
            </Button>
          ))}
        </div>

        {[...groups]
          .filter(([bucket]) => visible.has(bucket))
          .map(([bucket, items]) => (
            <div key={bucket ?? "other"}>
              <h4 className="sec">{bucketLabel(bucket)}</h4>
              <div className="chips wrap">
                {items.map((item) => {
                  const on = selected.includes(item.slug);
                  return (
                    <button
                      key={item.slug}
                      type="button"
                      className={on ? "chip on" : "chip"}
                      aria-pressed={on}
                      onClick={() => toggle(item.slug)}
                      data-testid={`pick-equipment-${item.slug}`}
                    >
                      {item.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}

        {hasHiddenBuckets ? (
          <Button
            size="sm"
            className="more"
            onClick={revealEverything}
            data-testid="equipment-add-more"
          >
            Add more equipment
          </Button>
        ) : null}

        <FieldError message={error} testId="equipment-error" />
      </div>
    </section>
  );
}
