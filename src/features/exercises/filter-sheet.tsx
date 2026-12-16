"use client";

import { useState } from "react";

import { Icon } from "@/components/icon";
import { Button, SearchField, Segmented, SelectRow } from "@/components/nx";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import {
  EXERCISE_DIFFICULTIES,
  EXERCISE_LATERALITIES,
  EXERCISE_MECHANICS,
  EXERCISE_MODALITIES,
  EXERCISE_SORT_KEYS,
  type ExerciseListParams,
  type ExerciseSortKey,
} from "@/lib/exercises/list-params";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * The library's filters. Nine facets, each a sheet of its values. The four
 * that narrow the catalogue most are buttons over the list; the other five sit
 * in More filters with status and sort. Every change is written straight back
 * to the screen's one param object, which is the query key, so the list behind
 * the sheet refetches as values are ticked.
 */

/** The param fields that hold a facet's picked values. */
export type ListFacet =
  | "muscle"
  | "equipment"
  | "modality"
  | "bodyRegion"
  | "category"
  | "movementPattern"
  | "difficulty"
  | "mechanics"
  | "laterality";

export type FacetOption = { value: string; label: string };

/**
 * Button order: what it works and what it needs first, the catalog's own
 * classifications after. `common` marks the four shown over the list: measured
 * on the catalogue, one ticked value of these leaves the smallest share of it
 * (equipment about 11%, movement 20%, muscle 24%, region 31%, weighting each
 * value by how many exercises carry it); the rest leave 34% to 82%.
 */
export const FACETS: readonly { facet: ListFacet; label: string; common?: true }[] = [
  { facet: "muscle", label: "Muscle", common: true },
  { facet: "equipment", label: "Equipment", common: true },
  { facet: "movementPattern", label: "Movement", common: true },
  { facet: "bodyRegion", label: "Region", common: true },
  { facet: "modality", label: "Modality" },
  { facet: "category", label: "Category" },
  { facet: "difficulty", label: "Difficulty" },
  { facet: "mechanics", label: "Mechanics" },
  { facet: "laterality", label: "Laterality" },
];

const asOptions = (values: readonly string[]): FacetOption[] =>
  values.map((value) => ({ value, label: value }));

/**
 * A facet's values. Taxonomy facets come from the page's server render and
 * filter on slugs, which is what lets a filtered library link be shared; the
 * enum facets are the schema's own lists.
 */
export function facetOptions(
  facet: ListFacet,
  taxonomy: ExerciseTaxonomy,
): FacetOption[] {
  switch (facet) {
    case "muscle":
      // A muscle group and one of its muscles can share a word ("Chest" and
      // "Pectoralis Major" both match chest work), so the group says it is one.
      return taxonomy.muscles.map((muscle) => ({
        value: muscle.slug,
        label: muscle.parentId === null ? `${muscle.name} (group)` : muscle.name,
      }));
    case "equipment":
      return taxonomy.equipment.map(({ slug, name }) => ({ value: slug, label: name }));
    case "movementPattern":
      return taxonomy.movementPatterns.map(({ slug, name }) => ({
        value: slug,
        label: name,
      }));
    case "bodyRegion":
      return asOptions(taxonomy.bodyRegions);
    case "category":
      return asOptions(taxonomy.categories);
    case "modality":
      return asOptions(EXERCISE_MODALITIES);
    case "difficulty":
      return asOptions(EXERCISE_DIFFICULTIES);
    case "mechanics":
      return asOptions(EXERCISE_MECHANICS);
    case "laterality":
      return asOptions(EXERCISE_LATERALITIES);
  }
}

/** Above this many values the sheet gets a find box (muscles has 57). */
const FIND_FROM = 12;

/**
 * Deduped and sorted, as the schema would leave it. The selection goes into
 * the query key without passing through the schema, and the same two values
 * ticked in another order must be the same cache entry.
 */
const canonical = (values: readonly string[]): string[] => [...new Set(values)].sort();

