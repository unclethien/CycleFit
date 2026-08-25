"use client";

import type { ExerciseListParams } from "@/lib/exercises/list-params";

/**
 * Page controls, shared by the desktop table and the phone cards.
 *
 * Both viewports page the same server-side result set, so the arithmetic lives
 * in one place — a second copy is a second chance to disagree about what the
 * last page is.
 */

export function ExercisePagination({
  totalCount,
  params,
  onChange,
  disabled,
}: {
  totalCount: number;
  params: ExerciseListParams;
  onChange: (patch: Partial<ExerciseListParams>) => void;
  disabled: boolean;
}) {
  // A filter that matches nothing still has one (empty) page; reporting 0 would
  // render "Page 1 of 0".
  const pageCount = Math.max(1, Math.ceil(totalCount / params.pageSize));
  const isFirst = params.pageIndex <= 0;
  const isLast = params.pageIndex >= pageCount - 1;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <span data-testid="page-status">
        Page {params.pageIndex + 1} of {pageCount}
      </span>

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={disabled || isFirst}
          onClick={() => onChange({ pageIndex: params.pageIndex - 1 })}
          data-testid="previous-page"
          className="rounded-lg border border-[var(--color-border-subtle)] px-4 disabled:opacity-40"
        >
          Previous
        </button>
        <button
          type="button"
          disabled={disabled || isLast}
          onClick={() => onChange({ pageIndex: params.pageIndex + 1 })}
          data-testid="next-page"
          className="rounded-lg border border-[var(--color-border-subtle)] px-4 disabled:opacity-40"
        >
          Next
        </button>

        <label className="flex items-center gap-2">
          <span className="text-[var(--color-ink-muted)]">Per page</span>
          <select
            value={params.pageSize}
            onChange={(event) => onChange({ pageSize: Number(event.target.value) })}
            data-testid="page-size"
            className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-2 py-2"
          >
            {[25, 50, 100].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
