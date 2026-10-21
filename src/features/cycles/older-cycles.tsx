"use client";

import { useState } from "react";

import { Button } from "@/components/nx";
import { CycleRow, type CycleRowData } from "@/features/cycles/cycle-row";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";

type OlderPage = { cycles: CycleRowData[]; nextCursor: string | null };

/**
 * The plans before the list's recent window, a page at a time.
 *
 * The list the server renders carries the plans in flight and the latest year of
 * cycles, so a finished cycle from before that would be reachable only by its
 * address. "Show older plans" asks the older route for the cycle before the
 * oldest one shown, by the cursor the server issued, and appends what comes back
 * under the list, newest first. A page that fails to load leaves what is shown
 * alone, and the same button asks again.
 */
export function OlderCycles({ cursor, today }: { cursor: string; today: string }) {
  const [loaded, setLoaded] = useState<CycleRowData[]>([]);
  const [next, setNext] = useState<string | null>(cursor);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMore = () => {
    if (loading || next === null) return;

    setLoading(true);
    setError(null);

    fetchJson<OlderPage>(`/api/cycles/older?cursor=${encodeURIComponent(next)}`)
      .then((page) => {
        setLoaded((rows) => [...rows, ...page.cycles]);
        setNext(page.nextCursor);
      })
      .catch((failure: unknown) => {
        setError(
          failure instanceof HttpError && failure.status === 400
            ? "Those plans can no longer be loaded. Reload to start again."
            : "Could not load older plans. Try again.",
        );
      })
      .finally(() => {
        setLoading(false);
      });
  };

  return (
    <>
      {loaded.length === 0 ? null : (
        <section className="nx-box" data-testid="older-cycles">
          <h2 className="nx-box-head">Older plans</h2>
          {loaded.map((cycle) => (
            <CycleRow key={cycle.id} cycle={cycle} today={today} />
          ))}
        </section>
      )}

      {next === null ? null : (
        <Button
          variant="tinted"
          size="sm"
          className="w-full"
          disabled={loading}
          data-testid="older-cycles-more"
          onClick={loadMore}
        >
          {loading ? "Loading…" : "Show older plans"}
        </Button>
      )}
      {error === null ? null : (
        <p
          className="nx-box-text"
          data-tone="error"
          role="alert"
          data-testid="older-cycles-error"
        >
          {error}
        </p>
      )}
    </>
  );
}
