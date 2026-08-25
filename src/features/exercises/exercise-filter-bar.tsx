"use client";

import {
  EXERCISE_DIFFICULTIES,
  EXERCISE_LATERALITIES,
  EXERCISE_MECHANICS,
  EXERCISE_MODALITIES,
  type ExerciseListParams,
} from "@/lib/exercises/list-params";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * The library's filter chips (FRONTEND_DATA_ARCHITECTURE.md §5).
 *
 * Options arrive as props from the Server Component shell, which already had a
 * database connection open — a second endpoint just to list 57 muscles would be
 * a round-trip to learn something that never changes during a session.
 *
 * Selections are taxonomy *slugs*, not ids, which is what makes a filtered
 * library URL shareable: ids are UUIDv7 and mean nothing to a reader.
 */

/** Facets whose values are a fixed array of slugs/strings in the param object. */
type ListFacet =
  | "modality"
  | "difficulty"
  | "mechanics"
  | "laterality"
  | "category"
  | "bodyRegion"
  | "muscle"
  | "equipment"
  | "movementPattern";

type Option = { value: string; label: string };

function toOptions(values: readonly string[]): Option[] {
  return values.map((value) => ({ value, label: value }));
}

export function ExerciseFilterBar({
  taxonomy,
  params,
  onChange,
}: {
  taxonomy: ExerciseTaxonomy;
  params: ExerciseListParams;
  onChange: (patch: Partial<ExerciseListParams>) => void;
}) {
  function toggle(facet: ListFacet, value: string): void {
    const current: readonly string[] = params[facet];
    const next = current.includes(value)
      ? current.filter((entry) => entry !== value)
      : [...current, value];

    // The schema dedupes and sorts, but this array goes straight into the query
    // key without passing through it, so the same two chips picked in a
    // different order must not produce two cache entries.
    onChange({ [facet]: [...new Set(next)].sort() } as Partial<ExerciseListParams>);
  }

  const selectedCount = (
    [
      "modality",
      "difficulty",
      "mechanics",
      "laterality",
      "category",
      "bodyRegion",
      "muscle",
      "equipment",
      "movementPattern",
    ] as const
  ).reduce((total, facet) => total + params[facet].length, 0);

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-4"
      data-testid="filter-bar"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium">
          Filters{selectedCount > 0 ? ` (${String(selectedCount)})` : ""}
        </h2>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2">
            <span className="text-[var(--color-ink-muted)]">Status</span>
            <select
              value={params.active === "all" ? "all" : String(params.active)}
              onChange={(event) => {
                const raw = event.target.value;
                onChange({
                  active: raw === "all" ? "all" : raw === "true",
                });
              }}
              data-testid="active-filter"
              className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2 py-2"
            >
              <option value="true">Active</option>
              <option value="false">Retired</option>
              <option value="all">All</option>
            </select>
          </label>

          {selectedCount > 0 ? (
            <button
              type="button"
              data-testid="clear-filters"
              onClick={() =>
                onChange({
                  modality: [],
                  difficulty: [],
                  mechanics: [],
                  laterality: [],
                  category: [],
                  bodyRegion: [],
                  muscle: [],
                  equipment: [],
                  movementPattern: [],
                })
              }
              className="rounded-lg border border-[var(--color-border-subtle)] px-4"
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>

      <FacetGroup
        facet="modality"
        label="Modality"
        options={toOptions(EXERCISE_MODALITIES)}
        selected={params.modality}
        onToggle={toggle}
        openByDefault
      />
      <FacetGroup
        facet="difficulty"
        label="Difficulty"
        options={toOptions(EXERCISE_DIFFICULTIES)}
        selected={params.difficulty}
        onToggle={toggle}
        openByDefault
      />
      <FacetGroup
        facet="mechanics"
        label="Mechanics"
        options={toOptions(EXERCISE_MECHANICS)}
        selected={params.mechanics}
        onToggle={toggle}
      />
      <FacetGroup
        facet="laterality"
        label="Laterality"
        options={toOptions(EXERCISE_LATERALITIES)}
        selected={params.laterality}
        onToggle={toggle}
      />
      <FacetGroup
        facet="bodyRegion"
        label="Body region"
        options={toOptions(taxonomy.bodyRegions)}
        selected={params.bodyRegion}
        onToggle={toggle}
      />
      <FacetGroup
        facet="category"
        label="Category"
        options={toOptions(taxonomy.categories)}
        selected={params.category}
        onToggle={toggle}
      />
      <FacetGroup
        facet="muscle"
        label="Muscle"
        options={taxonomy.muscles.map((muscle) => ({
          value: muscle.slug,
          // Group muscles carry no parent; marking them keeps "Chest" (the
          // group) distinguishable from "Pectoralis Major" (one of its
          // muscles), which are both selectable and both match.
          label: muscle.parentId === null ? `${muscle.name} (group)` : muscle.name,
        }))}
        selected={params.muscle}
        onToggle={toggle}
      />
      <FacetGroup
        facet="equipment"
        label="Equipment"
        options={taxonomy.equipment.map((item) => ({
          value: item.slug,
          label: item.name,
        }))}
        selected={params.equipment}
        onToggle={toggle}
      />
      <FacetGroup
        facet="movementPattern"
        label="Movement pattern"
        options={taxonomy.movementPatterns.map((pattern) => ({
          value: pattern.slug,
          label: pattern.name,
        }))}
        selected={params.movementPattern}
        onToggle={toggle}
      />
    </section>
  );
}

/**
 * One collapsible facet.
 *
 * Collapsed by default for the long ones: muscles alone has 57 options, and
 * nine facets expanded at once would bury the results under their own filters.
 * `<details>` rather than state so a closed group still contains real,
 * findable checkboxes.
 */
function FacetGroup({
  facet,
  label,
  options,
  selected,
  onToggle,
  openByDefault = false,
}: {
  facet: ListFacet;
  label: string;
  options: Option[];
  selected: readonly string[];
  onToggle: (facet: ListFacet, value: string) => void;
  openByDefault?: boolean;
}) {
  if (options.length === 0) return null;

  return (
    <details open={openByDefault || selected.length > 0} data-testid={`facet-${facet}`}>
      <summary className="cursor-pointer text-sm text-[var(--color-ink-muted)]">
        {label}
        {selected.length > 0 ? ` · ${String(selected.length)}` : ""}
      </summary>

      <div className="mt-2 flex max-h-48 flex-wrap gap-2 overflow-y-auto">
        {options.map((option) => {
          const isSelected = selected.includes(option.value);

          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onToggle(facet, option.value)}
              data-testid={`filter-${facet}-${option.value}`}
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
    </details>
  );
}
