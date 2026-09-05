/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Library.jsx, the body-part and equipment chip rows),
 * licensed AGPL-3.0-or-later; see NOTICE.md. Adapted: openGym filters two
 * facets in memory with one chip per value; CycleFit has nine facets against a
 * server-side query, so each chip names a facet and opens a sheet of its
 * values, and a "More" sheet carries status and sort.
 */
"use client";

import { useState } from "react";

import { Button, SearchField, Segmented, SelectRow } from "@/components/controls";
import { Icon } from "@/components/icon";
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

/** Facets whose values are an array of slugs/strings in the param object. */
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
 * Chip order. The two a person reaches for first — what it works and what it
 * needs — lead; the catalog's classification facets trail.
 */
export const FACETS: readonly { facet: ListFacet; label: string }[] = [
  { facet: "muscle", label: "Muscle" },
  { facet: "equipment", label: "Equipment" },
  { facet: "modality", label: "Modality" },
  { facet: "bodyRegion", label: "Region" },
  { facet: "category", label: "Category" },
  { facet: "movementPattern", label: "Movement" },
  { facet: "difficulty", label: "Difficulty" },
  { facet: "mechanics", label: "Mechanics" },
  { facet: "laterality", label: "Laterality" },
];

function plain(values: readonly string[]): FacetOption[] {
  return values.map((value) => ({ value, label: value }));
}

/**
 * Options come from the Server Component shell, which already had a database
 * connection open; selections are taxonomy *slugs*, not ids, which is what
 * makes a filtered library URL shareable.
 */
export function facetOptions(
  facet: ListFacet,
  taxonomy: ExerciseTaxonomy,
): FacetOption[] {
  switch (facet) {
    case "muscle":
      return taxonomy.muscles.map((muscle) => ({
        value: muscle.slug,
        // Group muscles carry no parent; marking them keeps "Chest" (the
        // group) apart from "Pectoralis Major" (one of its muscles), which are
        // both selectable and both match.
        label: muscle.parentId === null ? `${muscle.name} (group)` : muscle.name,
      }));
    case "equipment":
      return taxonomy.equipment.map((item) => ({ value: item.slug, label: item.name }));
    case "movementPattern":
      return taxonomy.movementPatterns.map((pattern) => ({
        value: pattern.slug,
        label: pattern.name,
      }));
    case "bodyRegion":
      return plain(taxonomy.bodyRegions);
    case "category":
      return plain(taxonomy.categories);
    case "modality":
      return plain(EXERCISE_MODALITIES);
    case "difficulty":
      return plain(EXERCISE_DIFFICULTIES);
    case "mechanics":
      return plain(EXERCISE_MECHANICS);
    case "laterality":
      return plain(EXERCISE_LATERALITIES);
  }
}

/** Lists longer than this get a filter box; muscles alone has 57 entries. */
const SEARCH_THRESHOLD = 12;

/**
 * The selection is normalised the same way the schema would: deduped and
 * sorted. It goes straight into the query key without passing through the
 * schema, so the same two values picked in a different order must not produce
 * two cache entries.
 */
function normalise(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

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
  // Local mirror of the selection: the sheet's render closure was captured
  // when it opened, so the list behind it cannot feed changes back in.
  const [picked, setPicked] = useState<string[]>(() => normalise(selected));
  const [filter, setFilter] = useState("");

  const needle = filter.trim().toLowerCase();
  const shown =
    needle === ""
      ? options
      : options.filter((option) => option.label.toLowerCase().includes(needle));

  function apply(next: string[]): void {
    setPicked(next);
    onChange(next);
  }

  function toggle(value: string): void {
    apply(
      normalise(
        picked.includes(value)
          ? picked.filter((entry) => entry !== value)
          : [...picked, value],
      ),
    );
  }

  return (
    <>
      <h3>{label}</h3>

      {options.length > SEARCH_THRESHOLD ? (
        <SearchField
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          onClear={() => setFilter("")}
          placeholder={`Find a ${label.toLowerCase()}`}
          aria-label={`Find a ${label.toLowerCase()}`}
          data-testid="facet-search"
        />
      ) : null}

      {shown.length === 0 ? (
        <p className="small dim">Nothing called that.</p>
      ) : (
        <div className="sect-b facet-list">
          {shown.map((option) => {
            const on = picked.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                role="checkbox"
                aria-checked={on}
                className="lrow tap"
                data-testid={`filter-${facet}-${option.value}`}
                onClick={() => toggle(option.value)}
              >
                <span className="lrow-m">
                  <span className="lrow-t">{option.label}</span>
                </span>
                <span className={on ? "chk on" : "chk"} aria-hidden="true">
                  <Icon name="check" />
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="actions">
        {picked.length > 0 ? (
          <Button variant="ghost" onClick={() => apply([])} data-testid="facet-clear">
            Clear
          </Button>
        ) : null}
        <Button variant="primary" onClick={close} data-testid="facet-done">
          Done
        </Button>
      </div>
    </>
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

// A `Record` over the key union: adding a sort key without a label is a type
// error here rather than a silently shorter sheet.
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

export type MoreState = Pick<
  ExerciseListParams,
  "active" | "sortKey" | "sortDirection"
>;

const STATUS_OPTIONS = [
  { value: "true", label: "Active" },
  { value: "false", label: "Retired" },
  { value: "all", label: "All" },
] as const;

const DIRECTION_OPTIONS = [
  { value: "asc", label: "Ascending" },
  { value: "desc", label: "Descending" },
] as const;

function toStatus(
  active: MoreState["active"],
): (typeof STATUS_OPTIONS)[number]["value"] {
  return active === "all" ? "all" : active ? "true" : "false";
}

function MoreSheet({
  state,
  onChange,
  close,
}: {
  state: MoreState;
  onChange: (patch: Partial<MoreState>) => void;
  close: () => void;
}) {
  const [local, setLocal] = useState<MoreState>(state);

  function apply(patch: Partial<MoreState>): void {
    setLocal((current) => ({ ...current, ...patch }));
    onChange(patch);
  }

  return (
    <>
      <h3>More</h3>

      <div className="q">
        <span className="lbl">Status</span>
        <Segmented
          options={STATUS_OPTIONS}
          value={toStatus(local.active)}
          onChange={(value) =>
            apply({ active: value === "all" ? "all" : value === "true" })
          }
          aria-label="Status"
          testId="status"
        />
      </div>

      <div className="q">
        <span className="lbl">Sort</span>
        <div className="sect-b">
          <SelectRow
            title="Sort by"
            value={local.sortKey}
            options={SORT_OPTIONS}
            onChange={(sortKey) => apply({ sortKey })}
            sheetTitle="Sort by"
            testId="sort-key"
          />
        </div>
      </div>

      <Segmented
        options={DIRECTION_OPTIONS}
        value={local.sortDirection}
        onChange={(sortDirection) => apply({ sortDirection })}
        aria-label="Sort direction"
        testId="sort-direction"
      />

      <div className="actions">
        <Button variant="primary" onClick={close} data-testid="more-done">
          Done
        </Button>
      </div>
    </>
  );
}

export function openMoreSheet(props: {
  state: MoreState;
  onChange: (patch: Partial<MoreState>) => void;
}): SheetHandle {
  return openSheet((close) => <MoreSheet {...props} close={close} />);
}
