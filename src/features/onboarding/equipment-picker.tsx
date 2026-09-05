"use client";

import { Button, FieldError } from "@/components/controls";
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
    <section className="sect" data-testid="equipment-picker">
      <h2 className="sect-t">What equipment can you reach?</h2>
      <div className="card">
        <p className="small dim">
          Pick your gym, then correct it. Picking another one starts over.
        </p>

        <div className="gymtypes" role="group" aria-label="Gym type">
          {GYM_TYPES.map((type) => {
            const on = active?.id === type.id;
            return (
              <Button
                key={type.id}
                variant="tinted"
                size="sm"
                className={on ? "on" : ""}
                aria-pressed={on}
                onClick={() => onChange(gymTypeSelection(type, catalog))}
                data-testid={`equipment-gym-${type.id}`}
              >
                <>
                  <span>{type.label}</span>
                  <span className="gymtype-hint">{type.hint}</span>
                </>
              </Button>
            );
          })}
        </div>

        <div className="eqbar">
          <span className="small dim" data-testid="equipment-count">
            {selected.length} of {catalog.length} selected
          </span>
          <div className="acts">
            <Button
              size="xs"
              onClick={() => onChange(allSlugs(catalog))}
              data-testid="equipment-select-all"
            >
              Select all
            </Button>
            <Button
              size="xs"
              onClick={() => onChange([])}
              data-testid="equipment-clear-all"
            >
              Clear all
            </Button>
          </div>
        </div>

        {[...groups].map(([bucket, items]) => {
          const count = counts.get(bucket);
          return (
            <div key={bucket ?? "other"}>
              <h4 className="sec" data-testid={`equipment-group-${bucket ?? "other"}`}>
                {bucketLabel(bucket)}
                {count ? (
                  <span className="dim">{` · ${String(count.selected)}/${String(count.total)}`}</span>
                ) : null}
              </h4>
              <div className="eqchips">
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
          );
        })}

        <FieldError message={error} testId="equipment-error" />
      </div>
    </section>
  );
}
