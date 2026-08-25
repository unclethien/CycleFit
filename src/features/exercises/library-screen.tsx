"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { toSearchParams, type ExerciseListParams } from "@/lib/exercises/list-params";
import { fetchJson } from "@/lib/query/fetch-json";
import { exerciseKeys } from "@/lib/query/keys";
import { ExerciseCards } from "./exercise-cards";
import { ExerciseFilterBar } from "./exercise-filter-bar";
import { ExerciseTable } from "./exercise-table";
import { SemanticSearch } from "./semantic-search";
import type { ExerciseListResult } from "@/server/repositories/exercises";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * `/library` — the exercise catalog (FRONTEND_DATA_ARCHITECTURE.md §5).
 *
 * `params` is the ONE piece of state describing what is on screen. The table's
 * sorting and pagination are derived from it rather than held beside it, and
 * the filter bar writes into it directly. Two stores of "what is being shown"
 * is how a client-side filter layer gets reintroduced by accident, and §2 is
 * explicit that the query key must be the whole param object rather than a
 * subset the client then re-filters.
 *
 * Nothing here filters, sorts or slices rows. Every one of those is a WHERE,
 * an ORDER BY, a LIMIT and an OFFSET in the repository.
 */

/** How long the search box waits before turning keystrokes into a request. */
const QUERY_DEBOUNCE_MS = 300;

export function LibraryScreen({
  taxonomy,
  initialParams,
}: {
  taxonomy: ExerciseTaxonomy;
  initialParams: ExerciseListParams;
}) {
  const router = useRouter();
  const pathname = usePathname();

  const [params, setParams] = useState<ExerciseListParams>(initialParams);
  const [queryText, setQueryText] = useState(initialParams.q ?? "");

  /**
   * Every change except paging returns to the first page.
   *
   * Narrowing a filter while on page 7 usually leaves fewer than 7 pages, and
   * the result is a correct-but-empty screen that reads as "no exercises match"
   * when the truth is "you are past the end".
   */
  function applyParams(patch: Partial<ExerciseListParams>): void {
    setParams((current) => ({
      ...current,
      ...patch,
      ...("pageIndex" in patch ? {} : { pageIndex: 0 }),
    }));
  }

  // Typing is local until it settles: the query key contains `q`, so binding it
  // straight through would fire one request per keystroke and cache each one.
  useEffect(() => {
    const trimmed = queryText.trim();
    const next = trimmed === "" ? undefined : trimmed;
    if (next === params.q) return;

    const timer = setTimeout(() => {
      applyParams(next === undefined ? { q: undefined } : { q: next });
    }, QUERY_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
    // Deliberately not depending on `applyParams`: it is redefined every
    // render and would restart the debounce on each one, so the request would
    // never settle while anything else on the screen re-rendered.
  }, [queryText, params.q]);

  /**
   * Keeps the address bar showing what is on screen.
   *
   * The backend decided to filter on taxonomy *slugs* rather than ids precisely
   * so a filtered library URL can be shared; that only becomes true if the URL
   * actually carries the filters. `replace`, not `push` — a filter chip is not
   * a navigation, and making each one a history entry turns Back into an
   * undo-one-chip button.
   */
  useEffect(() => {
    router.replace(`${pathname}?${toSearchParams(params).toString()}`, {
      scroll: false,
    });
  }, [params, pathname, router]);

  const list = useQuery({
    queryKey: exerciseKeys.list(params),
    queryFn: () =>
      fetchJson<ExerciseListResult>(
        `/api/exercises?${toSearchParams(params).toString()}`,
      ),
    // Without this the table empties on every page/sort change and the layout
    // jumps; the previous page stays put until the next one lands.
    placeholderData: keepPreviousData,
  });

  const rows = list.data?.rows ?? [];
  const totalCount = list.data?.totalCount ?? 0;

  return (
    <main className="mx-auto flex min-h-dvh max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6">
      <header className="flex items-baseline justify-between gap-4">
        <h1 className="text-2xl font-semibold">Library</h1>
        <div className="flex items-center gap-4 text-sm">
          <Link
            href="/library/new"
            className="underline"
            data-testid="new-exercise-link"
          >
            New exercise
          </Link>
          <Link href="/today" className="text-[var(--color-ink-muted)] underline">
            Today
          </Link>
        </div>
      </header>

      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-2">
          <span className="text-sm">Search by name or alias</span>
          <input
            type="search"
            value={queryText}
            onChange={(event) => setQueryText(event.target.value)}
            placeholder="Barbell squat"
            maxLength={200}
            data-testid="library-search"
            className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
          />
        </label>

        <SemanticSearch />
      </div>

      <ExerciseFilterBar taxonomy={taxonomy} params={params} onChange={applyParams} />

      <p className="text-sm text-[var(--color-ink-muted)]" data-testid="library-count">
        {list.isError
          ? "Could not load exercises."
          : `${totalCount.toLocaleString()} exercise${totalCount === 1 ? "" : "s"}`}
      </p>

      {/* §5's screen table: a data-heavy admin table on desktop, cards on a
          phone. Both are driven by the same server-side params. */}
      <div className="hidden md:block" data-testid="library-desktop">
        <ExerciseTable
          rows={rows}
          totalCount={totalCount}
          params={params}
          onChange={applyParams}
        />
      </div>
      <div className="md:hidden" data-testid="library-phone">
        <ExerciseCards
          rows={rows}
          totalCount={totalCount}
          params={params}
          onChange={applyParams}
        />
      </div>
    </main>
  );
}
