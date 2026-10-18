"use client";

import { useEffect, useRef, useState } from "react";

import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import type { SessionSummary } from "@/server/repositories/session-history";

/** A page as the route sends it: JSON has no dates, so the instants are text. */
type SessionSummaryWire = Omit<SessionSummary, "startedAt" | "completedAt"> & {
  startedAt: string;
  completedAt: string | null;
};

type HistoryPageWire = {
  sessions: SessionSummaryWire[];
  nextCursor: string | null;
};

function revive(wire: SessionSummaryWire): SessionSummary {
  return {
    ...wire,
    startedAt: new Date(wire.startedAt),
    completedAt: wire.completedAt === null ? null : new Date(wire.completedAt),
  };
}

type More = {
  /** The pages after the first, already fetched, in order. */
  loaded: SessionSummary[];
  nextCursor: string | null;
  loading: boolean;
  /** Copy for the failure, or null. */
  error: string | null;
  loadMore: () => void;
};

/**
 * The history list past the page the server rendered.
 *
 * `first` is the server's first page and is the starting point: when the page
 * is refreshed and hands down a new one, whatever was appended is dropped, so
 * the list never shows a stale tail under a fresh head. A page that fails to
 * load leaves the list as it was and says so; the same button asks again.
 */
export function useMoreHistory(first: {
  sessions: readonly SessionSummary[];
  nextCursor: string | null;
}): More {
  const [loaded, setLoaded] = useState<SessionSummary[]>([]);
  const [nextCursor, setNextCursor] = useState(first.nextCursor);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState(first);

  // A new first page from the server restarts the list. Following it during
  // render rather than in an effect means the old tail never paints first.
  if (seen !== first) {
    setSeen(first);
    setLoaded([]);
    setNextCursor(first.nextCursor);
    setLoading(false);
    setError(null);
  }

  // A request that finishes after the list restarted, or after the screen went,
  // is not this list's answer.
  const generation = useRef(0);
  useEffect(() => {
    generation.current += 1;
    return () => {
      generation.current += 1;
    };
  }, [first]);

  const loadMore = () => {
    if (loading || nextCursor === null) return;

    const requested = generation.current;
    setLoading(true);
    setError(null);

    fetchJson<HistoryPageWire>(
      `/api/stats/history?cursor=${encodeURIComponent(nextCursor)}`,
    )
      .then((page) => {
        if (generation.current !== requested) return;
        setLoaded((rows) => [...rows, ...page.sessions.map(revive)]);
        setNextCursor(page.nextCursor);
      })
      .catch((failure: unknown) => {
        if (generation.current !== requested) return;
        setError(
          failure instanceof HttpError && failure.status === 400
            ? "That page of history can no longer be loaded. Reload to start again."
            : "Could not load more workouts. Try again.",
        );
      })
      .finally(() => {
        if (generation.current === requested) setLoading(false);
      });
  };

  return { loaded, nextCursor, loading, error, loadMore };
}
