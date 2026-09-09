/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/views/Library.jsx, the header, search box, chip row, list and
 * "Show more" composition), licensed AGPL-3.0-or-later; see NOTICE.md.
 * Adapted: every filter, sort and page is a server round-trip keyed on one
 * param object and mirrored into the URL; the chips open sheets instead of
 * naming values; a second search mode asks the embedding endpoint.
 */
"use client";

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Segmented, SearchField } from "@/components/controls";
import { Icon } from "@/components/icon";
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
 * `/library` — the exercise catalog (FRONTEND_DATA_ARCHITECTURE.md §5).
 *
 * `params` is the ONE piece of state describing what is on screen. Sort,
 * status and every facet are derived from it rather than held beside it, and
 * the sheets write into it directly. Two stores of "what is being shown" is
 * how a client-side filter layer gets reintroduced by accident, and §2 is
 * explicit that the query key must be the whole param object rather than a
 * subset the client then re-filters.
 *
 * Nothing here filters, sorts or slices rows. Every one of those is a WHERE,
 * an ORDER BY, a LIMIT and an OFFSET in the repository. "Show more" asks for
 * the next `pageIndex` under the same key; the pages are concatenated, never
 * re-sorted.
 */

/** How long the search box waits before turning keystrokes into a request. */
const QUERY_DEBOUNCE_MS = 300;

type SearchMode = "keyword" | "meaning";

const MODE_OPTIONS = [
  { value: "keyword", label: "Keyword" },
  { value: "meaning", label: "Meaning" },
] as const;

const EMPTY_FACETS: Pick<ExerciseListParams, ListFacet> = {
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
}: {
  taxonomy: ExerciseTaxonomy;
  initialParams: ExerciseListParams;
}) {
  const router = useRouter();
  const pathname = usePathname();

  // The page index lives in the infinite query, not in the params: a shared
  // link restores its filters and sort and starts from the top.
  const [params, setParams] = useState<ExerciseListParams>({
    ...initialParams,
    pageIndex: 0,
  });
  const [queryText, setQueryText] = useState(initialParams.q ?? "");
  const [mode, setMode] = useState<SearchMode>("keyword");
  const [semanticUnavailable, setSemanticUnavailable] = useState(false);

  function applyParams(patch: Partial<ExerciseListParams>): void {
    setParams((current) => ({ ...current, ...patch, pageIndex: 0 }));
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
    // Without this the list empties on every filter or sort change and the
    // layout jumps; the previous rows stay put until the next ones land.
    placeholderData: keepPreviousData,
  });

  const rows = list.data?.pages.flatMap((page) => page.rows) ?? [];
  const totalCount = list.data?.pages[0]?.totalCount ?? 0;

  const facetCount = FACETS.reduce(
    (total, { facet }) => total + params[facet].length,
    0,
  );
  const moreOn =
    params.active !== true ||
    params.sortKey !== "name" ||
    params.sortDirection !== "asc";

  function openFacet(facet: ListFacet, label: string): void {
    openFacetSheet({
      facet,
      label,
      options: facetOptions(facet, taxonomy),
      selected: params[facet],
      // The cast is deliberate: four facets are enum arrays in the schema, and
      // the sheet only ever hands back values from that facet's own options.
      onChange: (values) =>
        applyParams({ [facet]: values } as Partial<ExerciseListParams>),
    });
  }

  return (
    <main className="page">
      <div className="hdr">
        <div>
          <h1>Library</h1>
          <div className="sub" data-testid="library-count">
            {list.isError
              ? "Could not load exercises."
              : `${totalCount.toLocaleString()} exercise${totalCount === 1 ? "" : "s"}`}
          </div>
        </div>
        {/* Two ways to add an exercise, side by side: type one in, or review
            what came out of a video you saved. */}
        <div className="row" style={{ gap: 8 }}>
          <Link
            href="/inspiration"
            className="iconbtn"
            aria-label="Inspiration inbox"
            data-testid="inspiration-link"
          >
            <Icon name="sparkles" />
          </Link>
          <Link
            href="/library/new"
            className="iconbtn"
            aria-label="New exercise"
            data-testid="new-exercise-link"
          >
            <Icon name="plus" />
          </Link>
        </div>
      </div>

      {/* The "Meaning" mode retires itself once the deployment says it has no
          embeddings; what remains is a plain keyword search. */}
      {semanticUnavailable ? null : (
        <Segmented
          className="libmode"
          options={MODE_OPTIONS}
          value={mode}
          onChange={setMode}
          aria-label="Search mode"
          testId="search-mode"
        />
      )}

      {mode === "meaning" ? (
        <SemanticSearch
          onUnavailable={() => {
            setSemanticUnavailable(true);
            setMode("keyword");
          }}
        />
      ) : (
        <>
          <SearchField
            value={queryText}
            onChange={(event) => setQueryText(event.target.value)}
            onClear={() => setQueryText("")}
            placeholder="Search by name or alias"
            aria-label="Search by name or alias"
            maxLength={200}
            data-testid="library-search"
          />

          <div className="chips libchips">
            <button
              type="button"
              className={facetCount === 0 ? "chip on" : "chip"}
              aria-pressed={facetCount === 0}
              onClick={() => applyParams(EMPTY_FACETS)}
              data-testid="facet-all"
            >
              All
            </button>
            {FACETS.map(({ facet, label }) => {
              const picked = params[facet].length;
              return (
                <button
                  key={facet}
                  type="button"
                  className={picked > 0 ? "chip on" : "chip"}
                  aria-pressed={picked > 0}
                  onClick={() => openFacet(facet, label)}
                  data-testid={`facet-${facet}`}
                >
                  {label}
                  {picked > 0 ? ` · ${String(picked)}` : ""}
                </button>
              );
            })}
            <button
              type="button"
              className={moreOn ? "chip on" : "chip"}
              aria-pressed={moreOn}
              onClick={() =>
                openMoreSheet({
                  state: {
                    active: params.active,
                    sortKey: params.sortKey,
                    sortDirection: params.sortDirection,
                  },
                  onChange: applyParams,
                })
              }
              data-testid="facet-more"
            >
              More
            </button>
          </div>

          <ExerciseList
            rows={rows}
            isPending={list.isPending}
            isError={list.isError}
            hasMore={list.hasNextPage}
            isLoadingMore={list.isFetchingNextPage}
            onMore={() => {
              void list.fetchNextPage();
            }}
          />
        </>
      )}
    </main>
  );
}
