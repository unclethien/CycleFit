"use client";

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { Icon } from "@/components/icon";
import { SearchField, Segmented } from "@/components/nx";
import { toSearchParams, type ExerciseListParams } from "@/lib/exercises/list-params";
import { fetchJson } from "@/lib/query/fetch-json";
import { exerciseKeys } from "@/lib/query/keys";
import { ExerciseList } from "./exercise-list";
import {
  FACETS,
  facetOptions,
  openFacetSheet,
  openMoreSheet,
  type ListFacet,
} from "./filter-sheet";
import { SemanticSearch } from "./semantic-search";
import type { ExerciseListResult } from "@/server/repositories/exercises";
import type { ExerciseTaxonomy } from "@/server/repositories/taxonomy";

/**
 * `/library`: the exercise catalog (FRONTEND_DATA_ARCHITECTURE.md §5).
 *
 * `params` is the only description of what is on the screen. The search box,
 * the facet buttons and the More sheet all write into it, and it is the whole
 * query key, so the list is always the server's answer to it: filtering,
 * sorting and paging are the repository's WHERE, ORDER BY, LIMIT and OFFSET,
 * never a pass over rows already here. "Show more" asks for the next page
 * under the same key and appends it.
 */

/** How long typing has to pause before the search becomes a request. */
const TYPING_PAUSE_MS = 300;

type SearchMode = "keyword" | "meaning";

const MODES = [
  { value: "keyword", label: "Keyword" },
  { value: "meaning", label: "Meaning" },
] as const;

/** What All restores: no facet and the default status. Sort is not a filter. */
const NO_FILTERS: Pick<ExerciseListParams, ListFacet | "active"> = {
  active: true,
  muscle: [],
  equipment: [],
  modality: [],
  bodyRegion: [],
  category: [],
  movementPattern: [],
  difficulty: [],
  mechanics: [],
  laterality: [],
};

