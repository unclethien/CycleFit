"use client";

import Link from "next/link";
import { useMemo } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";
import { HistoryImportLink } from "@/features/history/import-link";
import { ImportedChip } from "@/features/history/imported-chip";
import { UnsyncedSessions } from "@/features/history/unsynced-sessions";
import { useMoreHistory } from "@/features/stats/use-more-history";
import { formatSessionDate, statusLabel } from "@/lib/workouts/session-display";
import type { SessionSummary } from "@/server/repositories/session-history";

/**
 * Every workout, newest first, as a ruled table: date, workout, sets done.
 *
 * The first page is rendered on the server with the page; "Load more" reads the
 * pages after it, so the list reaches back as far as the user has trained.
 * History is outside the offline scope; what offline costs is the one line
 * `UnsyncedSessions` puts above the table while this device holds a workout the
 * server has not seen.
 *
 * Each row counts what was done, not what was planned: a session holds a row
 * for every set the plan asked for, and nine sets on a workout that ended
 * after one would answer the only question the list is asked wrongly.
 */
export function HistorySegment({
  sessions: firstPage,
  nextCursor,
}: {
  sessions: readonly SessionSummary[];
  /** The cursor of the page after `sessions`, or null when it is all of them. */
  nextCursor: string | null;
}) {
  // The pair is one value so the hook can tell a fresh server page from a
  // re-render of the same one.
  const first = useMemo(
    () => ({ sessions: firstPage, nextCursor }),
    [firstPage, nextCursor],
  );
  const more = useMoreHistory(first);
  const sessions = useMemo(
    () => [...firstPage, ...more.loaded],
    [firstPage, more.loaded],
  );

  return (
    <>
      {/* Reads this device's queue through the `(app)` layout's provider. */}
      <UnsyncedSessions />

      {/* The importer heads the box in both states. With no history it is the
          only thing to do: someone arriving from another app has a file and
          nothing here yet. */}
      {sessions.length === 0 ? (
        <section className="nx-box">
          <HistoryImportLink />
          <p className="nx-box-text" data-testid="history-empty">
            No workouts on the server yet. Finish one and it shows up here.
          </p>
        </section>
      ) : (
        <section className="nx-box">
          <HistoryImportLink />
          <div className="nx-table nx-hist" data-testid="history-list">
            <div className="nx-tcols" aria-hidden="true">
              <span>Date</span>
              <span>Workout</span>
              <span className="nx-tnum">Sets</span>
              <span />
            </div>
            {sessions.map((session) => (
              <Link
                key={session.id}
                href={`/history/${session.id}`}
                className="nx-trow"
                data-testid={`history-session-${session.id}`}
              >
                <span className="nx-tsmall">
                  {formatSessionDate(session.startedAt, session.timezone)}
                </span>
                <span className="nx-tmain">
                  <b>
                    {session.dayName ?? "Unplanned workout"}
                    {/* Pain shows in the list, not only in the detail: it is
                        what holds progression back, and a flag that has to be
                        opened to be found is not read. */}
                    {session.painFlagCount === 0 ? null : (
                      <span
                        className="nx-label"
                        data-tone="failed"
                        data-testid={`history-pain-${session.id}`}
                        // The label has room for a word and a number; the
                        // sentence it stands for is what a screen reader hears.
                        aria-label={
                          session.painFlagCount === 1
                            ? "Pain flagged on 1 exercise"
                            : `Pain flagged on ${String(session.painFlagCount)} exercises`
                        }
                      >
                        <Icon name="info" aria-hidden="true" />
                        {session.painFlagCount === 1
                          ? "Pain"
                          : `Pain ${String(session.painFlagCount)}`}
                      </span>
                    )}
                    {/* After pain, because it qualifies the row: an imported
                        workout holds only what the file recorded, so no pain
                        label means the file said nothing about pain. */}
                    {session.imported ? <ImportedChip sessionId={session.id} /> : null}
                  </b>
                  <span>
                    {statusLabel(session.status, session.completedSetCount)} ·{" "}
                    {countLabel(session.exerciseCount, "exercise", "exercises")}
                  </span>
                </span>
                <span className="nx-tnum">
                  {session.completedSetCount}
                  <span className="sr-only">
                    {session.completedSetCount === 1 ? " set" : " sets"}
                  </span>
                </span>
                <Icon name="chevronRight" />
              </Link>
            ))}
          </div>
          {more.nextCursor === null ? null : (
            <div className="nx-box-acts">
              <Button
                variant="tinted"
                size="sm"
                className="w-full"
                disabled={more.loading}
                data-testid="history-more"
                onClick={more.loadMore}
              >
                {more.loading ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
          {more.error === null ? null : (
            <p
              className="nx-box-text"
              data-tone="error"
              role="alert"
              data-testid="history-more-error"
            >
              {more.error}
            </p>
          )}
        </section>
      )}
    </>
  );
}

function countLabel(count: number, one: string, many = `${one}s`): string {
  return count === 1 ? `1 ${one}` : `${String(count)} ${many}`;
}
