"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import type { SemanticMatch } from "@/server/services/exercise-search";

/**
 * Semantic search.
 *
 * `ENABLE_EMBEDDINGS` is false by default and pinned false for e2e, so
 * `/api/exercises/search` answering 503 is the ordinary case here, not an edge.
 * The backend went out of its way to make that distinguishable: only a
 * switched-off capability gets 503 `unavailable`, while a misconfiguration or a
 * dead embedding endpoint gets 500. This component is the other half of that
 * decision — 503 hides the affordance, and anything else says the search is
 * broken. Collapsing the two would either advertise a feature this deployment
 * does not offer, or bury a real outage behind a "coming soon" notice.
 *
 * A mutation rather than a query: this fires on submit, each request costs an
 * external embedding call, and nothing should re-run it on focus or reconnect.
 */

const HIDE_STATUS = 503;

type SemanticResponse = { rows: SemanticMatch[]; model: string };

export function SemanticSearch() {
  const [query, setQuery] = useState("");
  const [unavailable, setUnavailable] = useState(false);

  const search = useMutation({
    mutationFn: (text: string) =>
      fetchJson<SemanticResponse>(
        `/api/exercises/search?q=${encodeURIComponent(text)}`,
      ),
    onError: (error: Error) => {
      // Latched: once the deployment has said it does not offer this, asking
      // again on every submit is a request that can only get the same answer.
      if (error instanceof HttpError && error.status === HIDE_STATUS) {
        setUnavailable(true);
      }
    },
  });

  if (unavailable) return null;

  const rows = search.data?.rows ?? [];

  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-[var(--color-border-subtle)] px-4 py-3"
      data-testid="semantic-search"
    >
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const text = query.trim();
          if (text.length > 0) search.mutate(text);
        }}
      >
        <label className="flex flex-1 flex-col gap-2">
          <span className="text-sm">Describe what you want to train</span>
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="core exercise that needs no equipment"
            maxLength={200}
            data-testid="semantic-input"
            className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
          />
        </label>
        <button
          type="submit"
          disabled={search.isPending || query.trim().length === 0}
          data-testid="semantic-submit"
          className="rounded-lg border border-[var(--color-border-subtle)] px-4 disabled:opacity-40"
        >
          {search.isPending ? "Searching…" : "Search"}
        </button>
      </form>

      {/* Reached only for a genuine fault, since 503 unmounts the whole
          section — so it says the search is broken rather than absent. */}
      {search.isError && !unavailable ? (
        <p className="text-sm text-[var(--color-danger)]" data-testid="semantic-error">
          Semantic search failed. {search.error.message}
        </p>
      ) : null}

      {search.isSuccess ? (
        rows.length === 0 ? (
          <p className="text-sm text-[var(--color-ink-muted)]">No close matches.</p>
        ) : (
          <ol className="flex flex-col gap-1 text-sm" data-testid="semantic-results">
            {rows.map((row) => (
              <li key={row.id}>
                <Link href={`/library/${row.slug}`} className="underline">
                  {row.name}
                </Link>{" "}
                <span className="text-[var(--color-ink-muted)]">
                  {row.score.toFixed(2)}
                </span>
              </li>
            ))}
          </ol>
        )
      ) : null}
    </section>
  );
}