function FacetSheet({
  facet,
  label,
  options,
  selected,
  onChange,
  close,
}: {
  facet: ListFacet;
  label: string;
  options: FacetOption[];
  selected: readonly string[];
  onChange: (values: string[]) => void;
  close: () => void;
}) {
  // The sheet was rendered from the props it opened with, so it keeps its
  // own copy of the ticks rather than waiting for the screen to pass them back.
  const [ticked, setTicked] = useState<string[]>(() => canonical(selected));
  const [find, setFind] = useState("");

  const needle = find.trim().toLowerCase();
  const visible =
    needle === ""
      ? options
      : options.filter((option) => option.label.toLowerCase().includes(needle));

  const commit = (next: string[]) => {
    setTicked(next);
    onChange(next);
  };

  const flip = (value: string) =>
    commit(
      canonical(
        ticked.includes(value) ? ticked.filter((v) => v !== value) : [...ticked, value],
      ),
    );

  return (
    <div className="grid gap-3">
      <h3>{label}</h3>

      {options.length > FIND_FROM ? (
        <SearchField
          value={find}
          onChange={(event) => setFind(event.target.value)}
          onClear={() => setFind("")}
          placeholder={`Find a ${label.toLowerCase()}`}
          aria-label={`Find a ${label.toLowerCase()}`}
          data-testid="facet-search"
        />
      ) : null}

      {visible.length === 0 ? (
        <p className="nx-sheet-note">Nothing called that.</p>
      ) : (
        <div className="nx-box">
          {visible.map((option) => {
            const on = ticked.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                role="checkbox"
                aria-checked={on}
                className="nx-row nx-tickrow"
                data-tappable="true"
                data-testid={`filter-${facet}-${option.value}`}
                onClick={() => flip(option.value)}
              >
                <span className="nx-row-main">
                  <span className="nx-row-title">{option.label}</span>
                </span>
                <span className="nx-check-box" aria-hidden="true">
                  <Icon name="check" />
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="grid gap-2">
        <Button
          variant="primary"
          className="w-full"
          onClick={close}
          data-testid="facet-done"
        >
          Done
        </Button>
        {ticked.length > 0 ? (
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => commit([])}
            data-testid="facet-clear"
          >
            Clear
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function openFacetSheet(props: {
  facet: ListFacet;
  label: string;
  options: FacetOption[];
  selected: readonly string[];
  onChange: (values: string[]) => void;
}): SheetHandle {
  return openSheet((close) => <FacetSheet {...props} close={close} />);
}

// Keyed on the sort-key union, so a new key without a label fails to compile.
const SORT_LABELS: Record<ExerciseSortKey, string> = {
  name: "Name",
  modality: "Modality",
  difficulty: "Difficulty",
  category: "Category",
  bodyRegion: "Body region",
  createdAt: "Recently added",
};

const SORT_OPTIONS = EXERCISE_SORT_KEYS.map((value) => ({
  value,
  label: SORT_LABELS[value],
}));

/** A facet as More filters lists it: its values and what is ticked now. */
export type MoreFacet = {
  facet: ListFacet;
  label: string;
  options: FacetOption[];
  selected: readonly string[];
};

export type MoreState = Pick<
  ExerciseListParams,
  "active" | "sortKey" | "sortDirection"
>;

const STATUS_OPTIONS = [
  { value: "true", label: "Active" },
  { value: "false", label: "Retired" },
  { value: "all", label: "All" },
] as const;

type StatusValue = (typeof STATUS_OPTIONS)[number]["value"];

const DIRECTION_OPTIONS = [
  { value: "asc", label: "Ascending" },
  { value: "desc", label: "Descending" },
] as const;

const statusOf = (active: MoreState["active"]): StatusValue =>
  active === "all" ? "all" : active ? "true" : "false";

function MoreSheet({
  state,
  onChange,
  facets = [],
  onFacetChange,
  close,
}: {
  state: MoreState;
  onChange: (patch: Partial<MoreState>) => void;
  facets?: readonly MoreFacet[] | undefined;
  onFacetChange?: ((facet: ListFacet, values: string[]) => void) | undefined;
  close: () => void;
}) {
  const [shown, setShown] = useState<MoreState>(state);
  // Its own copy, as the facet sheet keeps one: the counts on the rows follow
  // what the facet sheet stacked over this one hands back.
  const [picked, setPicked] = useState<Partial<Record<ListFacet, readonly string[]>>>(
    () => Object.fromEntries(facets.map((entry) => [entry.facet, entry.selected])),
  );

  const commit = (patch: Partial<MoreState>) => {
    setShown((current) => ({ ...current, ...patch }));
    onChange(patch);
  };

  const openFacet = (entry: MoreFacet) =>
    openFacetSheet({
      facet: entry.facet,
      label: entry.label,
      options: entry.options,
      selected: picked[entry.facet] ?? [],
      onChange: (values) => {
        setPicked((current) => ({ ...current, [entry.facet]: values }));
        onFacetChange?.(entry.facet, values);
      },
    });

  return (
    <div className="grid gap-4">
      <h3>More filters</h3>

      {facets.length > 0 ? (
        <div className="nx-box">
          {facets.map((entry) => {
            const count = picked[entry.facet]?.length ?? 0;
            return (
              <button
                key={entry.facet}
                type="button"
                className="nx-row"
                data-tappable="true"
                aria-haspopup="dialog"
                onClick={() => openFacet(entry)}
                data-testid={`more-facet-${entry.facet}`}
              >
                <span className="nx-row-main">
                  <span className="nx-row-title">{entry.label}</span>
                </span>
                <span className="nx-row-value tabular-nums">
                  {count > 0 ? `${String(count)} picked` : "Any"}
                </span>
                <Icon name="chevronRight" />
              </button>
            );
          })}
        </div>
      ) : null}

      <section className="grid gap-2">
        <h4 className="nx-sheet-head">Status</h4>
        <Segmented
          options={STATUS_OPTIONS}
          value={statusOf(shown.active)}
          onChange={(value) =>
            commit({ active: value === "all" ? "all" : value === "true" })
          }
          aria-label="Status"
          testId="status"
        />
      </section>

      <section className="grid gap-2">
        <h4 className="nx-sheet-head">Sort</h4>
        <div className="nx-box">
          <SelectRow
            title="Sort by"
            value={shown.sortKey}
            options={SORT_OPTIONS}
            onChange={(sortKey) => commit({ sortKey })}
            sheetTitle="Sort by"
            testId="sort-key"
          />
        </div>
        <Segmented
          options={DIRECTION_OPTIONS}
          value={shown.sortDirection}
          onChange={(sortDirection) => commit({ sortDirection })}
          aria-label="Sort direction"
          testId="sort-direction"
        />
      </section>

      <Button
        variant="primary"
        className="w-full"
        onClick={close}
        data-testid="more-done"
      >
        Done
      </Button>
    </div>
  );
}

export function openMoreSheet(props: {
  state: MoreState;
  onChange: (patch: Partial<MoreState>) => void;
  /** The facets not shown over the list, opened from here. */
  facets?: readonly MoreFacet[];
  onFacetChange?: (facet: ListFacet, values: string[]) => void;
}): SheetHandle {
  return openSheet((close) => <MoreSheet {...props} close={close} />);
}
