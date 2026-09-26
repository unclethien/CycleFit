"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Row, SearchField } from "@/components/nx";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import { ExerciseItem } from "./exercise-list";
import type { SemanticMatch } from "@/server/services/exercise-search";

/**
 * Semantic search — the "Meaning" half of the library's search mode.
 *
 * `ENABLE_EMBEDDINGS` is false by default and pinned false for e2e, so
 * `/api/exercises/search` answering 503 is the ordinary case here, not an edge.
 * The backend went out of its way to make that distinguishable: only a
 * switched-off capability gets 503 `unavailable`, while a misconfiguration or a
 * dead embedding endpoint gets 500. This component is the other half of that
 * decision — 503 retires the mode through `onUnavailable`, and anything else
 * says the search is broken. Collapsing the two would either advertise a
 * feature this deployment does not offer, or bury a real outage behind a
 * "coming soon" notice.
 *
 * A mutation rather than a query: this fires on submit, each request costs an
 * external embedding call, and nothing should re-run it on focus or reconnect.
 */

const HIDE_STATUS = 503;

type SemanticResponse = { rows: SemanticMatch[]; model: string };

export function SemanticSearch({ onUnavailable }: { onUnavailable: () => void }) {
  const [query, setQuery] = useState("");

  const search = useMutation({
    mutationFn: (text: string) =>
      fetchJson<SemanticResponse>(
        `/api/exercises/search?q=${encodeURIComponent(text)}`,
      ),
    onError: (error: Error) => {
      // Latched by the parent: once the deployment has said it does not offer
      // this, asking again on every submit can only get the same answer.
      if (error instanceof HttpError && error.status === HIDE_STATUS) {
        onUnavailable();
      }
    },
  });

  const rows = search.data?.rows ?? [];
  // The parent unmounts this on 503; until it does, the answer is not a fault.
  const retired =
    search.error instanceof HttpError && search.error.status === HIDE_STATUS;

  return (
    <div className="grid gap-3" data-testid="semantic-search">
      <form
        className="nx-libsearch"
        onSubmit={(event) => {
          event.preventDefault();
          const text = query.trim();
          if (text.length > 0) search.mutate(text);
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

      {/* Reached only for a genuine fault, since 503 unmounts the whole
          mode — so it says the search is broken rather than absent. */}
      {search.isError && !retired && !isStaleAccountError(search.error) ? (
        <p
          className="nx-note"
          data-tone="error"
          role="alert"
          data-testid="semantic-error"
        >
          Semantic search failed. {search.error.message}
        </p>
      ) : null}

      {search.isSuccess ? (
        rows.length === 0 ? (
          <div className="nx-box">
            <Row icon="sparkles" title="No close matches." />
          </div>
        ) : (
          <div className="nx-box" data-testid="semantic-results">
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
