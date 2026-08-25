"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { fetchJson } from "@/lib/query/fetch-json";
import { exerciseKeys } from "@/lib/query/keys";
import { exerciseListParamsSchema } from "@/lib/exercises/list-params";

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

type Match = { id: string; name: string; modality: string };

export function ExercisePicker({
  onPick,
  onCancel,
}: {
  onPick: (exercise: Match) => void;
  onCancel: () => void;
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
      fetchJson<{ rows: Match[] }>(
        `/api/exercises?q=${encodeURIComponent(trimmed)}&pageSize=${PAGE_SIZE}`,
      ),
    enabled,
  });

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-[var(--color-border-subtle)] p-3"
      data-testid="exercise-picker"
    >
      <div className="flex gap-2">
        <input
          type="search"
          autoFocus
          placeholder="Search exercises"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          data-testid="exercise-search-input"
          className="flex-1 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2"
        />
        <button
          type="button"
          onClick={onCancel}
          data-testid="cancel-exercise-picker"
          className="rounded-lg border border-[var(--color-border-subtle)] px-3 text-sm"
        >
          Cancel
        </button>
      </div>

      {results.isError ? (
        <p className="text-sm text-[var(--color-danger)]" data-testid="picker-error">
          {results.error.message}
        </p>
      ) : null}

      {enabled && results.data?.rows.length === 0 ? (
        <p className="text-sm text-[var(--color-ink-muted)]" data-testid="picker-empty">
          Nothing matches “{trimmed}”.
        </p>
      ) : null}

      <ul className="flex flex-col gap-1">
        {(results.data?.rows ?? []).map((row) => (
          <li key={row.id}>
            <button
              type="button"
              onClick={() => onPick(row)}
              data-testid={`pick-exercise-${row.id}`}
              className="w-full rounded-lg px-2 py-2 text-left text-sm hover:bg-[var(--color-surface-raised)]"
            >
              {row.name}{" "}
              <span className="text-[var(--color-ink-muted)]">({row.modality})</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
