/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/sheets.jsx `WorkoutRow` and frontend/src/views/History.jsx —
 * the icon rail, the title-over-summary row and the chevron), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: each row opens a server-rendered
 * detail route rather than a sheet, and the pain flag has no openGym
 * counterpart.
 */
"use client";

import Link from "next/link";

import { Icon } from "@/components/icon";
import { HistoryImportLink } from "@/features/history/import-link";
import { ImportedChip } from "@/features/history/imported-chip";
import { UnsyncedSessions } from "@/features/history/unsynced-sessions";
import { formatSessionDate, statusLabel } from "@/lib/workouts/session-display";
import type { SessionSummary } from "@/server/repositories/session-history";

/**
 * Every workout, newest first (PRODUCT_SPEC §13, §27 journey 14).
 *
 * Server-rendered with the page, unlike `/today` and `/workout`: those two are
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
export function HistorySegment({ sessions }: { sessions: readonly SessionSummary[] }) {
  return (
    <>
      {/* Reads this device's queue through the `(app)` layout's provider. */}
      <UnsyncedSessions />

      {/*
        The way in to the importer sits above the list in both states, and in
        the empty one it is the only thing to do: somebody arriving from another
        app has a file and no history, and telling them to finish a workout
        first would bury the one action that fills this screen.
      */}
      {sessions.length === 0 ? (
        <>
          <div className="list">
            <HistoryImportLink />
          </div>
          <div className="empty" data-testid="history-empty">
            <div className="ico">
              <Icon name="history" />
            </div>
            No workouts on the server yet.
            <br />
            Finish one and it shows up here.
          </div>
        </>
      ) : (
        <div className="list" data-testid="history-list">
          <HistoryImportLink />
          {sessions.map((session) => (
            <Link
              key={session.id}
              href={`/history/${session.id}`}
              className="item"
              data-testid={`history-session-${session.id}`}
            >
              <span className="lrow-i">
                <Icon name="dumbbell" />
              </span>
              <div className="grow">
                <div className="tt">{session.dayName ?? "Unplanned workout"}</div>
                <div className="ss">
                  {formatSessionDate(session.startedAt, session.timezone)} ·{" "}
                  {statusLabel(session.status)} ·{" "}
                  {countLabel(session.completedSetCount, "set")} ·{" "}
                  {countLabel(session.exerciseCount, "exercise", "exercises")}
                </div>
              </div>
              {/*
                Pain is surfaced in the LIST rather than only in the detail.
                §17 makes it the data point that blocks progression, and a
                signal you have to open a workout to find is one nobody reads.
              */}
              {session.painFlagCount === 0 ? null : (
                <span
                  className="tag warn"
                  data-testid={`history-pain-${session.id}`}
                  // The chip has room for a word and a number; the sentence it
                  // stands for is the accessible name, so a screen reader hears
                  // what the chip means rather than "Pain 2".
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
              {/*
                After the pain chip, because it qualifies the whole row rather
                than reporting on it: an imported workout carries only what the
                exporting app recorded, so no pain chip here means the file said
                nothing about pain, not that the workout went well.
              */}
              {session.imported ? <ImportedChip sessionId={session.id} /> : null}
              <Icon name="chevronRight" className="chev" />
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

function countLabel(count: number, one: string, many = `${one}s`): string {
  return count === 1 ? `1 ${one}` : `${String(count)} ${many}`;
}
