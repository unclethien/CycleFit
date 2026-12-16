"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Row, SearchField } from "@/components/nx";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { fetchJson } from "@/lib/query/fetch-json";
import { ExerciseItem } from "./exercise-list";
import type { SemanticMatch } from "@/server/services/exercise-search";

/**
 * Semantic search — the "Meaning" half of the library's search mode.
 *
 * `ENABLE_EMBEDDINGS` is false by default and pinned false for e2e. The library
 * page reads the same setting and offers this mode only where it is on, so a
 * lifter is never handed a search the deployment cannot run. What reaches
 * this component is a search that can run, and a request that fails is a
 * fault of that one request: the query stays in the field and Retry asks
 * again. A failure never takes the mode away, or one dropped connection would
 * remove it for the rest of the visit.
 *
 * A mutation rather than a query: this fires on submit, each request costs an
 * external embedding call, and nothing should re-run it on focus or reconnect.
 */

type SemanticResponse = { rows: SemanticMatch[]; model: string };

export function SemanticSearch() {
  const [query, setQuery] = useState("");

  const search = useMutation({
    mutationFn: (text: string) =>
      fetchJson<SemanticResponse>(
        `/api/exercises/search?q=${encodeURIComponent(text)}`,
      ),
  });

  const rows = search.data?.rows ?? [];
  const run = () => {
    const text = query.trim();
    if (text.length > 0) search.mutate(text);
  };

  return (
    <div className="grid gap-3" data-testid="semantic-search">
      <form
        className="nx-libsearch"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <SearchField
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery("")}
          placeholder="Describe what you want to train"
          aria-label="Describe what you want to train"
          maxLength={200}
          data-testid="semantic-input"
        />
        <Button
          variant="primary"
          type="submit"
          disabled={search.isPending || query.trim().length === 0}
          data-testid="semantic-submit"
        >
          {search.isPending ? "Searching…" : "Search"}
        </Button>
      </form>

      {/* One line, and the query is still in the field above it. */}
      {search.isError && !isStaleAccountError(search.error) ? (
        <p
          className="nx-note nx-retryline"
          data-tone="error"
          role="alert"
          data-testid="semantic-error"
        >
          <span>Search did not work.</span>
          <Button
            variant="ghost"
            size="sm"
            // What the field holds now: an edit made after the failure is
            // what the lifter means to search for.
            disabled={search.isPending || query.trim().length === 0}
            onClick={run}
            data-testid="semantic-retry"
          >
            Retry
          </Button>
        </p>
      ) : null}

      {search.isSuccess ? (
        rows.length === 0 ? (
          <div className="nx-box">
            <Row icon="sparkles" title="No close matches." />
          </div>
        ) : (
          <div className="nx-box nx-exgrid" data-testid="semantic-results">
            {rows.map((row) => (
              <ExerciseItem
                key={row.id}
                row={row}
                trailing={
                  <span className="nx-count tabular-nums">{row.score.toFixed(2)}</span>
                }
              />
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}
