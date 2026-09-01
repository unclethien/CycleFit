import Link from "next/link";

import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";
import { UnsyncedSessions } from "@/features/history/unsynced-sessions";
import { formatSessionDate, statusLabel } from "@/lib/workouts/session-display";
import type { SessionSummary } from "@/server/repositories/session-history";

/**
 * `/history` — every workout, newest first (PRODUCT_SPEC §13, §27 journey 14).
 *
 * A server-rendered list, unlike `/today` and `/workout`: those two are
 * precached client shells because an offline cold start has to open them, and
 * history is explicitly outside the offline scope (§14). What the offline case
 * costs is one line at the top, which `UnsyncedSessions` renders when this
 * device is holding a workout the server has not seen.
 *
 * Each row says what was PERFORMED rather than what was planned. A session
 * materializes a set row for every set the plan asked for, so a row reporting
 * nine sets for a workout that ended after one would make the list useless for
 * the only question it is asked: what did I actually do.
 */

export function HistoryList({
  sessions,
  userId,
}: {
  sessions: readonly SessionSummary[];
  /** The offline queue is one database per user, so the island needs the id. */
  userId: string;
}) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-10">
      <header className="flex items-baseline justify-between">
        <h1 className="text-2xl font-semibold">History</h1>
        <nav className="flex items-center gap-4 text-sm">
          <Link href="/today" className="underline" data-testid="history-today-link">
            Today
          </Link>
        </nav>
      </header>

      <SyncEngineProvider userId={userId}>
        <UnsyncedSessions />
      </SyncEngineProvider>

      {sessions.length === 0 ? (
        <p className="text-[var(--color-ink-muted)]" data-testid="history-empty">
          No workouts on the server yet. Finish one and it shows up here.
        </p>
      ) : (
        <ol className="flex flex-col gap-3" data-testid="history-list">
          {sessions.map((session) => (
            <li key={session.id}>
              <Link
                href={`/history/${session.id}`}
                data-testid={`history-session-${session.id}`}
                className="flex flex-col gap-1 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-4"
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {session.dayName ?? "Unplanned workout"}
                  </span>
                  <span className="shrink-0 text-sm text-[var(--color-ink-muted)]">
                    {formatSessionDate(session.startedAt, session.timezone)}
                  </span>
                </span>

                <span className="text-sm text-[var(--color-ink-muted)]">
                  {statusLabel(session.status)}
                  {" · "}
                  {session.completedSetCount === 1
                    ? "1 set"
                    : `${String(session.completedSetCount)} sets`}
                  {" · "}
                  {session.exerciseCount === 1
                    ? "1 exercise"
                    : `${String(session.exerciseCount)} exercises`}
                </span>

                {/*
                  Pain is surfaced in the LIST rather than only in the detail.
                  §17 makes it the data point that blocks progression, and a
                  signal you have to open a workout to find is one nobody reads.
                */}
                {session.painFlagCount === 0 ? null : (
                  <span
                    className="text-sm text-[var(--color-danger)]"
                    data-testid={`history-pain-${session.id}`}
                  >
                    {session.painFlagCount === 1
                      ? "Pain flagged on 1 exercise"
                      : `Pain flagged on ${String(session.painFlagCount)} exercises`}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}
