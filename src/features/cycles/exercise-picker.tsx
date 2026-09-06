/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/sheets.jsx `ExercisePicker`), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: the list is a name search over CycleFit's catalog
 * endpoint rather than a filter over a bundled dataset, so there are no body
 * part or equipment chips and the results wait for two typed characters.
 */
"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Icon } from "@/components/icon";
import { Button, SearchField } from "@/components/controls";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";
import { exerciseListParamsSchema } from "@/lib/exercises/list-params";
import { fetchJson } from "@/lib/query/fetch-json";
import { exerciseKeys } from "@/lib/query/keys";

/**
 * Name search over the catalog, for adding an exercise to a day.
 *
 * Uses the structured listing rather than `/api/exercises/search`: semantic
 * search sits behind ENABLE_EMBEDDINGS, which defaults to false and is pinned
 * false for e2e, so the vector endpoint answers 503 on the ordinary path. Name
 * and alias matching needs no embeddings and is what a builder wants anyway —
 * the user adding "Barbell Row" is looking for that row, not for neighbours.
 */

const PAGE_SIZE = 10;

export type ExerciseMatch = {
  id: string;
  name: string;
  modality: string;
  laterality?: string | null;
};

export function ExercisePickerSheet({
  onPick,
  close,
}: {
  onPick: (exercise: ExerciseMatch) => void;
  close: () => void;
}) {
  const [query, setQuery] = useState("");

  const trimmed = query.trim();
  // Below two characters every query returns most of a 3,240-row catalog, which
  // is a slow way to show the user nothing they were looking for.
  const enabled = trimmed.length >= 2;

  const params = exerciseListParamsSchema.parse({
    ...(enabled ? { q: trimmed } : {}),
    pageSize: PAGE_SIZE,
  });

  const results = useQuery({
    queryKey: exerciseKeys.list(params),
    queryFn: () =>
      fetchJson<{ rows: ExerciseMatch[] }>(
        `/api/exercises?q=${encodeURIComponent(trimmed)}&pageSize=${PAGE_SIZE}`,
      ),
    enabled,
  });

  const rows = results.data?.rows ?? [];

  return (
    <div data-testid="exercise-picker">
      <h3>Add exercise</h3>

      <SearchField
        autoFocus
        placeholder="Search exercises"
        aria-label="Search exercises"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onClear={() => setQuery("")}
        data-testid="exercise-search-input"
      />

      {results.isError ? (
        <p className="small err" role="alert" data-testid="picker-error">
          {results.error.message}
        </p>
      ) : null}

      {enabled && results.data?.rows.length === 0 ? (
        <div className="empty" data-testid="picker-empty">
          Nothing matches “{trimmed}”.
        </div>
      ) : null}

      {!enabled ? (
        <p className="small dim picker-hint">Type at least two letters to search.</p>
      ) : null}

      {rows.length > 0 ? (
        <div className="list picker-list">
          {rows.map((row) => (
            <button
              key={row.id}
              type="button"
              className="item"
              data-testid={`pick-exercise-${row.id}`}
              onClick={() => {
                close();
                onPick(row);
              }}
            >
              <span className="lrow-i">
                <Icon name="dumbbell" />
              </span>
              <div className="grow">
                <div className="tt">{row.name}</div>
                <div className="ss">{row.modality}</div>
              </div>
              <Icon name="plus" className="chev" />
            </button>
          ))}
        </div>
      ) : null}

      <Button variant="ghost" onClick={close} data-testid="cancel-exercise-picker">
        Cancel
      </Button>
    </div>
  );
}

/** Opens the picker as a sheet; `onPick` runs after the sheet has closed. */
export function openExercisePicker(
  onPick: (exercise: ExerciseMatch) => void,
): SheetHandle {
  return openSheet((close) => <ExercisePickerSheet onPick={onPick} close={close} />);
}
