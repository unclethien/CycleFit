import Link from "next/link";

import { entryUnitFor } from "@/lib/workouts/load-units";
import {
  formatSessionDate,
  formatSessionDuration,
  formatSessionTime,
  statusLabel,
} from "@/lib/workouts/session-display";
import { summarizeSet } from "@/lib/workouts/set-summary";
import type { SessionDetail } from "@/server/repositories/session-history";

/**
 * `/history/[sessionId]` — one workout as it was performed (§27 journey 14).
 *
 * Cards on a phone, which is what PRODUCT_SPEC §13 asks for; the desktop admin
 * table it also mentions is a D6 concern, and a table squeezed onto a phone
 * would serve neither.
 *
 * Read-only, and that is a product rule rather than a missing feature. §17 says
 * history is never silently modified, and there is no operation for editing a
 * finished session — the substitution notice in the logger exists precisely
 * because the one thing that DOES rewrite history is the user's own deliberate
 * act, announced at the time.
 *
 * Every set is shown, including the ones never completed. A plan asked for five
 * and three were done, and the two blanks are the most informative thing on the
 * screen: they are the difference between a workout that was finished and one
 * that was cut short, which the set count alone cannot say.
 */

export function SessionDetailScreen({
  session,
  unitSystem,
}: {
  session: SessionDetail;
  unitSystem: "imperial" | "metric";
}) {
  const unit = entryUnitFor(unitSystem);
  const duration = formatSessionDuration(session.startedAt, session.completedAt);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-6 py-10">
      <header className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-2">
          <h1 className="text-2xl font-semibold">
            {session.dayName ?? "Unplanned workout"}
          </h1>
          <Link
            href="/history"
            className="shrink-0 text-sm text-[var(--color-ink-muted)] underline"
            data-testid="detail-history-link"
          >
            History
          </Link>
        </div>

        <p className="text-sm text-[var(--color-ink-muted)]" data-testid="detail-meta">
          {formatSessionDate(session.startedAt, session.timezone)}
          {" · "}
          {formatSessionTime(session.startedAt, session.timezone)}
          {" · "}
          {statusLabel(session.status)}
          {duration === null ? "" : ` · ${duration}`}
        </p>

        {/*
          Both scales, when they were answered. `finish_session` may have
          overwritten what `start_session` recorded, or left it — either way the
          column holds one answer and this reports it without claiming when it
          was given, because the row does not say.
        */}
        {session.energy === null && session.soreness === null ? null : (
          <p
            className="text-sm text-[var(--color-ink-muted)]"
            data-testid="detail-scales"
          >
            {session.energy === null ? "" : `Energy ${String(session.energy)}/5`}
            {session.energy !== null && session.soreness !== null ? " · " : ""}
            {session.soreness === null ? "" : `Soreness ${String(session.soreness)}/5`}
          </p>
        )}

        {session.notes === null ? null : (
          <p className="text-sm" data-testid="detail-notes">
            {session.notes}
          </p>
        )}
      </header>

      {session.exercises.length === 0 ? (
        <p className="text-[var(--color-ink-muted)]" data-testid="detail-empty">
          Nothing was logged in this workout.
        </p>
      ) : (
        <ol className="flex flex-col gap-3" data-testid="detail-exercise-list">
          {session.exercises.map((exercise) => (
            <li
              key={exercise.id}
              className="flex flex-col gap-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-4"
              data-testid={`detail-exercise-${exercise.id}`}
            >
              <div className="flex flex-col gap-1">
                <span
                  className="font-medium"
                  data-testid={`detail-name-${exercise.id}`}
                >
                  {exercise.name}
                </span>

                {/*
                  Said on the card, because a substituted row keeps the plan slot
                  it replaced — so without this the workout reads as though the
                  plan had asked for whatever was actually performed.
                */}
                {exercise.substituted ? (
                  <span
                    className="text-sm text-[var(--color-ink-muted)]"
                    data-testid={`detail-substituted-${exercise.id}`}
                  >
                    Substituted
                    {exercise.substitutionReason
                      ? ` — ${exercise.substitutionReason}`
                      : ""}
                  </span>
                ) : null}

                {exercise.painFlag ? (
                  <span
                    className="text-sm text-[var(--color-danger)]"
                    data-testid={`detail-pain-${exercise.id}`}
                  >
                    Pain flagged
                  </span>
                ) : null}

                {exercise.notes === null ? null : (
                  <span className="text-sm text-[var(--color-ink-muted)]">
                    {exercise.notes}
                  </span>
                )}
              </div>

              <ol className="flex flex-col gap-1">
                {/*
                  A unilateral pair shares one set number, so both rows carry the
                  same label — the side that tells them apart is in the summary,
                  which is where `summarizeSet` puts it.
                */}
                {exercise.sets.map((set) => (
                  <li
                    key={set.id}
                    className="flex justify-between gap-3 text-sm"
                    data-testid={`detail-set-${set.id}`}
                  >
                    <span className="text-[var(--color-ink-muted)]">
                      {set.isWarmup ? "Warm-up" : `Set ${String(set.setNumber)}`}
                    </span>
                    <span className={set.completed ? "" : "italic opacity-60"}>
                      {set.completed ? summarizeSet(set, unit) : "not logged"}
                    </span>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}
