"use client";

import { Button, FieldError } from "@/components/nx";
import {
  allSlugs,
  bucketLabel,
  countByBucket,
  groupByBucket,
  gymTypeSelection,
  matchesGymType,
  GYM_TYPES,
  type EquipmentCatalogItem,
} from "@/lib/onboarding/equipment-presets";

/**
 * Gym-type equipment picker.
 *
 * Name the room you train in and the kit it usually holds arrives ticked;
 * everything else in the catalog is on screen beside it, unticked, ready to be
 * corrected. Nothing hides. An earlier version revealed only the buckets a
 * preset had touched, which kept the card short at the cost of the one thing
 * this screen is for: seeing what the planner is going to be allowed to use.
 *
 * The active gym is derived, not remembered — `matchesGymType` against the
 * current selection. Untick one chip and the button goes quiet, because what
 * is selected is no longer that gym, and a button claiming otherwise would be
 * lying about the state the user is about to save.
 *
 * Presentation only — value in, callback out, no form library — so onboarding
 * and the settings screen drive the same component from their own form state.
 * Every chip keeps its `pick-equipment-<slug>` id.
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
  const counts = countByBucket(catalog, selected);
  const active = GYM_TYPES.find((type) => matchesGymType(type, catalog, selected));

  function toggle(slug: string): void {
    onChange(
      selected.includes(slug)
        ? selected.filter((entry) => entry !== slug)
        : [...selected, slug],
    );
  }

  return (
    <section className="nx-box" data-testid="equipment-picker">
      <h2 className="nx-box-head">What equipment can you reach?</h2>
      <p className="nx-box-text">
        Pick your gym, then correct it. Picking another one starts over.
      </p>

      <div className="nx-gymtypes" role="group" aria-label="Gym type">
        {GYM_TYPES.map((type) => {
          const on = active?.id === type.id;
          return (
            <button
              key={type.id}
              type="button"
              className="nx-gymtype"
              aria-pressed={on}
              onClick={() => onChange(gymTypeSelection(type, catalog))}
              data-testid={`equipment-gym-${type.id}`}
            >
              <span className="nx-gymtype-name">{type.label}</span>
              <span className="nx-gymtype-hint">{type.hint}</span>
            </button>
          );
        })}
      </div>

      <div className="nx-eqbar">
        <span data-testid="equipment-count">
          {selected.length} of {catalog.length} selected
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onChange(allSlugs(catalog))}
          data-testid="equipment-select-all"
        >
          Select all
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onChange([])}
          data-testid="equipment-clear-all"
        >
          Clear all
        </Button>
      </div>

      {[...groups].map(([bucket, items]) => {
        const count = counts.get(bucket);
        return (
          <div key={bucket ?? "other"} className="nx-eqgroup">
            <h3
              className="nx-eqgroup-head"
              data-testid={`equipment-group-${bucket ?? "other"}`}
            >
              {bucketLabel(bucket)}
              {count ? (
                <span className="nx-eqgroup-count">{` · ${String(count.selected)}/${String(count.total)}`}</span>
              ) : null}
            </h3>
            <div className="nx-picks">
              {items.map((item) => {
                const on = selected.includes(item.slug);
                return (
                  <button
                    key={item.slug}
                    type="button"
                    className="nx-pick"
                    aria-pressed={on}
                    onClick={() => toggle(item.slug)}
                    data-testid={`pick-equipment-${item.slug}`}
                  >
                    <span>{item.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      <FieldError message={error} testId="equipment-error" />
    </section>
  );
}
