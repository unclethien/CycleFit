"use client";

import {
  createColumnHelper,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type OnChangeFn,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table";
import Link from "next/link";

import {
  EXERCISE_SORT_KEYS,
  type ExerciseListParams,
  type ExerciseSortKey,
} from "@/lib/exercises/list-params";
import { ExercisePagination } from "./exercise-pagination";
import type { ExerciseListRow } from "@/server/repositories/exercises";

/**
 * The desktop exercise table (FRONTEND_DATA_ARCHITECTURE.md §5).
 *
 * Every row model is off: the table renders exactly the rows the server sent,
 * in the order it sent them. ARCHITECTURE.md forbids loading the catalog to
 * sort or filter it here, and at 3,240 rows that is not theoretical.
 *
 * The table therefore contributes column definitions, header rendering and the
 * sort/page interaction; the answers all come from `/api/exercises`.
 */

/**
 * v9 requires features to be registered explicitly (they were bundled in v8).
 * Only the two state-holding features are registered, and deliberately without
 * their row models: `createSortedRowModel`/`createPaginatedRowModel` are the
 * client-side implementations, and registering one would sort or slice the
 * page a second time on top of the server's own ORDER BY and LIMIT.
 */
const features = tableFeatures({ rowSortingFeature, rowPaginationFeature });

const columnHelper = createColumnHelper<typeof features, ExerciseListRow>();

/** Sortable column ids are exactly the server's sort keys — see below. */
const SORTABLE = new Set<string>(EXERCISE_SORT_KEYS);

function isSortKey(id: string): id is ExerciseSortKey {
  return SORTABLE.has(id);
}

function joinOrDash(values: string[]): string {
  return values.length > 0 ? values.join(", ") : "—";
}

const columns = columnHelper.columns([
  columnHelper.accessor("name", {
    header: "Name",
    cell: (info) => (
      <Link
        href={`/library/${info.row.original.slug}`}
        className="underline"
        data-testid="exercise-link"
      >
        {info.getValue()}
      </Link>
    ),
  }),
  columnHelper.accessor("modality", { header: "Modality" }),
  columnHelper.accessor("difficulty", {
    header: "Difficulty",
    cell: (info) => info.getValue() ?? "—",
  }),
  columnHelper.accessor("category", {
    header: "Category",
    cell: (info) => info.getValue() ?? "—",
  }),
  columnHelper.accessor("bodyRegion", {
    header: "Body region",
    cell: (info) => info.getValue() ?? "—",
  }),
  // Display columns: the API has no sort key for an aggregated array, and a
  // column that offers a sort the server cannot perform is a lie.
  columnHelper.display({
    id: "muscles",
    header: "Muscles",
    cell: ({ row }) =>
      joinOrDash([...row.original.targetMuscles, ...row.original.primaryMuscles]),
  }),
  columnHelper.display({
    id: "equipment",
    header: "Equipment",
    cell: ({ row }) => joinOrDash(row.original.equipment),
  }),
]);

export function ExerciseTable({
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
  // Derived from params, never stored alongside them.
  const sorting: SortingState = [
    { id: params.sortKey, desc: params.sortDirection === "desc" },
  ];
  const pagination: PaginationState = {
    pageIndex: params.pageIndex,
    pageSize: params.pageSize,
  };

  const onSortingChange: OnChangeFn<SortingState> = (updater) => {
    const next = typeof updater === "function" ? updater(sorting) : updater;
    const first = next[0];
    // `enableSortingRemoval` is off below, so `next` always has an entry; the
    // guard is for the type, not for a state the table can reach.
    if (!first || !isSortKey(first.id)) return;
    onChange({ sortKey: first.id, sortDirection: first.desc ? "desc" : "asc" });
  };

  const onPaginationChange: OnChangeFn<PaginationState> = (updater) => {
    const next = typeof updater === "function" ? updater(pagination) : updater;
    onChange({ pageIndex: next.pageIndex, pageSize: next.pageSize });
  };

  const table = useTable({
    features,
    columns,
    data: rows,
    state: { sorting, pagination },
    onSortingChange,
    onPaginationChange,
    manualPagination: true,
    manualSorting: true,
    /**
     * §5 also names `manualFiltering: true`. In v9 that option only exists once
     * `columnFilteringFeature` is registered, and it is not registered here —
     * which is the stronger form of the same guarantee. `manualFiltering`
     * disables a client-side filter path that still ships; leaving the feature
     * out means there is no such path to disable. Filtering is the filter bar
     * writing into `params`, and `params` becoming a WHERE clause.
     */
    // The server knows the size of the filtered set; the client only ever holds
    // one page of it, so the table cannot work this out for itself.
    rowCount: totalCount,
    /**
     * A third click would otherwise clear the sort entirely, and the endpoint
     * has no unsorted mode — `sortKey` defaults to `name` and the repository
     * always appends an id tiebreak. Cycling asc → desc → asc keeps the UI and
     * the query describing the same thing.
     */
    enableSortingRemoval: false,
    // One sort key is all `/api/exercises` accepts.
    enableMultiSort: false,
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-x-auto rounded-xl border border-[var(--color-border-subtle)]">
        <table className="w-full text-left text-sm" data-testid="exercise-table">
          <thead className="bg-[var(--color-surface-raised)]">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  const sorted = header.column.getIsSorted();

                  return (
                    <th
                      key={header.id}
                      scope="col"
                      className="px-3 py-3 font-medium"
                      // Belongs on the column header, not on the button inside
                      // it: `aria-sort` is only defined for the columnheader
                      // role, and a button does not have one.
                      aria-sort={
                        sorted === "asc"
                          ? "ascending"
                          : sorted === "desc"
                            ? "descending"
                            : "none"
                      }
                    >
                      {canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          data-testid={`sort-${header.column.id}`}
                          className="flex items-center gap-1"
                        >
                          <table.FlexRender header={header} />
                          <span aria-hidden="true">
                            {sorted === "asc" ? "▲" : sorted === "desc" ? "▼" : ""}
                          </span>
                        </button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr
                key={row.id}
                className="border-t border-[var(--color-border-subtle)] align-top"
              >
                {row.getAllCells().map((cell) => (
                  <td key={cell.id} className="px-3 py-3">
                    <table.FlexRender cell={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>

        {rows.length === 0 ? (
          <p className="px-3 py-6 text-sm text-[var(--color-ink-muted)]">
            No exercises match these filters.
          </p>
        ) : null}
      </div>

      <ExercisePagination
        totalCount={totalCount}
        params={params}
        onChange={onChange}
        disabled={false}
      />
    </div>
  );
}