export function LibraryScreen({
  taxonomy,
  initialParams,
  meaningSearch = false,
}: {
  taxonomy: ExerciseTaxonomy;
  initialParams: ExerciseListParams;
  /**
   * Whether this deployment can run a search by meaning. Read from the
   * server's setting rather than learned from a failed request, so the mode is
   * either offered for the whole visit or never shown.
   */
  meaningSearch?: boolean;
}) {
  const pathname = usePathname();

  // Paging belongs to the infinite query: a shared link restores its filters
  // and sort, and starts at the top.
  const [params, setParams] = useState<ExerciseListParams>({
    ...initialParams,
    pageIndex: 0,
  });
  const [typed, setTyped] = useState(initialParams.q ?? "");
  const [mode, setMode] = useState<SearchMode>("keyword");

  const change = (patch: Partial<ExerciseListParams>) =>
    setParams((current) => ({ ...current, ...patch, pageIndex: 0 }));

  // `q` is in the query key, so each keystroke would be its own request and
  // cache entry; the box only writes to the params once typing pauses.
  useEffect(() => {
    const text = typed.trim();
    const q = text === "" ? undefined : text;
    if (q === params.q) return;
    const timer = setTimeout(() => change({ q }), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
    // `change` is a new function each render; depending on it would restart
    // the pause on every render and the search would never fire.
  }, [typed, params.q]);

  // The address bar mirrors the params, which is what makes a filtered library
  // link reopen filtered. Written with the history API rather than the router:
  // `router.replace` navigates, and a navigation re-runs the server page (a
  // session check and the taxonomy query) for a URL whose only news is state
  // this component already holds. Next syncs the native call with
  // `usePathname`/`useSearchParams`. Replaced, not pushed: ticking a filter is
  // not a navigation, and Back should leave the library rather than untick it.
  useEffect(() => {
    // The serialised params always carry the page, size and sort, so the query
    // is never empty.
    const next = `${pathname}?${toSearchParams(params).toString()}`;
    if (next === `${window.location.pathname}${window.location.search}`) return;
    window.history.replaceState(null, "", next);
  }, [params, pathname]);

  const list = useInfiniteQuery({
    queryKey: exerciseKeys.list(params),
    queryFn: ({ pageParam }) =>
      fetchJson<ExerciseListResult>(
        `/api/exercises?${toSearchParams({ ...params, pageIndex: pageParam }).toString()}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last) =>
      (last.pageIndex + 1) * last.pageSize < last.totalCount
        ? last.pageIndex + 1
        : undefined,
    // The old rows stay on the screen until the new ones land, so a filter
    // change does not empty the list and jump the page.
    placeholderData: keepPreviousData,
  });

  const rows = list.data?.pages.flatMap((page) => page.rows) ?? [];
  const total = list.data?.pages[0]?.totalCount ?? 0;

  // Status narrows the list as a facet does, so it counts here too: All is lit
  // only when nothing narrows it.
  const filtersOn =
    params.active !== true || FACETS.some(({ facet }) => params[facet].length > 0);
  // Filters out of sight in More filters are counted on its button, so a
  // narrowed list always says by how much from the row above it. Status is a
  // filter; sort is not, and only lights the button.
  const hiddenFacets = FACETS.filter((entry) => !entry.common);
  const hiddenCount =
    hiddenFacets.reduce((total, { facet }) => total + params[facet].length, 0) +
    (params.active === true ? 0 : 1);
  const moreOn =
    hiddenCount > 0 || params.sortKey !== "name" || params.sortDirection !== "asc";

  const openFacet = (facet: ListFacet, label: string) =>
    openFacetSheet({
      facet,
      label,
      options: facetOptions(facet, taxonomy),
      selected: params[facet],
      // Four facets are enum arrays in the schema; the sheet only hands back
      // values from the facet's own options, so the widening is safe.
      onChange: (values) => change({ [facet]: values } as Partial<ExerciseListParams>),
    });

  const openMore = () =>
    openMoreSheet({
      state: {
        active: params.active,
        sortKey: params.sortKey,
        sortDirection: params.sortDirection,
      },
      onChange: change,
      facets: hiddenFacets.map(({ facet, label }) => ({
        facet,
        label,
        options: facetOptions(facet, taxonomy),
        selected: params[facet],
      })),
      onFacetChange: (facet, values) =>
        change({ [facet]: values } as Partial<ExerciseListParams>),
    });

  return (
    <main className="nx-page nx-library">
      <header className="nx-pagehdr">
        <div>
          <h1>Library</h1>
          <p className="nx-pagehdr-sub" data-testid="library-count">
            {list.isError
              ? "Could not load exercises."
              : `${total.toLocaleString()} exercise${total === 1 ? "" : "s"}`}
          </p>
        </div>
        {/* The two ways in for an exercise the catalog lacks: from a saved
            clip, or typed in by hand. */}
        <div className="nx-pagehdr-acts">
          {/* Named in words: a sparkle alone says nothing about saved clips.
              The spoken name starts with the visible word, so saying it works. */}
          <Link
            href="/inspiration"
            className="nx-btn"
            data-variant="ghost"
            data-size="sm"
            aria-label="Inbox of saved clips"
            data-testid="inspiration-link"
          >
            <Icon name="sparkles" />
            <span>Inbox</span>
          </Link>
          <Link
            href="/library/new"
            className="nx-iconbtn"
            aria-label="New exercise"
            data-testid="new-exercise-link"
          >
            <Icon name="plus" />
          </Link>
        </div>
      </header>

      <div className="grid gap-3">
        {/* No Meaning option at all where the deployment has no embeddings:
            the keyword search is the whole of the search there. */}
        {meaningSearch ? (
          <Segmented
            options={MODES}
            value={mode}
            onChange={setMode}
            aria-label="Search mode"
            testId="search-mode"
          />
        ) : null}

        {meaningSearch && mode === "meaning" ? (
          <SemanticSearch />
        ) : (
          <>
            <SearchField
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onClear={() => setTyped("")}
              placeholder="Search by name or alias"
              aria-label="Search by name or alias"
              maxLength={200}
              data-testid="library-search"
            />

            <div className="nx-facets">
              <button
                type="button"
                className="nx-facet"
                aria-pressed={!filtersOn}
                onClick={() => change(NO_FILTERS)}
                data-testid="facet-all"
              >
                All
              </button>
              {FACETS.filter((entry) => entry.common).map(({ facet, label }) => {
                const picked = params[facet].length;
                return (
                  <button
                    key={facet}
                    type="button"
                    className="nx-facet"
                    aria-pressed={picked > 0}
                    onClick={() => openFacet(facet, label)}
                    data-testid={`facet-${facet}`}
                  >
                    <span>
                      {label}
                      {picked > 0 ? ` · ${String(picked)}` : ""}
                    </span>
                    <Icon name="chevronDown" />
                  </button>
                );
              })}
              <button
                type="button"
                className="nx-facet"
                aria-pressed={moreOn}
                onClick={openMore}
                data-testid="facet-more"
              >
                <span>
                  More filters
                  {hiddenCount > 0 ? ` · ${String(hiddenCount)}` : ""}
                </span>
                <Icon name="chevronDown" />
              </button>
            </div>

            <ExerciseList
              rows={rows}
              isPending={list.isPending}
              isError={list.isError}
              hasMore={list.hasNextPage}
              isLoadingMore={list.isFetchingNextPage}
              onMore={() => void list.fetchNextPage()}
            />
          </>
        )}
      </div>
    </main>
  );
}
