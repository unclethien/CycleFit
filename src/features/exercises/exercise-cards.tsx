"use client";

import Link from "next/link";

import {
  EXERCISE_SORT_KEYS,
  type ExerciseListParams,
  type ExerciseSortKey,
} from "@/lib/exercises/list-params";
import { ExercisePagination } from "./exercise-pagination";
import type { ExerciseListRow } from "@/server/repositories/exercises";

/**
 * The phone exercise list (FRONTEND_DATA_ARCHITECTURE.md §5 screen table:
 * "Exercise library (phone) — custom list/card UI (search + filter chips), not
 * a table").
 *
 * Not a narrow version of the desktop table. A seven-column table on a phone
 * is either unreadable or horizontally scrolled, and PRODUCT_SPEC §13's
 * phone-first philosophy applies outside the logger too. Same params, same
 * server-side page — different presentation.
 */

const SORT_LABELS: Record<ExerciseSortKey, string> = {
  name: "Name",
  modality: "Modality",
  difficulty: "Difficulty",
  category: "Category",
  bodyRegion: "Body region",
  createdAt: "Recently added",
};

export function ExerciseCards({
  rows,
  totalCount,
  params,
  onChange,
}: {
  rows: ExerciseListRow[];
  totalCount: number;
  params: ExerciseListParams;
  onChange: (patch: Partial<ExerciseListParams>) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {/*
        The desktop sort affordance is a clickable column header, which a card
        list has nowhere to put — so sorting is an explicit control here. It
        writes the same two params.
      */}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-2">
          <span className="text-[var(--color-ink-muted)]">Sort</span>
          <select
            value={params.sortKey}
            onChange={(event) =>
              onChange({ sortKey: event.target.value as ExerciseSortKey })
            }
            data-testid="card-sort-key"
            className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-2 py-2"
          >
            {EXERCISE_SORT_KEYS.map((key) => (
              <option key={key} value={key}>
                {SORT_LABELS[key]}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={() =>
            onChange({
              sortDirection: params.sortDirection === "asc" ? "desc" : "asc",
            })
          }
          data-testid="card-sort-direction"
          className="rounded-lg border border-[var(--color-border-subtle)] px-4"
        >
          {params.sortDirection === "asc" ? "Ascending" : "Descending"}
        </button>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-[var(--color-ink-muted)]">
          No exercises match these filters.
        </p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="exercise-cards">
          {rows.map((row) => (
            <li
              key={row.id}
              className="rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
            >
              <Link
                href={`/library/${row.slug}`}
                className="font-medium underline"
                data-testid="exercise-link"
              >
                {row.name}
              </Link>
              <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
                {[row.modality, row.difficulty, row.bodyRegion]
                  .filter((value): value is string => Boolean(value))
                  .join(" · ")}
              </p>
              {row.targetMuscles.length > 0 || row.equipment.length > 0 ? (
                <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
                  {[...row.targetMuscles, ...row.equipment].join(", ")}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <ExercisePagination
        totalCount={totalCount}
        params={params}
        onChange={onChange}
        disabled={false}
      />
    </div>
  );
}
